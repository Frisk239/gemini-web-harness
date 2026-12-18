import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES, type CliContext, type CommandHandler, type CommandResult } from "../types.js";
import { computeWaterFillBudgets, fitSectionsToByteBudget } from "../utils/budget.js";
import { decodeTextBuffer, FileEncodingError, isBinaryBuffer } from "../utils/encoding.js";
import {
  extractFlagValue,
  getPositionalArgs,
  hasFlag,
  loadJsonPayload,
  spillOutputToArtifact,
  utf8Bytes,
} from "../utils/output.js";
import { PathConfinementError, resolveWorkspacePath, toDisplayPath } from "../utils/paths.js";
import {
  buildSkeletonSection,
  formatStandardOutlineSection,
  packOutlineToBudget,
  packSkeletonToBudget,
  type OutlineOrSkeletonSection,
} from "../utils/skeleton.js";
import type { SearchFileMatches, SearchLineMatch } from "../utils/smart-search.js";
import { extractSymbolsFromLines, type CodeSymbol } from "../utils/symbols.js";
import { IMAGE_BATCH_COUNT_THRESHOLD, isImageFilePath } from "./media.js";

// ============================================================================
// Batch Dispatcher Hook (wired by src/index.ts to avoid circular imports)
// ============================================================================

export type BatchOpDispatcher = (
  cmd: string,
  args: string[],
  ctx: CliContext,
) => Promise<CommandResult>;

let registeredBatchDispatcher: BatchOpDispatcher | undefined;

export function registerBatchDispatcher(fn: BatchOpDispatcher): void {
  registeredBatchDispatcher = fn;
}

const ALLOWED_BATCH_COMMANDS = new Set([
  "read",
  "grep",
  "glob",
  "outline",
  "symbol",
  "related",
  "slices",
  "search",
  "batch_search",
  "pack",
  "stat",
  "edit",
  "write",
  "todo",
  "ctx",
  "job",
]);

// ============================================================================
// Shared Glob & Walk Utilities
// ============================================================================

const DEFAULT_SKIP_DIRS = new Set([".git", "node_modules", "reference", ".harness"]);

export const TYPE_EXTENSIONS: Record<string, string[]> = {
  ts: [".ts", ".tsx", ".mts", ".cts"],
  js: [".js", ".jsx", ".mjs", ".cjs"],
  py: [".py", ".pyi"],
  go: [".go"],
  rs: [".rs"],
  rust: [".rs"],
  java: [".java"],
  kt: [".kt", ".kts"],
  cs: [".cs"],
  c: [".c", ".h"],
  cpp: [".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"],
  md: [".md", ".mdx"],
  json: [".json", ".jsonc"],
  yaml: [".yml", ".yaml"],
  yml: [".yml", ".yaml"],
  css: [".css", ".scss", ".less"],
  html: [".html", ".htm"],
  sh: [".sh", ".bash", ".zsh"],
  ps1: [".ps1", ".psm1"],
  sql: [".sql"],
};

export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "^";
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 3;
        } else {
          re += ".*";
          i += 2;
        }
      } else {
        re += "[^/]*";
        i += 1;
      }
      continue;
    }
    if (ch === "?") {
      re += "[^/]";
      i += 1;
      continue;
    }
    if (ch === "{") {
      const close = normalized.indexOf("}", i + 1);
      if (close !== -1) {
        const alts = normalized
          .slice(i + 1, close)
          .split(",")
          .map((s) => s.replace(/[.+^$|()[\]\\]/g, "\\$&"));
        re += `(?:${alts.join("|")})`;
        i = close + 1;
        continue;
      }
    }
    if (/[.+^$|()[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
    i += 1;
  }
  re += "$";
  return new RegExp(re, process.platform === "win32" ? "i" : "");
}

export function matchesGlob(relPosix: string, pattern: string): boolean {
  const normalized = pattern.replace(/\\/g, "/");
  const isNegated = normalized.startsWith("!");
  const raw = isNegated ? normalized.slice(1) : normalized;
  const re = globToRegExp(raw);
  const matched = !raw.includes("/")
    ? re.test(path.posix.basename(relPosix)) || re.test(relPosix)
    : re.test(relPosix);
  return isNegated ? !matched : matched;
}

export interface WalkedFile {
  absPath: string;
  relPosix: string;
  mtimeMs: number;
}

export function walkWorkspaceFiles(
  cwd: string,
  rootDir: string,
  options?: { skipReference?: boolean; skipHarnessAll?: boolean; maxFiles?: number },
): WalkedFile[] {
  const results: WalkedFile[] = [];
  const skipReference = options?.skipReference ?? true;
  const maxFiles = options?.maxFiles ?? Infinity;

  function visit(dir: string): void {
    if (results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= maxFiles) return;
      if (entry.isSymbolicLink()) continue; // never follow symlinks
      const full = path.join(dir, entry.name);
      const rel = toDisplayPath(cwd, full);

      if (entry.isDirectory()) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        if (skipReference && entry.name === "reference") continue;
        if (rel === ".harness/state" || rel.startsWith(".harness/state/")) continue;
        if (options?.skipHarnessAll && entry.name === ".harness") continue;
        visit(full);
      } else if (entry.isFile()) {
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(full).mtimeMs;
        } catch {
          continue;
        }
        results.push({ absPath: full, relPosix: rel, mtimeMs });
      }
    }
  }

  const st = fs.existsSync(rootDir) ? fs.statSync(rootDir) : undefined;
  if (!st) return results;
  if (st.isFile()) {
    return [
      {
        absPath: rootDir,
        relPosix: toDisplayPath(cwd, rootDir),
        mtimeMs: st.mtimeMs,
      },
    ];
  }
  visit(rootDir);
  return results;
}

export function handleSearchError(err: unknown): CommandResult {
  if (err instanceof FileEncodingError) {
    return { exitCode: EXIT_CODES.ENCODING_OR_BINARY, stderr: `Error: ${err.message}\n` };
  }
  if (err instanceof PathConfinementError) {
    return { exitCode: EXIT_CODES.ERROR, stderr: `Error: ${err.message}\n` };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Error: ${err instanceof Error ? err.message : String(err)}\n`,
  };
}

// ============================================================================
// Shared rg + Node Fallback Structured Search Engine
// ============================================================================

let rgAvailableCache: boolean | undefined;

export function isRgAvailable(): boolean {
  if (rgAvailableCache !== undefined) return rgAvailableCache;
  const res = spawnSync("rg", ["--version"], { stdio: "ignore", windowsHide: true });
  rgAvailableCache = !res.error && res.status === 0;
  return rgAvailableCache;
}

export function normalizeRgLine(cwd: string, line: string): string {
  const trimmed = line.replace(/\r$/, "");
  const cleaned = trimmed.replace(/^\.[\\/]/, "");
  const normCwd = path.resolve(cwd).replace(/\\/g, "/");
  const normLine = cleaned.replace(/\\/g, "/");
  if (normLine.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
    return normLine.slice(normCwd.length + 1);
  }
  const colonIdx = cleaned.indexOf(":");
  if (colonIdx > 0) {
    const prefix = cleaned.slice(0, colonIdx).replace(/\\/g, "/");
    return prefix + cleaned.slice(colonIdx);
  }
  return cleaned.replace(/\\/g, "/");
}

function normalizeRgFilePath(cwd: string, rawFile: string): string {
  const cleaned = rawFile.replace(/\\/g, "/").replace(/^\.\//, "");
  const normCwd = path.resolve(cwd).replace(/\\/g, "/");
  if (cleaned.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
    return cleaned.slice(normCwd.length + 1);
  }
  return cleaned;
}

export interface StructuredSearchOptions {
  cwd: string;
  targetAbs: string;
  targetDisplay: string;
  pattern: string;
  fixedStrings?: boolean;
  ignoreCase?: boolean;
  globFilter?: string;
  typeFilter?: string;
  contextLines?: number;
  maxMatches?: number;
  walkedFilesCache?: readonly WalkedFile[];
}

export interface StructuredSearchResult {
  files: SearchFileMatches[];
  totalMatches: number;
  truncated: boolean;
}

function runNodeStructuredSearch(opts: StructuredSearchOptions): StructuredSearchResult {
  const flags = opts.ignoreCase ? "i" : "";
  const regex = opts.fixedStrings
    ? new RegExp(opts.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags)
    : new RegExp(opts.pattern, flags);
  const files =
    opts.walkedFilesCache ??
    walkWorkspaceFiles(opts.cwd, opts.targetAbs, { skipReference: true });
  const allowedExts = opts.typeFilter ? TYPE_EXTENSIONS[opts.typeFilter.toLowerCase()] : undefined;
  const maxMatches = opts.maxMatches ?? 200;
  const ctxLines = Math.max(0, opts.contextLines ?? 0);

  const outFiles: SearchFileMatches[] = [];
  let totalMatches = 0;
  let truncated = false;

  for (const file of files) {
    if (opts.targetDisplay !== ".") {
      const prefix = opts.targetDisplay + "/";
      if (file.relPosix !== opts.targetDisplay && !file.relPosix.startsWith(prefix)) {
        continue;
      }
    }
    if (opts.globFilter && !matchesGlob(file.relPosix, opts.globFilter)) continue;
    if (allowedExts) {
      const ext = path.extname(file.relPosix).toLowerCase();
      if (!allowedExts.includes(ext)) continue;
    }

    let buf: Buffer;
    try {
      buf = fs.readFileSync(file.absPath);
    } catch {
      continue;
    }
    if (isBinaryBuffer(buf)) continue;

    let text: string;
    try {
      text = decodeTextBuffer(buf, file.relPosix).text;
    } catch {
      continue;
    }

    const lines = text.split("\n");
    const matchedIndices: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (regex.test(lines[i])) {
        matchedIndices.push(i);
        totalMatches += 1;
        if (totalMatches >= maxMatches) {
          truncated = true;
          break;
        }
      }
    }

    if (matchedIndices.length > 0) {
      const matchSet = new Set(matchedIndices);
      const included = new Set<number>();
      for (const idx of matchedIndices) {
        const start = Math.max(0, idx - ctxLines);
        const end = Math.min(lines.length - 1, idx + ctxLines);
        for (let k = start; k <= end; k += 1) included.add(k);
      }
      const sorted = [...included].sort((a, b) => a - b);
      const lineMatches: SearchLineMatch[] = sorted.map((idx) => ({
        lineNumber: idx + 1,
        text: lines[idx],
        isMatch: matchSet.has(idx),
      }));
      outFiles.push({ file: file.relPosix, lines: lineMatches });
    }

    if (truncated) break;
  }

  return { files: outFiles, totalMatches, truncated };
}

export async function runStructuredSearch(
  opts: StructuredSearchOptions,
): Promise<StructuredSearchResult> {
  const forceNode = process.env.GWH_DISABLE_RG === "1";
  const maxMatches = opts.maxMatches ?? 200;

  if (forceNode || !isRgAvailable()) {
    return runNodeStructuredSearch(opts);
  }

  const rgArgs: string[] = [
    "--json",
    "--color=never",
    "--glob=!.git/**",
    "--glob=!.harness/state/**",
    "--glob=!node_modules/**",
    "--glob=!reference/**",
  ];
  if (opts.fixedStrings) rgArgs.push("-F");
  if (opts.ignoreCase) rgArgs.push("-i");
  if (opts.globFilter) rgArgs.push("-g", opts.globFilter);
  if (opts.typeFilter) rgArgs.push("-t", opts.typeFilter);
  if (opts.contextLines && opts.contextLines > 0) rgArgs.push("-C", String(opts.contextLines));
  rgArgs.push("--", opts.pattern, opts.targetDisplay);

  return new Promise<StructuredSearchResult>((resolve, reject) => {
    const child = spawn("rg", rgArgs, {
      cwd: opts.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const fileMap = new Map<string, SearchLineMatch[]>();
    let totalMatches = 0;
    let truncated = false;
    let leftover = "";
    let stderrText = "";
    let stopped = false;

    const processLine = (rawLine: string) => {
      if (!rawLine || stopped) return;
      let ev: {
        type?: string;
        data?: {
          path?: { text?: string };
          line_number?: number;
          lines?: { text?: string };
        };
      };
      try {
        ev = JSON.parse(rawLine);
      } catch {
        return;
      }
      if (ev.type !== "match" && ev.type !== "context") return;
      const fileRaw = ev.data?.path?.text;
      const lineNum = ev.data?.line_number;
      const textRaw = ev.data?.lines?.text ?? "";
      if (!fileRaw || typeof lineNum !== "number") return;
      const relFile = normalizeRgFilePath(opts.cwd, fileRaw);
      const lineText = textRaw.replace(/\r?\n$/, "");
      let list = fileMap.get(relFile);
      if (!list) {
        list = [];
        fileMap.set(relFile, list);
      }
      const isMatch = ev.type === "match";
      list.push({ lineNumber: lineNum, text: lineText, isMatch });
      if (isMatch) {
        totalMatches += 1;
        if (totalMatches >= maxMatches) {
          truncated = true;
          stopped = true;
          try {
            child.kill();
          } catch {
            // ignore
          }
        }
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stopped) return;
      leftover += chunk.toString("utf8");
      let nlIdx = leftover.indexOf("\n");
      while (nlIdx !== -1) {
        const line = leftover.slice(0, nlIdx).trim();
        leftover = leftover.slice(nlIdx + 1);
        processLine(line);
        if (stopped) break;
        nlIdx = leftover.indexOf("\n");
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrText.length < 4096) {
        stderrText += chunk.toString("utf8");
      }
    });

    child.on("error", () => {
      resolve(runNodeStructuredSearch(opts));
    });

    child.on("close", (code) => {
      if (!stopped && leftover.trim().length > 0) {
        processLine(leftover.trim());
      }
      if (!stopped && code === 2) {
        reject(new Error(`rg failed: ${stderrText.trim() || "invalid pattern"}`));
        return;
      }
      const files: SearchFileMatches[] = [...fileMap.entries()].map(([file, lines]) => ({
        file,
        lines,
      }));
      resolve({ files, totalMatches, truncated });
    });
  });
}

// ============================================================================
// Command 1: grep (with -U/--multiline, -o/--only-matching, ZCode summary headers)
// ============================================================================

function computeLineIndexTable(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function offsetToLineIndex(lineStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function runNodeFallbackGrep(opts: {
  cwd: string;
  targetAbs: string;
  pattern: string;
  mode: "files" | "content" | "count";
  globFilter?: string;
  typeFilter?: string;
  ignoreCase: boolean;
  multiline: boolean;
  onlyMatching: boolean;
  beforeCtx: number;
  afterCtx: number;
}): { lines: string[]; fileCount: number; occurrenceCount: number } {
  const files = walkWorkspaceFiles(opts.cwd, opts.targetAbs, { skipReference: false });
  const allowedExts = opts.typeFilter ? TYPE_EXTENSIONS[opts.typeFilter.toLowerCase()] : undefined;

  const linesOut: string[] = [];
  let fileCount = 0;
  let occurrenceCount = 0;

  for (const file of files) {
    if (opts.globFilter && !matchesGlob(file.relPosix, opts.globFilter)) continue;
    if (allowedExts) {
      const ext = path.extname(file.relPosix).toLowerCase();
      if (!allowedExts.includes(ext)) continue;
    }

    let buf: Buffer;
    try {
      buf = fs.readFileSync(file.absPath);
    } catch {
      continue;
    }
    if (isBinaryBuffer(buf)) continue;

    let text: string;
    try {
      text = decodeTextBuffer(buf, file.relPosix).text;
    } catch {
      continue;
    }

    const lines = text.split("\n");

    if (opts.multiline) {
      const flags = `${opts.ignoreCase ? "i" : ""}gms`;
      const regex = new RegExp(opts.pattern, flags);
      const lineStarts = computeLineIndexTable(text);
      const matches: Array<{ startLineIdx: number; endLineIdx: number; matched: string }> = [];
      let m: RegExpExecArray | null;
      while ((m = regex.exec(text)) !== null) {
        const startLineIdx = offsetToLineIndex(lineStarts, m.index);
        const endOffset = Math.max(m.index, m.index + Math.max(1, m[0].length) - 1);
        const endLineIdx = offsetToLineIndex(lineStarts, endOffset);
        matches.push({ startLineIdx, endLineIdx, matched: m[0] });
        if (m[0].length === 0) regex.lastIndex += 1;
      }
      if (matches.length === 0) continue;
      fileCount += 1;
      occurrenceCount += matches.length;

      if (opts.mode === "files") {
        linesOut.push(file.relPosix);
      } else if (opts.mode === "count") {
        linesOut.push(`${file.relPosix}:${matches.length}`);
      } else if (opts.onlyMatching) {
        for (const item of matches) {
          const segs = item.matched.split("\n");
          for (let k = 0; k < segs.length; k++) {
            linesOut.push(`${file.relPosix}:${item.startLineIdx + k + 1}:${segs[k]}`);
          }
        }
      } else {
        const matchLines = new Set<number>();
        const included = new Set<number>();
        for (const item of matches) {
          for (let k = item.startLineIdx; k <= item.endLineIdx; k++) matchLines.add(k);
          const s = Math.max(0, item.startLineIdx - opts.beforeCtx);
          const e = Math.min(lines.length - 1, item.endLineIdx + opts.afterCtx);
          for (let k = s; k <= e; k++) included.add(k);
        }
        const sorted = [...included].sort((a, b) => a - b);
        for (const idx of sorted) {
          const sep = matchLines.has(idx) ? ":" : "-";
          linesOut.push(`${file.relPosix}:${idx + 1}${sep}${lines[idx]}`);
        }
      }
      continue;
    }

    const lineRegex = new RegExp(opts.pattern, `${opts.ignoreCase ? "i" : ""}g`);
    const matchedIndices: number[] = [];
    const onlyMatchItems: Array<{ idx: number; matched: string }> = [];

    for (let i = 0; i < lines.length; i += 1) {
      lineRegex.lastIndex = 0;
      let m: RegExpExecArray | null;
      let lineMatched = false;
      while ((m = lineRegex.exec(lines[i])) !== null) {
        lineMatched = true;
        onlyMatchItems.push({ idx: i, matched: m[0] });
        if (m[0].length === 0) lineRegex.lastIndex += 1;
        if (!opts.onlyMatching) break;
      }
      if (lineMatched) {
        matchedIndices.push(i);
      }
    }

    if (matchedIndices.length === 0) continue;
    fileCount += 1;
    occurrenceCount += opts.onlyMatching ? onlyMatchItems.length : matchedIndices.length;

    if (opts.mode === "files") {
      linesOut.push(file.relPosix);
    } else if (opts.mode === "count") {
      linesOut.push(`${file.relPosix}:${matchedIndices.length}`);
    } else if (opts.onlyMatching) {
      for (const item of onlyMatchItems) {
        linesOut.push(`${file.relPosix}:${item.idx + 1}:${item.matched}`);
      }
    } else {
      const included = new Set<number>();
      for (const idx of matchedIndices) {
        const start = Math.max(0, idx - opts.beforeCtx);
        const end = Math.min(lines.length - 1, idx + opts.afterCtx);
        for (let k = start; k <= end; k += 1) included.add(k);
      }
      const matchSet = new Set(matchedIndices);
      const sorted = [...included].sort((a, b) => a - b);
      for (const idx of sorted) {
        const sep = matchSet.has(idx) ? ":" : "-";
        linesOut.push(`${file.relPosix}:${idx + 1}${sep}${lines[idx]}`);
      }
    }
  }
  return { lines: linesOut, fileCount, occurrenceCount };
}

function summarizeGrepLines(
  mode: "files" | "content" | "count",
  rawLines: readonly string[],
): { fileCount: number; occurrenceCount: number; header: string } {
  if (mode === "files") {
    const fileCount = rawLines.length;
    return {
      fileCount,
      occurrenceCount: fileCount,
      header: `Found ${fileCount} file${fileCount === 1 ? "" : "s"}`,
    };
  }
  if (mode === "count") {
    let total = 0;
    for (const line of rawLines) {
      const lastColon = line.lastIndexOf(":");
      const n = lastColon >= 0 ? Number.parseInt(line.slice(lastColon + 1), 10) : 0;
      if (Number.isFinite(n)) total += n;
    }
    const fileCount = rawLines.length;
    return {
      fileCount,
      occurrenceCount: total,
      header: `Found ${total} occurrence${total === 1 ? "" : "s"} across ${fileCount} file${fileCount === 1 ? "" : "s"}`,
    };
  }
  const files = new Set<string>();
  let matches = 0;
  for (const line of rawLines) {
    if (line === "--") continue;
    const m = /^([^:]+):\d+:/.exec(line);
    if (m) {
      files.add(m[1]);
      matches += 1;
    } else {
      const ctxM = /^([^:]+):\d+-/.exec(line);
      if (ctxM) files.add(ctxM[1]);
    }
  }
  const fileCount = files.size;
  return {
    fileCount,
    occurrenceCount: matches,
    header: `Found ${matches} occurrence${matches === 1 ? "" : "s"} across ${fileCount} file${fileCount === 1 ? "" : "s"}`,
  };
}

async function handleGrep(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const valueFlags = new Set([
      "-m",
      "--mode",
      "-g",
      "--glob",
      "-t",
      "--type",
      "-C",
      "-A",
      "-B",
      "--limit",
      "--offset",
    ]);
    const positionals = getPositionalArgs(args, valueFlags);
    const pattern = positionals[0];
    if (!pattern) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          "Usage: gwh grep <pattern> [path] [-m files|content|count] [-g glob] [-t type] [-i] [-U|--multiline] [-o|--only-matching] [-C N] [-A N] [-B N] [--limit N] [--offset N]\n",
      };
    }

    const targetInput = positionals[1] ?? ".";
    const { absPath: targetAbs, displayPath: targetDisplay } = resolveWorkspacePath(
      ctx.cwd,
      targetInput,
    );
    if (!fs.existsSync(targetAbs)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Search path not found: ${targetDisplay}\n`,
      };
    }

    const rawMode = (extractFlagValue(args, "--mode", "-m") ?? "files").toLowerCase();
    const mode: "files" | "content" | "count" =
      rawMode === "content"
        ? "content"
        : rawMode === "count"
          ? "count"
          : rawMode === "files" || rawMode === "files_with_matches"
            ? "files"
            : "files";

    const globFilter = extractFlagValue(args, "--glob", "-g");
    const typeFilter = extractFlagValue(args, "--type", "-t");
    const ignoreCase = hasFlag(args, "--ignore-case", "-i");
    const multiline = hasFlag(args, "--multiline", "-U");
    const onlyMatching = hasFlag(args, "--only-matching", "-o");
    const ctxAll = Number.parseInt(extractFlagValue(args, "-C") ?? "0", 10) || 0;
    const beforeCtx = Number.parseInt(extractFlagValue(args, "-B") ?? String(ctxAll), 10) || 0;
    const afterCtx = Number.parseInt(extractFlagValue(args, "-A") ?? String(ctxAll), 10) || 0;
    const defaultLimit = ctx.ptcInternal ? 5000 : 250;
    const limit = Math.max(
      1,
      Number.parseInt(extractFlagValue(args, "--limit") ?? String(defaultLimit), 10) ||
        defaultLimit,
    );
    const offset = Math.max(0, Number.parseInt(extractFlagValue(args, "--offset") ?? "0", 10) || 0);
    const forceNode = process.env.GWH_DISABLE_RG === "1";

    let rawLines: string[] = [];

    if (!forceNode && isRgAvailable()) {
      const rgArgs: string[] = [
        "--color=never",
        "--no-heading",
        "--glob=!.git/**",
        "--glob=!.harness/state/**",
        "--glob=!node_modules/**",
      ];

      if (mode === "files") {
        rgArgs.push("--files-with-matches");
      } else if (mode === "count") {
        rgArgs.push("--count", "--with-filename");
      } else {
        rgArgs.push("--line-number", "--with-filename");
        if (onlyMatching) rgArgs.push("-o");
        if (beforeCtx > 0 && !onlyMatching) rgArgs.push("-B", String(beforeCtx));
        if (afterCtx > 0 && !onlyMatching) rgArgs.push("-A", String(afterCtx));
      }

      if (ignoreCase) rgArgs.push("-i");
      if (multiline) rgArgs.push("-U", "--multiline-dotall");
      if (globFilter) rgArgs.push("-g", globFilter);
      if (typeFilter) rgArgs.push("-t", typeFilter);

      rgArgs.push("--", pattern, targetDisplay);

      const res = spawnSync("rg", rgArgs, {
        cwd: ctx.cwd,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      });

      if (res.error) {
        rawLines = runNodeFallbackGrep({
          cwd: ctx.cwd,
          targetAbs,
          pattern,
          mode,
          globFilter,
          typeFilter,
          ignoreCase,
          multiline,
          onlyMatching,
          beforeCtx,
          afterCtx,
        }).lines;
      } else if (res.status === 2) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: rg failed: ${(res.stderr || "").trim()}\n`,
        };
      } else if (res.status === 0 && res.stdout) {
        rawLines = res.stdout
          .split("\n")
          .filter((l) => l.length > 0)
          .map((l) => normalizeRgLine(ctx.cwd, l));
      }
    } else {
      rawLines = runNodeFallbackGrep({
        cwd: ctx.cwd,
        targetAbs,
        pattern,
        mode,
        globFilter,
        typeFilter,
        ignoreCase,
        multiline,
        onlyMatching,
        beforeCtx,
        afterCtx,
      }).lines;
    }

    if (rawLines.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "(no matches)\n",
        data: { mode, fileCount: 0, occurrenceCount: 0, totalLines: 0, lines: [] },
      };
    }

    const summary = summarizeGrepLines(mode, rawLines);
    const total = rawLines.length;
    const paged = rawLines.slice(offset, offset + limit);

    if (ctx.json) {
      const payload = {
        mode,
        summary: summary.header,
        fileCount: summary.fileCount,
        occurrenceCount: summary.occurrenceCount,
        totalLines: total,
        offset,
        limit,
        truncated: offset + paged.length < total,
        lines: paged,
      };
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(payload, null, 2) + "\n",
        data: payload,
      };
    }

    let output = `${summary.header}\n${paged.join("\n")}`;
    if (offset + paged.length < total) {
      output += `\n... [showing ${offset + 1}-${offset + paged.length} of ${total} lines; pass --offset ${offset + paged.length} --limit ${limit}]`;
    }

    if (!ctx.ptcInternal && utf8Bytes(output) > ctx.config.budgets.grepSpillBytes) {
      const spilled = spillOutputToArtifact(
        ctx.cwd,
        "grep",
        `${summary.header}\n${rawLines.join("\n")}`,
        2048,
      );
      return {
        exitCode: EXIT_CODES.OK,
        stdout: spilled.output + "\n",
        data: {
          mode,
          summary: summary.header,
          fileCount: summary.fileCount,
          occurrenceCount: summary.occurrenceCount,
          totalLines: total,
          spilledPath: spilled.displayPath,
          artifactId: spilled.artifactId,
        },
      };
    }

    return {
      exitCode: EXIT_CODES.OK,
      stdout: output + "\n",
      data: {
        mode,
        summary: summary.header,
        fileCount: summary.fileCount,
        occurrenceCount: summary.occurrenceCount,
        totalLines: total,
        lines: paged,
      },
    };
  } catch (err) {
    return handleSearchError(err);
  }
}

// ============================================================================
// Command 2: glob
// ============================================================================

async function handleGlob(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const positionals = getPositionalArgs(args, new Set(["--sort", "--limit"]));
    const pattern = positionals[0] ?? "**/*";
    const dirInput = positionals[1] ?? ".";
    const sortMode = (extractFlagValue(args, "--sort") ?? "mtime").toLowerCase();
    const defaultLimit = ctx.ptcInternal ? 2000 : 100;
    const limit = Math.max(
      1,
      Number.parseInt(extractFlagValue(args, "--limit") ?? String(defaultLimit), 10) ||
        defaultLimit,
    );

    const { absPath: rootAbs, displayPath: rootDisplay } = resolveWorkspacePath(ctx.cwd, dirInput);
    if (!fs.existsSync(rootAbs)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Directory not found: ${rootDisplay}\n`,
      };
    }

    const allFiles = walkWorkspaceFiles(ctx.cwd, rootAbs, { skipReference: true });
    const matched = allFiles.filter((f) => {
      const relFromRoot =
        rootDisplay === "."
          ? f.relPosix
          : f.relPosix.startsWith(rootDisplay + "/")
            ? f.relPosix.slice(rootDisplay.length + 1)
            : f.relPosix;
      return matchesGlob(relFromRoot, pattern) || matchesGlob(f.relPosix, pattern);
    });

    if (sortMode === "path") {
      matched.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
    } else {
      matched.sort((a, b) => b.mtimeMs - a.mtimeMs || a.relPosix.localeCompare(b.relPosix));
    }

    if (matched.length === 0) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: "(no files matched)\n",
        data: { total: 0, truncated: false, files: [] },
      };
    }

    const shown = matched.slice(0, limit).map((f) => f.relPosix);
    const payload = { total: matched.length, truncated: matched.length > limit, files: shown };
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(payload, null, 2) + "\n",
        data: payload,
      };
    }

    let out = shown.join("\n");
    if (matched.length > limit) {
      out += `\n... [showing ${limit} of ${matched.length} files; refine glob pattern or pass --limit N]`;
    }
    const imageMatches = matched.filter((f) => isImageFilePath(f.relPosix));
    let imageBatchGuard: { count: number; totalBytes?: number; targetHint?: string } | undefined;
    if (imageMatches.length >= IMAGE_BATCH_COUNT_THRESHOLD) {
      let imgBytes = 0;
      for (const img of imageMatches) {
        try {
          imgBytes += fs.statSync(img.absPath).size;
        } catch {
          // ignore
        }
      }
      const sampleDir = path.posix.dirname(imageMatches[0].relPosix);
      imageBatchGuard = {
        count: imageMatches.length,
        totalBytes: imgBytes > 0 ? imgBytes : undefined,
        targetHint: sampleDir === "." ? pattern : sampleDir,
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: out + "\n",
      data: payload,
      ...(imageBatchGuard ? { reminderEvent: { imageBatchGuard } } : {}),
    };
  } catch (err) {
    return handleSearchError(err);
  }
}

// ============================================================================
// Command 3: outline (Upgraded multi-file outline + signatures-only skeleton mode)
// ============================================================================

async function handleOutline(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const valueFlags = new Set(["--limit", "--mode", "-m", "--max-bytes"]);
    const positionals = getPositionalArgs(args, valueFlags);
    if (positionals.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          "Usage: gwh outline <path> [path2...] [--mode outline|skeleton] [--max-bytes 16000] [--limit N]\n",
      };
    }

    const modeRaw = (extractFlagValue(args, "--mode", "-m") ?? "outline").toLowerCase();
    const mode: "outline" | "skeleton" = modeRaw === "skeleton" ? "skeleton" : "outline";
    const limitFlag = extractFlagValue(args, "--limit");
    const symbolLimit =
      limitFlag !== undefined ? Math.max(1, Number.parseInt(limitFlag, 10) || 200) : undefined;
    const defaultMaxBytes = ctx.ptcInternal ? 512 * 1024 : 16000;
    const maxBytesRaw = Number.parseInt(
      extractFlagValue(args, "--max-bytes") ?? String(defaultMaxBytes),
      10,
    );
    const maxBytes =
      Number.isFinite(maxBytesRaw) && maxBytesRaw > 0 ? maxBytesRaw : defaultMaxBytes;
    const maxChars = maxBytes;

    const sectionEntries: OutlineOrSkeletonSection[] = [];
    const jsonEntries: Array<{
      path: string;
      mode: "outline" | "skeleton";
      lineCount: number;
      symbols: CodeSymbol[];
      text: string;
      error?: string;
    }> = [];

    for (const target of positionals) {
      let absPath: string;
      let displayPath: string;
      try {
        ({ absPath, displayPath } = resolveWorkspacePath(ctx.cwd, target));
      } catch (err) {
        if (positionals.length === 1) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        sectionEntries.push({ kind: "static", fullText: `## Outline: ${target}\nERROR: ${msg}` });
        jsonEntries.push({
          path: target,
          mode,
          lineCount: 0,
          symbols: [],
          text: "",
          error: msg,
        });
        continue;
      }

      if (!fs.existsSync(absPath)) {
        if (positionals.length === 1) {
          return {
            exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
            stderr: `Error: File not found: ${displayPath}\n`,
          };
        }
        sectionEntries.push({
          kind: "static",
          fullText: `## ${mode === "skeleton" ? "Skeleton" : "Outline"}: ${displayPath}\nERROR: File not found`,
        });
        jsonEntries.push({
          path: displayPath,
          mode,
          lineCount: 0,
          symbols: [],
          text: "",
          error: "File not found",
        });
        continue;
      }

      const buf = fs.readFileSync(absPath);
      const decoded = decodeTextBuffer(buf, displayPath);
      const lines = decoded.text.split("\n");
      const rawSymbols = extractSymbolsFromLines(absPath, lines);
      const symbols = symbolLimit !== undefined ? rawSymbols.slice(0, symbolLimit) : rawSymbols;

      const sec =
        mode === "skeleton"
          ? buildSkeletonSection(displayPath, absPath, lines, symbols)
          : formatStandardOutlineSection(displayPath, lines, symbols);
      sectionEntries.push(sec);
      jsonEntries.push({
        path: displayPath,
        mode,
        lineCount: lines.length,
        symbols,
        text: sec.fullText,
      });
    }

    const separator = "\n\n";
    const sepBytes = utf8Bytes(separator) * Math.max(0, sectionEntries.length - 1);
    const charSizes = sectionEntries.map((s) => s.fullText.length);
    const byteSizes = sectionEntries.map((s) => utf8Bytes(s.fullText));
    const totalBytes = byteSizes.reduce((sum, n) => sum + n, 0) + sepBytes;

    let rendered: string;
    if (totalBytes <= maxBytes) {
      rendered = sectionEntries.map((s) => s.fullText).join(separator);
    } else {
      const availBytes = Math.max(256, maxBytes - sepBytes);
      const availChars = Math.max(256, maxChars - separator.length * (sectionEntries.length - 1));
      const charBudgets = computeWaterFillBudgets(charSizes, availChars);
      const byteBudgets = computeWaterFillBudgets(byteSizes, availBytes);
      const packedSections = sectionEntries.map((entry, idx) => {
        const exceeds = charSizes[idx] > charBudgets[idx] || byteSizes[idx] > byteBudgets[idx];
        if (entry.kind === "outline" && exceeds) {
          return packOutlineToBudget(entry.header, entry.symbols, charBudgets[idx], byteBudgets[idx])
            .text;
        }
        if (entry.kind === "skeleton" && exceeds) {
          return packSkeletonToBudget(entry.header, entry.blocks, charBudgets[idx], byteBudgets[idx])
            .text;
        }
        return entry.fullText;
      });
      rendered = fitSectionsToByteBudget(packedSections, maxChars, maxBytes, separator);
    }

    const data = { mode, files: jsonEntries };
    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(data, null, 2) + "\n",
        data,
      };
    }

    return {
      exitCode: EXIT_CODES.OK,
      stdout: rendered + "\n",
      data,
    };
  } catch (err) {
    return handleSearchError(err);
  }
}

// ============================================================================
// Command 4: batch
// ============================================================================

interface BatchOpItem {
  cmd?: string;
  op?: string;
  command?: string;
  args?: string[];
  stdin?: string;
  payload?: unknown;
}

async function handleBatch(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    if (!registeredBatchDispatcher) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Error: Batch dispatcher is not initialized.\n",
      };
    }

    const raw = loadJsonPayload<BatchOpItem[] | { ops?: BatchOpItem[]; operations?: BatchOpItem[] }>(
      args,
      ctx,
      { fallbackToPipedStdin: true },
    );
    const ops = Array.isArray(raw) ? raw : (raw.ops ?? raw.operations);
    if (!Array.isArray(ops) || ops.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          'Error: `gwh batch` expects a non-empty JSON array of `{ "cmd": "...", "args": [...] }`.\n',
      };
    }

    const results: Array<{
      index: number;
      cmd: string;
      args: string[];
      exitCode: number;
      stdout: string;
      stderr: string;
    }> = [];
    let anyFailed = false;
    let anyMutated = false;

    for (let i = 0; i < ops.length; i += 1) {
      const item = ops[i];
      const cmd = (item.cmd ?? item.op ?? item.command ?? "").trim();
      const opArgs = Array.isArray(item.args) ? item.args.map(String) : [];

      if (!ALLOWED_BATCH_COMMANDS.has(cmd)) {
        anyFailed = true;
        results.push({
          index: i + 1,
          cmd,
          args: opArgs,
          exitCode: EXIT_CODES.ERROR,
          stdout: "",
          stderr: `Unsupported batch command "${cmd}". Allowed: ${[...ALLOWED_BATCH_COMMANDS].join(", ")}`,
        });
        continue;
      }

      let stdinText: string | undefined = item.stdin;
      const finalArgs = [...opArgs];
      if (item.payload !== undefined) {
        stdinText =
          typeof item.payload === "string" ? item.payload : JSON.stringify(item.payload);
        if (!finalArgs.includes("--stdin") && !finalArgs.includes("--args-file")) {
          finalArgs.push("--stdin");
        }
      }

      const subCtx: CliContext = {
        ...ctx,
        stdinText,
      };

      const res = await registeredBatchDispatcher(cmd, finalArgs, subCtx);
      if (res.exitCode !== 0) anyFailed = true;
      if (res.reminderEvent?.mutated) anyMutated = true;

      results.push({
        index: i + 1,
        cmd,
        args: finalArgs,
        exitCode: res.exitCode,
        stdout: (res.stdout ?? "").trimEnd(),
        stderr: (res.stderr ?? "").trimEnd(),
      });
    }

    if (ctx.json) {
      return {
        exitCode: anyFailed ? EXIT_CODES.ERROR : EXIT_CODES.OK,
        stdout: JSON.stringify(results, null, 2) + "\n",
        reminderEvent: anyMutated ? { mutated: true } : undefined,
        data: results,
      };
    }

    const blocks = results.map((r) => {
      const header = `=== [${r.index}] ${r.cmd} ${r.args.join(" ")} (exit ${r.exitCode}) ===`;
      const body = [r.stdout, r.stderr ? `[stderr] ${r.stderr}` : ""]
        .filter((s) => s.length > 0)
        .join("\n");
      return body ? `${header}\n${body}` : header;
    });

    return {
      exitCode: anyFailed ? EXIT_CODES.ERROR : EXIT_CODES.OK,
      stdout: blocks.join("\n\n") + "\n",
      reminderEvent: anyMutated ? { mutated: true } : undefined,
      data: results,
    };
  } catch (err) {
    return handleSearchError(err);
  }
}

export const searchCommands: Record<string, CommandHandler> = {
  grep: handleGrep,
  glob: handleGlob,
  outline: handleOutline,
  batch: handleBatch,
};

export { DEFAULT_SKIP_DIRS };
