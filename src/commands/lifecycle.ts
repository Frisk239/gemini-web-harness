import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_CODES, type CliContext, type CommandHandler, type CommandResult } from "../types.js";
import { DEFAULT_CONFIG } from "../utils/config.js";
import { atomicWriteBufferSync, atomicWriteTextSync } from "../utils/encoding.js";
import {
  extractFlagValue,
  getPositionalArgs,
  hasFlag,
  truncateUtf8,
  utf8Bytes,
} from "../utils/output.js";
import { summarizeActiveAndUnreadJobs } from "../utils/job-store.js";
import { getHarnessDir } from "../utils/paths.js";
import { loadDirtyFiles, loadTodos, loadVerifyLast } from "../utils/state-store.js";
import { writeZipFile } from "../utils/zip.js";
import {
  discoverSkills,
  formatBudgetedSkillCatalog,
  LOCAL_OFFICE_SKILLS,
  syncLocalOfficeSkills,
} from "./skills.js";

const OFFICE_SKILL_SET = new Set<string>(LOCAL_OFFICE_SKILLS);

const SKIP_COPY_NAMES = new Set([
  ".git",
  "__pycache__",
  "node_modules",
  ".DS_Store",
  "Thumbs.db",
]);

const FALLBACK_GEMINI_MD = `# GEMINI.md — Workspace Harness Router

This **Connected Workspace** uses **Gemini Web Harness** via its self-contained workspace CLI:
\`node --no-warnings=ExperimentalWarning .\\.harness\\bin\\gwh.mjs <cmd>\`

## Quick Entry
- Start by running \`Set-Location "<workspace>"; node --no-warnings=ExperimentalWarning .\\.harness\\bin\\gwh.mjs boot\` (or pass the full path \`node --no-warnings=ExperimentalWarning "<workspace>\\.harness\\bin\\gwh.mjs" boot\`).
- Prefer \`.\\.harness\\bin\\gwh.mjs\` for local file edits, search, state, and verification; pass multiline or UTF-8 JSON payloads via \`--args-file <path>\`.
- Load local skills on demand via \`skills search\` -> \`skills inspect <name>\` -> \`skills read <name> <relpath>\`; render workflows via \`workflows render <debug|review|verify|handoff>\`.

## Workspace Pointers
- \`.harness/config.json\` — verification commands and harness budgets
- \`.harness/memory/MEMORY.md\` — cross-session project facts (\`memory list\`)
- \`.harness/working-memory/\` — active task \`spec.md\` + \`evidence.md\` (\`wm list\`)
`;

const STARTER_MEMORY_MD = `# Project Memory Index

> One-line pointers to durable cross-session facts (max 200 lines). Read the linked file before acting on it; always verify remembered facts against current workspace files.
`;

// --- Helpers ---

function sameNormalizedPath(a: string, b: string): boolean {
  const pa = path.resolve(a);
  const pb = path.resolve(b);
  return process.platform === "win32" ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}

function copyDirRecursiveSafe(srcDir: string, dstDir: string): number {
  if (!fs.existsSync(srcDir) || sameNormalizedPath(srcDir, dstDir)) return 0;
  fs.mkdirSync(dstDir, { recursive: true });
  let count = 0;

  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (SKIP_COPY_NAMES.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;

    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);

    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(srcPath);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) continue;

    if (lst.isDirectory()) {
      count += copyDirRecursiveSafe(srcPath, dstPath);
    } else if (lst.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ext === ".pyc" || ext === ".pyo") continue;
      fs.copyFileSync(srcPath, dstPath);
      count += 1;
    }
  }
  return count;
}

function resolveEngineRoot(cwd: string): string {
  const candidates: string[] = [];
  if (import.meta.url.startsWith("file:")) {
    const thisFile = fileURLToPath(import.meta.url);
    const thisDir = path.dirname(thisFile);
    candidates.push(
      path.resolve(thisDir, ".."), // dist/gwh.mjs -> repo root
      path.resolve(thisDir, "..", ".."), // src/commands/lifecycle.ts -> repo root
    );
  }
  candidates.push(path.resolve(cwd));

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "dist", "gwh.mjs"))) {
      return candidate;
    }
  }
  for (const candidate of candidates) {
    if (
      fs.existsSync(path.join(candidate, "skills")) ||
      fs.existsSync(path.join(candidate, "templates"))
    ) {
      return candidate;
    }
  }
  return path.resolve(cwd);
}

function detectGlobalNpmBinDir(): string | null {
  try {
    const res = spawnSync("npm", ["prefix", "-g"], {
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 8000,
      windowsHide: true,
    });
    if (res.status !== 0) return null;
    const prefix = (res.stdout ?? "").trim();
    if (!prefix) return null;
    return process.platform === "win32" ? prefix : path.join(prefix, "bin");
  } catch {
    return null;
  }
}

function appendLinesIdempotently(
  filePath: string,
  entries: readonly string[],
  headerComment?: string,
): { added: string[] } {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const existingRaw = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n")
    : "";
  const existingLines = new Set(
    existingRaw
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean),
  );

  const added = entries.filter((entry) => !existingLines.has(entry.trim()));
  if (added.length === 0) {
    return { added: [] };
  }

  let next = existingRaw;
  if (next.length > 0 && !next.endsWith("\n")) {
    next += "\n";
  }
  if (headerComment && !existingRaw.includes(headerComment)) {
    next += `${next.length > 0 ? "\n" : ""}${headerComment}\n`;
  }
  next += `${added.join("\n")}\n`;
  atomicWriteTextSync(filePath, next, "utf-8", "\n");
  return { added };
}

function resolveGitExcludeFile(targetDir: string): string | null {
  const dotGit = path.join(targetDir, ".git");
  if (!fs.existsSync(dotGit)) return null;

  try {
    const st = fs.statSync(dotGit);
    if (st.isDirectory()) {
      return path.join(dotGit, "info", "exclude");
    }
    if (st.isFile()) {
      const content = fs.readFileSync(dotGit, "utf8").trim();
      const match = /^gitdir:\s*(.+)$/i.exec(content);
      if (match) {
        const gitDir = path.resolve(targetDir, match[1].trim());
        return path.join(gitDir, "info", "exclude");
      }
    }
  } catch {
    return null;
  }
  return null;
}

function runGitSafe(cwd: string, gitArgs: string[]): string | null {
  try {
    const res = spawnSync("git", gitArgs, {
      cwd,
      encoding: "utf8",
      timeout: 4000,
      windowsHide: true,
    });
    if (res.status !== 0) return null;
    return (res.stdout ?? "").trim();
  } catch {
    return null;
  }
}

// ============================================================
// 1. `gwh install [--global-home <dir>] [--sync-office] [--skip-shim] [--shim-dir <dir>]`
// ============================================================

async function handleInstall(args: string[], ctx: CliContext): Promise<CommandResult> {
  const globalHomeArg = extractFlagValue(args, "--global-home");
  const shimDirArg = extractFlagValue(args, "--shim-dir");
  const sourceDirArg = extractFlagValue(args, "--source-dir");
  const officeSourceArg = extractFlagValue(args, "--office-source");
  const syncOffice = hasFlag(args, "--sync-office");
  const skipShim = hasFlag(args, "--skip-shim");

  const globalHome = globalHomeArg ? path.resolve(ctx.cwd, globalHomeArg) : path.resolve(ctx.globalHome);
  const sourceRoot = sourceDirArg ? path.resolve(ctx.cwd, sourceDirArg) : resolveEngineRoot(ctx.cwd);

  const srcBundle = path.join(sourceRoot, "dist", "gwh.mjs");
  if (!fs.existsSync(srcBundle)) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: `Built CLI bundle not found at ${srcBundle}. Run \`npm run build\` first.`,
    };
  }

  fs.mkdirSync(path.join(globalHome, "dist"), { recursive: true });
  const dstBundle = path.join(globalHome, "dist", "gwh.mjs");
  if (!sameNormalizedPath(srcBundle, dstBundle)) {
    atomicWriteBufferSync(dstBundle, fs.readFileSync(srcBundle));
  }

  // Copy skills/, workflows/, templates/ into Global Home
  const copiedSkills = copyDirRecursiveSafe(
    path.join(sourceRoot, "skills"),
    path.join(globalHome, "skills"),
  );
  const copiedWorkflows = copyDirRecursiveSafe(
    path.join(sourceRoot, "workflows"),
    path.join(globalHome, "workflows"),
  );
  const copiedTemplates = copyDirRecursiveSafe(
    path.join(sourceRoot, "templates"),
    path.join(globalHome, "templates"),
  );

  // Copy or generate Activation Skill ZIP
  const srcZip = path.join(sourceRoot, "dist", "gwh-activation-skill.zip");
  const dstZip = path.join(globalHome, "dist", "gwh-activation-skill.zip");
  const activationSkillMdCandidates = [
    path.join(sourceRoot, "templates", "activation-skill", "SKILL.md"),
    path.join(globalHome, "templates", "activation-skill", "SKILL.md"),
  ];
  const activationSkillMd = activationSkillMdCandidates.find((p) => fs.existsSync(p));
  let activationZipReady = false;

  if (fs.existsSync(srcZip)) {
    if (!sameNormalizedPath(srcZip, dstZip)) {
      atomicWriteBufferSync(dstZip, fs.readFileSync(srcZip));
    }
    activationZipReady = true;
  } else if (activationSkillMd) {
    const skillBuf = fs.readFileSync(activationSkillMd);
    writeZipFile(dstZip, [{ name: "SKILL.md", data: skillBuf }]);
    if (!sameNormalizedPath(srcZip, dstZip)) {
      writeZipFile(srcZip, [{ name: "SKILL.md", data: skillBuf }]);
    }
    activationZipReady = true;
  }

  // Write global PATH shims (gwh.cmd & gwh.ps1)
  const writtenShims: string[] = [];
  let shimWarning: string | undefined;
  if (!skipShim) {
    const resolvedShimDir = shimDirArg ? path.resolve(ctx.cwd, shimDirArg) : detectGlobalNpmBinDir();
    if (!resolvedShimDir) {
      shimWarning = "Could not detect global npm bin directory (`npm prefix -g`); pass `--shim-dir <dir>` to write shims.";
    } else {
      fs.mkdirSync(resolvedShimDir, { recursive: true });
      const winBundlePath = dstBundle.replace(/\//g, "\\");
      const cmdShimPath = path.join(resolvedShimDir, "gwh.cmd");
      const ps1ShimPath = path.join(resolvedShimDir, "gwh.ps1");

      const cmdBody = `@echo off\r\nnode --no-warnings=ExperimentalWarning "${winBundlePath}" %*\r\n`;
      const ps1Body = [
        "#!/usr/bin/env pwsh",
        "$__gwhPrevOutEnc = $OutputEncoding",
        "$__gwhPrevConOutEnc = $null",
        "$__gwhPrevConInEnc = $null",
        "$__gwhUtf8NoBom = [System.Text.UTF8Encoding]::new($false)",
        "$__gwhExitCode = 0",
        "try {",
        "  $OutputEncoding = $__gwhUtf8NoBom",
        "  try { $__gwhPrevConOutEnc = [Console]::OutputEncoding; [Console]::OutputEncoding = $__gwhUtf8NoBom } catch {}",
        "  try { $__gwhPrevConInEnc = [Console]::InputEncoding; [Console]::InputEncoding = $__gwhUtf8NoBom } catch {}",
        "  if ($MyInvocation.ExpectingInput) {",
        '    $__gwhPiped = @($input) -join "`n"',
        `    $__gwhPiped | & node --no-warnings=ExperimentalWarning "${winBundlePath}" @args`,
        "  } else {",
        `    & node --no-warnings=ExperimentalWarning "${winBundlePath}" @args`,
        "  }",
        "  $__gwhExitCode = $LASTEXITCODE",
        "} finally {",
        "  $OutputEncoding = $__gwhPrevOutEnc",
        "  if ($null -ne $__gwhPrevConOutEnc) { try { [Console]::OutputEncoding = $__gwhPrevConOutEnc } catch {} }",
        "  if ($null -ne $__gwhPrevConInEnc) { try { [Console]::InputEncoding = $__gwhPrevConInEnc } catch {} }",
        "}",
        "exit $__gwhExitCode",
        "",
      ].join("\r\n");

      atomicWriteBufferSync(cmdShimPath, Buffer.from(cmdBody, "utf8"));
      atomicWriteBufferSync(ps1ShimPath, Buffer.from(ps1Body, "utf8"));
      writtenShims.push(cmdShimPath, ps1ShimPath);

      if (process.platform !== "win32") {
        const shShimPath = path.join(resolvedShimDir, "gwh");
        const shBody = `#!/usr/bin/env sh\nexec node --no-warnings=ExperimentalWarning "${dstBundle}" "$@"\n`;
        atomicWriteBufferSync(shShimPath, Buffer.from(shBody, "utf8"));
        fs.chmodSync(shShimPath, 0o755);
        writtenShims.push(shShimPath);
      }
    }
  }

  // Optional local office skill sync (docx, xlsx, pdf, ppt-master)
  const officeSync = syncOffice
    ? syncLocalOfficeSkills(path.join(globalHome, "skills"), officeSourceArg)
    : undefined;

  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          globalHome: globalHome.replace(/\\/g, "/"),
          bundle: dstBundle.replace(/\\/g, "/"),
          activationZip: activationZipReady ? dstZip.replace(/\\/g, "/") : null,
          copiedFiles: {
            skills: copiedSkills,
            workflows: copiedWorkflows,
            templates: copiedTemplates,
          },
          shims: writtenShims.map((p) => p.replace(/\\/g, "/")),
          shimWarning: shimWarning ?? null,
          officeSync: officeSync ?? null,
        },
        null,
        2,
      ),
      suppressReminders: true,
    };
  }

  const lines: string[] = [
    `Installed gwh to Global Home: ${globalHome.replace(/\\/g, "/")}`,
    `- Engine bundle: ${dstBundle.replace(/\\/g, "/")}`,
    `- Copied assets: skills (${copiedSkills} files), workflows (${copiedWorkflows} files), templates (${copiedTemplates} files)`,
    `- Activation Skill ZIP: ${activationZipReady ? dstZip.replace(/\\/g, "/") : "(not generated — templates/activation-skill/SKILL.md not found)"}`,
  ];
  if (writtenShims.length > 0) {
    lines.push(`- Global shims: ${writtenShims.map((s) => s.replace(/\\/g, "/")).join(", ")}`);
  } else if (skipShim) {
    lines.push("- Global shims: skipped (--skip-shim)");
  } else if (shimWarning) {
    lines.push(`- Warning: ${shimWarning}`);
  }
  if (officeSync) {
    lines.push(
      `- Office skills synced (${officeSync.synced.length}): ${officeSync.synced.join(", ") || "(none)"}`,
    );
    if (officeSync.missing.length > 0) {
      lines.push(`  (missing in ${officeSync.sourceRoot.replace(/\\/g, "/")}: ${officeSync.missing.join(", ")})`);
    }
  }

  return {
    exitCode: EXIT_CODES.OK,
    stdout: lines.join("\n"),
    suppressReminders: true,
  };
}

function copySkillsOverlaySafe(
  srcSkillsDir: string,
  dstSkillsDir: string,
  includeOffice: boolean,
): number {
  if (!fs.existsSync(srcSkillsDir) || sameNormalizedPath(srcSkillsDir, dstSkillsDir)) return 0;
  fs.mkdirSync(dstSkillsDir, { recursive: true });
  let copiedDirs = 0;

  for (const entry of fs.readdirSync(srcSkillsDir, { withFileTypes: true })) {
    if (SKIP_COPY_NAMES.has(entry.name) || entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (!includeOffice && OFFICE_SKILL_SET.has(entry.name.toLowerCase())) continue;

    const srcChild = path.join(srcSkillsDir, entry.name);
    const dstChild = path.join(dstSkillsDir, entry.name);
    if (!fs.existsSync(path.join(srcChild, "SKILL.md"))) continue;
    copyDirRecursiveSafe(srcChild, dstChild);
    copiedDirs += 1;
  }
  return copiedDirs;
}

// ============================================================
// 2. `gwh init [targetDir] [--commit] [--standalone] [--thin] [--with-office] [--force]`
// ============================================================

async function handleInit(args: string[], ctx: CliContext): Promise<CommandResult> {
  const commitMode = hasFlag(args, "--commit");
  const thin = hasFlag(args, "--thin");
  const standaloneFlag = hasFlag(args, "--standalone"); // kept as backward-compatible alias
  const withOffice = hasFlag(args, "--with-office");
  const force = hasFlag(args, "--force");
  const positionals = getPositionalArgs(args, new Set());
  const targetDir = positionals[0] ? path.resolve(ctx.cwd, positionals[0]) : path.resolve(ctx.cwd);
  const selfContained = !thin || standaloneFlag;

  fs.mkdirSync(targetDir, { recursive: true });
  const harnessDir = getHarnessDir(targetDir);
  const memoryDir = path.join(harnessDir, "memory");
  const wmDir = path.join(harnessDir, "working-memory");
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.mkdirSync(wmDir, { recursive: true });

  const engineRoot = resolveEngineRoot(ctx.cwd);
  const created: string[] = [];
  const skipped: string[] = [];

  // 1. GEMINI.md
  const geminiMdPath = path.join(targetDir, "GEMINI.md");
  const templateCandidates = [
    path.join(ctx.globalHome, "templates", "GEMINI.md"),
    path.join(engineRoot, "templates", "GEMINI.md"),
  ];
  const geminiTemplatePath = templateCandidates.find((p) => fs.existsSync(p));
  const geminiContent = geminiTemplatePath
    ? fs.readFileSync(geminiTemplatePath, "utf8")
    : FALLBACK_GEMINI_MD;

  if (force || !fs.existsSync(geminiMdPath)) {
    atomicWriteTextSync(geminiMdPath, geminiContent, "utf-8", "\n");
    created.push("GEMINI.md");
  } else {
    skipped.push("GEMINI.md");
  }

  // 2. .harness/config.json (strictly no Plan Mode)
  const configPath = path.join(harnessDir, "config.json");
  if (force || !fs.existsSync(configPath)) {
    atomicWriteTextSync(configPath, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, "utf-8", "\n");
    created.push(".harness/config.json");
  } else {
    skipped.push(".harness/config.json");
  }

  // 3. .harness/memory/MEMORY.md
  const memoryIndexPath = path.join(memoryDir, "MEMORY.md");
  if (force || !fs.existsSync(memoryIndexPath)) {
    atomicWriteTextSync(memoryIndexPath, STARTER_MEMORY_MD, "utf-8", "\n");
    created.push(".harness/memory/MEMORY.md");
  } else {
    skipped.push(".harness/memory/MEMORY.md");
  }

  // 4. .harness/working-memory/.gitkeep
  const gitkeepPath = path.join(wmDir, ".gitkeep");
  if (force || !fs.existsSync(gitkeepPath)) {
    atomicWriteTextSync(gitkeepPath, "", "utf-8", "\n");
    created.push(".harness/working-memory/.gitkeep");
  } else {
    skipped.push(".harness/working-memory/.gitkeep");
  }

  // 5. Self-contained overlay (default per ADR-0007; omit with --thin)
  let copiedSkillsCount = 0;
  let copiedWorkflowsCount = 0;
  if (selfContained) {
    const bundleCandidates = [
      path.join(ctx.globalHome, "dist", "gwh.mjs"),
      path.join(engineRoot, "dist", "gwh.mjs"),
    ];
    const srcBundle = bundleCandidates.find((p) => fs.existsSync(p));
    if (!srcBundle) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          "Cannot create self-contained workspace overlay: dist/gwh.mjs not found in Global Home or repo (pass --thin to skip engine copy).",
      };
    }
    const dstStandalone = path.join(harnessDir, "bin", "gwh.mjs");
    if (force || !fs.existsSync(dstStandalone)) {
      atomicWriteBufferSync(dstStandalone, fs.readFileSync(srcBundle));
      created.push(".harness/bin/gwh.mjs");
    } else {
      skipped.push(".harness/bin/gwh.mjs");
    }

    if (!thin) {
      const dstSkillsDir = path.join(harnessDir, "skills");
      const skillRoots = [
        path.join(engineRoot, "skills"),
        path.join(ctx.globalHome, "skills"),
      ].filter((dir, idx, arr) => fs.existsSync(dir) && arr.findIndex((d) => sameNormalizedPath(d, dir)) === idx);

      for (const root of skillRoots) {
        copySkillsOverlaySafe(root, dstSkillsDir, withOffice);
      }
      if (fs.existsSync(dstSkillsDir)) {
        copiedSkillsCount = fs
          .readdirSync(dstSkillsDir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && fs.existsSync(path.join(dstSkillsDir, d.name, "SKILL.md")))
          .length;
        if (copiedSkillsCount > 0) created.push(`.harness/skills/ (${copiedSkillsCount} skills)`);
      }

      const dstWorkflowsDir = path.join(harnessDir, "workflows");
      const workflowRoots = [
        path.join(engineRoot, "workflows"),
        path.join(ctx.globalHome, "workflows"),
      ].filter((dir, idx, arr) => fs.existsSync(dir) && arr.findIndex((d) => sameNormalizedPath(d, dir)) === idx);

      for (const root of workflowRoots) {
        copyDirRecursiveSafe(root, dstWorkflowsDir);
      }
      if (fs.existsSync(dstWorkflowsDir)) {
        copiedWorkflowsCount = fs
          .readdirSync(dstWorkflowsDir, { withFileTypes: true })
          .filter((d) => d.isFile() && d.name.endsWith(".md"))
          .length;
        if (copiedWorkflowsCount > 0) created.push(`.harness/workflows/ (${copiedWorkflowsCount} workflows)`);
      }
    }
  }

  // 6. Stealth Git default (ADR-0004) vs --commit mode
  const excludeFile = resolveGitExcludeFile(targetDir);
  let gitMode = "non-git";
  let gitEntriesAdded: string[] = [];

  if (commitMode) {
    gitMode = "commit (.gitignore)";
    const gitignorePath = path.join(targetDir, ".gitignore");
    const res = appendLinesIdempotently(
      gitignorePath,
      [".harness/state/"],
      "# Gemini Web Harness runtime state",
    );
    gitEntriesAdded = res.added;
  } else if (excludeFile) {
    gitMode = "stealth (.git/info/exclude)";
    const res = appendLinesIdempotently(
      excludeFile,
      ["GEMINI.md", ".harness/"],
      "# Gemini Web Harness (stealth overlay)",
    );
    gitEntriesAdded = res.added;
  }

  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          targetDir: targetDir.replace(/\\/g, "/"),
          created,
          skipped,
          selfContained,
          standalone: selfContained,
          thin,
          withOffice,
          copiedSkillsCount,
          copiedWorkflowsCount,
          gitMode,
          gitEntriesAdded,
        },
        null,
        2,
      ),
      suppressReminders: true,
    };
  }

  const nextBootCmd = selfContained
    ? "node --no-warnings=ExperimentalWarning .\\.harness\\bin\\gwh.mjs boot"
    : "gwh boot";
  const lines = [
    `Initialized Gemini Web Harness ${selfContained ? "self-contained " : "thin "}overlay in ${targetDir.replace(/\\/g, "/")}`,
    `- Created: ${created.length > 0 ? created.join(", ") : "(none)"}`,
    ...(skipped.length > 0 ? [`- Kept existing: ${skipped.join(", ")} (pass --force to overwrite)`] : []),
    `- Git mode: ${gitMode}${gitEntriesAdded.length > 0 ? ` (added: ${gitEntriesAdded.join(", ")})` : " (already configured)"}`,
    `- Next: run \`${nextBootCmd}\` on turn 1 of Gemini Web Task Mode.`,
  ];

  return {
    exitCode: EXIT_CODES.OK,
    stdout: lines.join("\n"),
    suppressReminders: true,
  };
}

// ============================================================
// 3. `gwh boot [--budget 8000]` — First-Turn Preflight & Contract
// ============================================================

function readCompactMemoryIndex(cwd: string, maxBytes: number): string {
  const indexPath = path.join(getHarnessDir(cwd), "memory", "MEMORY.md");
  if (!fs.existsSync(indexPath)) {
    return "(no .harness/memory/MEMORY.md yet)";
  }
  const raw = fs.readFileSync(indexPath, "utf8").replace(/\r\n/g, "\n");
  const pointerLines = raw
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0 && !l.startsWith("#") && !l.startsWith(">"));

  if (pointerLines.length === 0) {
    return "(MEMORY.md exists — 0 pointers yet)";
  }
  const joined = pointerLines.join("\n");
  if (utf8Bytes(joined) <= maxBytes) {
    return joined;
  }
  return `${truncateUtf8(joined, Math.max(120, maxBytes - 48))}\n... (truncated; run \`gwh memory list\`)`;
}

function listActiveWmNames(cwd: string): string[] {
  const wmDir = path.join(getHarnessDir(cwd), "working-memory");
  if (!fs.existsSync(wmDir)) return [];
  try {
    return fs
      .readdirSync(wmDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.isSymbolicLink())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

async function handleBoot(args: string[], ctx: CliContext): Promise<CommandResult> {
  const budgetArg = extractFlagValue(args, "--budget");
  const parsedBudget = budgetArg ? Number.parseInt(budgetArg, 10) : ctx.config.budgets.bootBytes;
  const budget = Number.isFinite(parsedBudget) && parsedBudget >= 512 ? parsedBudget : 8000;

  const cwdPosix = path.resolve(ctx.cwd).replace(/\\/g, "/");
  const globalHomePosix = path.resolve(ctx.globalHome).replace(/\\/g, "/");

  // Git branch & short status (detects unborn repos via --is-inside-work-tree + symbolic-ref)
  const insideWorkTree = runGitSafe(ctx.cwd, ["rev-parse", "--is-inside-work-tree"]) === "true";
  let branch: string | null = null;
  let unbornRepo = false;
  if (insideWorkTree) {
    const revBranch = runGitSafe(ctx.cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (revBranch) {
      branch = revBranch;
    } else {
      branch = runGitSafe(ctx.cwd, ["symbolic-ref", "--short", "HEAD"]) || "HEAD";
      unbornRepo = true;
    }
  }
  const rawStatus = insideWorkTree ? (runGitSafe(ctx.cwd, ["status", "--short"]) ?? "") : "";
  const statusLines = rawStatus
    .split("\n")
    .map((l) => l.trimEnd())
    .filter(Boolean);
  let gitSummary: string;
  if (!insideWorkTree) {
    gitSummary = "not a git repository";
  } else {
    const branchTag = `branch \`${branch}\`${unbornRepo ? " (unborn)" : ""}`;
    if (statusLines.length === 0) {
      gitSummary = `${branchTag} (clean)`;
    } else {
      const shown = statusLines.slice(0, 8).join("; ");
      const more = statusLines.length > 8 ? ` (+${statusLines.length - 8} more)` : "";
      gitSummary = `${branchTag}, ${statusLines.length} changed: ${shown}${more}`;
    }
  }

  // Todos, dirty files, working memory, background jobs, last verify
  const todos = loadTodos(ctx.cwd);
  const openTodos = todos.filter((t) => t.status !== "completed");
  const inProgress = todos.find((t) => t.status === "in_progress");
  const dirtyFiles = loadDirtyFiles(ctx.cwd);
  const wmTasks = listActiveWmNames(ctx.cwd);
  const jobsSummary = summarizeActiveAndUnreadJobs(ctx.cwd);
  const lastVerify = loadVerifyLast(ctx.cwd);

  const todoLines: string[] = [];
  if (openTodos.length === 0) {
    todoLines.push(`- Todos: 0 open (${todos.length} completed)`);
  } else {
    todoLines.push(
      `- Todos: ${openTodos.length} open (${inProgress ? `in_progress: "${inProgress.content}"` : "none in_progress"})`,
    );
    for (const item of openTodos.slice(0, 5)) {
      todoLines.push(`  - [${item.status === "in_progress" ? ">" : " "}] ${item.content}`);
    }
    if (openTodos.length > 5) {
      todoLines.push(`  - ... (+${openTodos.length - 5} more; run \`todo read\`)`);
    }
  }

  const memoryBlock = readCompactMemoryIndex(ctx.cwd, Math.min(700, Math.floor(budget * 0.12)));
  const hasLocalOverlayBin = fs.existsSync(path.join(getHarnessDir(ctx.cwd), "bin", "gwh.mjs"));
  const cliInvoke = hasLocalOverlayBin
    ? "node --no-warnings=ExperimentalWarning .\\.harness\\bin\\gwh.mjs"
    : "gwh";
  const modeDisplay = hasLocalOverlayBin
    ? "Mode: self-contained (.harness)"
    : `Global: \`${globalHomePosix}\``;
  const jobsLine =
    jobsSummary.running.length > 0 || jobsSummary.unreadCompleted.length > 0
      ? `- **Background Jobs**: ${jobsSummary.running.length} running, ${jobsSummary.unreadCompleted.length} unread completed (${[
          ...jobsSummary.running.map((j) => `${j.id}[${j.status}]`),
          ...jobsSummary.unreadCompleted.map((j) => `${j.id}[${j.status}:unread]`),
        ]
          .slice(0, 4)
          .join(", ")}) — inspect via \`job list|log\``
      : `- **Background Jobs**: 0 running, 0 unread`;

  const headerSections = [
    `# GWH Boot — Preflight OK`,
    `- **Env**: \`${cwdPosix}\` | ${os.platform()} ${os.arch()} | Node ${process.version} | ${modeDisplay}`,
    `- **PowerShell 5.1 Guard**: BANNED \`bash\`, \`find\`, \`convert\`, \`&&\`, \`||\`, \`<<'EOF'\`, \`rm -rf\`, \`grep\`, \`python3\`. USE \`;\` + \`$LASTEXITCODE\`, \`--args-file <path>\`, \`python\`.`,
    `- **Contract**: Keep local text/file/cmd ops on \`${cliInvoke}\` (tip: \`$g = ".\\.harness\\bin\\gwh.mjs"\`) — avoid mixing native file tools + \`run_command\` in one turn (triggers \`sybill\` Struct error; if hit, stop retrying & ask user to reply "继续"); **Cloud Sandbox BANNED**; Simplified Chinese; evidence-first (\`verify\`/\`evidence\`); verify assets via \`stat\`.`,
    "",
    `## CLI Quick Syntax`,
    `- Read/Intel: \`read <p>\` | \`grep <pat> [-U -o]\` | \`glob <pat>\` | \`outline <p> [--mode skeleton]\` | \`symbol <n> [--enclosing]\` | \`related <p>\` | \`slices\` | \`search\` | \`pack <p>\` | \`stat <p>\``,
    `- Edit/Patch: \`edit --args-file <f>\` | \`write <p> --args-file <f>\` | \`patch --args-file <f>\` | \`undo [--steps 1]\``,
    `- PTC/Exec/Jobs: \`ptc --args-file <f>\` (multi-step JS sandbox + \`tools.*\` + \`store/load\`) | \`run "<ps5>" [--bg|--soft-yield 60]\` | \`job list|status|log|stop\``,
    `- Verify/Media/State: \`verify [--assert <json>]\` | \`evidence\` | \`media info|check|sheet|thumb <dir>\` (view <=2 images/turn!) | \`todo\` | \`wm\` | \`memory\` | \`ctx\` | \`handoff\``,
    `- Skills/WF: \`skills search "<q>"\` -> \`skills inspect <name>\` -> \`skills read <name> <rel>\` | \`workflows render <name> --args "..."\``,
    "",
    `## Workspace State`,
    `- **Git**: ${gitSummary}`,
    ...todoLines,
    `- **Dirty Unverified Files**: ${dirtyFiles.length}${dirtyFiles.length > 0 ? ` (${dirtyFiles.slice(0, 5).join(", ")}${dirtyFiles.length > 5 ? " …" : ""})` : ""}`,
    jobsLine,
    ...(lastVerify ? [`- **Last Verify**: ${lastVerify.verdict} (tier=${lastVerify.reviewTier}, ${lastVerify.timestamp})`] : []),
    ...(wmTasks.length > 0 ? [`- **Working Memory**: ${wmTasks.join(", ")} (\`wm show\`)`] : []),
    `- **Memory (\`.harness/memory/MEMORY.md\`)**:`,
    memoryBlock,
    "",
    `## Harness Skills Catalog`,
  ].join("\n");

  const headerBytes = utf8Bytes(headerSections) + 2;
  const skills = discoverSkills(ctx.cwd, ctx.globalHome);
  const remainingForSkills = Math.max(256, budget - headerBytes);
  const catalog = formatBudgetedSkillCatalog(skills, remainingForSkills);

  let output = `${headerSections}\n${catalog.text}\n`;

  // Final hard budget guarantee
  if (utf8Bytes(output) > budget) {
    const suffix = "\n... (boot output trimmed to budget; use `gwh skills search <query>`)\n";
    output = `${truncateUtf8(output, Math.max(64, budget - utf8Bytes(suffix)))}${suffix}`;
  }

  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          preflight: "OK",
          cwd: cwdPosix,
          mode: hasLocalOverlayBin ? "self-contained" : "global",
          ...(hasLocalOverlayBin ? {} : { globalHome: globalHomePosix }),
          budgetBytes: budget,
          actualBytes: utf8Bytes(output),
          gitBranch: branch,
          dirtyFilesCount: dirtyFiles.length,
          openTodosCount: openTodos.length,
          runningJobsCount: jobsSummary.running.length,
          unreadJobsCount: jobsSummary.unreadCompleted.length,
          lastVerifyVerdict: lastVerify?.verdict ?? null,
          skillsCount: skills.length,
          catalogDegraded: catalog.degraded,
          markdown: output,
        },
        null,
        2,
      ),
      suppressReminders: true,
    };
  }

  return {
    exitCode: EXIT_CODES.OK,
    stdout: output,
    suppressReminders: true,
  };
}

export const lifecycleCommands: Record<string, CommandHandler> = {
  install: handleInstall,
  init: handleInit,
  boot: handleBoot,
};
