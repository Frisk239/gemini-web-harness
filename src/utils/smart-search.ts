/**
 * Smart search utilities: 4-bucket symbol classifier, enclosing block expansion,
 * 4-way related file resolver (Imports, Imported by, Tests, Git co-change),
 * and subsequence fuzzy path ranker.
 *
 * Ported from agy-fast (MIT License): dist/mcp-server.mjs L7990-8943.
 */

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { sliceSafeChars } from "./budget.js";
import { isBinaryBuffer } from "./encoding.js";
import { isPathInside, resolveWorkspacePath, toDisplayPath } from "./paths.js";
import type { CodeSymbol } from "./symbols.js";

// ============================================================================
// Fuzzy Path Ranking
// ============================================================================

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 127) return false;
  }
  return true;
}

function isWordBoundaryAt(rawTarget: string, idx: number): boolean {
  const next = idx + 1 < rawTarget.length ? rawTarget.charCodeAt(idx + 1) : 0;
  const nextIsWord =
    (next >= 97 && next <= 122) || (next >= 65 && next <= 90) || (next >= 48 && next <= 57);
  if (!nextIsWord) return false;
  if (idx <= 0) return true;
  const prev = rawTarget.charCodeAt(idx - 1);
  if (prev === 47 || prev === 45 || prev === 95 || prev === 46 || prev === 32) {
    return true;
  }
  const cur = rawTarget.charCodeAt(idx);
  return prev >= 97 && prev <= 122 && cur >= 65 && cur <= 90;
}

function findContiguousIndex(haystack: readonly string[], needle: readonly string[]): number {
  if (needle.length === 0) return 0;
  if (needle.length > haystack.length) return -1;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function subsequenceCost(needle: string, haystack: string): number | undefined {
  if (!needle) return 2147483647;
  if (isAscii(needle) && isAscii(haystack)) {
    const query2 = needle.toLowerCase();
    const lowered2 = haystack.toLowerCase();
    const contiguousAt2 = lowered2.indexOf(query2);
    if (contiguousAt2 >= 0) {
      return contiguousAt2 === 0 ? -100 : -60 + Math.min(25, contiguousAt2);
    }
    const qLen = query2.length;
    const hLen = lowered2.length;
    let bestCost: number | undefined;
    let searchFrom = 0;
    let attempts = 0;
    while (searchFrom <= hLen - qLen && attempts < 64) {
      const startPos = lowered2.indexOf(query2[0], searchFrom);
      if (startPos < 0 || startPos > hLen - qLen) break;
      attempts++;
      searchFrom = startPos + 1;
      let cursor2 = startPos + 1;
      let prevMatch = startPos;
      let consecutiveHits = 0;
      let boundaryHits = isWordBoundaryAt(haystack, startPos) ? 1 : 0;
      let failed = false;
      for (let i = 1; i < qLen; i++) {
        const targetCode = query2.charCodeAt(i);
        while (cursor2 < hLen && lowered2.charCodeAt(cursor2) !== targetCode) cursor2++;
        if (cursor2 === hLen) {
          failed = true;
          break;
        }
        if (cursor2 === prevMatch + 1) {
          consecutiveHits++;
        } else if (isWordBoundaryAt(haystack, cursor2)) {
          boundaryHits++;
        }
        prevMatch = cursor2;
        cursor2++;
      }
      if (failed) break;
      const gapPenalty = Math.max(0, prevMatch - startPos + 1 - qLen) * 2;
      const bonus = (startPos === 0 ? 8 : 0) + Math.min(24, consecutiveHits * 6 + boundaryHits * 5);
      const cost = Math.max(-30, gapPenalty - bonus);
      if (bestCost === undefined || cost < bestCost) {
        bestCost = cost;
      }
    }
    return bestCost;
  }
  const lowered = [...haystack.toLowerCase()];
  const query = [...needle.toLowerCase()];
  const contiguousAt = findContiguousIndex(lowered, query);
  if (contiguousAt >= 0) {
    return contiguousAt === 0 ? -100 : -60 + Math.min(25, contiguousAt);
  }
  let cursor = 0;
  let last = -1;
  for (const ch of query) {
    while (cursor < lowered.length && lowered[cursor] !== ch) cursor++;
    if (cursor === lowered.length) return undefined;
    last = cursor++;
  }
  let backCursor = last;
  let first = last;
  for (let i = query.length - 1; i >= 0; i--) {
    const ch = query[i];
    while (backCursor >= 0 && lowered[backCursor] !== ch) backCursor--;
    first = backCursor--;
  }
  return Math.max(0, last - first + 1 - query.length) - (first === 0 ? 20 : 0);
}

function scoreSubsequence(query: string, target: string): number {
  const cost = subsequenceCost(query, target);
  return cost === undefined ? -1 : Math.max(1, 1000 - cost);
}

interface FuzzyToken {
  raw: string;
  lower: string;
  hasSlash: boolean;
}

function prepareFuzzyTokens(query: string): FuzzyToken[] {
  const trimmed = query.trim().replace(/\\/g, "/");
  if (!trimmed) return [];
  return trimmed
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => ({
      raw,
      lower: raw.toLowerCase(),
      hasSlash: raw.includes("/"),
    }));
}

function scorePreparedTokens(tokens: readonly FuzzyToken[], candidatePosix: string): number {
  if (tokens.length === 0) return -1;
  const slashIdx = candidatePosix.lastIndexOf("/");
  const basename = slashIdx === -1 ? candidatePosix : candidatePosix.slice(slashIdx + 1);
  const lowerBase = basename.toLowerCase();
  let totalScore = 0;
  for (const tok of tokens) {
    const fullScore = scoreSubsequence(tok.raw, candidatePosix);
    if (fullScore < 0) return -1;
    const baseScore = !tok.hasSlash ? scoreSubsequence(tok.raw, basename) : -1;
    totalScore += baseScore >= 0 ? Math.max(fullScore, baseScore + 45) : fullScore;
    if (lowerBase === tok.lower) totalScore += 60;
  }
  return totalScore;
}

export interface FuzzyPathMatch {
  path: string;
  score: number;
}

export function rankFuzzyPaths(
  query: string,
  candidates: readonly string[],
  maxResults: number,
): { matches: FuzzyPathMatch[]; totalMatched: number } {
  const tokens = prepareFuzzyTokens(query);
  if (tokens.length === 0) return { matches: [], totalMatched: 0 };
  const scored: FuzzyPathMatch[] = [];
  for (const candidate of candidates) {
    const score = scorePreparedTokens(tokens, candidate);
    if (score >= 0) scored.push({ path: candidate, score });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.path.length - b.path.length ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  return {
    matches: scored.slice(0, maxResults),
    totalMatched: scored.length,
  };
}

// ============================================================================
// Symbol Classification & Enclosing Block Expansion
// ============================================================================

export type SymbolBucket = "definitions" | "exports/imports" | "usages" | "tests/comments";

export const SYMBOL_BUCKETS: readonly SymbolBucket[] = [
  "definitions",
  "exports/imports",
  "usages",
  "tests/comments",
];

export interface SearchLineMatch {
  lineNumber: number;
  text: string;
  isMatch: boolean;
}

export interface SearchFileMatches {
  file: string;
  lines: SearchLineMatch[];
}

export interface BudgetedSection {
  text: string;
  customFit?: (charBudget: number, byteBudget: number) => string | null;
}

const MAX_ENCLOSING_FILES = 20;
const MAX_ENCLOSING_CONCURRENCY = 6;
const MAX_ENC_LINES = 40;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const SYMBOL_SCAN_CAP = 200;
const SYMBOL_CAP_NO_DEFS_NOTE =
  "[note: 200-match cap reached with 0 definitions found — narrow path/glob to locate definitions]";

const TEST_PATH_RE =
  /(?:^|\/)(?:test|tests|__tests__|spec|specs)\/|\.(?:test|spec)\.[^.]+$|(?:^|\/)test_[^/]+\.py$|_test\.go$/i;
const C_EXTS = new Set([
  ".java",
  ".kt",
  ".kts",
  ".cs",
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".h",
  ".hh",
  ".hpp",
  ".hxx",
  ".m",
  ".mm",
  ".swift",
]);
const JS_TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const STMT_KW_RE =
  /^(?:return|throw|await|yield|new|delete|typeof|case|else|raise|assert|del|go|defer|package|import|from|export|if|for|while|switch|catch|with)\b/;
const CTRL_KW_RE = /^(?:if|for|while|switch|catch|with)$/;

const bLen = (s: string): number => Buffer.byteLength(s, "utf8");
export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const buildSymbolRegexPattern = (sym: string): string =>
  `${/^[A-Za-z0-9_]/.test(sym) ? "\\b" : ""}${escapeRegExp(sym)}${/[A-Za-z0-9_]$/.test(sym) ? "\\b" : ""}`;
export const isTestFilePath = (rel: string): boolean => TEST_PATH_RE.test(rel);
const isCommentLine = (t: string): boolean =>
  t.startsWith("//") || t.startsWith("/*") || t.startsWith("*") || t.startsWith("#");

export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, Math.trunc(concurrency)), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        await worker(items[idx]);
      }
    }),
  );
}

export function createSymbolClassifier(
  symbol: string,
  caseSensitive = true,
): (rel: string, line: string) => SymbolBucket {
  const fl = caseSensitive ? "" : "i";
  const s = buildSymbolRegexPattern(symbol);
  const mod =
    "(?:public|private|protected|internal|static|final|abstract|sealed|partial|readonly|virtual|override|async|synchronized|inline|constexpr|explicit|extern|friend|get|set)";
  const impExpRe = new RegExp(
    `^(?:import\\b|export\\s+(?:type\\s+)?\\{|export\\s+\\*|export\\s+default\\s+${s}(?![A-Za-z0-9_$])|from\\s+\\S+\\s+import\\b|(?:pub(?:\\([^)]*\\))?\\s+)?use\\s+|(?:module\\.)?exports(?:\\.[A-Za-z0-9_$]+)?\\s*=)|\\brequire\\s*\\(`,
    fl,
  );
  const defRes = [
    `^(?:export\\s+(?:default\\s+)?)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:function\\s*\\*?|class|interface|type|(?:const\\s+)?enum|namespace)\\s+${s}(?=\\s|[<(={:;]|$)`,
    `^(?:export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+${s}\\s*(?::[^=]+)?=(?!=)`,
    `^(?:${mod}\\s+)+\\*?${s}\\s*(?:<[^>]*>)?\\s*\\(`,
    `^(?:(?:async\\s+)?def\\s+${s}\\s*\\(|class\\s+${s}\\s*(?:\\(|:))`,
    `^(?:func\\s+(?:\\([^)]*\\)\\s*)?${s}\\s*(?:\\[[^\\]]*\\])?\\s*\\(|type\\s+${s}(?=\\s|\\[|$))`,
    `^(?:pub(?:\\([^)]*\\))?\\s+)?(?:default\\s+)?(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern(?:\\s+"[^"]*")?\\s+)?(?:fn|struct|enum|trait|type|mod|macro_rules!)\\s+${s}(?=\\s|[<({:;!]|$)`,
    `^(?:(?:${mod}|template\\s*<[^>]*>)\\s+)*(?:class|interface|struct|enum|record)\\s+${s}(?=\\s|[<:{;]|$)`,
    `^${mod}\\s+[A-Za-z0-9_:<>,\\s*&[\\]?~]+\\s+(?:[A-Za-z_][A-Za-z0-9_:]*::)?${s}\\s*(?:<[^>]*>)?\\s*\\(`,
  ].map((p) => new RegExp(p, fl));
  const bareMethodRe = new RegExp(
    `^\\*?${s}\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)\\s*(?::[^{;]+)?\\s*\\{`,
    fl,
  );
  const cMethodRe = new RegExp(
    `^[A-Za-z_~][A-Za-z0-9_:<>,\\s*&[\\]?]*\\s+(?:[A-Za-z_][A-Za-z0-9_:]*::)?${s}\\s*(?:<[^>]*>)?\\s*\\(`,
    fl,
  );
  const isCtrl = CTRL_KW_RE.test(symbol);
  return (rel, line) => {
    const t = line.trim();
    if (!t || isCommentLine(t) || isTestFilePath(rel)) return "tests/comments";
    if (impExpRe.test(t)) return "exports/imports";
    if (defRes.some((re) => re.test(t)) || (!isCtrl && bareMethodRe.test(t))) return "definitions";
    if (
      C_EXTS.has(path.posix.extname(rel).toLowerCase()) &&
      !STMT_KW_RE.test(t) &&
      cMethodRe.test(t)
    ) {
      return "definitions";
    }
    return "usages";
  };
}

interface RenderableItem {
  bucket?: SymbolBucket;
  file: string;
  body: string;
  compactBody?: string;
  shrinkPrefix?: string;
  shrinkText?: string;
  hitCount: number;
}

function shrinkLine(prefix: string, text: string, maxC: number, maxB: number): string | null {
  const ac = maxC - prefix.length;
  const ab = maxB - bLen(prefix);
  if (ac < 12 || ab < 12) return null;
  let w = Math.min(text.length, Math.max(8, Math.min(ac, ab) - 3));
  for (let i = 0; i < 6; i++) {
    const c = `${prefix}${sliceSafeChars(text, w)}${w < text.length ? "..." : ""}`;
    const cb = bLen(c);
    if (c.length <= maxC && cb <= maxB) return c;
    w = Math.floor(w * Math.min(ac / c.length, ab / cb)) - 2;
    if (w < 8) break;
  }
  return null;
}

function capBucketedItems(
  items: readonly RenderableItem[],
  maxHits: number,
  unit: "hits" | "blocks",
): { kept: RenderableItem[]; omNonTest: number; omTest: number } {
  const kept: RenderableItem[] = [];
  let keptHits = 0;
  let omNonTest = 0;
  let omTest = 0;
  for (const it of items) {
    if (keptHits < maxHits) {
      kept.push(it);
      keptHits += it.hitCount;
    } else if (it.bucket === "tests/comments") omTest += it.hitCount;
    else omNonTest += unit === "hits" ? it.hitCount : 1;
  }
  return { kept, omNonTest, omTest };
}

function createBudgetedRenderer(
  header: string,
  items: readonly RenderableItem[],
  bucketed: boolean,
  unit: "hits" | "blocks",
  baseOmNonTest: number,
  baseOmTest: number,
  scanTruncated: boolean,
  budgetExceeded: boolean,
  leadNote?: string,
  extraFooterNote?: string,
): BudgetedSection {
  if (items.length === 0) {
    return {
      text: `${header}\n${budgetExceeded ? "(no matches before scan budget reached — narrow 'path' or 'glob')" : "(no matches)"}`,
    };
  }
  const makeFooter = (omNonTest: number, omTest: number, shown: number): string => {
    if (!bucketed) {
      if (omNonTest > 0 || scanTruncated || budgetExceeded || extraFooterNote) {
        const extras: string[] = [];
        if (extraFooterNote) extras.push(extraFooterNote);
        if (budgetExceeded) extras.push("scan budget reached");
        const suffix = extras.length ? `; ${extras.join("; ")}` : "";
        return `\n... [truncated: showed ${shown} of ${items.length}${scanTruncated ? "+" : ""} enclosing blocks${suffix}]`;
      }
      return "";
    }
    const p: string[] = [];
    if (omNonTest > 0) p.push(`+${omNonTest}${scanTruncated ? "+" : ""} more ${unit}`);
    if (omTest > 0)
      p.push(`+${omTest}${scanTruncated && omNonTest === 0 ? "+" : ""} hits in tests/comments`);
    if (!omNonTest && !omTest && scanTruncated) p.push(`truncated at ${shown} matches`);
    if (extraFooterNote) p.push(extraFooterNote);
    if (budgetExceeded) p.push("scan budget reached — narrow 'path' or 'glob'");
    return p.length ? `\n... (${p.join("; ")})` : "";
  };

  const render = (cb: number, bb: number): string | null => {
    const bounded = Number.isFinite(cb) || Number.isFinite(bb);
    const fullHdr = leadNote ? `${header}\n${leadNote}` : header;
    const hdr =
      leadNote && bounded && (cb <= fullHdr.length + 24 || bb <= bLen(fullHdr) + 24)
        ? header
        : fullHdr;
    const hdrB = bLen(hdr);
    if (bounded && (cb <= hdr.length + 24 || bb <= hdrB + 24)) return null;
    const totalItemHits = items.reduce((a, b) => a + b.hitCount, 0);
    const maxFtr = makeFooter(
      baseOmNonTest + (unit === "hits" ? totalItemHits : items.length),
      baseOmTest + totalItemHits,
      items.length,
    );
    const resC = bounded ? maxFtr.length : 0;
    const resB = bounded ? bLen(maxFtr) : 0;
    const parts = [hdr];
    let usedC = hdr.length;
    let usedB = hdrB;
    let shown = 0;
    let omNonTest = baseOmNonTest;
    let omTest = baseOmTest;
    let stopped = false;
    let lastBucket: SymbolBucket | undefined;
    let lastFile: string | undefined;

    for (const it of items) {
      if (stopped) {
        if (bucketed && it.bucket === "tests/comments") omTest += it.hitCount;
        else omNonTest += unit === "hits" ? it.hitCount : 1;
        continue;
      }
      const needB = Boolean(bucketed && it.bucket && it.bucket !== lastBucket);
      const pfx = `${needB ? `\n[${it.bucket}]` : ""}${needB || it.file !== lastFile ? `\n${it.file}` : ""}`;
      const pfxB = bLen(pfx);
      let chunk = `\n${it.body}`;
      let chunkB = bLen(chunk);
      const fits = (c: number, b: number) =>
        !bounded || (usedC + pfx.length + c + resC <= cb && usedB + pfxB + b + resB <= bb);
      if (!fits(chunk.length, chunkB)) {
        if (shown > 0) {
          stopped = true;
          if (bucketed && it.bucket === "tests/comments") omTest += it.hitCount;
          else omNonTest += unit === "hits" ? it.hitCount : 1;
          continue;
        }
        const comp = it.compactBody ? `\n${it.compactBody}` : null;
        if (comp && fits(comp.length, bLen(comp))) {
          chunk = comp;
          chunkB = bLen(comp);
        } else {
          const s = shrinkLine(
            it.shrinkPrefix ?? "",
            it.shrinkText ?? it.body,
            cb - usedC - pfx.length - resC - 1,
            bb - usedB - pfxB - resB - 1,
          );
          if (!s) return null;
          chunk = `\n${s}`;
          chunkB = bLen(chunk);
        }
        stopped = true;
      }
      parts.push(pfx, chunk);
      usedC += pfx.length + chunk.length;
      usedB += pfxB + chunkB;
      shown += 1;
      lastBucket = it.bucket;
      lastFile = it.file;
    }
    if (!shown) return null;
    const out = parts.join("");
    const ftr = makeFooter(omNonTest, omTest, shown);
    if (!ftr) return out;
    const full = `${out}${ftr}`;
    if (full.length <= cb && bLen(full) <= bb) return full;
    if (omTest > 0) {
      const sh = `${out}\n... (+${omTest} hits in tests/comments)`;
      if (sh.length <= cb && bLen(sh) <= bb) return sh;
    }
    return out;
  };
  return {
    text: render(Infinity, Infinity) ?? `${header}\n(no matches)`,
    customFit: render,
  };
}

export function buildSymbolSection(params: {
  header: string;
  files: readonly SearchFileMatches[];
  symbol: string;
  caseSensitive: boolean;
  maxResults: number;
  scanTruncated: boolean;
  budgetExceeded?: boolean;
  formatSnippet: (line: SearchLineMatch) => string;
}): BudgetedSection {
  const {
    header,
    files,
    symbol,
    caseSensitive,
    maxResults,
    scanTruncated,
    budgetExceeded = false,
    formatSnippet,
  } = params;
  const classify = createSymbolClassifier(symbol, caseSensitive);
  const buckets: Record<SymbolBucket, RenderableItem[]> = {
    definitions: [],
    "exports/imports": [],
    usages: [],
    "tests/comments": [],
  };
  let rawMatchCount = 0;
  for (const fm of files) {
    for (const line of fm.lines) {
      if (!line.isMatch) continue;
      rawMatchCount += 1;
      const bucket = classify(fm.file, line.text);
      const prefix = `  ${line.lineNumber}: `;
      buckets[bucket].push({
        bucket,
        file: fm.file,
        body: `${prefix}${formatSnippet(line)}`,
        shrinkPrefix: prefix,
        shrinkText: line.text,
        hitCount: 1,
      });
    }
  }
  const ordered = SYMBOL_BUCKETS.flatMap((b) => buckets[b]);
  const { kept, omNonTest, omTest } = capBucketedItems(ordered, maxResults, "hits");
  const leadNote =
    buckets.definitions.length === 0 &&
    rawMatchCount > 0 &&
    (rawMatchCount >= SYMBOL_SCAN_CAP || scanTruncated)
      ? SYMBOL_CAP_NO_DEFS_NOTE
      : undefined;
  return createBudgetedRenderer(
    header,
    kept,
    true,
    "hits",
    omNonTest,
    omTest,
    scanTruncated,
    budgetExceeded,
    leadNote,
  );
}

export function findInnermostSymbol(symbols: readonly CodeSymbol[], ln: number): CodeSymbol | null {
  let best: CodeSymbol | null = null;
  let bestSpan = Infinity;
  for (const s of symbols) {
    if (s.startLine > ln || ln > s.endLine) continue;
    const span = s.endLine - s.startLine;
    if (
      !best ||
      span < bestSpan ||
      (span === bestSpan &&
        (s.depth > best.depth || (s.depth === best.depth && s.startLine > best.startLine)))
    ) {
      best = s;
      bestSpan = span;
    }
  }
  return best;
}

const fmtCodeLine = (lines: readonly string[], ln: number, hit: boolean): string => {
  const raw = lines[ln - 1] ?? "";
  return `${hit ? ">" : " "} ${ln}: ${raw.length > 240 ? `${sliceSafeChars(raw, 240)}...` : raw}`;
};

export function renderEnclosingBlock(
  sym: CodeSymbol | null,
  hits: readonly number[],
  lines: readonly string[],
  fallback?: string,
): { body: string; compactBody: string; lastHitLine: string } {
  const sorted = [...new Set(hits)].sort((a, b) => a - b);
  const hitSet = new Set(sorted);
  if (!sym) {
    const out2 = sorted.map((ln) => {
      if (lines.length) return fmtCodeLine(lines, ln, true);
      const raw = fallback ?? "";
      return `> ${ln}: ${raw.length > 240 ? `${sliceSafeChars(raw, 240)}...` : raw}`;
    });
    return { body: out2.join("\n"), compactBody: out2[0] ?? "", lastHitLine: out2[0] ?? "" };
  }
  const start = Math.max(1, sym.startLine);
  const end = Math.min(Math.max(start, sym.endLine), lines.length || sym.endLine);
  const hdr = `  [${sym.kind} ${sym.name} ${end > start ? `L${start}-L${end}` : `L${start}`}]`;
  const h0 = sorted[0];
  const h0Line = fmtCodeLine(lines, h0, true);
  const compact = [
    hdr,
    fmtCodeLine(lines, start, hitSet.has(start)),
    ...(h0 !== start ? [...(h0 > start + 1 ? ["  ..."] : []), h0Line] : []),
  ].join("\n");
  if (end - start + 1 <= MAX_ENC_LINES) {
    const out2 = [hdr];
    for (let ln = start; ln <= end; ln++) out2.push(fmtCodeLine(lines, ln, hitSet.has(ln)));
    return { body: out2.join("\n"), compactBody: compact, lastHitLine: h0Line };
  }
  let ivs: Array<[number, number]> = [[start, Math.min(end, start + 2)]];
  const omitted: number[] = [];
  for (const hit of sorted) {
    const merged: Array<[number, number]> = [];
    for (const [lo, hi] of [
      ...ivs,
      [Math.max(start, hit - 3), Math.min(end, hit + 3)] as [number, number],
    ].sort((a, b) => a[0] - b[0])) {
      const prev = merged.at(-1);
      if (prev && lo <= prev[1] + 1) prev[1] = Math.max(prev[1], hi);
      else merged.push([lo, hi]);
    }
    if (merged.reduce((a, [lo, hi]) => a + hi - lo + 1, 0) <= MAX_ENC_LINES) ivs = merged;
    else omitted.push(hit);
  }
  const out = [hdr];
  let prevEnd = 0;
  for (const [lo, hi] of ivs) {
    if (prevEnd > 0 && lo > prevEnd + 1) out.push("  ...");
    for (let ln = lo; ln <= hi; ln++) out.push(fmtCodeLine(lines, ln, hitSet.has(ln)));
    prevEnd = hi;
  }
  if (omitted.length) {
    out.push(
      `  ... (+${omitted.length} more hits in symbol at ${omitted
        .slice(0, 4)
        .map((l) => `L${l}`)
        .join(",")}${omitted.length > 4 ? ",..." : ""})`,
    );
  } else if (prevEnd < end) {
    out.push("  ...");
  }
  return { body: out.join("\n"), compactBody: compact, lastHitLine: h0Line };
}

export async function buildEnclosingSection(params: {
  header: string;
  baseCwd: string;
  files: readonly SearchFileMatches[];
  extractSymbols: (filePath: string, content: string) => CodeSymbol[];
  symbolMode?: { symbol: string; caseSensitive: boolean; maxResults: number };
  scanTruncated: boolean;
  budgetExceeded?: boolean;
  maxEnclosingFiles?: number;
  enclosingConcurrency?: number;
}): Promise<BudgetedSection> {
  const {
    header,
    baseCwd,
    files,
    extractSymbols,
    symbolMode,
    scanTruncated,
    budgetExceeded = false,
    maxEnclosingFiles = MAX_ENCLOSING_FILES,
    enclosingConcurrency = MAX_ENCLOSING_CONCURRENCY,
  } = params;
  const classify = symbolMode
    ? createSymbolClassifier(symbolMode.symbol, symbolMode.caseSensitive)
    : null;
  const rank = (b?: SymbolBucket) => SYMBOL_BUCKETS.indexOf(b ?? "usages");
  const uniqueFiles: Array<{ file: string; bestRank: number; order: number }> = [];
  const seenFiles = new Set<string>();
  for (const fm of files) {
    if (seenFiles.has(fm.file)) continue;
    let hasMatch = false;
    let bestRank = SYMBOL_BUCKETS.length;
    for (const line of fm.lines) {
      if (!line.isMatch) continue;
      hasMatch = true;
      if (classify) {
        const r = rank(classify(fm.file, line.text));
        if (r < bestRank) bestRank = r;
      }
    }
    if (!hasMatch) continue;
    seenFiles.add(fm.file);
    uniqueFiles.push({ file: fm.file, bestRank, order: uniqueFiles.length });
  }
  const effectiveFileCap = Math.max(1, Math.trunc(maxEnclosingFiles));
  const filesToInspect = (
    classify
      ? [...uniqueFiles].sort((a, b) => a.bestRank - b.bestRank || a.order - b.order)
      : uniqueFiles
  ).slice(0, effectiveFileCap);
  const cappedEnclosingFiles = uniqueFiles.length > filesToInspect.length;
  const fileData = new Map<string, { lines: string[]; symbols: CodeSymbol[] }>();
  await runWithConcurrency(filesToInspect, enclosingConcurrency, async ({ file }) => {
    try {
      const abs = path.resolve(baseCwd, file);
      if (!isPathInside(baseCwd, abs)) return;
      const st = await fs.stat(abs);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return;
      const buf = await fs.readFile(abs);
      if (isBinaryBuffer(buf)) return;
      const raw = buf.toString("utf8");
      const content = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
      fileData.set(file, {
        lines: content.replace(/\r\n/g, "\n").split("\n"),
        symbols: extractSymbols(abs, content),
      });
    } catch {
      // ignore unreadable file
    }
  });
  const dedup = new Map<
    string,
    {
      file: string;
      sym: CodeSymbol | null;
      hits: number[];
      fallback: string;
      bucket?: SymbolBucket;
    }
  >();
  let rawMatchCount = 0;
  let defMatchCount = 0;
  for (const fm of files) {
    const data = fileData.get(fm.file);
    for (const line of fm.lines) {
      if (!line.isMatch) continue;
      rawMatchCount += 1;
      const sym = data ? findInnermostSymbol(data.symbols, line.lineNumber) : null;
      const key = sym
        ? `${fm.file}\0${sym.startLine}\0${sym.endLine}`
        : `${fm.file}\0raw\0${line.lineNumber}`;
      const b = classify ? classify(fm.file, line.text) : undefined;
      if (b === "definitions") defMatchCount += 1;
      const ex = dedup.get(key);
      if (ex) {
        ex.hits.push(line.lineNumber);
        if (b && ex.bucket && rank(b) < rank(ex.bucket)) ex.bucket = b;
      } else {
        dedup.set(key, {
          file: fm.file,
          sym,
          hits: [line.lineNumber],
          fallback: line.text,
          bucket: b,
        });
      }
    }
  }
  let items: RenderableItem[] = [...dedup.values()].map((e) => {
    const r = renderEnclosingBlock(e.sym, e.hits, fileData.get(e.file)?.lines ?? [], e.fallback);
    return {
      bucket: e.bucket,
      file: e.file,
      body: r.body,
      compactBody: r.compactBody,
      shrinkText: r.lastHitLine,
      hitCount: new Set(e.hits).size,
    };
  });
  let omNonTest = 0;
  let omTest = 0;
  if (symbolMode) {
    items.sort((a, b) => rank(a.bucket) - rank(b.bucket));
    ({ kept: items, omNonTest, omTest } = capBucketedItems(
      items,
      symbolMode.maxResults,
      "blocks",
    ));
  }
  const leadNote =
    symbolMode &&
    defMatchCount === 0 &&
    rawMatchCount > 0 &&
    (rawMatchCount >= SYMBOL_SCAN_CAP || scanTruncated)
      ? SYMBOL_CAP_NO_DEFS_NOTE
      : undefined;
  const enclosingCapNote = cappedEnclosingFiles
    ? `enclosing expanded for ${filesToInspect.length} of ${uniqueFiles.length} matched files`
    : undefined;
  return createBudgetedRenderer(
    header,
    items,
    Boolean(symbolMode),
    "blocks",
    omNonTest,
    omTest,
    scanTruncated,
    budgetExceeded,
    leadNote,
    enclosingCapNote,
  );
}

// ============================================================================
// 4-Way Related Files (Imports, Imported by, Tests, Git co-change)
// ============================================================================

const EXT_CANDS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".py", ".json"];
const IDX_CANDS = [
  "index.ts",
  "index.tsx",
  "index.js",
  "index.jsx",
  "index.mjs",
  "index.cjs",
  "__init__.py",
];
const ESM_MAP: Record<string, string[]> = {
  ".js": [".ts", ".tsx", ".mts", ".cts"],
  ".jsx": [".tsx", ".ts"],
  ".mjs": [".mts", ".ts"],
  ".cjs": [".cts", ".ts"],
};
const IMPORT_LINE_RE =
  /(?:^\s*(?:import|export|from|(?:pub(?:\([^)]*\))?\s+)?(?:use|mod)|#include)\b|\bfrom\s+['"]|\brequire\s*\(|\bimport\s*\()/;
const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "else",
  "do",
  "export",
  "default",
]);

const DEFAULT_IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".cache",
  "coverage",
  "target",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".tox",
  ".harness",
  "reference",
]);

const COCHANGE_LOCKFILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "uv.lock",
  "poetry.lock",
  "composer.lock",
  "gemfile.lock",
  "podfile.lock",
]);

const isRegFile = (p: string): Promise<boolean> =>
  fs.stat(p).then(
    (s) => s.isFile(),
    () => false,
  );

export function stripCommentsPreservingStrings(
  content: string,
  allowRegexLiterals = true,
): string {
  let out = "";
  const len = content.length;
  let inTemplateText = false;
  const templateExprBraces: number[] = [];
  let canStartRegex = true;
  for (let i = 0; i < len; ) {
    const ch = content[i];
    if (inTemplateText) {
      if (ch === "\\" && i + 1 < len) {
        out += ch + content[i + 1];
        i += 2;
        continue;
      }
      if (ch === "`") {
        out += ch;
        inTemplateText = false;
        canStartRegex = false;
        i += 1;
        continue;
      }
      if (ch === "$" && content[i + 1] === "{") {
        out += "${";
        inTemplateText = false;
        templateExprBraces.push(0);
        canStartRegex = true;
        i += 2;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "`") {
      out += ch;
      inTemplateText = true;
      i += 1;
      continue;
    }
    if (templateExprBraces.length > 0) {
      if (ch === "{") {
        templateExprBraces[templateExprBraces.length - 1] += 1;
        out += ch;
        canStartRegex = true;
        i += 1;
        continue;
      }
      if (ch === "}") {
        const top = templateExprBraces[templateExprBraces.length - 1];
        out += ch;
        i += 1;
        if (top === 0) {
          templateExprBraces.pop();
          inTemplateText = true;
        } else {
          templateExprBraces[templateExprBraces.length - 1] = top - 1;
          canStartRegex = false;
        }
        continue;
      }
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const c = content[i];
        if (c === "\\" && i + 1 < len) {
          out += c + content[i + 1];
          i += 2;
          continue;
        }
        out += c;
        i += 1;
        if (c === quote || c === "\n") break;
      }
      canStartRegex = false;
      continue;
    }
    if (ch === "/" && content[i + 1] === "/") {
      i += 2;
      while (i < len && content[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && content[i + 1] === "*") {
      i += 2;
      let hadNewline = false;
      while (i < len) {
        if (content[i] === "*" && content[i + 1] === "/") {
          i += 2;
          break;
        }
        if (content[i] === "\n") {
          out += "\n";
          hadNewline = true;
        }
        i += 1;
      }
      if (!hadNewline) out += " ";
      continue;
    }
    if (allowRegexLiterals && ch === "/" && canStartRegex) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < len) {
        const c = content[j];
        if (c === "\n" || c === "\r") break;
        if (c === "\\" && j + 1 < len) {
          const next = content[j + 1];
          if (next === "\n" || next === "\r") break;
          j += 2;
          continue;
        }
        if (c === "[") {
          inClass = true;
          j += 1;
          continue;
        }
        if (c === "]" && inClass) {
          inClass = false;
          j += 1;
          continue;
        }
        if (c === "/" && !inClass) {
          j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        out += content.slice(i, j);
        i = j;
        canStartRegex = false;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(content[j])) j += 1;
      const word = content.slice(i, j);
      out += word;
      canStartRegex = REGEX_PREV_KEYWORDS.has(word);
      i = j;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      let j = i + 1;
      while (j < len && /[0-9A-Za-z_.]/.test(content[j])) j += 1;
      out += content.slice(i, j);
      canStartRegex = false;
      i = j;
      continue;
    }
    out += ch;
    if (!/\s/.test(ch)) {
      if (ch === ">") {
        canStartRegex = i > 0 && content[i - 1] === "=";
      } else {
        canStartRegex = !")]<".includes(ch);
      }
    }
    i += 1;
  }
  return out;
}

export async function resolveLocalImport(
  spec: string,
  fromDir: string,
  cwd: string,
): Promise<string | null> {
  const cleaned = spec.trim().replace(/[?#].*$/, "");
  if (!cleaned) return null;
  const base = path.resolve(fromDir, cleaned);
  if (!isPathInside(cwd, base)) return null;
  const cands = [base];
  const ext = path.extname(base).toLowerCase();
  if (ESM_MAP[ext]) {
    for (const alt of ESM_MAP[ext]) cands.push(`${base.slice(0, -ext.length)}${alt}`);
  }
  if (!EXT_CANDS.includes(ext)) {
    for (const s of EXT_CANDS) cands.push(`${base}${s}`);
  }
  for (const idx of IDX_CANDS) cands.push(path.join(base, idx));
  for (const c of cands) {
    if (isPathInside(cwd, c) && (await isRegFile(c))) return c;
  }
  return null;
}

export function extractRelativeSpecifiers(content: string, ext: string): string[] {
  const specs = new Set<string>();
  if (ext === ".py" || ext === ".pyi") {
    for (const m of content.matchAll(
      /^[ \t]*from\s+(\.+)([A-Za-z0-9_.]*)\s+import\s+([^\n#]+)/gm,
    )) {
      const pfx = m[1].length === 1 ? "." : Array(m[1].length - 1).fill("..").join("/");
      if (m[2]) specs.add(`${pfx}/${m[2].replace(/\./g, "/")}`);
      else {
        for (const p of (m[3] || "").replace(/[()]/g, "").split(",")) {
          const id = p.trim().split(/\s+as\s+/)[0]?.trim();
          if (id && /^[A-Za-z_][A-Za-z0-9_]*$/.test(id)) specs.add(`${pfx}/${id}`);
        }
      }
    }
    return [...specs];
  }
  const clean = stripCommentsPreservingStrings(content, JS_TS_EXTS.has(ext));
  for (const re of [
    /\bfrom\s+['"](\.[^'"]+)['"]/g,
    /^[ \t]*import\s+['"](\.[^'"]+)['"]/gm,
    /\b(?:import|require)\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
    /^[ \t]*@import\s+['"](\.[^'"]+)['"]/gm,
  ]) {
    for (const m of clean.matchAll(re)) if (m[1]) specs.add(m[1]);
  }
  if (C_EXTS.has(ext)) {
    for (const m of clean.matchAll(/^[ \t]*#include\s+"([^"]+)"/gm)) {
      if (m[1]) specs.add(m[1].startsWith(".") ? m[1] : `./${m[1]}`);
    }
  }
  return [...specs];
}

export async function findLocalImports(targetAbs: string, cwd: string): Promise<string[]> {
  try {
    if ((await fs.stat(targetAbs)).size > MAX_FILE_BYTES) return [];
    const buf = await fs.readFile(targetAbs);
    if (isBinaryBuffer(buf)) return [];
    const specs = extractRelativeSpecifiers(
      buf.toString("utf8"),
      path.extname(targetAbs).toLowerCase(),
    );
    const resolved = await Promise.all(
      specs.map((s) => resolveLocalImport(s, path.dirname(targetAbs), cwd)),
    );
    return [
      ...new Set(
        resolved
          .filter((p): p is string => Boolean(p && p !== targetAbs))
          .map((p) => toDisplayPath(cwd, p)),
      ),
    ].sort();
  } catch {
    return [];
  }
}

export type TextSearchCallback = (
  needle: string,
  searchRoot: string,
  maxMatches: number,
) => Promise<SearchFileMatches[]>;

export async function findReverseImporters(
  targetAbs: string,
  relTarget: string,
  cwd: string,
  searchRoot: string,
  searchText: TextSearchCallback,
): Promise<string[]> {
  const stem = path.posix.basename(relTarget, path.posix.extname(relTarget));
  const parent = path.posix.basename(path.posix.dirname(relTarget));
  const needle =
    (stem === "index" || stem === "__init__") && parent && parent !== "." ? parent : stem;
  if (!needle) return [];
  const files = await searchText(needle, searchRoot, 200).catch(() => []);
  const segRe = new RegExp(
    `(?:^|[./:'"\\\\\\s(])${escapeRegExp(needle)}(?:$|[./:'"\\\\\\s;,)])`,
  );
  const importers = new Set<string>();
  await runWithConcurrency(files, 16, async (fm) => {
    if (fm.file === relTarget) return;
    const fromDir = path.dirname(path.resolve(cwd, fm.file));
    for (const line of fm.lines) {
      if (!line.isMatch) continue;
      const t = line.text.trim();
      if (!t || isCommentLine(t) || !IMPORT_LINE_RE.test(t)) continue;
      const relSpecs = [...t.matchAll(/['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
      if (relSpecs.length) {
        for (const sp of relSpecs) {
          if ((await resolveLocalImport(sp, fromDir, cwd)) === targetAbs) {
            importers.add(fm.file);
            return;
          }
        }
        continue;
      }
      if (/^from\s+\.+[A-Za-z0-9_.]*\s+import\s+/.test(t)) {
        for (const sp of extractRelativeSpecifiers(t, ".py")) {
          if ((await resolveLocalImport(sp, fromDir, cwd)) === targetAbs) {
            importers.add(fm.file);
            return;
          }
        }
        continue;
      }
      const quoted = [...t.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
      if (quoted.length) {
        if (quoted.some((q) => segRe.test(q))) {
          importers.add(fm.file);
          return;
        }
        continue;
      }
      if (segRe.test(t)) {
        importers.add(fm.file);
        return;
      }
    }
  });
  return [...importers].sort();
}

export async function findMatchingTests(relTarget: string, cwd: string): Promise<string[]> {
  const dirRaw = path.posix.dirname(relTarget);
  const dir = dirRaw === "." ? "" : dirRaw;
  const stem = path.posix.basename(relTarget, path.posix.extname(relTarget));
  if (!stem) return [];
  const esc = escapeRegExp(stem);
  const stdRe = new RegExp(
    `^(?:${esc}\\.(?:test|spec)\\.[^.]+|test_${esc}\\.py|${esc}_test\\.go)$`,
    "i",
  );
  const dunderRe = new RegExp(`^${esc}(?:\\.(?:test|spec))?\\.[^.]+$`, "i");
  const stripped = dir.replace(/^(?:src|lib|app|pkg)\//, "");
  const dirs = new Map<string, RegExp>();
  const add = (d: string, re: RegExp) => {
    const c = d.replace(/^\/+|\/+$/g, "");
    if (!dirs.has(c)) dirs.set(c, re);
  };
  add(dir, stdRe);
  add(dir ? `${dir}/__tests__` : "__tests__", dunderRe);
  for (const root of ["test", "tests", "__tests__", "spec", "specs"]) {
    const re = root === "__tests__" ? dunderRe : stdRe;
    add(root, re);
    if (stripped && stripped !== dir) add(`${root}/${stripped}`, re);
    if (dir) add(`${root}/${dir}`, re);
  }
  const found = new Set<string>();
  const scan = async (relDir: string, re: RegExp): Promise<string[]> => {
    try {
      const ents = await fs.readdir(relDir ? path.resolve(cwd, relDir) : cwd, {
        withFileTypes: true,
      });
      const subs: string[] = [];
      for (const e of ents) {
        if (e.isFile() && re.test(e.name)) {
          const rf = relDir ? `${relDir}/${e.name}` : e.name;
          if (rf !== relTarget) found.add(rf);
        } else if (
          e.isDirectory() &&
          (relDir === "test" || relDir === "tests") &&
          !e.name.startsWith(".")
        ) {
          subs.push(`${relDir}/${e.name}`);
        }
      }
      return subs;
    } catch {
      return [];
    }
  };
  const extra = (await Promise.all([...dirs.entries()].map(([d, re]) => scan(d, re))))
    .flat()
    .filter((d) => !dirs.has(d))
    .slice(0, 12);
  if (extra.length) await Promise.all(extra.map((d) => scan(d, stdRe)));
  return [...found].sort();
}

function isIgnoredCoChangePath(
  relFile: string,
  targetIgnoredDirs: ReadonlySet<string>,
  targetIsLockfile: boolean,
): boolean {
  const segs = relFile.split("/");
  const base = (segs[segs.length - 1] ?? "").toLowerCase();
  if (!targetIsLockfile && COCHANGE_LOCKFILES.has(base)) return true;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i];
    const lower = seg.toLowerCase();
    if (
      (DEFAULT_IGNORE_DIRS.has(seg) || DEFAULT_IGNORE_DIRS.has(lower)) &&
      !targetIgnoredDirs.has(lower)
    ) {
      return true;
    }
  }
  return false;
}

export interface GitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  error?: string;
}

export function execGitNonInteractiveAsync(
  args: readonly string[],
  cwd: string,
  timeoutMs = 2000,
  maxOutputBytes = 512 * 1024,
): Promise<GitExecResult> {
  return new Promise((resolve) => {
    const child = spawn("git", [...args], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
      },
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outLen = 0;
    let errLen = 0;
    let settled = false;
    let timedOut = false;

    const finish = (res: GitExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish({
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
        exitCode: null,
        timedOut: true,
      });
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (outLen < maxOutputBytes) {
        const take = chunk.subarray(0, maxOutputBytes - outLen);
        outChunks.push(take);
        outLen += take.length;
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (errLen < 64 * 1024) {
        const take = chunk.subarray(0, 64 * 1024 - errLen);
        errChunks.push(take);
        errLen += take.length;
      }
    });
    child.on("error", (err) => {
      finish({
        stdout: "",
        stderr: "",
        exitCode: null,
        timedOut,
        error: err.message,
      });
    });
    child.on("close", (code) => {
      finish({
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
        exitCode: code,
        timedOut,
      });
    });
  });
}

export async function findGitCoChanges(
  relTarget: string,
  cwd: string,
  remainingMs = 1500,
): Promise<string[]> {
  const res = await execGitNonInteractiveAsync(
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.quotePath=false",
      "-c",
      "diff.external=",
      "-c",
      "gpg.program=false",
      "--no-pager",
      "log",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "--full-diff",
      "-n",
      "50",
      "--name-only",
      "--format=%x1e",
      "--",
      relTarget,
    ],
    cwd,
    Math.min(1500, Math.max(250, remainingMs)),
    512 * 1024,
  );
  if (res.error || res.timedOut || res.exitCode !== 0 || !res.stdout) return [];
  const chunks = res.stdout.split("\x1e").slice(1);
  if (!chunks.length) return [];
  const targetSegs = relTarget.split("/");
  const targetIsLockfile = COCHANGE_LOCKFILES.has(
    (targetSegs[targetSegs.length - 1] ?? "").toLowerCase(),
  );
  const targetIgnoredDirs = new Set(
    targetSegs
      .slice(0, -1)
      .map((s) => s.toLowerCase())
      .filter((s) => DEFAULT_IGNORE_DIRS.has(s)),
  );
  const counts = new Map<string, number>();
  for (const chunk of chunks) {
    const seen = new Set<string>();
    for (const raw of chunk.split("\n")) {
      const f = raw.replace(/\r$/, "");
      if (!f || f === relTarget || seen.has(f)) continue;
      if (isIgnoredCoChangePath(f, targetIgnoredDirs, targetIsLockfile)) continue;
      seen.add(f);
      counts.set(f, (counts.get(f) ?? 0) + 1);
    }
  }
  const out: string[] = [];
  for (const [f, cnt] of [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
  )) {
    if (out.length >= 5) break;
    const abs = path.resolve(cwd, f);
    if (isPathInside(cwd, abs) && (await isRegFile(abs))) {
      out.push(`${f} (${cnt}/${chunks.length})`);
    }
  }
  return out;
}

export interface RelatedQueryResult extends BudgetedSection {
  target: string;
  imports: string[];
  importedBy: string[];
  tests: string[];
  coChanges: string[];
}

export async function runRelatedQuery(params: {
  header: string;
  pattern: string;
  baseCwd: string;
  searchRoot: string;
  remainingMs: number;
  searchText: TextSearchCallback;
}): Promise<RelatedQueryResult> {
  const { header, pattern, baseCwd, searchRoot, remainingMs, searchText } = params;
  const trimmed = pattern.trim();
  if (!trimmed) throw new Error("Related query 'pattern' must be a non-empty file path");
  const { absPath: targetAbs, displayPath: relTarget } = resolveWorkspacePath(baseCwd, trimmed);
  const stat = await fs.stat(targetAbs).catch(() => null);
  if (!stat) throw new Error(`Target file does not exist: ${trimmed}`);
  if (!stat.isFile()) throw new Error(`Target path is a directory, expected a file: ${trimmed}`);

  const [imports, importedBy, tests, coChanges] = await Promise.all([
    findLocalImports(targetAbs, baseCwd),
    findReverseImporters(targetAbs, relTarget, baseCwd, searchRoot, searchText),
    findMatchingTests(relTarget, baseCwd),
    findGitCoChanges(relTarget, baseCwd, remainingMs),
  ]);
  const secs = [
    { label: "Imports:", items: imports },
    { label: "Imported by:", items: importedBy },
    { label: "Tests:", items: tests },
    { label: "Git co-change:", items: coChanges },
  ];
  const render = (cb: number, bb: number): string | null => {
    const bounded = Number.isFinite(cb) || Number.isFinite(bb);
    const fmt = (cnts2: number[]) => {
      const out = [header];
      for (let i = 0; i < secs.length; i++) {
        const s = secs[i];
        if (!s.items.length) {
          out.push(`${s.label} (none)`);
          continue;
        }
        out.push(s.label);
        for (let j = 0; j < cnts2[i]; j++) out.push(`  ${s.items[j]}`);
        if (s.items.length > cnts2[i]) out.push(`  ... (+${s.items.length - cnts2[i]} more)`);
      }
      return out.join("\n");
    };
    const full = fmt(secs.map((s) => s.items.length));
    if (!bounded || (full.length <= cb && bLen(full) <= bb)) return full;
    const cnts = secs.map(() => 0);
    let best = fmt(cnts);
    if (best.length > cb || bLen(best) > bb) return null;
    for (let moved = true; moved; ) {
      moved = false;
      for (let i = 0; i < secs.length; i++) {
        if (cnts[i] >= secs[i].items.length) continue;
        cnts[i] += 1;
        const cand = fmt(cnts);
        if (cand.length <= cb && bLen(cand) <= bb) {
          best = cand;
          moved = true;
        } else cnts[i] -= 1;
      }
    }
    return best;
  };
  return {
    target: relTarget,
    imports,
    importedBy,
    tests,
    coChanges,
    text: render(Infinity, Infinity) ?? `${header}\n(none)`,
    customFit: render,
  };
}
