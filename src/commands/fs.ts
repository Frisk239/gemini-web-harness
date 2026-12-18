import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES, type CliContext, type CommandHandler, type CommandResult } from "../types.js";
import {
  atomicWriteTextSync,
  decodeTextBuffer,
  FileEncodingError,
  isBinaryBuffer,
  readDecodedTextFile,
  sha256Buffer,
  type DetectedEncoding,
  type LineEnding,
} from "../utils/encoding.js";
import {
  coerceReadInput,
  countLogicalLines,
  dropTrailingHighSurrogate,
  extractFlagValue,
  getPositionalArgs,
  hasFlag,
  levenshteinDistance,
  loadJsonPayload,
  loadPayloadInput,
  semanticBoolean,
  suggestClosestNames,
  utf8Bytes,
} from "../utils/output.js";
import { PathConfinementError, resolveWorkspacePath } from "../utils/paths.js";
import {
  backupBeforeMutate,
  getReadStateEntry,
  listUndo,
  loadReadState,
  markDirtyFile,
  recordReadState,
  restoreUndo,
  saveReadState,
  type BackupTargetInput,
} from "../utils/state-store.js";

// ============================================================================
// ZCode Pre-Flight Binary/Device Guard & Token-Cap Partial View (Apache-2.0)
// ============================================================================

const UNSUPPORTED_BINARY_EXTENSIONS = new Set([
  ".7z",
  ".a",
  ".bin",
  ".bz2",
  ".class",
  ".dll",
  ".dmg",
  ".dylib",
  ".exe",
  ".gz",
  ".jar",
  ".o",
  ".pyc",
  ".rar",
  ".so",
  ".tar",
  ".tgz",
  ".wasm",
  ".zip",
]);

const POSIX_BLOCKING_DEVICE_PATHS = new Set([
  "/dev/console",
  "/dev/fd/0",
  "/dev/fd/1",
  "/dev/fd/2",
  "/dev/full",
  "/dev/random",
  "/dev/stderr",
  "/dev/stdin",
  "/dev/stdout",
  "/dev/tty",
  "/dev/urandom",
  "/dev/zero",
]);

const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

const EDIT_FRESHNESS_SUFFIX =
  " (file state is current in your context — no need to Read it back)";
const EDIT_NOTEBOOK_MESSAGE =
  "File is a Jupyter Notebook. Edit does not change .ipynb files; change the notebook JSON with a shell command or script instead.";
const EDIT_UNSUPPORTED_ENCODING_MESSAGE =
  "File is not valid UTF-8 or a supported legacy encoding (UTF-16LE, GB2312, GBK, GB18030), or it is binary. Edit and Write never convert a file's encoding on their own, so nothing was written. If the file is text, make the change with a shell command that reads and writes it in its own encoding, or ask the user whether to convert it to UTF-8 first.";
const EDIT_ESCAPE_NOTE =
  "\n(note: Edit also tried swapping \\uXXXX escapes and their characters; neither form matched, so the mismatch is likely elsewhere in old_string. Re-read the file and copy the exact surrounding text.)";
const UNICODE_ESCAPE_PATTERN = /\\u[0-9a-fA-F]{4}/u;

function preflightReadPathCheck(targetPath: string): CommandResult | undefined {
  const normalized = targetPath.replace(/\\/g, "/").trim();
  const lower = normalized.toLowerCase();
  if (POSIX_BLOCKING_DEVICE_PATHS.has(lower)) {
    return {
      exitCode: EXIT_CODES.ENCODING_OR_BINARY,
      stderr: `Error: Cannot read '${targetPath}': this path names a device or process file that this tool does not read.\n`,
    };
  }
  const baseName = path.posix.basename(normalized);
  if (WINDOWS_RESERVED_DEVICE_RE.test(baseName)) {
    return {
      exitCode: EXIT_CODES.ENCODING_OR_BINARY,
      stderr: `Error: Cannot read '${targetPath}': '${baseName}' is a reserved Windows device name.\n`,
    };
  }
  const ext = path.posix.extname(baseName).toLowerCase();
  if (ext && UNSUPPORTED_BINARY_EXTENSIONS.has(ext)) {
    return {
      exitCode: EXIT_CODES.ENCODING_OR_BINARY,
      stderr: `Error: This tool cannot read binary files. The file appears to be a binary ${ext} file. Use a skill for this file type if one is available, or a shell command or script that can read the format.\n`,
    };
  }
  return undefined;
}

/**
 * CJK-aware token estimator (~1.5 chars/token for CJK/non-ASCII, ~4 chars/token for ASCII).
 */
function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4 + nonAscii / 1.5);
}

const READ_PARTIAL_VIEW_FIT_RATIO = 0.85;
const READ_PARTIAL_VIEW_SHRINK_RATIO = 0.7;
const READ_PARTIAL_VIEW_SHRINK_STEPS = 6;

interface TokenCapPartialView {
  content: string;
  shownLines: number;
  byCharacters: boolean;
  notice: string;
}

/**
 * Ported from ZCode `packages/core/src/tool/handlers/read-text.ts` (`createTokenCapPartialView`).
 * Handles both multi-line CJK files and huge single-line minified files safely.
 */
function createTokenCapPartialView(input: {
  content: string;
  startLine: number;
  totalLines: number;
  tokenCount: number;
  maxTokens: number;
  displayPath: string;
}): TokenCapPartialView {
  const { content, startLine, totalLines, tokenCount, maxTokens, displayPath } = input;
  const lines = content.split("\n");
  const charsPerToken = Math.max(0.5, content.length / Math.max(1, tokenCount));
  const fits = (text: string) => estimateTokens(text) <= maxTokens;

  let lineCount = Math.max(
    1,
    Math.min(
      lines.length,
      Math.floor(((lines.length * maxTokens) / tokenCount) * READ_PARTIAL_VIEW_FIT_RATIO),
    ),
  );
  let view = lines.slice(0, lineCount).join("\n");
  for (let step = 0; step < READ_PARTIAL_VIEW_SHRINK_STEPS; step += 1) {
    if (fits(view) || lineCount <= 1) break;
    lineCount = Math.max(1, Math.floor(lineCount * READ_PARTIAL_VIEW_SHRINK_RATIO));
    view = lines.slice(0, lineCount).join("\n");
  }

  let byCharacters = false;
  if (!fits(view) || view.trim() === "") {
    let charCount = Math.max(1, Math.floor(maxTokens * charsPerToken * READ_PARTIAL_VIEW_FIT_RATIO));
    for (let step = 0; step < READ_PARTIAL_VIEW_SHRINK_STEPS; step += 1) {
      view = content.slice(0, charCount);
      if (fits(view)) break;
      charCount = Math.max(1, Math.floor(charCount * READ_PARTIAL_VIEW_SHRINK_RATIO));
    }
    view = dropTrailingHighSurrogate(view);
    byCharacters = true;
  }

  const shownLines = byCharacters ? Math.max(1, countLogicalLines(view)) : lineCount;
  const lastShownLine = startLine + shownLines - 1;
  const tokensDesc = `~${tokenCount} tokens, cap ${maxTokens}`;

  const notice =
    !byCharacters && lastShownLine < totalLines
      ? `[Truncated: PARTIAL view — ${displayPath}: showing lines ${startLine}-${lastShownLine} of ${totalLines} total (${tokensDesc}). Continue with: gwh read ${displayPath} --offset ${lastShownLine + 1} --limit ${shownLines}, or use \`gwh grep\` / \`gwh slices\` to inspect a specific section.]`
      : `[Truncated: PARTIAL view — ${displayPath}: showing the first ${view.length} of ${content.length} characters (${tokensDesc}); this file has very long lines and cannot be paginated by line. Use \`gwh grep\` or \`gwh slices\` to inspect a specific section.]`;

  return { content: view, shownLines, byCharacters, notice };
}

// ============================================================================
// ZCode 8-Stage Conservative Edit Matcher Cascade
// ============================================================================

type EditMatchStrategy =
  | "exact"
  | "quote_normalized"
  | "line_number_prefix_stripped"
  | "escape_normalized"
  | "unicode_escape_normalized"
  | "indentation_flexible"
  | "line_trimmed"
  | "block_anchor";

type EditMatchResult =
  | {
      status: "matched";
      actualString: string;
      strategy: EditMatchStrategy;
      candidateCount: number;
    }
  | {
      status: "ambiguous";
      strategy: EditMatchStrategy;
      candidateCount: number;
    }
  | { status: "not_found" };

const BROAD_MATCHERS = new Set<EditMatchStrategy>([
  "line_trimmed",
  "indentation_flexible",
  "block_anchor",
]);
const BLOCK_ANCHOR_MIN_SIMILARITY = 0.8;
const LEFT_SINGLE_CURLY_QUOTE = "\u2018";
const RIGHT_SINGLE_CURLY_QUOTE = "\u2019";
const LEFT_DOUBLE_CURLY_QUOTE = "\u201C";
const RIGHT_DOUBLE_CURLY_QUOTE = "\u201D";

interface Candidate {
  value: string;
  index: number;
}

function normalizeLineEndings(content: string): string {
  return content.replaceAll("\r\n", "\n");
}

function findEditMatch(input: {
  content: string;
  search: string;
  replaceAll: boolean;
}): EditMatchResult {
  const exact = collectSubstringCandidates(input.content, input.search);
  if (exact.length > 0) {
    return toMatchResult("exact", exact);
  }

  const strategies: EditMatchStrategy[] = [
    "quote_normalized",
    "line_number_prefix_stripped",
    "escape_normalized",
    "unicode_escape_normalized",
    "indentation_flexible",
    "line_trimmed",
    "block_anchor",
  ];

  for (const strategy of strategies) {
    if (input.replaceAll && BROAD_MATCHERS.has(strategy)) continue;
    const candidates = collectCandidates(strategy, input.content, input.search);
    if (candidates.length === 0) continue;
    return toMatchResult(strategy, candidates);
  }

  return { status: "not_found" };
}

function collectCandidates(
  strategy: EditMatchStrategy,
  content: string,
  search: string,
): Candidate[] {
  switch (strategy) {
    case "exact":
      return collectSubstringCandidates(content, search);
    case "quote_normalized":
      return collectNormalizedCandidates(content, search, normalizeQuotes);
    case "line_number_prefix_stripped": {
      const stripped = stripReadLineNumberPrefixes(search);
      if (stripped === null || stripped === search) return [];
      return collectSubstringCandidates(content, stripped);
    }
    case "escape_normalized": {
      const unescaped = unescapeVisibleCharacters(search);
      if (unescaped === search) return [];
      return collectSubstringCandidates(content, unescaped);
    }
    case "unicode_escape_normalized": {
      const unescaped = unescapeUnicodeCharacters(search);
      if (unescaped === search) return [];
      return collectSubstringCandidates(content, unescaped);
    }
    case "line_trimmed":
      return collectLineTrimmedCandidates(content, search);
    case "indentation_flexible":
      return collectIndentationFlexibleCandidates(content, search);
    case "block_anchor":
      return collectBlockAnchorCandidates(content, search);
  }
}

function toMatchResult(strategy: EditMatchStrategy, candidates: Candidate[]): EditMatchResult {
  const uniqueValues = [...new Set(candidates.map((c) => c.value))];
  if (uniqueValues.length !== 1) {
    return { status: "ambiguous", strategy, candidateCount: candidates.length };
  }
  return {
    status: "matched",
    actualString: uniqueValues[0] ?? "",
    strategy,
    candidateCount: candidates.length,
  };
}

function collectSubstringCandidates(content: string, search: string): Candidate[] {
  if (search.length === 0) return [];
  const candidates: Candidate[] = [];
  let pos = 0;
  while (pos <= content.length) {
    const idx = content.indexOf(search, pos);
    if (idx === -1) break;
    candidates.push({ value: search, index: idx });
    pos = idx + Math.max(search.length, 1);
  }
  return candidates;
}

function collectNormalizedCandidates(
  content: string,
  search: string,
  normalize: (v: string) => string,
): Candidate[] {
  const normalizedContent = normalize(content);
  const normalizedSearch = normalize(search);
  if (normalizedSearch.length === 0) return [];
  const candidates: Candidate[] = [];
  let pos = 0;
  while (pos <= normalizedContent.length) {
    const idx = normalizedContent.indexOf(normalizedSearch, pos);
    if (idx === -1) break;
    candidates.push({ value: content.slice(idx, idx + search.length), index: idx });
    pos = idx + Math.max(normalizedSearch.length, 1);
  }
  return candidates;
}

function stripReadLineNumberPrefixes(search: string): string | null {
  const lines = search.split("\n");
  const stripped = lines.map((line) => {
    const colonMatch = line.match(/^\d+: (.*)$/);
    if (colonMatch) return colonMatch[1] ?? "";
    const tabMatch = line.match(/^\d+\t(.*)$/);
    if (tabMatch) return tabMatch[1] ?? "";
    return null;
  });
  return stripped.every((line): line is string => line !== null) ? stripped.join("\n") : null;
}

function unescapeVisibleCharacters(search: string): string {
  return search.replace(/\\([ntr"'`\\$])/g, (match, token: string) => {
    switch (token) {
      case "n":
        return "\n";
      case "t":
        return "\t";
      case "r":
        return "\r";
      case '"':
      case "'":
      case "`":
      case "\\":
      case "$":
        return token;
      default:
        return match;
    }
  });
}

function unescapeUnicodeCharacters(search: string): string {
  return search.replace(/(\\\\)|\\u([0-9a-fA-F]{4})/g, (match, escapedBackslash, hex: string) => {
    if (escapedBackslash !== undefined) return match;
    return String.fromCharCode(Number.parseInt(hex, 16));
  });
}

function trimTrailingEmptyLine(lines: string[]): string[] {
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    return lines.slice(0, -1);
  }
  return lines;
}

function offsetForLine(lines: string[], lineIndex: number): number {
  let offset = 0;
  for (let i = 0; i < lineIndex; i += 1) {
    offset += lines[i].length + 1;
  }
  return offset;
}

function blockCandidate(lines: string[], startLine: number, lineCount: number): Candidate {
  return {
    value: lines.slice(startLine, startLine + lineCount).join("\n"),
    index: offsetForLine(lines, startLine),
  };
}

function collectLineTrimmedCandidates(content: string, search: string): Candidate[] {
  const contentLines = content.split("\n");
  const searchLines = trimTrailingEmptyLine(search.split("\n"));
  if (searchLines.length === 0) return [];
  const candidates: Candidate[] = [];
  for (let i = 0; i <= contentLines.length - searchLines.length; i += 1) {
    const block = contentLines.slice(i, i + searchLines.length);
    if (!block.every((line, offset) => line.trim() === searchLines[offset].trim())) continue;
    candidates.push(blockCandidate(contentLines, i, searchLines.length));
  }
  return candidates;
}

function removeCommonIndent(lines: string[]): string {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return lines.join("\n");
  const minIndent = Math.min(...nonEmpty.map((l) => l.match(/^[\t ]*/)?.[0].length ?? 0));
  return lines.map((l) => (l.trim().length === 0 ? l : l.slice(minIndent))).join("\n");
}

function collectIndentationFlexibleCandidates(content: string, search: string): Candidate[] {
  const contentLines = content.split("\n");
  const searchLines = trimTrailingEmptyLine(search.split("\n"));
  if (searchLines.length < 2) return [];
  const normalizedSearch = removeCommonIndent(searchLines);
  const candidates: Candidate[] = [];
  for (let i = 0; i <= contentLines.length - searchLines.length; i += 1) {
    const block = contentLines.slice(i, i + searchLines.length);
    if (removeCommonIndent(block) !== normalizedSearch) continue;
    candidates.push(blockCandidate(contentLines, i, searchLines.length));
  }
  return candidates;
}

function lineSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  const maxLen = Math.max(left.length, right.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(left, right) / maxLen;
}

function averageMiddleSimilarity(actual: string[], expected: string[]): number {
  if (actual.length <= 2) return 1;
  let total = 0;
  let count = 0;
  for (let i = 1; i < actual.length - 1; i += 1) {
    total += lineSimilarity(actual[i].trim(), expected[i].trim());
    count += 1;
  }
  return count === 0 ? 1 : total / count;
}

function collectBlockAnchorCandidates(content: string, search: string): Candidate[] {
  const contentLines = content.split("\n");
  const searchLines = trimTrailingEmptyLine(search.split("\n"));
  if (searchLines.length < 3) return [];
  const first = searchLines[0].trim();
  const last = searchLines[searchLines.length - 1].trim();
  const candidates: Candidate[] = [];
  for (let i = 0; i <= contentLines.length - searchLines.length; i += 1) {
    const block = contentLines.slice(i, i + searchLines.length);
    if (block[0].trim() !== first) continue;
    if (block[block.length - 1].trim() !== last) continue;
    if (averageMiddleSimilarity(block, searchLines) < BLOCK_ANCHOR_MIN_SIMILARITY) continue;
    candidates.push(blockCandidate(contentLines, i, searchLines.length));
  }
  return candidates;
}

function normalizeQuotes(value: string): string {
  return value
    .replaceAll(LEFT_SINGLE_CURLY_QUOTE, "'")
    .replaceAll(RIGHT_SINGLE_CURLY_QUOTE, "'")
    .replaceAll(LEFT_DOUBLE_CURLY_QUOTE, '"')
    .replaceAll(RIGHT_DOUBLE_CURLY_QUOTE, '"');
}

function isOpeningQuoteContext(chars: string[], index: number): boolean {
  if (index === 0) return true;
  const prev = chars[index - 1];
  return (
    prev === " " ||
    prev === "\t" ||
    prev === "\n" ||
    prev === "\r" ||
    prev === "(" ||
    prev === "[" ||
    prev === "{" ||
    prev === "\u2014" ||
    prev === "\u2013"
  );
}

function isLetter(value: string | undefined): boolean {
  return value !== undefined && /\p{L}/u.test(value);
}

function applyCurlyDoubleQuotes(value: string): string {
  return [...value]
    .map((ch, idx, chars) =>
      ch !== '"'
        ? ch
        : isOpeningQuoteContext(chars, idx)
          ? LEFT_DOUBLE_CURLY_QUOTE
          : RIGHT_DOUBLE_CURLY_QUOTE,
    )
    .join("");
}

function applyCurlySingleQuotes(value: string): string {
  return [...value]
    .map((ch, idx, chars) => {
      if (ch !== "'") return ch;
      if (isLetter(chars[idx - 1]) && isLetter(chars[idx + 1])) return RIGHT_SINGLE_CURLY_QUOTE;
      return isOpeningQuoteContext(chars, idx)
        ? LEFT_SINGLE_CURLY_QUOTE
        : RIGHT_SINGLE_CURLY_QUOTE;
    })
    .join("");
}

function preserveQuoteStyle(
  oldString: string,
  actualOldString: string,
  newString: string,
): string {
  if (oldString === actualOldString) return newString;
  let result = newString;
  if (
    actualOldString.includes(LEFT_DOUBLE_CURLY_QUOTE) ||
    actualOldString.includes(RIGHT_DOUBLE_CURLY_QUOTE)
  ) {
    result = applyCurlyDoubleQuotes(result);
  }
  if (
    actualOldString.includes(LEFT_SINGLE_CURLY_QUOTE) ||
    actualOldString.includes(RIGHT_SINGLE_CURLY_QUOTE)
  ) {
    result = applyCurlySingleQuotes(result);
  }
  return result;
}

function detectCommonIndent(lines: string[]): string {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return "";
  let minIndent = nonEmpty[0].match(/^[\t ]*/)?.[0] ?? "";
  for (let i = 1; i < nonEmpty.length; i += 1) {
    const cur = nonEmpty[i].match(/^[\t ]*/)?.[0] ?? "";
    if (cur.length < minIndent.length) minIndent = cur;
  }
  return minIndent;
}

function adjustReplacementIndent(
  strategy: EditMatchStrategy,
  search: string,
  actual: string,
  replacement: string,
): string {
  if (strategy !== "indentation_flexible") return replacement;
  const searchIndent = detectCommonIndent(trimTrailingEmptyLine(search.split("\n")));
  const actualIndent = detectCommonIndent(trimTrailingEmptyLine(actual.split("\n")));
  if (searchIndent === actualIndent) return replacement;
  return replacement
    .split("\n")
    .map((line) => {
      if (line.trim().length === 0) return line;
      const stripped =
        searchIndent.length > 0 && line.startsWith(searchIndent)
          ? line.slice(searchIndent.length)
          : line;
      return actualIndent + stripped;
    })
    .join("\n");
}

function normalizeReplacementForMatch(strategy: EditMatchStrategy, newString: string): string {
  return strategy === "escape_normalized" ? unescapeVisibleCharacters(newString) : newString;
}

/**
 * Ported from ZCode `packages/core/src/tool/handlers/edit.ts` (`applyEditToContent`):
 * avoids leaving stray blank lines when deleting a whole line via `new_string === ""`,
 * and avoids `$$`/`$&` special replacement tokens in `String.prototype.replace`.
 */
function applyEditToContent(
  content: string,
  oldString: string,
  newString: string,
  replaceAll: boolean,
): string {
  const replaceLiteral = (src: string, needle: string, rep: string, all: boolean): string =>
    all ? src.replaceAll(needle, () => rep) : src.replace(needle, () => rep);

  if (newString !== "") {
    return replaceLiteral(content, oldString, newString, replaceAll);
  }

  const search =
    !oldString.endsWith("\n") && content.includes(`${oldString}\n`) ? `${oldString}\n` : oldString;
  return replaceLiteral(content, search, "", replaceAll);
}

// ============================================================================
// ZCode 2-Phase All-or-Nothing Patch Parser & 4-Level Hunk Matcher
// ============================================================================

interface PatchChunk {
  oldLines: string[];
  newLines: string[];
  changeContext?: string;
  endOfFile?: boolean;
}

type ParsedPatch =
  | { type: "add"; path: string; contents: string }
  | { type: "delete"; path: string }
  | { type: "update"; path: string; movePath?: string; chunks: PatchChunk[] };

const BEGIN_MARKER = "*** Begin Patch";
const END_MARKER = "*** End Patch";
const ADD_HEADER = "*** Add File:";
const DELETE_HEADER = "*** Delete File:";
const UPDATE_HEADER = "*** Update File:";
const MOVE_HEADER = "*** Move to:";
const END_OF_FILE_MARKER = "*** End of File";

function stripHeredoc(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/^(?:cat\s+)?<<['"]?([A-Za-z0-9_]+)['"]?\s*\n([\s\S]*?)\n\1\s*$/);
  return match ? (match[2] ?? "") : input;
}

function isSectionHeader(line: string): boolean {
  return (
    line.startsWith(ADD_HEADER) ||
    line.startsWith(DELETE_HEADER) ||
    line.startsWith(UPDATE_HEADER) ||
    line.trim() === END_MARKER
  );
}

function readHeaderPath(line: string, prefix: string): string {
  const value = line.slice(prefix.length).trim();
  if (value.length === 0) throw new Error(`Missing path for ${prefix}`);
  return value;
}

function parseAddFile(
  lines: string[],
  startIndex: number,
  endIndex: number,
): { contents: string; nextIndex: number } {
  const contents: string[] = [];
  let idx = startIndex;
  while (idx < endIndex && !isSectionHeader(lines[idx] ?? "")) {
    const line = lines[idx] ?? "";
    if (!line.startsWith("+")) {
      throw new Error(`Invalid add file line: ${line}`);
    }
    contents.push(line.slice(1));
    idx += 1;
  }
  return { contents: contents.length > 0 ? `${contents.join("\n")}\n` : "", nextIndex: idx };
}

function parseUpdateChunks(
  lines: string[],
  startIndex: number,
  endIndex: number,
): { chunks: PatchChunk[]; nextIndex: number } {
  const chunks: PatchChunk[] = [];
  let idx = startIndex;
  while (idx < endIndex && !isSectionHeader(lines[idx] ?? "")) {
    const header = lines[idx] ?? "";
    if (!header.startsWith("@@")) {
      if (header.trim().length === 0) {
        idx += 1;
        continue;
      }
      throw new Error(`Invalid update hunk header: ${header}`);
    }
    const changeContext = header.slice(2).trim() || undefined;
    idx += 1;
    const oldLines: string[] = [];
    const newLines: string[] = [];
    let endOfFile = false;

    while (
      idx < endIndex &&
      !(lines[idx] ?? "").startsWith("@@") &&
      !isSectionHeader(lines[idx] ?? "")
    ) {
      const line = lines[idx] ?? "";
      if (line === END_OF_FILE_MARKER) {
        endOfFile = true;
        idx += 1;
        break;
      }
      if (line.startsWith(" ")) {
        oldLines.push(line.slice(1));
        newLines.push(line.slice(1));
      } else if (line.startsWith("-")) {
        oldLines.push(line.slice(1));
      } else if (line.startsWith("+")) {
        newLines.push(line.slice(1));
      } else {
        throw new Error(`Invalid update hunk line: ${line}`);
      }
      idx += 1;
    }

    chunks.push({ oldLines, newLines, changeContext, endOfFile });
  }
  return { chunks, nextIndex: idx };
}

function parseStructuredPatch(patchText: string): ParsedPatch[] {
  const normalized = stripHeredoc(patchText).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.trim().split("\n");
  const beginIndex = lines.findIndex((l) => l.trim() === BEGIN_MARKER);
  const endIndex = lines.findIndex((l) => l.trim() === END_MARKER);
  if (beginIndex === -1 || endIndex === -1 || beginIndex >= endIndex) {
    throw new Error("Invalid patch format: missing *** Begin Patch / *** End Patch markers.");
  }

  const sections: ParsedPatch[] = [];
  let idx = beginIndex + 1;
  while (idx < endIndex) {
    const line = lines[idx] ?? "";
    if (line.startsWith(ADD_HEADER)) {
      const targetPath = readHeaderPath(line, ADD_HEADER);
      const parsed = parseAddFile(lines, idx + 1, endIndex);
      sections.push({ type: "add", path: targetPath, contents: parsed.contents });
      idx = parsed.nextIndex;
      continue;
    }
    if (line.startsWith(DELETE_HEADER)) {
      sections.push({ type: "delete", path: readHeaderPath(line, DELETE_HEADER) });
      idx += 1;
      continue;
    }
    if (line.startsWith(UPDATE_HEADER)) {
      const targetPath = readHeaderPath(line, UPDATE_HEADER);
      let movePath: string | undefined;
      idx += 1;
      if (idx < endIndex && (lines[idx] ?? "").startsWith(MOVE_HEADER)) {
        movePath = readHeaderPath(lines[idx] ?? "", MOVE_HEADER);
        idx += 1;
      }
      const parsed = parseUpdateChunks(lines, idx, endIndex);
      sections.push({ type: "update", path: targetPath, movePath, chunks: parsed.chunks });
      idx = parsed.nextIndex;
      continue;
    }
    if (line.trim().length === 0) {
      idx += 1;
      continue;
    }
    throw new Error(`Invalid patch section header: ${line}`);
  }
  return sections;
}

type LineComparator = (actual: string, expected: string) => boolean;

function normalizePatchUnicode(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ");
}

const PATCH_COMPARATORS: LineComparator[] = [
  (a, e) => a === e,
  (a, e) => a.trimEnd() === e.trimEnd(),
  (a, e) => a.trim() === e.trim(),
  (a, e) => normalizePatchUnicode(a.trim()) === normalizePatchUnicode(e.trim()),
];

function linesMatch(
  lines: string[],
  pattern: string[],
  startIndex: number,
  compare: LineComparator,
): boolean {
  for (let offset = 0; offset < pattern.length; offset += 1) {
    if (!compare(lines[startIndex + offset] ?? "", pattern[offset] ?? "")) return false;
  }
  return true;
}

function seekSequence(lines: string[], pattern: string[], startIndex: number, eof = false): number {
  if (pattern.length === 0) return -1;
  for (const compare of PATCH_COMPARATORS) {
    if (eof) {
      const fromEnd = lines.length - pattern.length;
      if (fromEnd >= startIndex && linesMatch(lines, pattern, fromEnd, compare)) return fromEnd;
    }
    for (let i = startIndex; i <= lines.length - pattern.length; i += 1) {
      if (linesMatch(lines, pattern, i, compare)) return i;
    }
  }
  return -1;
}

function splitLogicalLines(content: string): string[] {
  const lines = content.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    return lines.slice(0, -1);
  }
  return lines;
}

function derivePatchedContent(content: string, chunks: PatchChunk[]): string {
  const originalLines = splitLogicalLines(normalizeLineEndings(content));
  const replacements: Array<[startIndex: number, oldCount: number, newLines: string[]]> = [];
  let lineIndex = 0;

  for (const chunk of chunks) {
    if (chunk.changeContext) {
      const contextIdx = seekSequence(originalLines, [chunk.changeContext], lineIndex);
      if (contextIdx === -1) {
        throw new Error(`Failed to find context '${chunk.changeContext}'`);
      }
      lineIndex = contextIdx + 1;
    }

    if (chunk.oldLines.length === 0) {
      const insertAt =
        originalLines.length > 0 && originalLines[originalLines.length - 1] === ""
          ? originalLines.length - 1
          : originalLines.length;
      replacements.push([insertAt, 0, chunk.newLines]);
      continue;
    }

    let pattern = chunk.oldLines;
    let replacement = chunk.newLines;
    let found = seekSequence(originalLines, pattern, lineIndex, chunk.endOfFile === true);
    if (found === -1 && pattern[pattern.length - 1] === "") {
      pattern = pattern.slice(0, -1);
      replacement =
        replacement[replacement.length - 1] === "" ? replacement.slice(0, -1) : replacement;
      found = seekSequence(originalLines, pattern, lineIndex, chunk.endOfFile === true);
    }

    if (found === -1) {
      throw new Error(`Failed to find expected lines:\n${chunk.oldLines.join("\n")}`);
    }
    replacements.push([found, pattern.length, replacement]);
    lineIndex = found + pattern.length;
  }

  replacements.sort((a, b) => a[0] - b[0]);
  const nextLines = [...originalLines];
  for (let i = replacements.length - 1; i >= 0; i -= 1) {
    const [startIndex, oldCount, newLines] = replacements[i];
    nextLines.splice(startIndex, oldCount, ...newLines);
  }
  if (nextLines.length === 0 || nextLines[nextLines.length - 1] !== "") {
    nextLines.push("");
  }
  return nextLines.join("\n");
}

// ============================================================================
// Compact Diff Helper
// ============================================================================

function formatSimpleDiff(displayPath: string, before: string, after: string): string {
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  let start = 0;
  while (
    start < beforeLines.length &&
    start < afterLines.length &&
    beforeLines[start] === afterLines[start]
  ) {
    start += 1;
  }
  let endBefore = beforeLines.length - 1;
  let endAfter = afterLines.length - 1;
  while (
    endBefore >= start &&
    endAfter >= start &&
    beforeLines[endBefore] === afterLines[endAfter]
  ) {
    endBefore -= 1;
    endAfter -= 1;
  }

  const ctxStart = Math.max(0, start - 2);
  const ctxEndBefore = Math.min(beforeLines.length - 1, endBefore + 2);
  const ctxEndAfter = Math.min(afterLines.length - 1, endAfter + 2);

  const out: string[] = [
    `--- a/${displayPath}`,
    `+++ b/${displayPath}`,
    `@@ -${ctxStart + 1},${Math.max(0, ctxEndBefore - ctxStart + 1)} +${ctxStart + 1},${Math.max(0, ctxEndAfter - ctxStart + 1)} @@`,
  ];
  for (let i = ctxStart; i < start; i += 1) out.push(` ${beforeLines[i]}`);
  for (let i = start; i <= endBefore; i += 1) out.push(`-${beforeLines[i]}`);
  for (let i = start; i <= endAfter; i += 1) out.push(`+${afterLines[i]}`);
  for (let i = endAfter + 1; i <= ctxEndAfter; i += 1) out.push(` ${afterLines[i]}`);
  return out.join("\n");
}

// ============================================================================
// Shared Error, Suggestion & Freshness Helpers
// ============================================================================

function handleFsError(err: unknown): CommandResult {
  if (err instanceof FileEncodingError) {
    return {
      exitCode: EXIT_CODES.ENCODING_OR_BINARY,
      stderr: `Error: ${err.message}\n`,
    };
  }
  if (err instanceof PathConfinementError) {
    return { exitCode: EXIT_CODES.ERROR, stderr: `Error: ${err.message}\n` };
  }
  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: `Error: ${err instanceof Error ? err.message : String(err)}\n`,
  };
}

/**
 * Same-stem-first filename suggestions (e.g. `foo.js` -> `foo.ts`) before Levenshtein <= 3,
 * plus explicit cwd context note (ZCode `findSimilarFilename`).
 */
function suggestMissingFile(cwd: string, absPath: string, displayPath: string): string {
  const dir = path.dirname(absPath);
  const base = path.basename(absPath);
  const stem = path.basename(base, path.extname(base)).toLowerCase();
  const cwdNote = `Note: current workspace is ${cwd}.`;

  if (!fs.existsSync(dir)) {
    return `File not found: ${displayPath}. ${cwdNote}`;
  }
  try {
    const entries = fs
      .readdirSync(dir)
      .filter((name) => name !== base)
      .sort();
    const relDir = path.dirname(displayPath);
    const formatRel = (name: string) => (relDir === "." ? name : `${relDir}/${name}`);

    const sameStem = entries.filter(
      (name) => path.basename(name, path.extname(name)).toLowerCase() === stem,
    );
    const fuzzy = suggestClosestNames(base, entries, Math.max(3, Math.floor(base.length / 2)), 5);
    const merged = [...new Set([...sameStem, ...fuzzy])].slice(0, 5);
    if (merged.length > 0) {
      return `File not found: ${displayPath}. ${cwdNote}\nDid you mean: ${merged.map(formatRel).join(", ")}?`;
    }
  } catch {
    // ignore readdir errors
  }
  return `File not found: ${displayPath}. ${cwdNote}`;
}

function checkFreshness(
  cwd: string,
  absPath: string,
  displayPath: string,
  currentBuf: Buffer,
  st: fs.Stats,
  requireRead: boolean,
): CommandResult | undefined {
  const entry = getReadStateEntry(cwd, absPath);
  if (!entry) {
    if (!requireRead) return undefined;
    return {
      exitCode: EXIT_CODES.STALE_OR_UNREAD,
      stderr: `Error: File "${displayPath}" has not been read yet. Run \`gwh read ${displayPath}\` first (or pass --force).\n`,
    };
  }
  // Strict ZCode partial-view guard: budget-truncated reads MUST NOT authorize edits without reading the target range
  if (requireRead && entry.isPartialView) {
    return {
      exitCode: EXIT_CODES.STALE_OR_UNREAD,
      stderr: `Error: Only a truncated partial view of "${displayPath}" was read. Read the specific target line range with \`gwh read ${displayPath} --offset <N> --limit <M>\` or \`gwh slices\` before modifying (or pass --force).\n`,
    };
  }
  const currentMtime = Math.floor(st.mtimeMs);
  if (currentMtime !== entry.mtimeMs || st.size !== entry.size) {
    const currentHash = sha256Buffer(currentBuf);
    if (currentHash !== entry.sha256) {
      return {
        exitCode: EXIT_CODES.STALE_OR_UNREAD,
        stderr: `Error: File "${displayPath}" changed externally since last read (stale read). Run \`gwh read ${displayPath}\` before modifying (or pass --force).\n`,
      };
    }
  }
  return undefined;
}

// ============================================================================
// Command 1: read
// ============================================================================

async function handleRead(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const valueFlags = new Set([
      "--offset",
      "--limit",
      "--length",
      "-o",
      "-l",
      "--args-file",
      "--path",
      "--file-path",
    ]);
    const positionals = getPositionalArgs(args, valueFlags);

    let targetPath: string | undefined =
      positionals[0] ?? extractFlagValue(args, "--path") ?? extractFlagValue(args, "--file-path");
    let rawOffset: unknown = extractFlagValue(args, "--offset", "-o");
    let rawLimit: unknown =
      extractFlagValue(args, "--limit", "-l") ?? extractFlagValue(args, "--length");
    let noDedup = hasFlag(args, "--no-dedup");

    if (!targetPath && (hasFlag(args, "--stdin") || extractFlagValue(args, "--args-file"))) {
      const payload = loadJsonPayload<Record<string, unknown>>(args, ctx, {
        fallbackToPipedStdin: true,
      });
      const coerced = coerceReadInput(payload);
      targetPath = coerced.path;
      if (rawOffset === undefined && coerced.offset !== undefined) rawOffset = coerced.offset;
      if (rawLimit === undefined && coerced.limit !== undefined) rawLimit = coerced.limit;
      if (coerced.noDedup !== undefined) noDedup = coerced.noDedup;
    }

    if (!targetPath) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh read <path> [--offset N] [--limit N] [--no-dedup]\n",
      };
    }

    // Pre-flight binary extension / device file guard BEFORE any disk read
    const preflightFail = preflightReadPathCheck(targetPath);
    if (preflightFail) return preflightFail;

    const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, targetPath);
    if (!fs.existsSync(absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: ${suggestMissingFile(ctx.cwd, absPath, displayPath)}\n`,
      };
    }

    const st = fs.statSync(absPath);
    if (st.isDirectory()) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: "${displayPath}" is a directory. Use \`gwh glob\` to list files.\n`,
      };
    }

    // Coerce offset/limit cleanly (ZCode input normalization: negative/zero dropped instead of failing)
    const coercedFlags = coerceReadInput({ offset: rawOffset, limit: rawLimit });
    const explicitOffset = coercedFlags.offset !== undefined;
    const explicitLimit = coercedFlags.limit !== undefined;
    const offset = coercedFlags.offset && coercedFlags.offset > 0 ? coercedFlags.offset : 1;
    const requestedLimit = coercedFlags.limit;

    // Duplicate unchanged-read 1-line stub ONLY against prior `Read` tool entries (not Write/Edit/Patch!)
    const mtimeMs = Math.floor(st.mtimeMs);
    if (!noDedup && !ctx.ptcInternal) {
      const prev = getReadStateEntry(ctx.cwd, absPath);
      if (
        prev &&
        prev.sourceTool === "Read" &&
        prev.mtimeMs === mtimeMs &&
        prev.size === st.size &&
        ((prev.isPartialView === false &&
          offset === 1 &&
          (requestedLimit === undefined || requestedLimit >= (prev.limit ?? 0))) ||
          (prev.offset === offset &&
            (requestedLimit === undefined
              ? prev.isPartialView === false
              : prev.limit === requestedLimit)))
      ) {
        return {
          exitCode: EXIT_CODES.OK,
          stdout: `[unchanged since last read: ${displayPath} (${st.size} bytes, sha256:${prev.sha256.slice(0, 12)}) — pass --no-dedup to re-read]\n`,
        };
      }
    }

    // Pre-flight size gate for huge files when no explicit range is requested (prevents OOM on huge binaries)
    const maxFileGateBytes = ctx.ptcInternal
      ? 16 * 1024 * 1024
      : Math.max(ctx.config.budgets.readDefaultMaxBytes, 256 * 1024);
    if (!explicitOffset && !explicitLimit && st.size > maxFileGateBytes * 16) {
      // Probe first 8KB for binary before failing
      const fd = fs.openSync(absPath, "r");
      try {
        const probe = Buffer.alloc(Math.min(8192, st.size));
        fs.readSync(fd, probe, 0, probe.length, 0);
        if (isBinaryBuffer(probe)) {
          return {
            exitCode: EXIT_CODES.ENCODING_OR_BINARY,
            stderr: `Error: Binary file cannot be read as text: ${displayPath} (${st.size} bytes).\n`,
          };
        }
      } finally {
        fs.closeSync(fd);
      }
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: File "${displayPath}" is very large (${st.size} bytes). Use \`gwh read ${displayPath} --offset 1 --limit 200\`, \`gwh grep\`, or \`gwh outline\` instead.\n`,
      };
    }

    const decoded = readDecodedTextFile(absPath, displayPath);
    const totalLines = countLogicalLines(decoded.text);
    const allLines = totalLines === 0 ? [] : decoded.text.split("\n").slice(0, totalLines);

    const startIdx = Math.min(offset - 1, totalLines);
    const endIdx =
      requestedLimit !== undefined
        ? Math.min(totalLines, startIdx + requestedLimit)
        : totalLines;
    const rangeLines = allLines.slice(startIdx, endIdx);
    const rangeText = rangeLines.join("\n");

    const maxTokens = ctx.ptcInternal ? 1_000_000 : ctx.config.budgets.readMaxTokens;
    const maxBytes = ctx.ptcInternal ? 16 * 1024 * 1024 : ctx.config.budgets.readDefaultMaxBytes;
    const tokenCount = estimateTokens(rangeText);
    const byteCount = utf8Bytes(rangeText);

    let finalLines = rangeLines;
    let truncatedByBudget = false;
    let partialBanner: string | undefined;

    if (!ctx.ptcInternal && (tokenCount > maxTokens || byteCount > maxBytes)) {
      const effectiveTokenCap = Math.min(maxTokens, Math.max(256, Math.floor(maxBytes / 4)));
      const partial = createTokenCapPartialView({
        content: rangeText,
        startLine: startIdx + 1,
        totalLines,
        tokenCount: Math.max(tokenCount, Math.ceil(byteCount / 4)),
        maxTokens: effectiveTokenCap,
        displayPath,
      });
      finalLines = partial.content.length === 0 ? [] : partial.content.split("\n");
      truncatedByBudget = true;
      partialBanner = partial.notice;
    }

    // Explicit offset/limit range reads are editable (`isPartialView: false`);
    // budget-truncated reads are non-editable (`isPartialView: true`) per ZCode contract.
    const isPartialView = truncatedByBudget;

    recordReadState(ctx.cwd, absPath, {
      path: displayPath,
      mtimeMs,
      size: st.size,
      sha256: decoded.sha256,
      isPartialView,
      sourceTool: "Read",
      offset: startIdx + 1,
      limit: requestedLimit ?? (truncatedByBudget ? finalLines.length : undefined),
      readAt: new Date().toISOString(),
    });

    const parts: string[] = [];
    if (partialBanner) {
      parts.push(partialBanner);
    } else if (startIdx > 0 || endIdx < totalLines) {
      const shownStart = finalLines.length > 0 ? startIdx + 1 : offset;
      const shownEnd = startIdx + finalLines.length;
      const nextHint =
        shownEnd < totalLines
          ? ` Continue with: gwh read ${displayPath} --offset ${shownEnd + 1} --limit ${requestedLimit ?? Math.max(100, finalLines.length)}`
          : "";
      parts.push(
        `[Showing lines ${shownStart}-${shownEnd} of ${totalLines} in ${displayPath} (${st.size} bytes, ${decoded.encoding}, ${decoded.eol === "\r\n" ? "CRLF" : "LF"}).${nextHint}]`,
      );
    }

    if (totalLines === 0) {
      parts.push(`(empty file: ${displayPath})`);
    } else if (finalLines.length === 0) {
      parts.push(`(offset ${offset} exceeds file length ${totalLines} in ${displayPath})`);
    } else {
      parts.push(finalLines.map((line, i) => `${startIdx + i + 1}\t${line}`).join("\n"));
    }

    return {
      exitCode: EXIT_CODES.OK,
      stdout: parts.join("\n") + "\n",
      data: {
        path: displayPath,
        startLine: startIdx + 1,
        numLines: finalLines.length,
        totalLines,
        encoding: decoded.encoding,
        eol: decoded.eol === "\r\n" ? "CRLF" : "LF",
        truncated: truncatedByBudget,
        content: finalLines.join("\n"),
      },
    };
  } catch (err) {
    return handleFsError(err);
  }
}

// ============================================================================
// Command 2: write
// ============================================================================

async function handleWrite(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const positionals = getPositionalArgs(
      args,
      new Set(["--args-file", "--content-file", "--content", "--path", "--file-path"]),
    );
    const forceFlag = hasFlag(args, "--force", "-f");
    const contentFileArg = extractFlagValue(args, "--content-file");
    const inlineContent = extractFlagValue(args, "--content");

    let targetPath: string | undefined =
      positionals[0] ?? extractFlagValue(args, "--path") ?? extractFlagValue(args, "--file-path");
    let content: string | undefined;
    let force = forceFlag;

    if (!targetPath) {
      const payload = loadJsonPayload<{
        path?: string;
        file_path?: string;
        filePath?: string;
        content?: string;
        force?: unknown;
      }>(args, ctx, { fallbackToPipedStdin: true });
      const resolvedTarget = payload.path ?? payload.file_path ?? payload.filePath;
      if (typeof resolvedTarget !== "string" || typeof payload.content !== "string") {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr:
            'Error: JSON payload for `gwh write` must include string "path" (or "file_path") and "content".\n',
        };
      }
      targetPath = resolvedTarget;
      content = payload.content;
      if (semanticBoolean(payload.force, false)) force = true;
    } else if (contentFileArg !== undefined) {
      const { absPath: srcAbs } = resolveWorkspacePath(ctx.cwd, contentFileArg);
      content = readDecodedTextFile(srcAbs, contentFileArg).text;
    } else if (inlineContent !== undefined) {
      content = inlineContent;
    } else {
      const payload = loadPayloadInput(args, ctx, { fallbackToPipedStdin: true });
      if (payload.source === "none") {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr:
            "Error: `gwh write` requires content via --stdin, --args-file <path|->, --content-file <path>, or --content <text>.\n",
        };
      }
      if (payload.source === "args-file") {
        try {
          const parsed = JSON.parse(payload.raw) as Record<string, unknown>;
          if (parsed && typeof parsed === "object" && typeof parsed.content === "string") {
            content = parsed.content;
            if (semanticBoolean(parsed.force, false)) force = true;
          } else {
            content = payload.raw;
          }
        } catch {
          content = payload.raw;
        }
      } else {
        content = payload.raw;
      }
    }

    const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, targetPath);

    let encoding: DetectedEncoding = "utf-8";
    let eol: LineEnding = "\n";

    if (fs.existsSync(absPath)) {
      const st = fs.statSync(absPath);
      if (st.isDirectory()) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Cannot write to directory "${displayPath}".\n`,
        };
      }
      const existingBuf = fs.readFileSync(absPath);
      if (!force) {
        const staleErr = checkFreshness(ctx.cwd, absPath, displayPath, existingBuf, st, true);
        if (staleErr) return staleErr;
      }
      try {
        const decoded = decodeTextBuffer(existingBuf, displayPath);
        encoding = decoded.encoding;
        eol = decoded.eol;
      } catch (err) {
        if (err instanceof FileEncodingError) {
          return {
            exitCode: EXIT_CODES.ENCODING_OR_BINARY,
            stderr: `Error: ${EDIT_UNSUPPORTED_ENCODING_MESSAGE}\n`,
          };
        }
        throw err;
      }
    }

    const backup = backupBeforeMutate(
      ctx.cwd,
      "write",
      [{ absPath, displayPath }],
      ctx.config.safety.maxUndoSteps,
    );

    const written = atomicWriteTextSync(absPath, content, encoding, eol);
    const stAfter = fs.statSync(absPath);
    recordReadState(ctx.cwd, absPath, {
      path: displayPath,
      mtimeMs: Math.floor(stAfter.mtimeMs),
      size: stAfter.size,
      sha256: written.sha256,
      isPartialView: false,
      sourceTool: "Write",
      readAt: new Date().toISOString(),
    });
    markDirtyFile(ctx.cwd, displayPath);

    const lineCount = countLogicalLines(content);
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Wrote ${displayPath} (${written.byteLength} bytes, ${lineCount} lines, ${encoding}, ${eol === "\r\n" ? "CRLF" : "LF"}, backup:${backup.id})${EDIT_FRESHNESS_SUFFIX}\n`,
      reminderEvent: { mutated: true },
      data: {
        path: displayPath,
        bytes: written.byteLength,
        lines: lineCount,
        encoding,
        eol: eol === "\r\n" ? "CRLF" : "LF",
        backupId: backup.id,
      },
    };
  } catch (err) {
    return handleFsError(err);
  }
}

// ============================================================================
// Command 3: edit
// ============================================================================

interface SingleEditSpec {
  old_string?: string;
  new_string?: string;
  oldString?: string;
  newString?: string;
  replace_all?: unknown;
  replaceAll?: unknown;
}

interface EditPayload extends SingleEditSpec {
  path?: string;
  file_path?: string;
  filePath?: string;
  edits?: SingleEditSpec[];
  force?: unknown;
  diff?: unknown;
}

async function handleEdit(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const positionals = getPositionalArgs(
      args,
      new Set(["--args-file", "--old", "--new", "--path", "--file-path"]),
    );
    let targetPath: string | undefined =
      positionals[0] ?? extractFlagValue(args, "--path") ?? extractFlagValue(args, "--file-path");
    let force = hasFlag(args, "--force", "-f");
    let showDiff = hasFlag(args, "--diff");
    const cliReplaceAll = hasFlag(args, "--replace-all");
    const cliOld = extractFlagValue(args, "--old");
    const cliNew = extractFlagValue(args, "--new");

    const edits: Array<{ oldStr: string; newStr: string; replaceAll: boolean }> = [];

    if (cliOld !== undefined && cliNew !== undefined) {
      edits.push({ oldStr: cliOld, newStr: cliNew, replaceAll: cliReplaceAll });
    } else {
      const payload = loadJsonPayload<EditPayload>(args, ctx, { fallbackToPipedStdin: true });
      const payloadPath = payload.path ?? payload.file_path ?? payload.filePath;
      if (!targetPath && typeof payloadPath === "string") targetPath = payloadPath;
      if (semanticBoolean(payload.force, false)) force = true;
      if (semanticBoolean(payload.diff, false)) showDiff = true;

      if (Array.isArray(payload.edits) && payload.edits.length > 0) {
        for (const item of payload.edits) {
          const oldStr = item.old_string ?? item.oldString;
          const newStr = item.new_string ?? item.newString;
          if (typeof oldStr !== "string" || typeof newStr !== "string") {
            return {
              exitCode: EXIT_CODES.ERROR,
              stderr: "Error: Every entry in `edits` must have string old_string and new_string.\n",
            };
          }
          edits.push({
            oldStr,
            newStr,
            replaceAll:
              semanticBoolean(item.replace_all ?? item.replaceAll, false) || cliReplaceAll,
          });
        }
      } else {
        const oldStr = payload.old_string ?? payload.oldString;
        const newStr = payload.new_string ?? payload.newString;
        if (typeof oldStr !== "string" || typeof newStr !== "string") {
          return {
            exitCode: EXIT_CODES.ERROR,
            stderr:
              'Error: Edit payload must include "old_string" and "new_string" (or "edits" array).\n',
          };
        }
        edits.push({
          oldStr,
          newStr,
          replaceAll:
            semanticBoolean(payload.replace_all ?? payload.replaceAll, false) || cliReplaceAll,
        });
      }
    }

    if (!targetPath) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          "Usage: gwh edit <path> --old <str> --new <str> [--replace-all] [--force] [--diff]\n   or: gwh edit --stdin / --args-file <path>\n",
      };
    }

    const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, targetPath);
    if (displayPath.toLowerCase().endsWith(".ipynb")) {
      return { exitCode: EXIT_CODES.ERROR, stderr: `Error: ${EDIT_NOTEBOOK_MESSAGE}\n` };
    }
    if (!fs.existsSync(absPath)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: ${suggestMissingFile(ctx.cwd, absPath, displayPath)}\n`,
      };
    }

    const st = fs.statSync(absPath);
    const buf = fs.readFileSync(absPath);
    if (!force) {
      const staleErr = checkFreshness(ctx.cwd, absPath, displayPath, buf, st, true);
      if (staleErr) return staleErr;
    }

    let decoded;
    try {
      decoded = decodeTextBuffer(buf, displayPath);
    } catch (err) {
      if (err instanceof FileEncodingError) {
        return {
          exitCode: EXIT_CODES.ENCODING_OR_BINARY,
          stderr: `Error: ${EDIT_UNSUPPORTED_ENCODING_MESSAGE}\n`,
        };
      }
      throw err;
    }

    const originalText = decoded.text;
    let working = originalText;
    const strategiesUsed: string[] = [];
    let totalReplacements = 0;

    for (let idx = 0; idx < edits.length; idx += 1) {
      const item = edits[idx];
      const normalizedOld = normalizeLineEndings(item.oldStr);
      const normalizedNew = normalizeLineEndings(item.newStr);

      if (normalizedOld.length === 0) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Edit #${idx + 1} has empty old_string. Use \`gwh write\` to create/replace files.\n`,
        };
      }
      if (normalizedOld === normalizedNew) {
        return {
          exitCode: EXIT_CODES.ERROR,
          stderr: `Error: Edit #${idx + 1} old_string and new_string are identical.\n`,
        };
      }

      const match = findEditMatch({
        content: working,
        search: normalizedOld,
        replaceAll: item.replaceAll,
      });

      if (match.status === "not_found") {
        const escapeNote = UNICODE_ESCAPE_PATTERN.test(item.oldStr) ? EDIT_ESCAPE_NOTE : "";
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error: Edit #${idx + 1} old_string not found in "${displayPath}". Re-read the file to verify exact context.${escapeNote}\n`,
        };
      }

      if (match.status === "ambiguous") {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error: Edit #${idx + 1} matched ${match.candidateCount} distinct candidates via "${match.strategy}" in "${displayPath}". Provide more surrounding context.\n`,
        };
      }

      if (!item.replaceAll && match.candidateCount > 1) {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error: Edit #${idx + 1} matched ${match.candidateCount} occurrences in "${displayPath}". Provide more surrounding context or pass --replace-all.\n`,
        };
      }

      const normalizedRep = normalizeReplacementForMatch(match.strategy, normalizedNew);
      const indentedRep = adjustReplacementIndent(
        match.strategy,
        normalizedOld,
        match.actualString,
        normalizedRep,
      );
      const finalRep = preserveQuoteStyle(normalizedOld, match.actualString, indentedRep);

      working = applyEditToContent(working, match.actualString, finalRep, item.replaceAll);
      totalReplacements += item.replaceAll ? match.candidateCount : 1;
      strategiesUsed.push(match.strategy);
    }

    const backup = backupBeforeMutate(
      ctx.cwd,
      "edit",
      [{ absPath, displayPath }],
      ctx.config.safety.maxUndoSteps,
    );

    const written = atomicWriteTextSync(absPath, working, decoded.encoding, decoded.eol);
    const stAfter = fs.statSync(absPath);
    recordReadState(ctx.cwd, absPath, {
      path: displayPath,
      mtimeMs: Math.floor(stAfter.mtimeMs),
      size: stAfter.size,
      sha256: written.sha256,
      isPartialView: false,
      sourceTool: "Edit",
      readAt: new Date().toISOString(),
    });
    markDirtyFile(ctx.cwd, displayPath);

    const strategyList = [...new Set(strategiesUsed)];
    const summary = `Edited ${displayPath} (replacements: ${totalReplacements}, strategy: ${strategyList.join(",")}, backup:${backup.id})${EDIT_FRESHNESS_SUFFIX}`;
    const out = showDiff
      ? `${summary}\n${formatSimpleDiff(displayPath, originalText, working)}\n`
      : `${summary}\n`;

    return {
      exitCode: EXIT_CODES.OK,
      stdout: out,
      reminderEvent: { mutated: true },
      data: {
        path: displayPath,
        replacements: totalReplacements,
        strategies: strategyList,
        backupId: backup.id,
      },
    };
  } catch (err) {
    return handleFsError(err);
  }
}

// ============================================================================
// Command 4: patch (2-phase all-or-nothing)
// ============================================================================

interface PlannedWrite {
  kind: "add" | "update" | "delete";
  absPath: string;
  displayPath: string;
  moveAbsPath?: string;
  moveDisplayPath?: string;
  beforeText?: string;
  afterText?: string;
  encoding: DetectedEncoding;
  eol: LineEnding;
}

async function handlePatch(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const dryRun = hasFlag(args, "--dry-run");
    const showDiff = hasFlag(args, "--diff");
    const force = hasFlag(args, "--force", "-f");

    const payload = loadPayloadInput(args, ctx, { fallbackToPipedStdin: true });
    if (payload.source === "none" || payload.raw.trim().length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          "Usage: gwh patch [--dry-run] [--diff] [--force] --stdin | --args-file <path|->\n",
      };
    }

    let sections: ParsedPatch[];
    try {
      sections = parseStructuredPatch(payload.raw);
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: ${err instanceof Error ? err.message : String(err)}\n`,
      };
    }

    if (sections.length === 0) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Error: Patch contains no file operations.\n" };
    }

    // Phase 1: Validate every file and compute every transformed content in memory
    const plan: PlannedWrite[] = [];
    for (const sec of sections) {
      const resolved = resolveWorkspacePath(ctx.cwd, sec.path);

      if (sec.type === "add") {
        if (fs.existsSync(resolved.absPath) && !force) {
          return {
            exitCode: EXIT_CODES.ERROR,
            stderr: `Error: Cannot add file that already exists: ${resolved.displayPath} (pass --force to overwrite).\n`,
          };
        }
        plan.push({
          kind: "add",
          absPath: resolved.absPath,
          displayPath: resolved.displayPath,
          beforeText: "",
          afterText: sec.contents,
          encoding: "utf-8",
          eol: "\n",
        });
        continue;
      }

      if (sec.type === "delete") {
        if (!fs.existsSync(resolved.absPath)) {
          return {
            exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
            stderr: `Error: Cannot delete missing file: ${resolved.displayPath}\n`,
          };
        }
        const st = fs.statSync(resolved.absPath);
        const buf = fs.readFileSync(resolved.absPath);
        if (!force) {
          const staleErr = checkFreshness(
            ctx.cwd,
            resolved.absPath,
            resolved.displayPath,
            buf,
            st,
            true,
          );
          if (staleErr) return staleErr;
        }
        plan.push({
          kind: "delete",
          absPath: resolved.absPath,
          displayPath: resolved.displayPath,
          encoding: "utf-8",
          eol: "\n",
        });
        continue;
      }

      // update
      if (!fs.existsSync(resolved.absPath)) {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error: ${suggestMissingFile(ctx.cwd, resolved.absPath, resolved.displayPath)}\n`,
        };
      }
      const st = fs.statSync(resolved.absPath);
      const buf = fs.readFileSync(resolved.absPath);
      if (!force) {
        const staleErr = checkFreshness(
          ctx.cwd,
          resolved.absPath,
          resolved.displayPath,
          buf,
          st,
          true,
        );
        if (staleErr) return staleErr;
      }

      const decoded = decodeTextBuffer(buf, resolved.displayPath);
      let afterText: string;
      try {
        afterText = derivePatchedContent(decoded.text, sec.chunks);
      } catch (err) {
        return {
          exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
          stderr: `Error in ${resolved.displayPath}: ${err instanceof Error ? err.message : String(err)}\n`,
        };
      }

      let moveResolved: { absPath: string; displayPath: string } | undefined;
      if (sec.movePath) {
        moveResolved = resolveWorkspacePath(ctx.cwd, sec.movePath);
        if (
          fs.existsSync(moveResolved.absPath) &&
          moveResolved.absPath !== resolved.absPath &&
          !force
        ) {
          return {
            exitCode: EXIT_CODES.ERROR,
            stderr: `Error: Move target already exists: ${moveResolved.displayPath}\n`,
          };
        }
      }

      plan.push({
        kind: "update",
        absPath: resolved.absPath,
        displayPath: resolved.displayPath,
        moveAbsPath: moveResolved?.absPath,
        moveDisplayPath: moveResolved?.displayPath,
        beforeText: decoded.text,
        afterText,
        encoding: decoded.encoding,
        eol: decoded.eol,
      });
    }

    const summaryLines: string[] = [];
    const diffBlocks: string[] = [];

    for (const op of plan) {
      if (op.kind === "add") {
        summaryLines.push(`A ${op.displayPath}`);
        if (showDiff) diffBlocks.push(formatSimpleDiff(op.displayPath, "", op.afterText ?? ""));
      } else if (op.kind === "delete") {
        summaryLines.push(`D ${op.displayPath}`);
      } else if (op.moveDisplayPath && op.moveDisplayPath !== op.displayPath) {
        summaryLines.push(`M ${op.displayPath} -> ${op.moveDisplayPath}`);
        if (showDiff) {
          diffBlocks.push(
            formatSimpleDiff(op.moveDisplayPath, op.beforeText ?? "", op.afterText ?? ""),
          );
        }
      } else {
        summaryLines.push(`M ${op.displayPath}`);
        if (showDiff) {
          diffBlocks.push(
            formatSimpleDiff(op.displayPath, op.beforeText ?? "", op.afterText ?? ""),
          );
        }
      }
    }

    if (dryRun) {
      const out = [
        "[dry-run] Patch validated successfully (no files modified):",
        ...summaryLines,
        ...(diffBlocks.length > 0 ? ["", ...diffBlocks] : []),
      ].join("\n");
      return { exitCode: EXIT_CODES.OK, stdout: out + "\n" };
    }

    // Phase 2: Atomic backup + commit
    const backupTargets: BackupTargetInput[] = [];
    for (const op of plan) {
      backupTargets.push({ absPath: op.absPath, displayPath: op.displayPath });
      if (op.moveAbsPath && op.moveDisplayPath && op.moveAbsPath !== op.absPath) {
        backupTargets.push({
          absPath: op.moveAbsPath,
          displayPath: op.moveDisplayPath,
          movedFrom: op.displayPath,
        });
      }
    }
    const backup = backupBeforeMutate(
      ctx.cwd,
      "patch",
      backupTargets,
      ctx.config.safety.maxUndoSteps,
    );

    for (const op of plan) {
      if (op.kind === "delete") {
        fs.unlinkSync(op.absPath);
        markDirtyFile(ctx.cwd, op.displayPath);
        continue;
      }

      const destAbs = op.moveAbsPath ?? op.absPath;
      const destDisplay = op.moveDisplayPath ?? op.displayPath;
      const written = atomicWriteTextSync(destAbs, op.afterText ?? "", op.encoding, op.eol);
      if (op.moveAbsPath && op.moveAbsPath !== op.absPath && fs.existsSync(op.absPath)) {
        fs.unlinkSync(op.absPath);
      }

      const stAfter = fs.statSync(destAbs);
      recordReadState(ctx.cwd, destAbs, {
        path: destDisplay,
        mtimeMs: Math.floor(stAfter.mtimeMs),
        size: stAfter.size,
        sha256: written.sha256,
        isPartialView: false,
        sourceTool: "Edit",
        readAt: new Date().toISOString(),
      });
      markDirtyFile(ctx.cwd, destDisplay);
    }

    const out = [
      ...summaryLines,
      `Patch applied (${plan.length} file(s), backup:${backup.id})${EDIT_FRESHNESS_SUFFIX}`,
      ...(diffBlocks.length > 0 ? ["", ...diffBlocks] : []),
    ].join("\n");

    return {
      exitCode: EXIT_CODES.OK,
      stdout: out + "\n",
      reminderEvent: { mutated: true },
      data: { files: summaryLines, backupId: backup.id },
    };
  } catch (err) {
    return handleFsError(err);
  }
}

// ============================================================================
// Command 5: undo
// ============================================================================

async function handleUndo(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const positionals = getPositionalArgs(args, new Set(["--steps", "--id"]));
    const sub = positionals[0];

    if (sub === "list") {
      const backups = listUndo(ctx.cwd);
      if (ctx.json) {
        return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(backups, null, 2) + "\n" };
      }
      if (backups.length === 0) {
        return { exitCode: EXIT_CODES.OK, stdout: "No undo snapshots recorded.\n" };
      }
      const lines = backups
        .slice()
        .reverse()
        .map(
          (b, idx) =>
            `${idx + 1}. ${b.id} | ${b.op} | ${b.timestamp} | ${b.files.map((f) => f.path).join(", ")}`,
        );
      return {
        exitCode: EXIT_CODES.OK,
        stdout: `Undo snapshots (${backups.length}, newest first):\n${lines.join("\n")}\n`,
      };
    }

    const rawSteps = extractFlagValue(args, "--steps");
    const id = extractFlagValue(args, "--id");
    const steps = rawSteps !== undefined ? Number.parseInt(rawSteps, 10) : 1;
    if (rawSteps !== undefined && (!Number.isFinite(steps) || steps <= 0)) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Error: --steps must be a positive integer.\n" };
    }

    const res = restoreUndo(ctx.cwd, id ? { id } : { steps });
    const rs = loadReadState(ctx.cwd);
    const touchedSet = new Set([...res.restoredFiles, ...res.deletedCreatedFiles]);
    for (const key of Object.keys(rs)) {
      if (touchedSet.has(rs[key].path)) {
        delete rs[key];
      }
    }
    saveReadState(ctx.cwd, rs);

    const lines = [
      `Undid ${res.restoredEntries.length} snapshot(s): ${res.restoredEntries.map((e) => e.id).join(", ")}`,
    ];
    if (res.restoredFiles.length > 0) {
      lines.push(`Restored: ${[...new Set(res.restoredFiles)].join(", ")}`);
    }
    if (res.deletedCreatedFiles.length > 0) {
      lines.push(`Removed newly-created: ${[...new Set(res.deletedCreatedFiles)].join(", ")}`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n" };
  } catch (err) {
    return handleFsError(err);
  }
}

// ============================================================================
// Command 6: stat
// ============================================================================

interface StatRecord {
  path: string;
  exists: boolean;
  type?: "file" | "directory" | "other";
  size?: number;
  mtime?: string;
  sha256?: string;
  lines?: number;
  binary?: boolean;
}

const STAT_MAX_LINECOUNT_BYTES = 16 * 1024 * 1024;

async function handleStat(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const positionals = getPositionalArgs(args, new Set());
    if (positionals.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh stat <path> [path2...]\n",
      };
    }

    const results: StatRecord[] = [];
    let anyMissing = false;

    for (const target of positionals) {
      const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, target);
      if (!fs.existsSync(absPath)) {
        anyMissing = true;
        results.push({ path: displayPath, exists: false });
        continue;
      }
      const st = fs.statSync(absPath);
      if (st.isDirectory()) {
        results.push({
          path: displayPath,
          exists: true,
          type: "directory",
          size: st.size,
          mtime: st.mtime.toISOString(),
        });
        continue;
      }
      if (st.isFile()) {
        const ext = path.extname(absPath).toLowerCase();
        const isKnownBinary = UNSUPPORTED_BINARY_EXTENSIONS.has(ext);
        if (st.size > STAT_MAX_LINECOUNT_BYTES || isKnownBinary) {
          // Stream hash or read small binaries safely without text-decoding huge binaries
          const buf = st.size <= STAT_MAX_LINECOUNT_BYTES ? fs.readFileSync(absPath) : undefined;
          const sha256 = buf ? sha256Buffer(buf) : undefined;
          results.push({
            path: displayPath,
            exists: true,
            type: "file",
            size: st.size,
            mtime: st.mtime.toISOString(),
            ...(sha256 ? { sha256 } : {}),
            binary: true,
          });
          continue;
        }
        const buf = fs.readFileSync(absPath);
        const sha256 = sha256Buffer(buf);
        const binary = isBinaryBuffer(buf);
        let lineCount: number | undefined;
        if (!binary) {
          try {
            const dec = decodeTextBuffer(buf, displayPath);
            lineCount = countLogicalLines(dec.text);
          } catch {
            // treat as non-text
          }
        }
        results.push({
          path: displayPath,
          exists: true,
          type: "file",
          size: st.size,
          mtime: st.mtime.toISOString(),
          sha256,
          ...(lineCount !== undefined ? { lines: lineCount } : {}),
          binary,
        });
        continue;
      }
      results.push({
        path: displayPath,
        exists: true,
        type: "other",
        size: st.size,
        mtime: st.mtime.toISOString(),
      });
    }

    const payloadData = results.length === 1 ? results[0] : results;
    if (ctx.json) {
      return {
        exitCode: anyMissing ? EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND : EXIT_CODES.OK,
        stdout: JSON.stringify(payloadData, null, 2) + "\n",
        data: payloadData,
      };
    }

    const lines = results.map((r) => {
      if (!r.exists) return `MISSING ${r.path}`;
      if (r.type === "directory") return `DIR  ${r.path} | mtime:${r.mtime}`;
      const extra = r.binary ? "binary" : `${r.lines ?? 0} lines`;
      const hashPart = r.sha256 ? ` | sha256:${r.sha256.slice(0, 16)}` : "";
      return `FILE ${r.path} | ${r.size} bytes | ${extra}${hashPart} | mtime:${r.mtime}`;
    });

    return {
      exitCode: anyMissing ? EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND : EXIT_CODES.OK,
      stdout: lines.join("\n") + "\n",
      data: payloadData,
    };
  } catch (err) {
    return handleFsError(err);
  }
}

export const fsCommands: Record<string, CommandHandler> = {
  read: handleRead,
  write: handleWrite,
  edit: handleEdit,
  patch: handlePatch,
  undo: handleUndo,
  stat: handleStat,
};
