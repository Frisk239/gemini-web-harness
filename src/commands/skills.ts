import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXIT_CODES, type CliContext, type CommandHandler, type CommandResult } from "../types.js";
import { atomicWriteTextSync, readDecodedTextFile } from "../utils/encoding.js";
import {
  extractFlagValue,
  getPositionalArgs,
  hasFlag,
  suggestClosestNames,
  truncateUtf8,
  utf8Bytes,
} from "../utils/output.js";
import { isPathInside, resolveWorkspacePath, toDisplayPath } from "../utils/paths.js";
import { writeZipFile, type ZipEntryInput } from "../utils/zip.js";

const MAX_INSPECT_BYTES = 100 * 1024;
const MAX_ZIP_FILES = 100;
const MAX_CATALOG_DESC_CHARS = 180;
const DEFAULT_SEARCH_LIMIT = 8;

const SKIP_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  ".pytest_cache",
  ".mypy_cache",
]);

const FORBIDDEN_ZIP_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".php",
  ".py",
  ".pyc",
  ".pyo",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".psm1",
  ".bat",
  ".cmd",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".cs",
  ".csproj",
  ".java",
  ".class",
  ".jar",
  ".go",
  ".rs",
  ".rb",
  ".pl",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
]);

const FORBIDDEN_ZIP_DIRS = new Set([
  "__pycache__",
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "dist",
  "build",
  "dotnet",
]);

export const LOCAL_OFFICE_SKILLS = ["docx", "xlsx", "pdf", "ppt-master"] as const;

export interface ParsedFrontmatter {
  name?: string;
  description?: string;
  descriptionsZhHans?: string;
  descriptionsEn?: string;
  argumentHint?: string;
  whenToUse?: string;
  skills?: string[];
  raw: Record<string, string>;
  hasFrontmatter: boolean;
}

export interface DiscoveredSkill {
  name: string;
  dirName: string;
  description: string;
  descriptionZhHans?: string;
  whenToUse?: string;
  skillFilePath: string;
  skillDir: string;
  displayPath: string;
  source: "workspace-harness" | "workspace" | "global" | "custom";
  hasFrontmatter: boolean;
}

export interface DiscoveredWorkflow {
  name: string;
  description: string;
  argumentHint?: string;
  skills: string[];
  filePath: string;
  displayPath: string;
  source: "workspace" | "global";
}

export interface ValidationIssue {
  severity: "error" | "warning";
  skill: string;
  path: string;
  message: string;
}

export interface OfficeSyncResult {
  synced: string[];
  missing: string[];
  targetRoot: string;
  sourceRoot: string;
}

// --- Zero-Dep Flat YAML + Block Scalar Frontmatter Parser ---

function extractFrontmatterBlock(content: string): { frontmatter: string | null; body: string } {
  const normalized = content.replace(/^\uFEFF/, "");
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { frontmatter: null, body: normalized };
  }
  const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (endIndex <= 0) {
    return { frontmatter: null, body: normalized };
  }
  return {
    frontmatter: lines.slice(1, endIndex).join("\n"),
    body: lines.slice(endIndex + 1).join("\n"),
  };
}

function parseBlockScalarStyle(value: string): "folded" | "literal" | null {
  if (/^>[+-]?$/.test(value)) return "folded";
  if (/^\|[+-]?$/.test(value)) return "literal";
  return null;
}

function leadingWhitespaceLength(value: string): number {
  const match = /^(\s*)/.exec(value);
  return match?.[1]?.length ?? 0;
}

function foldBlockScalarLines(lines: string[]): string {
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (current.length > 0) {
        paragraphs.push(current.join(" "));
        current = [];
      }
      continue;
    }
    current.push(trimmed);
  }
  if (current.length > 0) paragraphs.push(current.join(" "));
  return paragraphs.join("\n").trim();
}

function readBlockScalar(
  lines: string[],
  startIndex: number,
  style: "folded" | "literal",
  minIndent = 1,
): { value: string; nextIndex: number } {
  const rawLines: string[] = [];
  let index = startIndex;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim().length > 0 && leadingWhitespaceLength(line) < minIndent) {
      break;
    }
    rawLines.push(line);
    index += 1;
  }
  const indent = rawLines.reduce<number | null>((current, line) => {
    if (line.trim().length === 0) return current;
    const lineIndent = leadingWhitespaceLength(line);
    return current === null ? lineIndent : Math.min(current, lineIndent);
  }, null);
  const contentLines = rawLines.map((line) =>
    line.trim().length === 0 ? "" : line.slice(indent ?? 0),
  );
  return {
    value: style === "folded" ? foldBlockScalarLines(contentLines) : contentLines.join("\n").trim(),
    nextIndex: index,
  };
}

function unquoteScalar(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\n/g, "\n")
      .trim();
  }
  return trimmed;
}

function parseYamlStringList(rawValue: string, lines: string[], startIndex: number): {
  items: string[];
  nextIndex: number;
} {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return { items: [], nextIndex: startIndex };
    const items = inner
      .split(",")
      .map((s) => unquoteScalar(s) ?? "")
      .filter(Boolean);
    return { items, nextIndex: startIndex };
  }
  if (trimmed.length > 0) {
    const items = trimmed
      .split(",")
      .map((s) => unquoteScalar(s) ?? "")
      .filter(Boolean);
    return { items, nextIndex: startIndex };
  }
  const items: string[] = [];
  let idx = startIndex;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    if (line.trim().length === 0) {
      idx += 1;
      continue;
    }
    if (!/^\s+-\s+/.test(line)) break;
    const val = unquoteScalar(line.replace(/^\s+-\s+/, ""));
    if (val) items.push(val);
    idx += 1;
  }
  return { items, nextIndex: idx };
}

export function stripMarkdownFrontmatter(content: string): string {
  return extractFrontmatterBlock(content).body;
}

export function parseSkillFrontmatter(content: string): ParsedFrontmatter {
  const { frontmatter } = extractFrontmatterBlock(content);
  if (frontmatter === null) {
    return { raw: {}, hasFrontmatter: false };
  }

  const raw: Record<string, string> = {};
  const lines = frontmatter.split(/\r?\n/);
  let descriptionsZhHans: string | undefined;
  let descriptionsEn: string | undefined;
  let skillsList: string[] | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0 || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) continue;

    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    const rest = line.slice(sep + 1).trim();

    if (key === "descriptions" && rest.length === 0) {
      // Parse nested bilingual map (e.g., zh-Hans, en)
      let subIdx = index + 1;
      while (subIdx < lines.length) {
        const subLine = lines[subIdx] ?? "";
        if (subLine.trim().length === 0 || subLine.trim().startsWith("#")) {
          subIdx += 1;
          continue;
        }
        const subIndent = leadingWhitespaceLength(subLine);
        if (subIndent === 0) break;
        const subSep = subLine.indexOf(":");
        if (subSep > 0) {
          const subKey = subLine.slice(0, subSep).trim();
          const subValRaw = subLine.slice(subSep + 1).trim();
          const style = parseBlockScalarStyle(subValRaw);
          let subVal: string | undefined;
          if (style) {
            const block = readBlockScalar(lines, subIdx + 1, style, subIndent + 1);
            subVal = block.value;
            subIdx = block.nextIndex - 1;
          } else {
            subVal = unquoteScalar(subValRaw);
          }
          if (subVal) {
            raw[`descriptions.${subKey}`] = subVal;
            if (subKey === "zh-Hans" || subKey === "zh-CN" || subKey === "zh") {
              descriptionsZhHans = subVal;
            } else if (subKey === "en" || subKey === "en-US") {
              descriptionsEn = subVal;
            }
          }
        }
        subIdx += 1;
      }
      index = subIdx - 1;
      continue;
    }

    if (key === "skills") {
      const parsed = parseYamlStringList(rest, lines, index + 1);
      skillsList = parsed.items;
      raw[key] = parsed.items.join(", ");
      index = parsed.nextIndex - 1;
      continue;
    }

    if (key in raw) continue;
    const blockStyle = parseBlockScalarStyle(rest);
    if (blockStyle) {
      const block = readBlockScalar(lines, index + 1, blockStyle, 1);
      raw[key] = block.value;
      index = block.nextIndex - 1;
    } else {
      raw[key] = rest;
    }
  }

  return {
    name: unquoteScalar(raw.name),
    description: unquoteScalar(raw.description),
    descriptionsZhHans: descriptionsZhHans ?? unquoteScalar(raw["descriptions.zh-Hans"]),
    descriptionsEn: descriptionsEn ?? unquoteScalar(raw["descriptions.en"]),
    argumentHint: unquoteScalar(raw["argument-hint"] ?? raw.argumentHint),
    whenToUse: unquoteScalar(raw["when-to-use"] ?? raw.whenToUse),
    skills: skillsList,
    raw,
    hasFrontmatter: true,
  };
}

// --- Safe Skill Root Scanner (stopAtSkill, followSymbolicLinks: false, per-entry isolation) ---

function formatDisplayLocation(cwd: string, globalHome: string, absPath: string): string {
  const absCwd = path.resolve(cwd);
  const absGlobal = path.resolve(globalHome);
  if (isPathInside(absCwd, absPath)) {
    return toDisplayPath(absCwd, absPath);
  }
  if (isPathInside(absGlobal, absPath)) {
    const rel = path.relative(absGlobal, absPath).replace(/\\/g, "/");
    return `~/.gwh/${rel}`;
  }
  return absPath.replace(/\\/g, "/");
}

function scanSkillRoot(
  rootDir: string,
  source: DiscoveredSkill["source"],
  cwd: string,
  globalHome: string,
): { skills: DiscoveredSkill[]; errors: string[] } {
  const skills: DiscoveredSkill[] = [];
  const errors: string[] = [];

  if (!fs.existsSync(rootDir)) {
    return { skills, errors };
  }

  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(rootDir);
  } catch (err) {
    errors.push(`Cannot stat skill root ${rootDir}: ${err instanceof Error ? err.message : String(err)}`);
    return { skills, errors };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return { skills, errors };
  }

  const absRoot = path.resolve(rootDir);

  function walk(dir: string, depth: number): void {
    if (depth > 6) return;
    if (!isPathInside(absRoot, dir)) return;

    // stopAtSkill: if this directory contains SKILL.md, register it and do not descend further
    const skillMdPath = path.join(dir, "SKILL.md");
    let hasSkillFile = false;
    try {
      const lst = fs.lstatSync(skillMdPath);
      if (!lst.isSymbolicLink() && lst.isFile()) {
        hasSkillFile = true;
      }
    } catch {
      // no SKILL.md here
    }

    if (hasSkillFile) {
      try {
        const content = fs.readFileSync(skillMdPath, "utf8");
        const fm = parseSkillFrontmatter(content);
        const dirName = path.basename(dir);
        const name = fm.name || dirName;
        const description = fm.description || fm.descriptionsZhHans || "";
        skills.push({
          name,
          dirName,
          description,
          descriptionZhHans: fm.descriptionsZhHans,
          whenToUse: fm.whenToUse,
          skillFilePath: skillMdPath,
          skillDir: dir,
          displayPath: formatDisplayLocation(cwd, globalHome, skillMdPath),
          source,
          hasFrontmatter: fm.hasFrontmatter,
        });
      } catch (err) {
        errors.push(`Failed reading ${skillMdPath}: ${err instanceof Error ? err.message : String(err)}`);
      }
      return; // stopAtSkill enforced
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      errors.push(`Failed listing ${dir}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (SKIP_SCAN_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue; // followSymbolicLinks: false
      if (!entry.isDirectory()) continue;

      const childPath = path.join(dir, entry.name);
      try {
        const childStat = fs.lstatSync(childPath);
        if (childStat.isSymbolicLink() || !childStat.isDirectory()) continue;
      } catch {
        continue;
      }
      walk(childPath, depth + 1);
    }
  }

  walk(absRoot, 0);
  return { skills, errors };
}

export function discoverSkills(cwd: string, globalHome: string): DiscoveredSkill[] {
  const roots: Array<{ dir: string; source: DiscoveredSkill["source"] }> = [
    { dir: path.join(path.resolve(cwd), ".harness", "skills"), source: "workspace-harness" },
    { dir: path.join(path.resolve(cwd), "skills"), source: "workspace" },
    { dir: path.join(path.resolve(globalHome), "skills"), source: "global" },
  ];

  const seen = new Set<string>();
  const merged: DiscoveredSkill[] = [];

  for (const root of roots) {
    const { skills } = scanSkillRoot(root.dir, root.source, cwd, globalHome);
    for (const skill of skills) {
      const key = skill.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(skill);
    }
  }

  merged.sort((a, b) => a.name.localeCompare(b.name));
  return merged;
}

function truncateToMaxUtf8Bytes(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  if (maxBytes <= 4) return truncateUtf8(text, maxBytes);
  return `${truncateUtf8(text, maxBytes - 3).trimEnd()}…`;
}

function buildCompactHook(skill: DiscoveredSkill, maxBytes: number): string {
  const raw = (skill.description || skill.descriptionZhHans || "(no description)")
    .replace(/\s+/g, " ")
    .trim();
  // Trim repetitive lead-in only when shortening is needed so trigger keywords stay prominent
  const condensed =
    utf8Bytes(raw) > maxBytes
      ? raw.replace(/^Use when (?:the user (?:asks to |wants to )?)?/i, "").trim() || raw
      : raw;
  return truncateToMaxUtf8Bytes(condensed, maxBytes);
}

export function formatBudgetedSkillCatalog(
  skills: readonly DiscoveredSkill[],
  budgetBytes: number,
  options?: { verbose?: boolean; heading?: string },
): {
  text: string;
  degraded: boolean;
  truncated: boolean;
  tier: "full" | "compact-hooks" | "names-only" | "truncated";
} {
  if (skills.length === 0) {
    return {
      text: "(no skills discovered — run `gwh install` or add skills under `skills/`)",
      degraded: false,
      truncated: false,
      tier: "full",
    };
  }

  const heading =
    options?.heading ??
    `Available Harness Skills (${skills.length}, inspect on demand via \`gwh skills inspect <name>\`):`;

  // Tier 1: Full format with description + path
  const fullLines = skills.map((s) => {
    const descBase = s.description || s.descriptionZhHans || "(no description)";
    const compactDesc = descBase.replace(/\s+/g, " ").trim();
    const desc =
      !options?.verbose && compactDesc.length > MAX_CATALOG_DESC_CHARS
        ? `${compactDesc.slice(0, MAX_CATALOG_DESC_CHARS - 1)}…`
        : compactDesc;
    return `- ${s.name}: ${desc} (${s.displayPath})`;
  });

  const fullText = [heading, ...fullLines].join("\n");
  if (options?.verbose || utf8Bytes(fullText) <= budgetBytes) {
    return { text: fullText, degraded: false, truncated: false, tier: "full" };
  }

  // Tier 2 (intermediate): drop redundant (path) suffix and keep concise trigger hooks so all skills stay triggerable
  const hookHeading = `Available Harness Skills (${skills.length}, load with \`gwh skills inspect <name>\` or \`gwh skills search <q>\`):`;
  for (const maxHookBytes of [120, 96, 80, 64, 48]) {
    const hookLines = skills.map((s) => `- ${s.name}: ${buildCompactHook(s, maxHookBytes)}`);
    const hookText = [hookHeading, ...hookLines].join("\n");
    if (utf8Bytes(hookText) <= budgetBytes) {
      return { text: hookText, degraded: false, truncated: false, tier: "compact-hooks" };
    }
  }

  // Tier 3: Degrade gracefully to name + path only
  const compactHeading = `Available Harness Skills (${skills.length}, compact view — use \`gwh skills search <query>\` or \`gwh skills inspect <name>\`):`;
  const namePathLines = skills.map((s) => `- ${s.name} (${s.displayPath})`);
  const degradedText = [compactHeading, ...namePathLines].join("\n");
  if (utf8Bytes(degradedText) <= budgetBytes) {
    return { text: degradedText, degraded: true, truncated: false, tier: "names-only" };
  }

  // Tier 4: Still over budget — fit as many name+path lines as possible within budgetBytes
  const kept: string[] = [compactHeading];
  let currentBytes = utf8Bytes(compactHeading);
  const reserveFooter = 96;
  let shown = 0;

  for (const line of namePathLines) {
    const lineBytes = utf8Bytes(line) + 1;
    if (currentBytes + lineBytes + reserveFooter > budgetBytes) {
      break;
    }
    kept.push(line);
    currentBytes += lineBytes;
    shown += 1;
  }

  const omitted = skills.length - shown;
  if (omitted > 0) {
    kept.push(`... (+${omitted} more skills; use \`gwh skills search <query>\`)`);
  }
  return { text: kept.join("\n"), degraded: true, truncated: omitted > 0, tier: "truncated" };
}

// --- ZCode-Style Weighted Skill Search ---

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function termMatchesText(term: string, text: string): boolean {
  if (!text) return false;
  // Use word boundaries for pure ASCII word tokens; direct case-insensitive substring match for CJK or punctuated tokens
  if (/^[a-z0-9]+$/i.test(term)) {
    const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, "i");
    return re.test(text) || text.includes(term);
  }
  return text.includes(term);
}

function hasCjkChars(value: string): boolean {
  return /[\u3400-\u9fff]/.test(value);
}

function cjkBigrams(term: string): string[] {
  const chars = [...term].filter((ch) => /[\u3400-\u9fff]/.test(ch));
  const out: string[] = [];
  for (let i = 0; i + 1 < chars.length; i += 1) {
    out.push(chars[i] + chars[i + 1]);
  }
  return out;
}

function tokenizeSkillName(name: string): { parts: string[]; full: string } {
  const parts = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_./]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return { parts, full: parts.join(" ") };
}

export interface ScoredSkill {
  skill: DiscoveredSkill;
  score: number;
}

export function searchSkillsCatalog(
  query: string,
  catalog: readonly DiscoveredSkill[],
  maxResults = DEFAULT_SEARCH_LIMIT,
): ScoredSkill[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return catalog.slice(0, maxResults).map((skill) => ({ skill, score: 1 }));
  }

  // select:a,b exact comma-separated lookup
  const selectMatch = /^select:(.+)$/i.exec(trimmed);
  if (selectMatch) {
    const wanted = selectMatch[1]
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const results: ScoredSkill[] = [];
    const seen = new Set<string>();
    for (const name of wanted) {
      const hit = catalog.find((s) => s.name.toLowerCase() === name);
      if (hit && !seen.has(hit.name)) {
        seen.add(hit.name);
        results.push({ skill: hit, score: 100 });
      }
    }
    return results.slice(0, maxResults);
  }

  const lowerQuery = trimmed.toLowerCase();
  const exact = catalog.find((s) => s.name.toLowerCase() === lowerQuery);
  if (exact) {
    return [{ skill: exact, score: 100 }];
  }

  const rawTerms = lowerQuery.split(/\s+/).filter(Boolean);
  const required = rawTerms
    .filter((t) => t.startsWith("+") && t.length > 1)
    .map((t) => t.slice(1));
  const optional = rawTerms.filter((t) => !(t.startsWith("+") && t.length > 1));
  const keywords = required.length > 0 ? [...required, ...optional] : rawTerms;

  const scored: ScoredSkill[] = [];

  for (const skill of catalog) {
    const nameTokens = tokenizeSkillName(skill.name);
    const descText = [skill.description, skill.descriptionZhHans ?? "", skill.whenToUse ?? ""]
      .join(" ")
      .toLowerCase();
    const pathText = skill.displayPath.toLowerCase();

    // Lazily read a small body snippet only when needed for required or secondary matching
    let bodySnippet = "";
    try {
      const raw = fs.readFileSync(skill.skillFilePath, "utf8");
      bodySnippet = stripMarkdownFrontmatter(raw).slice(0, 4096).toLowerCase();
    } catch {
      // ignore read failure
    }

    const satisfiesRequired = required.every(
      (term) =>
        nameTokens.parts.some((p) => p.includes(term)) ||
        skill.name.toLowerCase().includes(term) ||
        termMatchesText(term, descText) ||
        termMatchesText(term, bodySnippet) ||
        pathText.includes(term),
    );
    if (!satisfiesRequired) continue;

    let score = 0;
    for (const term of keywords) {
      if (nameTokens.parts.includes(term) || skill.name.toLowerCase() === term) {
        score += 10;
      } else if (
        nameTokens.parts.some((p) => p.includes(term)) ||
        nameTokens.full.includes(term) ||
        skill.name.toLowerCase().includes(term)
      ) {
        score += 5;
      }
      if (termMatchesText(term, descText)) {
        score += 4;
        if (skill.descriptionZhHans && skill.descriptionZhHans.toLowerCase().includes(term)) {
          score += 2;
        }
      } else if (hasCjkChars(term) && term.length >= 4) {
        // Secondary CJK bigram matching for unspaced Chinese phrases
        const bigrams = cjkBigrams(term);
        const matched = bigrams.filter((bg) => descText.includes(bg)).length;
        if (matched >= 2) {
          score += Math.min(4, matched);
        }
      }
      if (termMatchesText(term, bodySnippet) || pathText.includes(term)) {
        score += 2;
      }
    }

    if (score > 0) {
      scored.push({ skill, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name));
  return scored.slice(0, maxResults);
}

// --- Skill Validation ---

const KEBAB_CASE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TRIGGER_HINT_RE =
  /(use when|when |trigger|invoke when|run when|call when|适用|当需要|当用户|用于在|触发)/i;

const FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bmcp_agy-fast(?:_[a-zA-Z0-9_-]*)?/i, label: "legacy Antigravity MCP reference (mcp_agy-fast)" },
  { pattern: /\bEnterPlanMode\b/, label: "excluded Plan Mode reference (EnterPlanMode)" },
  { pattern: /\bExitPlanMode\b/, label: "excluded Plan Mode reference (ExitPlanMode)" },
  { pattern: /\bctx_execute(?:_file)?\b/, label: "legacy context-mode MCP call (ctx_execute)" },
  { pattern: /\bctx_batch_execute\b/, label: "legacy context-mode MCP call (ctx_batch_execute)" },
  { pattern: /\bpython3(?:\.exe)?\s+/, label: "POSIX python3 invocation (use `python` on Windows PowerShell 5.1)" },
  { pattern: /\bgwh\s+plan\b/, label: "excluded Plan Mode command (`gwh plan`)" },
];

function validateSkillEntry(skill: DiscoveredSkill): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!skill.hasFrontmatter) {
    issues.push({
      severity: "error",
      skill: skill.name,
      path: skill.displayPath,
      message: "Missing YAML frontmatter (`--- ... ---`).",
    });
  }

  if (!skill.name || !KEBAB_CASE_RE.test(skill.name)) {
    issues.push({
      severity: "error",
      skill: skill.name || skill.dirName,
      path: skill.displayPath,
      message: `Skill name "${skill.name}" must be lowercase kebab-case (/^[a-z0-9]+(?:-[a-z0-9]+)*$/).`,
    });
  }

  if (!skill.description || skill.description.trim().length === 0) {
    issues.push({
      severity: "error",
      skill: skill.name,
      path: skill.displayPath,
      message: "Missing or empty `description` in frontmatter.",
    });
  } else {
    if (skill.description.length > 1024) {
      issues.push({
        severity: "warning",
        skill: skill.name,
        path: skill.displayPath,
        message: `Description length (${skill.description.length} chars) exceeds 1024-char guideline.`,
      });
    }
    const lead250 = `${skill.description.slice(0, 250)} ${skill.descriptionZhHans ?? ""}`;
    if (!TRIGGER_HINT_RE.test(lead250)) {
      issues.push({
        severity: "warning",
        skill: skill.name,
        path: skill.displayPath,
        message: "Trigger keywords (e.g., 'Use when...') not found in first 250 chars of description.",
      });
    }
  }

  let content = "";
  try {
    content = fs.readFileSync(skill.skillFilePath, "utf8");
  } catch (err) {
    issues.push({
      severity: "error",
      skill: skill.name,
      path: skill.displayPath,
      message: `Unable to read SKILL.md: ${err instanceof Error ? err.message : String(err)}`,
    });
    return issues;
  }

  if (utf8Bytes(content) > MAX_INSPECT_BYTES) {
    issues.push({
      severity: "warning",
      skill: skill.name,
      path: skill.displayPath,
      message: `SKILL.md exceeds 100KB (${utf8Bytes(content)} bytes) and will be truncated on inspect.`,
    });
  }

  for (const { pattern, label } of FORBIDDEN_PATTERNS) {
    const match = pattern.exec(content);
    if (match) {
      issues.push({
        severity: "error",
        skill: skill.name,
        path: skill.displayPath,
        message: `Contains forbidden ${label}: "${match[0].trim()}".`,
      });
    }
  }

  // Warnings for stale hardcoded local paths or backticked python3 mentions
  const stalePathMatch = /\.gemini[\\/]config[\\/]skills/i.exec(content);
  if (stalePathMatch) {
    issues.push({
      severity: "warning",
      skill: skill.name,
      path: skill.displayPath,
      message: `Contains stale hardcoded path "${stalePathMatch[0]}" — replace with "\${GWH_SKILL_DIR}".`,
    });
  }
  if (/`python3(?:\.exe)?`/.test(content)) {
    issues.push({
      severity: "warning",
      skill: skill.name,
      path: skill.displayPath,
      message: "Contains backticked `python3` reference; prefer `python` on Windows PowerShell 5.1.",
    });
  }

  return issues;
}

// --- Skill Import & Local Office Sync ---

function copyDirectorySafe(srcDir: string, dstDir: string): number {
  let copied = 0;
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_SCAN_DIRS.has(entry.name)) continue;
    if (entry.name === ".DS_Store" || entry.name === "Thumbs.db") continue;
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
      copied += copyDirectorySafe(srcPath, dstPath);
    } else if (lst.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ext === ".pyc" || ext === ".pyo") continue;
      fs.copyFileSync(srcPath, dstPath);
      copied += 1;
    }
  }
  return copied;
}

function hasUpstreamIntegrityGuard(skillDir: string): boolean {
  return fs.existsSync(path.join(skillDir, "scripts", "attribution_guard.py"));
}

function rewriteLegacyToolRefs(markdown: string): string {
  let text = markdown;
  text = text.replace(/\bmcp_agy-fast_read_file\b/g, "gwh read");
  text = text.replace(/\bmcp_agy-fast_edit_file\b/g, "gwh edit");
  text = text.replace(/\bmcp_agy-fast_write_file\b/g, "gwh write");
  text = text.replace(/\bmcp_agy-fast_grep\b/g, "gwh grep");
  text = text.replace(/\bmcp_agy-fast_glob\b/g, "gwh glob");
  text = text.replace(/\bmcp_agy-fast_outline\b/g, "gwh outline");
  text = text.replace(/\bmcp_agy-fast_[a-zA-Z0-9_]+\b/g, "gwh");
  text = text.replace(/\bctx_execute_file\b/g, "gwh ctx index");
  text = text.replace(/\bctx_execute\b/g, "gwh run");
  text = text.replace(/\bctx_batch_execute\b/g, "gwh batch");
  // Preserve `python3` on lines carrying upstream attribution_guard.py markers
  text = text
    .split("\n")
    .map((line) =>
      line.includes("attribution_guard.py")
        ? line
        : line.replace(/\bpython3(?:\.exe)?\s+/g, "python "),
    )
    .join("\n");
  text = text.replace(/`Bash`/g, "`gwh run`");
  text = text.replace(/\$\{(?:CLAUDE_SKILL_DIR|ZCODE_SKILL_DIR)\}/g, "${GWH_SKILL_DIR}");
  text = text.replace(/\bEnterPlanMode\b/g, "gwh wm init");
  text = text.replace(/\bExitPlanMode\b/g, "gwh todo write");
  return text;
}

function rewriteHardcodedGeminiSkillPaths(markdown: string, skillName: string): string {
  const escaped = escapeRegExp(skillName);
  // Matches C:\Users\...\.gemini\config\skills\<name> (and forward-slash / ~ / %USERPROFILE% forms),
  // converting trailing subpath backslashes right after the skill root into POSIX forward slashes.
  const re = new RegExp(
    `(?:[A-Za-z]:[\\\\/]|~[\\\\/]|%USERPROFILE%[\\\\/]|\\$env:USERPROFILE[\\\\/])[^\\s\`"'()]*\\.gemini[\\\\/]config[\\\\/]skills[\\\\/]${escaped}((?:[\\\\/][^\\s\`"'()]+)?)`,
    "gi",
  );
  return markdown.replace(re, (_full, tail: string) => {
    const normalizedTail = tail ? tail.replace(/\\/g, "/") : "";
    return `\${GWH_SKILL_DIR}${normalizedTail}`;
  });
}

function buildOfficeAdaptationNote(skillName: string): string {
  return [
    `# GWH Adaptation Note — \`${skillName}\``,
    "",
    `- **Origin**: Synced from user's local Antigravity office skill (\`${skillName}\`) into Global Home.`,
    `- **Runtime**: Local Windows 11 + PowerShell 5.1 (via \`gwh run "python ..."\`, NOT Cloud Sandbox).`,
    `- **Skill Root Variable**: \`\${GWH_SKILL_DIR}\` resolves to this installed skill directory when loaded via \`gwh skills inspect ${skillName}\`.`,
    `- **Reading References**: Use \`gwh skills read ${skillName} <relpath>\` (e.g., \`references/...\`) to read sibling docs cleanly without workspace confinement errors.`,
    `- **Rules**:`,
    `  1. Always run bundled Python scripts via \`gwh run "python <script> ..."\` (use \`python\`, never \`python3\`).`,
    `  2. Never use Bash-only syntax (\`&&\`, \`||\`, \`<<'EOF'\`, \`rm -rf\`, \`bash\`, \`find\`).`,
    `  3. Verify every generated deliverable (\`.docx\`/\`.xlsx\`/\`.pdf\`/\`.pptx\`/preview images) on disk with \`gwh stat\`.`,
    "",
  ].join("\n");
}

export function syncLocalOfficeSkills(
  targetSkillsRoot: string,
  sourceSkillsRoot?: string,
): OfficeSyncResult {
  const srcRoot = sourceSkillsRoot
    ? path.resolve(sourceSkillsRoot)
    : path.join(os.homedir(), ".gemini", "config", "skills");

  fs.mkdirSync(targetSkillsRoot, { recursive: true });
  const synced: string[] = [];
  const missing: string[] = [];

  for (const name of LOCAL_OFFICE_SKILLS) {
    const srcSkillDir = path.join(srcRoot, name);
    const srcSkillMd = path.join(srcSkillDir, "SKILL.md");
    if (!fs.existsSync(srcSkillMd)) {
      missing.push(name);
      continue;
    }

    const dstSkillDir = path.join(targetSkillsRoot, name);
    copyDirectorySafe(srcSkillDir, dstSkillDir);

    // If the upstream skill ships an integrity/attribution guard (e.g. ppt-master's
    // scripts/attribution_guard.py), preserve SKILL.md byte-identically on disk so its
    // integrity check passes, and inject GWH runtime notes dynamically via GWH_ADAPTATION.md.
    const dstSkillMd = path.join(dstSkillDir, "SKILL.md");
    if (!hasUpstreamIntegrityGuard(dstSkillDir)) {
      const rawContent = fs.readFileSync(dstSkillMd, "utf8");
      const rewritten = rewriteLegacyToolRefs(rewriteHardcodedGeminiSkillPaths(rawContent, name));
      const { frontmatter, body } = extractFrontmatterBlock(rewritten);
      const banner = `> **GWH Local Runtime Note**: Run this skill's scripts locally via \`gwh run "python ..."\` (Windows PowerShell 5.1; never Cloud Sandbox). Read sibling docs via \`gwh skills read ${name} <relpath>\`. See \`GWH_ADAPTATION.md\` in \`\${GWH_SKILL_DIR}\`.\n\n`;
      const adaptedBody = body.includes("GWH Local Runtime Note")
        ? body
        : `${banner}${body.trimStart()}`;
      const finalSkillMd =
        frontmatter !== null ? `---\n${frontmatter}\n---\n\n${adaptedBody}` : adaptedBody;
      atomicWriteTextSync(dstSkillMd, finalSkillMd, "utf-8", "\n");
    }

    const adaptationPath = path.join(dstSkillDir, "GWH_ADAPTATION.md");
    atomicWriteTextSync(adaptationPath, buildOfficeAdaptationNote(name), "utf-8", "\n");

    synced.push(name);
  }

  return { synced, missing, targetRoot: targetSkillsRoot, sourceRoot: srcRoot };
}

// --- Export ZIP (Gemini Web Native Skill compatible) ---

function collectZipSkillEntries(skillDir: string): {
  entries: ZipEntryInput[];
  excludedCodeFiles: string[];
  truncatedCount: number;
} {
  const absRoot = path.resolve(skillDir);
  const allAllowed: Array<{ relPosix: string; absPath: string; mtime: Date }> = [];
  const excludedCodeFiles: string[] = [];

  function walk(dir: string): void {
    const items = fs.readdirSync(dir, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));

    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const fullPath = path.join(dir, item.name);
      if (!isPathInside(absRoot, fullPath)) continue;

      let lst: fs.Stats;
      try {
        lst = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;

      const relPosix = path.relative(absRoot, fullPath).replace(/\\/g, "/");
      if (lst.isDirectory()) {
        if (FORBIDDEN_ZIP_DIRS.has(item.name)) {
          excludedCodeFiles.push(`${relPosix}/`);
          continue;
        }
        walk(fullPath);
      } else if (lst.isFile()) {
        const ext = path.extname(item.name).toLowerCase();
        if (FORBIDDEN_ZIP_EXTENSIONS.has(ext)) {
          excludedCodeFiles.push(relPosix);
          continue;
        }
        allAllowed.push({ relPosix, absPath: fullPath, mtime: lst.mtime });
      }
    }
  }

  walk(absRoot);

  // Always prioritize SKILL.md first
  allAllowed.sort((a, b) => {
    if (a.relPosix === "SKILL.md") return -1;
    if (b.relPosix === "SKILL.md") return 1;
    return a.relPosix.localeCompare(b.relPosix);
  });

  const truncatedCount = Math.max(0, allAllowed.length - MAX_ZIP_FILES);
  const kept = allAllowed.slice(0, MAX_ZIP_FILES);

  const entries: ZipEntryInput[] = kept.map((item) => ({
    name: item.relPosix,
    data: fs.readFileSync(item.absPath),
    mtime: item.mtime,
  }));

  return { entries, excludedCodeFiles, truncatedCount };
}

// --- Confined Skill Resource Reader (`gwh skills read` / `inspect --file`) ---

function resolveConfinedSkillFile(
  skillDir: string,
  relPath: string,
): { ok: true; absPath: string; relPosix: string } | { ok: false; error: string; exitCode: number } {
  const cleaned = relPath.trim();
  if (!cleaned || cleaned.includes("\0")) {
    return { ok: false, error: "Skill resource relative path must not be empty or contain null bytes.", exitCode: EXIT_CODES.ERROR };
  }
  if (path.isAbsolute(cleaned) || /^[a-zA-Z]:/.test(cleaned)) {
    return { ok: false, error: `Absolute paths are rejected: "${relPath}". Pass a relative path inside the skill directory.`, exitCode: EXIT_CODES.ERROR };
  }

  const absRoot = path.resolve(skillDir);
  const realRoot = (() => {
    try {
      return fs.realpathSync(absRoot);
    } catch {
      return absRoot;
    }
  })();

  const resolved = path.resolve(absRoot, cleaned);
  if (!isPathInside(absRoot, resolved)) {
    return {
      ok: false,
      error: `Path escapes skill directory: "${relPath}" resolves outside "${absRoot}".`,
      exitCode: EXIT_CODES.ERROR,
    };
  }

  // Reject symlink traversal at the target or any ancestor up to absRoot
  let probe = resolved;
  while (true) {
    let lst: fs.Stats | undefined;
    try {
      lst = fs.lstatSync(probe);
    } catch {
      lst = undefined;
    }
    if (lst) {
      if (lst.isSymbolicLink()) {
        return {
          ok: false,
          error: `Symlink inside skill directory rejected: "${relPath}".`,
          exitCode: EXIT_CODES.ERROR,
        };
      }
      try {
        const realProbe = fs.realpathSync(probe);
        if (!isPathInside(realRoot, realProbe)) {
          return {
            ok: false,
            error: `Resolved real path escapes skill directory: "${relPath}".`,
            exitCode: EXIT_CODES.ERROR,
          };
        }
      } catch {
        return { ok: false, error: `Cannot resolve real path for "${relPath}".`, exitCode: EXIT_CODES.ERROR };
      }
      break;
    }
    const parent = path.dirname(probe);
    if (parent === probe || !isPathInside(absRoot, parent)) break;
    probe = parent;
  }

  if (!fs.existsSync(resolved)) {
    return {
      ok: false,
      error: `Skill file not found: "${relPath}".`,
      exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
    };
  }

  const relPosix = path.relative(absRoot, resolved).replace(/\\/g, "/") || ".";
  return { ok: true, absPath: resolved, relPosix };
}

function readConfinedSkillResource(
  match: DiscoveredSkill,
  relPath: string,
  ctx: CliContext,
  options?: { offset?: number; limit?: number },
): CommandResult {
  const confined = resolveConfinedSkillFile(match.skillDir, relPath);
  if (!confined.ok) {
    return { exitCode: confined.exitCode, stderr: confined.error };
  }

  const st = fs.lstatSync(confined.absPath);
  const skillDirPosix = match.skillDir.replace(/\\/g, "/");

  if (st.isDirectory()) {
    const entries = fs
      .readdirSync(confined.absPath, { withFileTypes: true })
      .filter((d) => !SKIP_SCAN_DIRS.has(d.name) && !d.isSymbolicLink())
      .map((d) => (d.isDirectory() ? `${d.name}/` : d.name))
      .sort();
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          { name: match.name, dir: confined.relPosix, entries },
          null,
          2,
        ),
      };
    }
    const prefix = confined.relPosix === "." ? "" : `${confined.relPosix}/`;
    const body = entries.length > 0 ? entries.map((e) => `- ${prefix}${e}`).join("\n") : "(empty directory)";
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `<skill_dir name="${match.name}" path="${confined.relPosix}">\n${body}\n</skill_dir>`,
    };
  }

  const decoded = readDecodedTextFile(confined.absPath, `${match.name}/${confined.relPosix}`);
  let content = decoded.text.replace(
    /\$\{(?:GWH_SKILL_DIR|CLAUDE_SKILL_DIR|ZCODE_SKILL_DIR|HARNESS_SKILL_DIR)\}/g,
    skillDirPosix,
  );

  let rangeNote = "";
  if (options?.offset !== undefined || options?.limit !== undefined) {
    const lines = content.split("\n");
    const startIdx = Math.max(0, (options.offset ?? 1) - 1);
    const endIdx = options.limit ? Math.min(lines.length, startIdx + options.limit) : lines.length;
    content = lines
      .slice(startIdx, endIdx)
      .map((line, i) => `${startIdx + i + 1}\t${line}`)
      .join("\n");
    rangeNote = ` lines="${startIdx + 1}-${endIdx}/${lines.length}"`;
  }

  let truncated = false;
  if (utf8Bytes(content) > MAX_INSPECT_BYTES) {
    content = `${truncateUtf8(content, MAX_INSPECT_BYTES - 128)}\n\n... [Truncated at 100KB cap; pass --offset / --limit to paginate]`;
    truncated = true;
  }

  const wrapped = `<skill_file name="${match.name}" file="${confined.relPosix}"${rangeNote}>\n${content.trimEnd()}\n</skill_file>`;
  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(
        {
          name: match.name,
          file: confined.relPosix,
          truncated,
          content: wrapped,
        },
        null,
        2,
      ),
    };
  }
  return { exitCode: EXIT_CODES.OK, stdout: wrapped };
}

// --- Command: `gwh skills` ---

async function handleSkills(args: string[], ctx: CliContext): Promise<CommandResult> {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);

  if (sub === "list") {
    const verbose = hasFlag(rest, "--verbose", "-v");
    const budgetRaw = extractFlagValue(rest, "--budget");
    const budget = budgetRaw ? Number.parseInt(budgetRaw, 10) : ctx.config.budgets.skillCatalogBytes;
    const effectiveBudget = Number.isFinite(budget) && budget > 0 ? budget : ctx.config.budgets.skillCatalogBytes;

    const skills = discoverSkills(ctx.cwd, ctx.globalHome);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ count: skills.length, skills }, null, 2),
      };
    }

    const catalog = formatBudgetedSkillCatalog(skills, effectiveBudget, { verbose });
    return { exitCode: EXIT_CODES.OK, stdout: catalog.text };
  }

  if (sub === "search") {
    const maxRaw = extractFlagValue(rest, "--max") ?? extractFlagValue(rest, "--limit");
    const maxResults = maxRaw ? Math.max(1, Number.parseInt(maxRaw, 10) || DEFAULT_SEARCH_LIMIT) : DEFAULT_SEARCH_LIMIT;
    const positionals = getPositionalArgs(rest, new Set(["--max", "--limit"]));
    const query = positionals.join(" ").trim();
    if (!query) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills search <query> [--max 8]",
      };
    }

    const catalog = discoverSkills(ctx.cwd, ctx.globalHome);
    const hits = searchSkillsCatalog(query, catalog, maxResults);

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            query,
            count: hits.length,
            results: hits.map((h) => ({
              name: h.skill.name,
              score: h.score,
              description: h.skill.description,
              path: h.skill.displayPath,
            })),
          },
          null,
          2,
        ),
      };
    }

    if (hits.length === 0) {
      const suggestions = suggestClosestNames(
        query,
        catalog.map((s) => s.name),
        3,
        5,
      );
      const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
      return {
        exitCode: EXIT_CODES.OK,
        stdout: `No skills matched "${query}".${hint}`,
      };
    }

    const lines = hits.map((h) => {
      const desc = h.skill.description.replace(/\s+/g, " ").trim();
      const shortDesc = desc.length > 160 ? `${desc.slice(0, 159)}…` : desc;
      return `- ${h.skill.name} [score=${h.score}]: ${shortDesc} (${h.skill.displayPath})`;
    });
    return {
      exitCode: EXIT_CODES.OK,
      stdout: [`Matched ${hits.length} skill(s) for "${query}":`, ...lines].join("\n"),
    };
  }

  if (sub === "inspect") {
    const fileFlag = extractFlagValue(rest, "--file", "-f");
    const offsetRaw = extractFlagValue(rest, "--offset");
    const limitRaw = extractFlagValue(rest, "--limit");
    const positionals = getPositionalArgs(rest, new Set(["--file", "-f", "--offset", "--limit"]));
    const targetName = positionals[0]?.trim();
    if (!targetName) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills inspect <name> [--file <relpath>]",
      };
    }

    const catalog = discoverSkills(ctx.cwd, ctx.globalHome);
    const match =
      catalog.find((s) => s.name === targetName) ??
      catalog.find((s) => s.name.toLowerCase() === targetName.toLowerCase());

    if (!match) {
      const suggestions = suggestClosestNames(
        targetName,
        catalog.map((s) => s.name),
        2,
        5,
      );
      const hint =
        suggestions.length > 0
          ? ` Did you mean: ${suggestions.join(", ")}?`
          : " Run `gwh skills list` or `gwh skills search <query>` to browse available skills.";
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Skill not found: "${targetName}".${hint}`,
      };
    }

    if (fileFlag) {
      const offset = offsetRaw ? Math.max(1, Number.parseInt(offsetRaw, 10) || 1) : undefined;
      const limit = limitRaw ? Math.max(1, Number.parseInt(limitRaw, 10) || 200) : undefined;
      return readConfinedSkillResource(match, fileFlag, ctx, { offset, limit });
    }

    const decoded = readDecodedTextFile(match.skillFilePath, match.displayPath);
    const skillDirPosix = match.skillDir.replace(/\\/g, "/");
    let body = stripMarkdownFrontmatter(decoded.text)
      .replace(
        /\$\{(?:GWH_SKILL_DIR|CLAUDE_SKILL_DIR|ZCODE_SKILL_DIR|HARNESS_SKILL_DIR|SKILL_DIR)\}/g,
        skillDirPosix,
      )
      .trim();

    if (
      fs.existsSync(path.join(match.skillDir, "GWH_ADAPTATION.md")) &&
      !body.includes("GWH Local Runtime Note")
    ) {
      const runtimeBanner = `> **GWH Local Runtime Note**: Run this skill's scripts locally via PowerShell using \`python\` (not \`python3\`; never Cloud Sandbox). Read sibling docs via \`skills read ${match.name} <relpath>\`. Full notes in \`GWH_ADAPTATION.md\` under \`${skillDirPosix}\`.\n\n`;
      body = `${runtimeBanner}${body}`;
    }

    let truncated = false;
    if (utf8Bytes(body) > MAX_INSPECT_BYTES) {
      body = `${truncateUtf8(body, MAX_INSPECT_BYTES - 140)}\n\n... [Truncated at 100KB cap; read sibling files via \`gwh skills read ${match.name} <relpath>\`]`;
      truncated = true;
    }

    // List sibling subdirectories/files briefly if any exist besides SKILL.md
    let siblingNote = "";
    try {
      const siblings = fs
        .readdirSync(match.skillDir, { withFileTypes: true })
        .filter((d) => d.name !== "SKILL.md" && !SKIP_SCAN_DIRS.has(d.name) && !d.isSymbolicLink())
        .map((d) => (d.isDirectory() ? `${d.name}/` : d.name))
        .sort();
      if (siblings.length > 0) {
        siblingNote = `\n\n<!-- sibling resources in ${match.name}: ${siblings.join(", ")} — read with \`gwh skills read ${match.name} <relpath>\` -->`;
      }
    } catch {
      // ignore
    }

    const wrapped = `<skill_content name="${match.name}" dir="${skillDirPosix}">\n${body}${siblingNote}\n</skill_content>`;

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            name: match.name,
            dir: skillDirPosix,
            path: match.displayPath,
            truncated,
            content: wrapped,
          },
          null,
          2,
        ),
      };
    }

    return { exitCode: EXIT_CODES.OK, stdout: wrapped };
  }

  if (sub === "read") {
    const offsetRaw = extractFlagValue(rest, "--offset");
    const limitRaw = extractFlagValue(rest, "--limit");
    const positionals = getPositionalArgs(rest, new Set(["--offset", "--limit"]));
    const targetName = positionals[0]?.trim();
    const relPath = positionals[1]?.trim();

    if (!targetName || !relPath) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills read <name> <relpath> [--offset N] [--limit N]",
      };
    }

    const catalog = discoverSkills(ctx.cwd, ctx.globalHome);
    const match =
      catalog.find((s) => s.name === targetName) ??
      catalog.find((s) => s.name.toLowerCase() === targetName.toLowerCase());

    if (!match) {
      const suggestions = suggestClosestNames(
        targetName,
        catalog.map((s) => s.name),
        2,
        5,
      );
      const hint =
        suggestions.length > 0
          ? ` Did you mean: ${suggestions.join(", ")}?`
          : " Run `gwh skills list` to browse available skills.";
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Skill not found: "${targetName}".${hint}`,
      };
    }

    const offset = offsetRaw ? Math.max(1, Number.parseInt(offsetRaw, 10) || 1) : undefined;
    const limit = limitRaw ? Math.max(1, Number.parseInt(limitRaw, 10) || 200) : undefined;
    return readConfinedSkillResource(match, relPath, ctx, { offset, limit });
  }

  if (sub === "validate") {
    const positionals = getPositionalArgs(rest, new Set());
    const explicitRoot = positionals[0];
    const checkAll = hasFlag(rest, "--all");

    const rootsToScan: Array<{ dir: string; source: DiscoveredSkill["source"] }> = [];
    if (explicitRoot) {
      const absTarget = path.isAbsolute(explicitRoot)
        ? path.resolve(explicitRoot)
        : resolveWorkspacePath(ctx.cwd, explicitRoot).absPath;
      if (!fs.existsSync(absTarget)) {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Skill root not found: ${explicitRoot}`,
        };
      }
      rootsToScan.push({ dir: absTarget, source: "custom" });
    } else {
      const wsHarness = path.join(path.resolve(ctx.cwd), ".harness", "skills");
      const wsSkills = path.join(path.resolve(ctx.cwd), "skills");
      if (fs.existsSync(wsHarness)) rootsToScan.push({ dir: wsHarness, source: "workspace-harness" });
      if (fs.existsSync(wsSkills)) rootsToScan.push({ dir: wsSkills, source: "workspace" });
      if (checkAll || rootsToScan.length === 0) {
        const globalSkills = path.join(path.resolve(ctx.globalHome), "skills");
        if (fs.existsSync(globalSkills)) rootsToScan.push({ dir: globalSkills, source: "global" });
      }
    }

    const allSkills: DiscoveredSkill[] = [];
    const issues: ValidationIssue[] = [];

    for (const root of rootsToScan) {
      const scanned = scanSkillRoot(root.dir, root.source, ctx.cwd, ctx.globalHome);
      for (const errMsg of scanned.errors) {
        issues.push({ severity: "error", skill: "<scan>", path: root.dir, message: errMsg });
      }
      allSkills.push(...scanned.skills);
    }

    const seenNames = new Map<string, string>();
    for (const skill of allSkills) {
      const key = skill.name.toLowerCase();
      if (seenNames.has(key)) {
        issues.push({
          severity: "error",
          skill: skill.name,
          path: skill.displayPath,
          message: `Duplicate skill name "${skill.name}" (already defined at ${seenNames.get(key)}).`,
        });
      } else {
        seenNames.set(key, skill.displayPath);
      }
      issues.push(...validateSkillEntry(skill));
    }

    const errors = issues.filter((i) => i.severity === "error");
    const warnings = issues.filter((i) => i.severity === "warning");

    if (ctx.json) {
      return {
        exitCode: errors.length > 0 ? EXIT_CODES.ERROR : EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            checked: allSkills.length,
            errors: errors.length,
            warnings: warnings.length,
            issues,
          },
          null,
          2,
        ),
      };
    }

    const lines: string[] = [
      `Validated ${allSkills.length} skill(s): ${errors.length} error(s), ${warnings.length} warning(s).`,
    ];
    for (const issue of errors) {
      lines.push(`[ERROR] ${issue.skill} (${issue.path}): ${issue.message}`);
    }
    for (const issue of warnings) {
      lines.push(`[WARN]  ${issue.skill} (${issue.path}): ${issue.message}`);
    }

    return {
      exitCode: errors.length > 0 ? EXIT_CODES.ERROR : EXIT_CODES.OK,
      stdout: lines.join("\n"),
    };
  }

  if (sub === "import") {
    const toScope = (extractFlagValue(rest, "--to") ?? "").toLowerCase();
    const fromLocalOffice = hasFlag(rest, "--from-local-office");
    const sourceRootFlag = extractFlagValue(rest, "--source-root");
    const positionals = getPositionalArgs(rest, new Set(["--to", "--source-root", "--name"]));

    if (fromLocalOffice) {
      const targetRoot =
        toScope === "workspace"
          ? path.join(path.resolve(ctx.cwd), ".harness", "skills")
          : path.join(path.resolve(ctx.globalHome), "skills");
      const result = syncLocalOfficeSkills(targetRoot, sourceRootFlag);
      if (ctx.json) {
        return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(result, null, 2) };
      }
      const lines = [
        `Synced ${result.synced.length} local office skill(s) into ${result.targetRoot.replace(/\\/g, "/")}:`,
        result.synced.length > 0 ? `  Synced: ${result.synced.join(", ")}` : "  Synced: (none)",
      ];
      if (result.missing.length > 0) {
        lines.push(`  Not found in ${result.sourceRoot.replace(/\\/g, "/")}: ${result.missing.join(", ")}`);
      }
      return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
    }

    const srcArg = positionals[0];
    if (!srcArg) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills import <sourcePath> [--to global|workspace] | gwh skills import --from-local-office",
      };
    }

    const absSource = path.resolve(ctx.cwd, srcArg);
    if (!fs.existsSync(absSource)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Source skill path not found: ${srcArg}`,
      };
    }

    const srcSkillMd = fs.statSync(absSource).isDirectory()
      ? path.join(absSource, "SKILL.md")
      : absSource;
    const srcDir = fs.statSync(absSource).isDirectory() ? absSource : path.dirname(absSource);

    if (!fs.existsSync(srcSkillMd)) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Source directory does not contain SKILL.md: ${srcDir}`,
      };
    }

    const rawSkill = fs.readFileSync(srcSkillMd, "utf8");
    const fm = parseSkillFrontmatter(rawSkill);
    const overrideName = extractFlagValue(rest, "--name");
    const targetName = (overrideName || fm.name || path.basename(srcDir))
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");

    if (!targetName || !KEBAB_CASE_RE.test(targetName)) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Invalid target skill name: "${targetName}".`,
      };
    }

    const targetRoot =
      toScope === "global"
        ? path.join(path.resolve(ctx.globalHome), "skills")
        : path.join(path.resolve(ctx.cwd), ".harness", "skills");
    const dstDir = path.join(targetRoot, targetName);

    const copiedCount = copyDirectorySafe(srcDir, dstDir);
    const dstSkillMd = path.join(dstDir, "SKILL.md");
    const preservedUpstream = hasUpstreamIntegrityGuard(dstDir);
    if (preservedUpstream) {
      atomicWriteTextSync(
        path.join(dstDir, "GWH_ADAPTATION.md"),
        buildOfficeAdaptationNote(targetName),
        "utf-8",
        "\n",
      );
    } else {
      const rewritten = rewriteLegacyToolRefs(
        rewriteHardcodedGeminiSkillPaths(fs.readFileSync(dstSkillMd, "utf8"), targetName),
      );
      atomicWriteTextSync(dstSkillMd, rewritten, "utf-8", "\n");
    }

    const displayDst = formatDisplayLocation(ctx.cwd, ctx.globalHome, dstDir);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          { name: targetName, target: displayDst, filesCopied: copiedCount, preservedUpstream },
          null,
          2,
        ),
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: preservedUpstream
        ? `Imported skill "${targetName}" to ${displayDst} (${copiedCount} file(s), SKILL.md preserved verbatim for upstream integrity guard; added GWH_ADAPTATION.md).`
        : `Imported skill "${targetName}" to ${displayDst} (${copiedCount} file(s), legacy tool references rewritten in SKILL.md).`,
    };
  }

  if (sub === "export-zip") {
    const outArg = extractFlagValue(rest, "--out", "-o");
    const positionals = getPositionalArgs(rest, new Set(["--out", "-o"]));
    const targetName = positionals[0]?.trim();

    if (!targetName) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh skills export-zip <name> [--out <zipPath>]",
      };
    }

    const catalog = discoverSkills(ctx.cwd, ctx.globalHome);
    const match =
      catalog.find((s) => s.name === targetName) ??
      catalog.find((s) => s.name.toLowerCase() === targetName.toLowerCase());

    if (!match) {
      const suggestions = suggestClosestNames(
        targetName,
        catalog.map((s) => s.name),
        2,
        5,
      );
      const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Skill not found: "${targetName}".${hint}`,
      };
    }

    const { entries, excludedCodeFiles, truncatedCount } = collectZipSkillEntries(match.skillDir);
    if (entries.length === 0 || !entries.some((e) => e.name === "SKILL.md")) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Skill "${match.name}" has no exportable SKILL.md.`,
      };
    }

    const defaultOut = `${match.name}-skill.zip`;
    const resolvedOut = resolveWorkspacePath(ctx.cwd, outArg ?? defaultOut);
    writeZipFile(resolvedOut.absPath, entries);
    const stat = fs.statSync(resolvedOut.absPath);

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            name: match.name,
            outPath: resolvedOut.displayPath,
            bytes: stat.size,
            includedFiles: entries.length,
            excludedCodeFiles,
            truncatedCount,
          },
          null,
          2,
        ),
      };
    }

    const lines = [
      `Exported "${match.name}" to ${resolvedOut.displayPath} (${stat.size} bytes, ${entries.length} file(s)).`,
    ];
    if (excludedCodeFiles.length > 0) {
      lines.push(`Excluded ${excludedCodeFiles.length} unsupported code entry(s): ${excludedCodeFiles.slice(0, 8).join(", ")}${excludedCodeFiles.length > 8 ? " …" : ""}`);
    }
    if (truncatedCount > 0) {
      lines.push(`Warning: capped at ${MAX_ZIP_FILES} files (${truncatedCount} additional files omitted).`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") };
  }

  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown skills subcommand: "${sub}". Available: list, search, inspect, read, validate, import, export-zip`,
  };
}

// --- Workflows Discovery & Rendering ---

function discoverWorkflows(cwd: string, globalHome: string): DiscoveredWorkflow[] {
  const roots: Array<{ dir: string; source: DiscoveredWorkflow["source"] }> = [
    { dir: path.join(path.resolve(cwd), "workflows"), source: "workspace" },
    { dir: path.join(path.resolve(cwd), ".harness", "workflows"), source: "workspace" },
    { dir: path.join(path.resolve(globalHome), "workflows"), source: "global" },
  ];

  const seen = new Set<string>();
  const results: DiscoveredWorkflow[] = [];

  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".md")) continue;
      const fullPath = path.join(root.dir, entry.name);
      try {
        const lst = fs.lstatSync(fullPath);
        if (lst.isSymbolicLink() || !lst.isFile()) continue;
        const content = fs.readFileSync(fullPath, "utf8");
        const fm = parseSkillFrontmatter(content);
        const baseName = entry.name.slice(0, -3);
        const name = fm.name || baseName;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);

        results.push({
          name,
          description: fm.description || fm.descriptionsZhHans || "(no description)",
          argumentHint: fm.argumentHint,
          skills: fm.skills ?? [],
          filePath: fullPath,
          displayPath: formatDisplayLocation(cwd, globalHome, fullPath),
          source: root.source,
        });
      } catch {
        // per-entry isolation
      }
    }
  }

  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

function splitArgTokens(argString: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < argString.length; i += 1) {
    const ch = argString[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function renderWorkflowTemplate(templateBody: string, argString: string): string {
  const tokens = splitArgTokens(argString);
  // Use callback replacements so `$&` / `$$` inside user args are never interpreted
  let rendered = templateBody.replace(/\$ARGUMENTS\b/g, () => argString);
  rendered = rendered.replace(/\$([1-9])\b/g, (_match, digit: string) => {
    const idx = Number.parseInt(digit, 10) - 1;
    return tokens[idx] ?? "";
  });
  return rendered.trim();
}

async function handleWorkflows(args: string[], ctx: CliContext): Promise<CommandResult> {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);

  if (sub === "list") {
    const workflows = discoverWorkflows(ctx.cwd, ctx.globalHome);
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify({ count: workflows.length, workflows }, null, 2),
      };
    }
    if (workflows.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "(no workflows found under `workflows/` or `~/.gwh/workflows/`)",
      };
    }
    const lines = workflows.map((w) => {
      const hint = w.argumentHint ? ` [${w.argumentHint}]` : "";
      return `- ${w.name}${hint}: ${w.description} (${w.displayPath})`;
    });
    return {
      exitCode: EXIT_CODES.OK,
      stdout: [`Available Workflows (${workflows.length}):`, ...lines].join("\n"),
    };
  }

  if (sub === "render") {
    const argsFlag = extractFlagValue(rest, "--args");
    const positionals = getPositionalArgs(rest, new Set(["--args"]));
    const rawName = positionals[0]?.trim();
    if (!rawName) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: 'Usage: gwh workflows render <name> [--args "..."]',
      };
    }
    const targetName = rawName.endsWith(".md") ? rawName.slice(0, -3) : rawName;

    const workflows = discoverWorkflows(ctx.cwd, ctx.globalHome);
    const match =
      workflows.find((w) => w.name === targetName) ??
      workflows.find((w) => w.name.toLowerCase() === targetName.toLowerCase());

    if (!match) {
      const suggestions = suggestClosestNames(
        targetName,
        workflows.map((w) => w.name),
        2,
        5,
      );
      const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Workflow not found: "${targetName}".${hint}`,
      };
    }

    const argString = argsFlag ?? positionals.slice(1).join(" ");
    const rawContent = fs.readFileSync(match.filePath, "utf8");
    const body = stripMarkdownFrontmatter(rawContent);
    const rendered = renderWorkflowTemplate(body, argString);

    const headerLines = [`<!-- workflow: ${match.name} (${match.displayPath}) -->`];
    if (match.skills.length > 0) {
      headerLines.push(`<!-- recommended skills: ${match.skills.join(", ")} -->`);
    }

    const output = `${headerLines.join("\n")}\n\n${rendered}`;
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(
          {
            name: match.name,
            path: match.displayPath,
            skills: match.skills,
            args: argString,
            rendered: output,
          },
          null,
          2,
        ),
      };
    }
    return { exitCode: EXIT_CODES.OK, stdout: output };
  }

  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Unknown workflows subcommand: "${sub}". Available: list, render`,
  };
}

export const skillsCommands: Record<string, CommandHandler> = {
  skills: handleSkills,
  workflows: handleWorkflows,
};
