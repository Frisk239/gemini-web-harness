import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CliContext } from "../types.js";
import { atomicWriteBufferSync } from "./encoding.js";
import { getArtifactsDir, resolveWorkspacePath, toDisplayPath } from "./paths.js";

export function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/**
 * Shared logical line counter (consistent across read, write, stat, patch, artifact, and spillover):
 * empty string -> 0 lines; trailing `\n` does NOT create a phantom extra line.
 */
export function countLogicalLines(text: string): number {
  if (text.length === 0) return 0;
  const normalized = text.replace(/\r\n/g, "\n");
  const split = normalized.split("\n");
  return split[split.length - 1] === "" ? split.length - 1 : split.length;
}

export function dropTrailingHighSurrogate(value: string): string {
  if (value.length === 0) return value;
  const last = value.charCodeAt(value.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? value.slice(0, -1) : value;
}

export function dropLeadingLowSurrogate(value: string): string {
  if (value.length === 0) return value;
  const first = value.charCodeAt(0);
  return first >= 0xdc00 && first <= 0xdfff ? value.slice(1) : value;
}

export function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(value, "utf8");
  if (buf.length <= maxBytes) return value;
  // Walk back from UTF-8 continuation bytes (10xxxxxx) to avoid splitting code points
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
}

export function truncateUtf8Tail(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(value, "utf8");
  if (buf.length <= maxBytes) return value;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) {
    start += 1;
  }
  return buf.subarray(start).toString("utf8");
}

// ============================================================================
// ZCode Middle Truncation (UTF-16 surrogate-safe + nested truncation accumulation)
// ============================================================================

const MIDDLE_TRUNCATION_MARKER_PATTERN = /\n\n\.\.\. \[(\d+) characters truncated\] \.\.\.\n\n/g;

export function truncateMiddleForModel(
  text: string,
  maxChars = 10_000,
  slackChars = 1_024,
): string {
  if (text.length <= maxChars + slackChars) return text;
  const headChars = Math.floor(maxChars / 2);
  const tailChars = maxChars - headChars;
  const head = dropTrailingHighSurrogate(text.slice(0, headChars));
  const tail = dropLeadingLowSurrogate(text.slice(text.length - tailChars));
  let truncatedChars = text.length - head.length - tail.length;
  for (const match of text
    .slice(headChars, text.length - tailChars)
    .matchAll(MIDDLE_TRUNCATION_MARKER_PATTERN)) {
    const recorded = match[1].length <= 15 ? Number(match[1]) : Number.NaN;
    if (Number.isSafeInteger(recorded) && recorded >= match[0].length) {
      truncatedChars += recorded - match[0].length;
    }
  }
  return `${head}\n\n... [${truncatedChars} characters truncated] ...\n\n${tail}`;
}

// ============================================================================
// ZCode Two-Layer Resilient Input Normalization
// ============================================================================

const TRUE_BOOLEAN_STRINGS = new Set(["true", "1", "yes", "on"]);
const FALSE_BOOLEAN_STRINGS = new Set(["false", "0", "no", "off", ""]);

export function semanticBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    return fallback;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (TRUE_BOOLEAN_STRINGS.has(normalized)) return true;
    if (FALSE_BOOLEAN_STRINGS.has(normalized)) return false;
  }
  return fallback;
}

export function extractFencedJsonCandidate(text: string): string | undefined {
  const match = text
    .trim()
    .match(/^```[ \t]*(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i);
  return match?.[1]?.trim();
}

function parseJsonStringValue(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === "string" && parsed.trim().length > 0 ? parsed.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function collectJsonObjectCandidates(text: string): string[] {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  const candidates: string[] = [trimmed];
  const stringValue = parseJsonStringValue(trimmed);
  if (stringValue) candidates.push(stringValue);
  const fenced = extractFencedJsonCandidate(trimmed);
  if (fenced) candidates.push(fenced);
  if (stringValue) {
    const fencedStringValue = extractFencedJsonCandidate(stringValue);
    if (fencedStringValue) candidates.push(fencedStringValue);
  }
  return candidates;
}

export function parseResilientJson<T>(rawText: string): T {
  const cleaned = rawText.replace(/^\uFEFF/, "").trim();
  if (cleaned.length === 0) {
    return {} as T;
  }

  for (const candidate of collectJsonObjectCandidates(cleaned)) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed === null) {
        throw new Error("JSON payload cannot be null.");
      }
      // Handle double-encoded JSON string wrapping an object or array
      if (typeof parsed === "string") {
        const inner = parsed.trim();
        if (inner.startsWith("{") || inner.startsWith("[")) {
          try {
            const innerParsed = JSON.parse(inner) as unknown;
            if (innerParsed !== null && typeof innerParsed === "object") {
              return innerParsed as T;
            }
          } catch {
            // fall through
          }
        }
      }
      if (typeof parsed === "object") {
        return parsed as T;
      }
    } catch {
      // Try next candidate
    }
  }

  // Last resort: extract outermost {...} or [...] slice
  const firstObj = cleaned.indexOf("{");
  const lastObj = cleaned.lastIndexOf("}");
  if (firstObj >= 0 && lastObj > firstObj) {
    try {
      return JSON.parse(cleaned.slice(firstObj, lastObj + 1)) as T;
    } catch {
      // fall through
    }
  }
  const firstArr = cleaned.indexOf("[");
  const lastArr = cleaned.lastIndexOf("]");
  if (firstArr >= 0 && lastArr > firstArr) {
    try {
      return JSON.parse(cleaned.slice(firstArr, lastArr + 1)) as T;
    } catch {
      // fall through
    }
  }

  // Surface standard JSON.parse error message
  return JSON.parse(cleaned) as T;
}

export interface CoercedReadInput {
  path?: string;
  offset?: number;
  limit?: number;
  noDedup?: boolean;
}

/**
 * Coerces common model-generated Read inputs (`file_path`/`filePath`, `length` -> `limit`,
 * `"[50]"` / `[50]` / `"50"` -> `50`, drops non-positive `limit` / negative `offset`).
 * Ported from ZCode `packages/contracts/src/tools/read.ts`.
 */
export function coerceReadInput(input: unknown): CoercedReadInput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return {};
  }
  const next: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const key of ["offset", "limit", "length"]) {
    const val = next[key];
    if (Array.isArray(val) && val.length === 1) next[key] = val[0];
  }
  for (const key of ["offset", "limit", "length"]) {
    const val = next[key];
    if (typeof val === "string" && /^[-+]?\d+(\.\d+)?$/.test(val.trim())) {
      next[key] = Number(val.trim());
    }
  }
  const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  if (isNum(next.offset) && next.offset < 0) delete next.offset;
  if (isNum(next.limit) && next.limit <= 0) delete next.limit;
  if ("length" in next) {
    if (!("limit" in next) && isNum(next.length) && next.length > 0) {
      next.limit = next.length;
    }
    delete next.length;
  }

  const rawPath = next.path ?? next.file_path ?? next.filePath;
  return {
    path: typeof rawPath === "string" ? rawPath : undefined,
    offset: isNum(next.offset) ? Math.floor(next.offset) : undefined,
    limit: isNum(next.limit) ? Math.floor(next.limit) : undefined,
    noDedup:
      next.noDedup !== undefined || next.no_dedup !== undefined
        ? semanticBoolean(next.noDedup ?? next.no_dedup, false)
        : undefined,
  };
}

export function levenshteinDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;

  let prev = new Array<number>(right.length + 1);
  let curr = new Array<number>(right.length + 1);
  for (let j = 0; j <= right.length; j += 1) prev[j] = j;

  for (let i = 1; i <= left.length; i += 1) {
    curr[0] = i;
    const lc = left.charCodeAt(i - 1);
    for (let j = 1; j <= right.length; j += 1) {
      const cost = lc === right.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[right.length];
}

export function suggestClosestNames(
  target: string,
  candidates: readonly string[],
  maxDistance = 3,
  maxResults = 5,
): string[] {
  const lower = target.toLowerCase();
  const scored: Array<{ name: string; dist: number }> = [];
  for (const cand of candidates) {
    const dist = levenshteinDistance(lower, cand.toLowerCase());
    if (dist <= maxDistance) {
      scored.push({ name: cand, dist });
    }
  }
  scored.sort((a, b) => a.dist - b.dist || a.name.localeCompare(b.name));
  return scored.slice(0, maxResults).map((s) => s.name);
}

function cutMiddleString(value: string, maxChars: number): { value: string; cut: boolean } {
  if (value.length <= maxChars) return { value, cut: false };
  // Never cut short atomic tokens without whitespace (URLs, IDs, paths) up to 160 chars
  if (value.length <= 160 && !/\s/.test(value)) {
    return { value, cut: false };
  }
  const keep = Math.max(16, Math.floor((maxChars - 24) / 2));
  const omitted = value.length - keep * 2;
  if (omitted <= 12) return { value, cut: false };
  return {
    value: `${value.slice(0, keep)}…[${omitted} chars cut]…${value.slice(value.length - keep)}`,
    cut: true,
  };
}

interface ShortenLimits {
  maxStringChars: number;
  maxArrayItems: number;
  maxObjectKeys: number;
  maxDepth: number;
}

interface ShortenStats {
  cutStrings: number;
  omittedItems: number;
  omittedKeys: number;
  collapsedValues: number;
}

function transformJsonForShorten(
  node: unknown,
  limits: ShortenLimits,
  stats: ShortenStats,
  depth = 0,
): unknown {
  if (node === null || typeof node === "boolean" || typeof node === "number") {
    return node;
  }
  if (typeof node === "string") {
    const res = cutMiddleString(node, limits.maxStringChars);
    if (res.cut) stats.cutStrings += 1;
    return res.value;
  }
  if (Array.isArray(node)) {
    if (depth >= limits.maxDepth) {
      stats.collapsedValues += 1;
      return `[array of ${node.length} items]`;
    }
    if (node.length <= limits.maxArrayItems) {
      return node.map((item) => transformJsonForShorten(item, limits, stats, depth + 1));
    }
    const keepHead = Math.max(1, Math.ceil(limits.maxArrayItems / 2));
    const keepTail = Math.max(1, limits.maxArrayItems - keepHead);
    const omittedStart = keepHead;
    const omittedEnd = node.length - keepTail - 1;
    const omittedCount = omittedEnd - omittedStart + 1;
    stats.omittedItems += omittedCount;
    return [
      ...node
        .slice(0, keepHead)
        .map((item) => transformJsonForShorten(item, limits, stats, depth + 1)),
      `…[${omittedCount} items omitted: index ${omittedStart}–${omittedEnd}]…`,
      ...node
        .slice(node.length - keepTail)
        .map((item) => transformJsonForShorten(item, limits, stats, depth + 1)),
    ];
  }
  if (typeof node === "object") {
    const entries = Object.entries(node as Record<string, unknown>);
    if (depth >= limits.maxDepth) {
      stats.collapsedValues += 1;
      return `[object with ${entries.length} keys]`;
    }
    const out: Record<string, unknown> = {};
    if (entries.length <= limits.maxObjectKeys) {
      for (const [k, v] of entries) {
        out[k] = transformJsonForShorten(v, limits, stats, depth + 1);
      }
      return out;
    }
    const keepHead = Math.max(1, Math.ceil(limits.maxObjectKeys / 2));
    const keepTail = Math.max(1, limits.maxObjectKeys - keepHead);
    const omittedCount = entries.length - keepHead - keepTail;
    stats.omittedKeys += omittedCount;
    for (const [k, v] of entries.slice(0, keepHead)) {
      out[k] = transformJsonForShorten(v, limits, stats, depth + 1);
    }
    out["…"] = `[${omittedCount} keys omitted]`;
    for (const [k, v] of entries.slice(entries.length - keepTail)) {
      out[k] = transformJsonForShorten(v, limits, stats, depth + 1);
    }
    return out;
  }
  return String(node);
}

export interface ShortenedJsonResult {
  text: string;
  shortened: boolean;
  isJson: boolean;
  summary?: string;
}

export function shortenStructuredJson(rawText: string, budgetBytes: number): ShortenedJsonResult {
  if (utf8Bytes(rawText) <= budgetBytes) {
    return { text: rawText, shortened: false, isJson: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      text: truncateUtf8(rawText, budgetBytes),
      shortened: true,
      isJson: false,
    };
  }

  const presets: ShortenLimits[] = [
    { maxStringChars: 240, maxArrayItems: 1000, maxObjectKeys: 1000, maxDepth: 12 },
    { maxStringChars: 96, maxArrayItems: 1000, maxObjectKeys: 1000, maxDepth: 12 },
    { maxStringChars: 64, maxArrayItems: 12, maxObjectKeys: 1000, maxDepth: 10 },
    { maxStringChars: 48, maxArrayItems: 6, maxObjectKeys: 20, maxDepth: 8 },
    { maxStringChars: 48, maxArrayItems: 2, maxObjectKeys: 8, maxDepth: 4 },
  ];

  for (const limits of presets) {
    const stats: ShortenStats = {
      cutStrings: 0,
      omittedItems: 0,
      omittedKeys: 0,
      collapsedValues: 0,
    };
    const transformed = transformJsonForShorten(parsed, limits, stats);
    const rendered = JSON.stringify(transformed, null, 2);
    if (utf8Bytes(rendered) <= budgetBytes) {
      const parts: string[] = [];
      if (stats.cutStrings > 0) parts.push(`${stats.cutStrings} long strings middle-cut`);
      if (stats.omittedItems > 0) parts.push(`${stats.omittedItems} array items elided`);
      if (stats.omittedKeys > 0) parts.push(`${stats.omittedKeys} object keys omitted`);
      if (stats.collapsedValues > 0) parts.push(`${stats.collapsedValues} nested values collapsed`);
      return {
        text: rendered,
        shortened: true,
        isJson: true,
        summary: parts.length > 0 ? parts.join(", ") : "structured JSON compacted",
      };
    }
  }

  const indented = JSON.stringify(parsed, null, 2);
  return {
    text: truncateUtf8(indented, budgetBytes),
    shortened: true,
    isJson: true,
    summary: "head truncated after structured shortening exceeded budget",
  };
}

export interface SpilledArtifactResult {
  artifactId: string;
  artifactPath: string;
  displayPath: string;
  totalBytes: number;
  output: string;
}

export function spillOutputToArtifact(
  cwd: string,
  kind: string,
  content: string,
  previewBytes = 2048,
): SpilledArtifactResult {
  const artifactsDir = getArtifactsDir(cwd);
  fs.mkdirSync(artifactsDir, { recursive: true });

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = crypto.randomBytes(3).toString("hex");
  const safeKind = kind.replace(/[^a-zA-Z0-9_-]/g, "_");

  let savedText = content;
  let ext = "txt";
  let isJson = false;
  try {
    const trimmed = content.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      const parsed = JSON.parse(trimmed);
      savedText = JSON.stringify(parsed, null, 2) + "\n";
      ext = "json";
      isJson = true;
    }
  } catch {
    // plain text
  }

  const artifactId = `${safeKind}-${ts}-${rand}`;
  const artifactPath = path.join(artifactsDir, `${artifactId}.${ext}`);
  atomicWriteBufferSync(artifactPath, Buffer.from(savedText, "utf8"));

  const displayPath = toDisplayPath(cwd, artifactPath);
  const totalBytes = utf8Bytes(savedText);
  const totalLines = countLogicalLines(savedText);

  let preview: string;
  let previewNote = `first ${previewBytes} bytes`;
  if (isJson) {
    const shortened = shortenStructuredJson(savedText, previewBytes);
    preview = shortened.text;
    if (shortened.summary) previewNote = shortened.summary;
  } else {
    preview = truncateUtf8(savedText, previewBytes);
  }

  const output = [
    `<persisted-output id="${artifactId}" path="${displayPath}" bytes="${totalBytes}" lines="${totalLines}">`,
    `Output exceeded inline budget (${totalBytes} bytes, ${totalLines} lines). Full output saved to ${displayPath} (${previewNote}).`,
    `Read more via: gwh artifact read ${artifactId} --offset 1 --limit 120`,
    `--- preview ---`,
    preview,
    `</persisted-output>`,
  ].join("\n");

  return { artifactId, artifactPath, displayPath, totalBytes, output };
}

export function formatErrorWithHeadTail(
  text: string,
  headBytes = 5 * 1024,
  tailBytes = 5 * 1024,
): string {
  const totalBytes = utf8Bytes(text);
  if (totalBytes <= headBytes + tailBytes + 64) {
    return text;
  }
  const head = dropTrailingHighSurrogate(truncateUtf8(text, headBytes));
  const tail = dropLeadingLowSurrogate(truncateUtf8Tail(text, tailBytes));
  let omittedChars = Math.max(0, text.length - head.length - tail.length);
  const middle = text.slice(head.length, text.length - tail.length);
  for (const match of middle.matchAll(/\.\.\. \[(\d+) characters truncated\] \.\.\./g)) {
    const recorded = match[1].length <= 15 ? Number(match[1]) : Number.NaN;
    if (Number.isSafeInteger(recorded) && recorded >= match[0].length) {
      omittedChars += recorded - match[0].length;
    }
  }
  return `${head}\n... [${omittedChars} characters truncated] ...\n${tail}`;
}

export function readStdinText(ctx: CliContext): string {
  if (ctx.stdinText !== undefined) {
    return ctx.stdinText;
  }
  if (process.stdin.isTTY) {
    return "";
  }
  const raw = fs.readFileSync(0, "utf8");
  ctx.stdinText = raw;
  return raw;
}

export function extractFlagValue(
  args: readonly string[],
  longFlag: string,
  shortFlag?: string,
): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === longFlag || (shortFlag && arg === shortFlag)) {
      return args[i + 1];
    }
    if (arg.startsWith(`${longFlag}=`)) {
      return arg.slice(longFlag.length + 1);
    }
  }
  return undefined;
}

export function extractAllFlagValues(
  args: readonly string[],
  longFlag: string,
  shortFlag?: string,
): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === longFlag || (shortFlag && arg === shortFlag)) {
      if (i + 1 < args.length) {
        values.push(args[i + 1]);
        i += 1;
      }
    } else if (arg.startsWith(`${longFlag}=`)) {
      values.push(arg.slice(longFlag.length + 1));
    }
  }
  return values;
}

export function hasFlag(args: readonly string[], longFlag: string, shortFlag?: string): boolean {
  return args.some((a) => a === longFlag || (shortFlag !== undefined && a === shortFlag));
}

export function getPositionalArgs(
  args: readonly string[],
  valueFlags: ReadonlySet<string>,
): string[] {
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    positionals.push(arg);
  }
  return positionals;
}

export interface PayloadInputResult {
  raw: string;
  source: "stdin" | "args-file" | "none";
}

/**
 * Unified payload loader for Windows PowerShell 5.1 quoting safety:
 * supports `--args-file <path|->` and `--stdin` (or piped non-TTY stdin when fallbackToPipedStdin=true).
 */
export function loadPayloadInput(
  args: readonly string[],
  ctx: CliContext,
  options?: { fallbackToPipedStdin?: boolean },
): PayloadInputResult {
  const argsFile = extractFlagValue(args, "--args-file");
  if (argsFile !== undefined) {
    if (argsFile === "-") {
      return { raw: readStdinText(ctx).replace(/^\uFEFF/, ""), source: "stdin" };
    }
    const { absPath } = resolveWorkspacePath(ctx.cwd, argsFile);
    if (!fs.existsSync(absPath)) {
      throw new Error(`--args-file not found: ${argsFile}`);
    }
    const raw = fs.readFileSync(absPath, "utf8").replace(/^\uFEFF/, "");
    return { raw, source: "args-file" };
  }

  if (hasFlag(args, "--stdin")) {
    return { raw: readStdinText(ctx).replace(/^\uFEFF/, ""), source: "stdin" };
  }

  if (options?.fallbackToPipedStdin && !process.stdin.isTTY) {
    const raw = readStdinText(ctx).replace(/^\uFEFF/, "");
    if (raw.length > 0) {
      return { raw, source: "stdin" };
    }
  }

  return { raw: "", source: "none" };
}

export function loadJsonPayload<T>(
  args: readonly string[],
  ctx: CliContext,
  options?: { fallbackToPipedStdin?: boolean },
): T {
  const payload = loadPayloadInput(args, ctx, options);
  if (payload.source === "none" || payload.raw.trim().length === 0) {
    throw new Error("Expected JSON payload via --stdin or --args-file <path|->.");
  }
  try {
    return parseResilientJson<T>(payload.raw);
  } catch (err) {
    throw new Error(
      `Invalid JSON payload from ${payload.source}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
