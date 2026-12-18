import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  EXIT_CODES,
  type CliContext,
  type CommandHandler,
  type CommandResult,
  type VerifyCommandOutcome,
  type VerifyDoneCheckOutcome,
  type VerifyLastRecord,
  type VerifyVerdict,
} from "../types.js";
import {
  deliverableReader,
  failedCheck,
  formatDefaultCriterionLabel,
  isDoneCheck,
  parseCriterion,
  runDoneChecks,
  runTypedDoneChecks,
  type DoneCheck,
  type DoneCheckResult,
} from "../utils/done-checks.js";
import { applyExecutionTextEnv, decodeExecutionOutputBuffer } from "../utils/encoding.js";
import {
  assembleHarnessEvidenceBrief,
  type HarnessPtcEvidence,
} from "../utils/evidence-brief.js";
import { summarizeActiveAndUnreadJobs } from "../utils/job-store.js";
import {
  extractAllFlagValues,
  extractFlagValue,
  formatErrorWithHeadTail,
  hasFlag,
  parseResilientJson,
} from "../utils/output.js";
import { getHarnessDir, getStateDir, resolveWorkspacePath } from "../utils/paths.js";
import { terminateProcessTree } from "../utils/process-tree.js";
import { reviewTier } from "../utils/review-tier.js";
import {
  clearDirtyFiles,
  loadDirtyFiles,
  loadRunHistory,
  loadTodos,
  loadVerifyLast,
  saveVerifyLast,
} from "../utils/state-store.js";

const DEFAULT_VERIFY_CMD_TIMEOUT_MS = 180_000;
const MERGE_CONFLICT_LINE_RE = /^(?:<{7}(?:\s|$)|={7}$|>{7}(?:\s|$))/m;
const BACKTICK_PATH_RE = /`([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\.[a-zA-Z0-9]{1,8})`/g;

// --- Command Execution Helper (Windows PS 5.1 UTF-8 + Process-Tree Cleanup) ---

function commandExistsOnPath(cmd: string): boolean {
  try {
    const checker = process.platform === "win32" ? "where.exe" : "which";
    const res = spawnSync(checker, [cmd], {
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

function buildPs5WrappedCommand(command: string): string {
  const prefix =
    "$OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
    "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); ";
  return `${prefix}${command}`;
}

async function runVerifyShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  abortSignal?: AbortSignal,
): Promise<VerifyCommandOutcome> {
  const start = Date.now();
  const env = applyExecutionTextEnv({ ...process.env });

  return await new Promise<VerifyCommandOutcome>((resolve) => {
    const isWin = process.platform === "win32";
    const child = isWin
      ? spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", buildPs5WrappedCommand(command)],
          { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
        )
      : spawn("/bin/sh", ["-c", command], {
          cwd,
          env,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });

    const chunks: Buffer[] = [];
    let timedOut = false;
    let settled = false;

    child.stdout?.on("data", (d: Buffer) => chunks.push(d));
    child.stderr?.on("data", (d: Buffer) => chunks.push(d));

    const finish = (exitCode: number, extraNote?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (abortSignal) abortSignal.removeEventListener("abort", onAbort);
      const raw = decodeExecutionOutputBuffer(Buffer.concat(chunks)).trim();
      const combined = extraNote ? (raw ? `${raw}\n${extraNote}` : extraNote) : raw;
      resolve({
        command,
        exitCode,
        passed: exitCode === 0 && !timedOut,
        durationMs: Date.now() - start,
        ...(combined ? { output: combined } : {}),
      });
    };

    const onAbort = () => {
      timedOut = true;
      void terminateProcessTree(child).finally(() => finish(124, "Verification command aborted."));
    };

    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
        return;
      }
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      void terminateProcessTree(child).finally(() =>
        finish(124, `Verification command timed out after ${Math.round(timeoutMs / 1000)}s.`),
      );
    }, timeoutMs);

    child.on("error", (err) => {
      finish(1, `Failed to spawn command: ${err.message}`);
    });

    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}

// --- Zero-Config Smart Stack Auto-Detection ---

interface AutoDetectedStack {
  stack: string;
  commands: string[];
}

function detectNodeVerifyCommands(cwd: string): AutoDetectedStack | null {
  const pkgPath = path.join(cwd, "package.json");
  if (!fs.existsSync(pkgPath)) return null;

  let pkg: { scripts?: Record<string, unknown> } = {};
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, unknown> };
  } catch {
    return null;
  }

  let pm = "npm";
  if (fs.existsSync(path.join(cwd, "pnpm-lock.yaml"))) pm = "pnpm";
  else if (fs.existsSync(path.join(cwd, "yarn.lock"))) pm = "yarn";
  else if (fs.existsSync(path.join(cwd, "bun.lock")) || fs.existsSync(path.join(cwd, "bun.lockb"))) {
    pm = "bun";
  }

  const runScript = (name: string): string => {
    if (pm === "npm") return name === "test" ? "npm test" : `npm run ${name}`;
    return `${pm} run ${name}`;
  };

  const scripts = pkg.scripts ?? {};
  const commands: string[] = [];

  if (typeof scripts.typecheck === "string" && scripts.typecheck.trim()) {
    commands.push(runScript("typecheck"));
  } else if (fs.existsSync(path.join(cwd, "tsconfig.json"))) {
    commands.push("npx tsc --noEmit");
  }

  if (typeof scripts.lint === "string" && scripts.lint.trim()) {
    commands.push(runScript("lint"));
  }

  if (
    typeof scripts.test === "string" &&
    scripts.test.trim() &&
    !/no test specified/i.test(scripts.test)
  ) {
    commands.push(runScript("test"));
  }

  if (typeof scripts.build === "string" && scripts.build.trim()) {
    commands.push(runScript("build"));
  }

  if (commands.length === 0) return null;
  return { stack: `node/${pm}`, commands };
}

function detectPythonVerifyCommands(cwd: string): AutoDetectedStack | null {
  const pyprojectPath = path.join(cwd, "pyproject.toml");
  const hasPyMarkers =
    fs.existsSync(pyprojectPath) ||
    fs.existsSync(path.join(cwd, "pytest.ini")) ||
    fs.existsSync(path.join(cwd, "requirements.txt")) ||
    fs.existsSync(path.join(cwd, "setup.py"));
  if (!hasPyMarkers) return null;

  const commands: string[] = [];
  const hasTestsDir = fs.existsSync(path.join(cwd, "tests"));
  const pyprojectText = fs.existsSync(pyprojectPath) ? fs.readFileSync(pyprojectPath, "utf8") : "";
  const hasPytestHint =
    hasTestsDir ||
    fs.existsSync(path.join(cwd, "pytest.ini")) ||
    /\[tool\.pytest/i.test(pyprojectText);

  if (hasPytestHint) {
    if (commandExistsOnPath("pytest")) {
      commands.push("pytest");
    } else if (commandExistsOnPath("python")) {
      commands.push("python -m pytest");
    }
  }
  if (commandExistsOnPath("ruff")) {
    commands.push("ruff check .");
  }

  if (commands.length === 0) return null;
  return { stack: "python", commands };
}

function detectGoVerifyCommands(cwd: string): AutoDetectedStack | null {
  if (!fs.existsSync(path.join(cwd, "go.mod"))) return null;
  return { stack: "go", commands: ["go vet ./...", "go test ./..."] };
}

function detectRustVerifyCommands(cwd: string): AutoDetectedStack | null {
  if (!fs.existsSync(path.join(cwd, "Cargo.toml"))) return null;
  return { stack: "rust", commands: ["cargo check --all-targets", "cargo test"] };
}

function autoDetectVerifyStack(cwd: string): AutoDetectedStack | null {
  return (
    detectNodeVerifyCommands(cwd) ??
    detectPythonVerifyCommands(cwd) ??
    detectGoVerifyCommands(cwd) ??
    detectRustVerifyCommands(cwd)
  );
}

// --- Working-Memory Spec Criteria Extraction ---

interface ExtractedWmCriteria {
  rawCheckCriteria: string[];
  deliverableFileChecks: DoneCheck[];
  plainJudgmentCount: number;
}

function extractWorkingMemoryCriteria(cwd: string): ExtractedWmCriteria {
  const wmRoot = path.join(getHarnessDir(cwd), "working-memory");
  if (!fs.existsSync(wmRoot)) {
    return { rawCheckCriteria: [], deliverableFileChecks: [], plainJudgmentCount: 0 };
  }

  const rawCheckCriteria: string[] = [];
  const deliverablePaths = new Set<string>();
  let plainJudgmentCount = 0;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(wmRoot, { withFileTypes: true });
  } catch {
    return { rawCheckCriteria: [], deliverableFileChecks: [], plainJudgmentCount: 0 };
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const specPath = path.join(wmRoot, entry.name, "spec.md");
    if (!fs.existsSync(specPath)) continue;

    let text: string;
    try {
      text = fs.readFileSync(specPath, "utf8").replace(/\r\n/g, "\n");
    } catch {
      continue;
    }

    let inVerificationSection = false;
    for (const line of text.split("\n")) {
      const headingMatch = /^#{1,6}\s+(.+)$/.exec(line.trim());
      if (headingMatch) {
        inVerificationSection = /verification\s+criteria|acceptance\s+criteria|验收标准/i.test(
          headingMatch[1],
        );
        continue;
      }

      if (line.includes("⟦check:")) {
        const cleaned = line.replace(/^\s*[-*]\s*(?:\[[ xX]\]\s*)?/, "").trim();
        if (parseCriterion(cleaned).check) {
          rawCheckCriteria.push(cleaned);
          continue;
        }
      }

      if (inVerificationSection) {
        const bullet = /^\s*[-*]\s*(?:\[[ xX]\]\s*)?(.+)$/.exec(line);
        if (!bullet) continue;
        const body = bullet[1].trim();
        if (!body || body === "-" || /^\(.*\)$/.test(body)) continue;

        let foundPath = false;
        let m: RegExpExecArray | null;
        BACKTICK_PATH_RE.lastIndex = 0;
        while ((m = BACKTICK_PATH_RE.exec(body)) !== null) {
          const candidate = m[1];
          if (!candidate.includes("..")) {
            deliverablePaths.add(candidate);
            foundPath = true;
          }
        }
        if (!foundPath) {
          plainJudgmentCount += 1;
        }
      }
    }
  }

  const deliverableFileChecks: DoneCheck[] = [...deliverablePaths].map((file) => ({
    kind: "file_exists",
    file,
    label: `spec deliverable exists: ${file}`,
  }));

  return { rawCheckCriteria, deliverableFileChecks, plainJudgmentCount };
}

// --- Conflict Marker Hygiene Gate on Dirty Files ---

function scanDirtyFilesForConflicts(cwd: string, dirtyFiles: readonly string[]): string[] {
  const conflicts: string[] = [];
  for (const rel of dirtyFiles) {
    try {
      const { absPath } = resolveWorkspacePath(cwd, rel);
      if (!fs.existsSync(absPath)) continue;
      const st = fs.statSync(absPath);
      if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
      const content = fs.readFileSync(absPath, "utf8");
      if (MERGE_CONFLICT_LINE_RE.test(content)) {
        conflicts.push(rel);
      }
    } catch {
      // skip unreadable/non-workspace paths
    }
  }
  return conflicts;
}

function sumDirtyFileBytes(cwd: string, dirtyFiles: readonly string[]): number {
  let total = 0;
  for (const rel of dirtyFiles) {
    try {
      const { absPath } = resolveWorkspacePath(cwd, rel);
      const st = fs.statSync(absPath);
      if (st.isFile()) total += st.size;
    } catch {
      // ignore missing
    }
  }
  return total;
}

function toVerifyDoneCheckOutcome(r: DoneCheckResult): VerifyDoneCheckOutcome {
  return {
    kind: r.check.kind,
    file: r.check.file,
    label: r.check.label ?? r.criterion,
    status: r.passed ? "passed" : r.unchecked ? "unchecked" : "failed",
    ...(r.detail ? { detail: r.detail } : {}),
  };
}

// ============================================================
// 1. `gwh verify` — Smart Auto-Detect + Done-Checks + Gates + Review-Tier
// ============================================================

async function handleVerify(args: string[], ctx: CliContext): Promise<CommandResult> {
  const allowEmpty = hasFlag(args, "--allow-empty");
  const allowOpenTodos = hasFlag(args, "--allow-open-todos");
  const noAuto = hasFlag(args, "--no-auto");
  const timeoutSecRaw = extractFlagValue(args, "--timeout");
  const timeoutMs = timeoutSecRaw
    ? Math.max(1000, (Number.parseFloat(timeoutSecRaw) || 180) * 1000)
    : DEFAULT_VERIFY_CMD_TIMEOUT_MS;

  // 1. Gather explicit DoneChecks from --assert, --assert-file, --expect, and config.verify.doneChecks
  const typedChecks: DoneCheck[] = [...ctx.config.verify.doneChecks];

  for (const rawAssert of extractAllFlagValues(args, "--assert")) {
    let parsed: unknown;
    try {
      parsed = parseResilientJson(rawAssert);
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid --assert JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!isDoneCheck(item)) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Malformed --assert DoneCheck: ${JSON.stringify(item)}. Required: { kind: "file_exists"|"contains"|"not_contains"|"heading"|"regex"|"json_valid", file: "..." }`,
        };
      }
      typedChecks.push(item);
    }
  }

  const assertFileArg = extractFlagValue(args, "--assert-file");
  if (assertFileArg) {
    const { absPath } = resolveWorkspacePath(ctx.cwd, assertFileArg);
    if (!fs.existsSync(absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `--assert-file not found: ${assertFileArg}`,
      };
    }
    let parsed: unknown;
    try {
      parsed = parseResilientJson(fs.readFileSync(absPath, "utf8").replace(/^\uFEFF/, ""));
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid JSON in --assert-file ${assertFileArg}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!isDoneCheck(item)) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Malformed DoneCheck in ${assertFileArg}: ${JSON.stringify(item)}`,
        };
      }
      typedChecks.push(item);
    }
  }

  for (const expectPath of extractAllFlagValues(args, "--expect")) {
    if (expectPath.trim()) {
      typedChecks.push({ kind: "file_exists", file: expectPath.trim() });
    }
  }

  // 2. Extract ⟦check:{...}⟧ and deliverable paths from .harness/working-memory/*/spec.md
  const wmExtracted = extractWorkingMemoryCriteria(ctx.cwd);
  const seenFileExists = new Set(
    typedChecks.filter((c) => c.kind === "file_exists").map((c) => c.file.replace(/\\/g, "/")),
  );
  for (const wmFileCheck of wmExtracted.deliverableFileChecks) {
    const key = wmFileCheck.file.replace(/\\/g, "/");
    if (!seenFileExists.has(key)) {
      seenFileExists.add(key);
      typedChecks.push(wmFileCheck);
    }
  }

  // 3. Resolve verify commands (configured OR smart stack auto-detection)
  let commands = [...ctx.config.verify.commands];
  let autoDetectedStack: string | undefined;
  if (commands.length === 0 && !noAuto && ctx.config.verify.autoDetect) {
    const detected = autoDetectVerifyStack(ctx.cwd);
    if (detected) {
      commands = detected.commands;
      autoDetectedStack = detected.stack;
    }
  }

  // 4. Execute verify commands
  const commandOutcomes: VerifyCommandOutcome[] = [];
  for (const cmd of commands) {
    const outcome = await runVerifyShellCommand(cmd, ctx.cwd, timeoutMs, ctx.abortSignal);
    commandOutcomes.push(outcome);
  }

  // 5. Run machine DoneChecks
  const dirtyFiles = loadDirtyFiles(ctx.cwd);
  const reader = deliverableReader(ctx.cwd);
  const typedResults = await runTypedDoneChecks(typedChecks, dirtyFiles, reader, {
    allowDirectWorkspacePath: true,
    missingFileIsFailure: false,
  });
  const wmCheckResults = await runDoneChecks(wmExtracted.rawCheckCriteria, dirtyFiles, reader, {
    allowDirectWorkspacePath: true,
    missingFileIsFailure: false,
  });
  const allDoneCheckResults: DoneCheckResult[] = [...typedResults, ...wmCheckResults];
  const doneCheckOutcomes: VerifyDoneCheckOutcome[] = allDoneCheckResults.map(toVerifyDoneCheckOutcome);

  // 6. ZCode open-todo gate & merge-conflict marker hygiene gate
  const todos = loadTodos(ctx.cwd);
  const openTodos = todos.filter((t) => t.status !== "completed");
  const conflictFiles = scanDirtyFilesForConflicts(ctx.cwd, dirtyFiles);

  // 7. Compute runtime-counted ReviewTier
  const uncheckedCount = allDoneCheckResults.filter((r) => r.unchecked).length;
  const totalDirtyBytes = sumDirtyFileBytes(ctx.cwd, dirtyFiles);
  const computedReviewTier = reviewTier({
    fileCount: dirtyFiles.length,
    totalBytes: totalDirtyBytes,
    judgmentCriteria: uncheckedCount + wmExtracted.plainJudgmentCount,
  });

  // 8. Compute Verdict & single smallest nextAction
  const failedCmds = commandOutcomes.filter((c) => !c.passed);
  const failedDoneChecks = allDoneCheckResults.filter(failedCheck);
  const totalChecksExecuted = commandOutcomes.length + allDoneCheckResults.length;

  let verdict: VerifyVerdict;
  let nextAction: string | undefined;

  if (failedCmds.length > 0) {
    verdict = "FAIL";
    nextAction = `Fix failing verify command: \`${failedCmds[0].command}\` (exit ${failedCmds[0].exitCode})`;
  } else if (failedDoneChecks.length > 0) {
    verdict = "FAIL";
    nextAction = `Satisfy failed assertion on \`${failedDoneChecks[0].check.file}\`: ${failedDoneChecks[0].detail}`;
  } else if (conflictFiles.length > 0) {
    verdict = "FAIL";
    nextAction = `Resolve merge conflict markers in: ${conflictFiles.join(", ")}`;
  } else if (totalChecksExecuted === 0) {
    verdict = "PARTIAL";
    nextAction =
      "Configure `verify.commands` in `.harness/config.json` or pass `--assert` / `--expect` checks.";
  } else if (uncheckedCount > 0) {
    verdict = "PARTIAL";
    const firstUnchecked = allDoneCheckResults.find((r) => r.unchecked)!;
    nextAction = `Inspect unchecked assertion on \`${firstUnchecked.check.file}\`: ${firstUnchecked.detail}`;
  } else if (openTodos.length > 0 && !allowOpenTodos) {
    verdict = "PARTIAL";
    const active = openTodos.find((t) => t.status === "in_progress") ?? openTodos[0];
    nextAction = `Complete or update open todo: "${active.content}" (or pass --allow-open-todos)`;
  } else {
    verdict = "PASS";
  }

  const passed = verdict === "PASS";
  const record: VerifyLastRecord = {
    timestamp: new Date().toISOString(),
    passed,
    verdict,
    reviewTier: computedReviewTier,
    ...(autoDetectedStack ? { autoDetectedStack } : {}),
    checks: commandOutcomes,
    doneChecks: doneCheckOutcomes,
    openTodos,
    conflictFiles,
    dirtyFilesCount: dirtyFiles.length,
    ...(nextAction ? { nextAction } : {}),
  };

  saveVerifyLast(ctx.cwd, record);
  if (passed) {
    clearDirtyFiles(ctx.cwd);
  }

  const exitCode =
    passed || (verdict === "PARTIAL" && totalChecksExecuted === 0 && allowEmpty)
      ? EXIT_CODES.OK
      : EXIT_CODES.ERROR;

  if (ctx.json) {
    return {
      exitCode,
      stdout: JSON.stringify(record, null, 2),
      data: record,
      reminderEvent: { command: "verify", verified: passed },
    };
  }

  const lines: string[] = [];
  if (autoDetectedStack) {
    lines.push(`[auto-detected: ${autoDetectedStack}]`);
  }
  lines.push(
    `[review-tier: ${computedReviewTier}] (dirty files: ${dirtyFiles.length}, ${totalDirtyBytes} bytes)`,
  );

  for (let i = 0; i < commandOutcomes.length; i += 1) {
    const c = commandOutcomes[i];
    const tag = c.passed ? "[PASS]" : "[FAIL]";
    lines.push(`${tag} (${i + 1}/${commandOutcomes.length}) ${c.command} (${c.durationMs}ms, exit ${c.exitCode})`);
    if (!c.passed && c.output) {
      const formatted = formatErrorWithHeadTail(
        c.output,
        ctx.config.budgets.runErrorHeadBytes,
        ctx.config.budgets.runErrorTailBytes,
      );
      lines.push(formatted);
    }
  }

  for (const dc of allDoneCheckResults) {
    const tag = dc.passed ? "[CHECK PASS]" : dc.unchecked ? "[CHECK UNCHECKED]" : "[CHECK FAIL]";
    const label = dc.check.label ?? formatDefaultCriterionLabel(dc.check);
    lines.push(`${tag} ${label}${dc.detail ? ` — ${dc.detail}` : ""}`);
  }

  if (conflictFiles.length > 0) {
    lines.push(`[CONFLICT] Unresolved merge conflict markers in: ${conflictFiles.join(", ")}`);
  }

  if (openTodos.length > 0) {
    const statusLabel = allowOpenTodos ? "[INFO]" : "[GATE]";
    lines.push(
      `${statusLabel} ${openTodos.length} open todo(s): ${openTodos
        .slice(0, 3)
        .map((t) => `[${t.status === "in_progress" ? ">" : " "}] ${t.content}`)
        .join("; ")}${openTodos.length > 3 ? " …" : ""}`,
    );
  }

  if (totalChecksExecuted === 0) {
    lines.push(
      "[INFO] No verify.commands configured and no project stack auto-detected (use --assert or configure .harness/config.json).",
    );
  }

  lines.push(`VERDICT: ${verdict}`);
  if (nextAction) {
    lines.push(`Next action: ${nextAction}`);
  }

  return {
    exitCode,
    stdout: lines.join("\n"),
    data: record,
    reminderEvent: { command: "verify", verified: passed },
  };
}

// ============================================================
// 2. `gwh evidence [--claim "..."] [--base <ref>]`
// ============================================================

function runGitSafe(cwd: string, gitArgs: string[]): string | null {
  try {
    const res = spawnSync("git", gitArgs, {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    if (res.status !== 0) return null;
    return (res.stdout ?? "").trim();
  } catch {
    return null;
  }
}

function loadPtcHistory(cwd: string): Array<Omit<HarnessPtcEvidence, "provenance">> {
  const filePath = path.join(getStateDir(cwd), "ptc_history.json");
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .slice(-20)
      .map((item) => ({
        timestamp: typeof item.timestamp === "string" ? item.timestamp : new Date().toISOString(),
        ...(typeof item.description === "string" ? { description: item.description } : {}),
        status: typeof item.status === "string" ? item.status : "unknown",
        toolCalls: typeof item.toolCalls === "number" ? item.toolCalls : 0,
        ...(Array.isArray(item.mutatedFiles)
          ? { mutatedFiles: item.mutatedFiles.filter((f): f is string => typeof f === "string") }
          : {}),
      }));
  } catch {
    return [];
  }
}

async function handleEvidence(args: string[], ctx: CliContext): Promise<CommandResult> {
  const claim = extractFlagValue(args, "--claim");
  const baseRef = extractFlagValue(args, "--base");

  const dirtyFiles = loadDirtyFiles(ctx.cwd);
  const runHistory = loadRunHistory(ctx.cwd);
  const lastVerify = loadVerifyLast(ctx.cwd);
  const todos = loadTodos(ctx.cwd);
  const openTodos = todos.filter((t) => t.status !== "completed");
  const ptcRuns = loadPtcHistory(ctx.cwd);
  const jobsSummary = summarizeActiveAndUnreadJobs(ctx.cwd);

  const insideGit = runGitSafe(ctx.cwd, ["rev-parse", "--is-inside-work-tree"]) === "true";
  let gitBranch: string | null = null;
  let gitDiffStat: string | null = null;
  if (insideGit) {
    const rev = runGitSafe(ctx.cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (rev) {
      gitBranch = rev;
    } else {
      const sym = runGitSafe(ctx.cwd, ["symbolic-ref", "--short", "HEAD"]);
      gitBranch = sym ? `${sym} (unborn)` : "HEAD (unborn)";
    }
    const diffArgs = baseRef ? ["diff", "--stat", baseRef] : ["diff", "--stat"];
    gitDiffStat = runGitSafe(ctx.cwd, diffArgs);
  }

  const totalDirtyBytes = sumDirtyFileBytes(ctx.cwd, dirtyFiles);
  const lastUnchecked =
    lastVerify?.doneChecks.filter((d) => d.status === "unchecked").length ?? 0;
  const tier =
    lastVerify?.reviewTier ??
    reviewTier({
      fileCount: dirtyFiles.length,
      totalBytes: totalDirtyBytes,
      judgmentCriteria: lastUnchecked,
    });

  const assembled = assembleHarnessEvidenceBrief({
    workspace: path.resolve(ctx.cwd).replace(/\\/g, "/"),
    claim,
    baseRef,
    gitBranch,
    gitDiffStat,
    dirtyFiles,
    commands: runHistory.map((r) => ({
      timestamp: r.timestamp,
      command: r.command,
      exitCode: r.exitCode,
      isError: r.isError,
    })),
    ptcRuns,
    lastVerify: lastVerify
      ? {
          timestamp: lastVerify.timestamp,
          verdict: lastVerify.verdict,
          reviewTier: lastVerify.reviewTier,
          commandsPassed: lastVerify.checks.filter((c) => c.passed).length,
          commandsTotal: lastVerify.checks.length,
          doneChecksPassed: lastVerify.doneChecks.filter((d) => d.status === "passed").length,
          doneChecksFailed: lastVerify.doneChecks.filter((d) => d.status === "failed").length,
          doneChecksUnchecked: lastVerify.doneChecks.filter((d) => d.status === "unchecked").length,
          openTodos: lastVerify.openTodos.length,
          conflictFiles: lastVerify.conflictFiles.length,
          ...(lastVerify.nextAction ? { nextAction: lastVerify.nextAction } : {}),
        }
      : null,
    reviewTier: tier,
    activeJobs: [...jobsSummary.running, ...jobsSummary.unreadCompleted].map((j) => ({
      id: j.id,
      status: j.status,
      command: j.command,
    })),
    openTodos: openTodos.map((t) => ({ content: t.content, status: t.status })),
  });

  // Emit exact bounded serializedBrief (<= 14_000 chars, '<' and '>' escaped) with no re-expansion
  return {
    exitCode: EXIT_CODES.OK,
    stdout: assembled.serializedBrief,
    data: JSON.parse(assembled.serializedBrief),
    suppressReminders: true,
  };
}

export const verifyCommands: Record<string, CommandHandler> = {
  verify: handleVerify,
  evidence: handleEvidence,
};
