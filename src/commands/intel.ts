/**
 * Code Intelligence & Bounded Context Pack commands for `gwh` v2.0:
 * - `gwh symbol`: 4-bucket definition-first symbol search + `--enclosing`
 * - `gwh related`: 4-way parallel Imports / Imported by / Tests / Git co-change
 * - `gwh slices`: Multi-file outlines, symbol bodies, and line ranges (+ read_state sync)
 * - `gwh search` / `gwh batch_search`: Up to 20 parallel heterogeneous queries w/ water-fill budgets
 * - `gwh pack`: ZCode-inspired bounded context packager (target + direct dep skeletons + reverse importers)
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES, type CliContext, type CommandHandler, type CommandResult } from "../types.js";
import {
  computeWaterFillBudgets,
  fitSectionsToByteBudget,
  sliceSafeChars,
  truncateWithByteNotice,
} from "../utils/budget.js";
import { decodeTextBuffer, isBinaryBuffer } from "../utils/encoding.js";
import {
  extractAllFlagValues,
  extractFlagValue,
  getPositionalArgs,
  hasFlag,
  loadJsonPayload,
  spillOutputToArtifact,
  utf8Bytes,
} from "../utils/output.js";
import { resolveWorkspacePath, toDisplayPath } from "../utils/paths.js";
import {
  buildSkeletonSection,
  formatStandardOutlineSection,
  packOutlineToBudget,
  packSkeletonToBudget,
  type OutlineOrSkeletonSection,
} from "../utils/skeleton.js";
import {
  buildEnclosingSection,
  buildSymbolRegexPattern,
  buildSymbolSection,
  execGitNonInteractiveAsync,
  findLocalImports,
  findMatchingTests,
  findReverseImporters,
  rankFuzzyPaths,
  runRelatedQuery,
  SYMBOL_SCAN_CAP,
  type BudgetedSection,
  type SearchLineMatch,
  type TextSearchCallback,
} from "../utils/smart-search.js";
import { recordReadState } from "../utils/state-store.js";
import { extractSymbols, extractSymbolsFromLines, type CodeSymbol } from "../utils/symbols.js";
import {
  handleSearchError,
  matchesGlob,
  runStructuredSearch,
  walkWorkspaceFiles,
  type WalkedFile,
} from "./search.js";

const MAX_SNIPPET_CHARS = 240;

function formatSearchSnippet(line: SearchLineMatch): string {
  const t = line.text;
  return t.length <= MAX_SNIPPET_CHARS ? t : `${sliceSafeChars(t, MAX_SNIPPET_CHARS)}...`;
}

function makeReverseSearchCallback(
  cwd: string,
  walkedFilesCache?: readonly WalkedFile[],
): TextSearchCallback {
  return async (needle, searchRoot, maxMatches) => {
    const { absPath, displayPath } = resolveWorkspacePath(cwd, searchRoot);
    const res = await runStructuredSearch({
      cwd,
      targetAbs: absPath,
      targetDisplay: displayPath,
      pattern: needle,
      fixedStrings: true,
      ignoreCase: false,
      maxMatches,
      walkedFilesCache,
    });
    return res.files;
  };
}

function recordReadStateForSlice(cwd: string, absPath: string, displayPath: string, buf: Buffer): void {
  try {
    const st = fs.statSync(absPath);
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    recordReadState(cwd, absPath, {
      path: displayPath,
      mtimeMs: st.mtimeMs,
      size: st.size,
      sha256,
      isPartialView: false,
      sourceTool: "Read",
      readAt: new Date().toISOString(),
    });
  } catch {
    // non-fatal if state dir is read-only
  }
}

// ============================================================================
// Command 1: symbol
// ============================================================================

async function handleSymbol(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const valueFlags = new Set(["-g", "--glob", "-t", "--type", "--limit", "--max-bytes"]);
    const positionals = getPositionalArgs(args, valueFlags);
    const name = positionals[0];
    if (!name) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          "Usage: gwh symbol <name> [path] [--enclosing] [-i] [-g glob] [-t type] [--limit 40]\n",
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

    const enclosing = hasFlag(args, "--enclosing", "-e");
    const ignoreCase = hasFlag(args, "--ignore-case", "-i");
    const globFilter = extractFlagValue(args, "--glob", "-g");
    const typeFilter = extractFlagValue(args, "--type", "-t");
    const limit = Math.max(1, Number.parseInt(extractFlagValue(args, "--limit") ?? "40", 10) || 40);
    const scanCap = Math.max(SYMBOL_SCAN_CAP, limit);

    const pattern = buildSymbolRegexPattern(name);
    const searchRes = await runStructuredSearch({
      cwd: ctx.cwd,
      targetAbs,
      targetDisplay,
      pattern,
      fixedStrings: false,
      ignoreCase,
      globFilter,
      typeFilter,
      maxMatches: scanCap,
    });

    const header = `## Symbol: ${name}${targetDisplay !== "." ? ` (in ${targetDisplay})` : ""}${enclosing ? " [enclosing]" : ""}`;

    const section: BudgetedSection = enclosing
      ? await buildEnclosingSection({
          header,
          baseCwd: ctx.cwd,
          files: searchRes.files,
          extractSymbols,
          symbolMode: { symbol: name, caseSensitive: !ignoreCase, maxResults: limit },
          scanTruncated: searchRes.truncated,
        })
      : buildSymbolSection({
          header,
          files: searchRes.files,
          symbol: name,
          caseSensitive: !ignoreCase,
          maxResults: limit,
          scanTruncated: searchRes.truncated,
          formatSnippet: formatSearchSnippet,
        });

    const maxBytesFlag = extractFlagValue(args, "--max-bytes");
    const maxBytes =
      maxBytesFlag !== undefined
        ? Math.max(512, Number.parseInt(maxBytesFlag, 10) || ctx.config.budgets.grepSpillBytes)
        : ctx.ptcInternal
          ? 2 * 1024 * 1024
          : ctx.config.budgets.grepSpillBytes;

    let text = section.text;
    if (utf8Bytes(text) > maxBytes) {
      if (section.customFit) {
        text = section.customFit(maxBytes, maxBytes) ?? truncateWithByteNotice(text, maxBytes);
      } else if (!ctx.ptcInternal) {
        const spilled = spillOutputToArtifact(ctx.cwd, "symbol", text, 2048);
        return {
          exitCode: EXIT_CODES.OK,
          stdout: spilled.output + "\n",
          data: {
            symbol: name,
            enclosing,
            totalMatches: searchRes.totalMatches,
            truncated: searchRes.truncated,
            spilledPath: spilled.displayPath,
          },
        };
      }
    }

    const data = {
      symbol: name,
      path: targetDisplay,
      enclosing,
      totalMatches: searchRes.totalMatches,
      truncated: searchRes.truncated,
      fileCount: searchRes.files.length,
      text,
    };

    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: text + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}

// ============================================================================
// Command 2: related
// ============================================================================

async function handleRelated(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const positionals = getPositionalArgs(args, new Set(["--path", "-p"]));
    const filePath = positionals[0];
    if (!filePath) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh related <filePath> [--path <searchRoot>]\n",
      };
    }

    const searchRootInput = extractFlagValue(args, "--path", "-p") ?? ".";
    const { displayPath: searchRootDisplay } = resolveWorkspacePath(ctx.cwd, searchRootInput);

    const header = `## Related: ${filePath}`;
    const res = await runRelatedQuery({
      header,
      pattern: filePath,
      baseCwd: ctx.cwd,
      searchRoot: searchRootDisplay,
      remainingMs: 2000,
      searchText: makeReverseSearchCallback(ctx.cwd),
    });

    const data = {
      target: res.target,
      imports: res.imports,
      importedBy: res.importedBy,
      tests: res.tests,
      coChanges: res.coChanges,
    };

    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: res.text + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}

// ============================================================================
// Command 3: slices (Outlines + Symbol Bodies + Line Ranges + read_state sync)
// ============================================================================

export function splitSymbolShorthandSpec(
  raw: string,
): { filePath: string; namesPart: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const sepIdx = trimmed.indexOf("::");
  let splitAt = -1;
  let sepLen = 0;
  if (sepIdx !== -1) {
    const hashBeforeSep = trimmed.lastIndexOf("#", sepIdx - 1);
    const lastSlashBeforeSep = Math.max(
      trimmed.lastIndexOf("/", sepIdx - 1),
      trimmed.lastIndexOf("\\", sepIdx - 1),
    );
    if (hashBeforeSep >= 0 && hashBeforeSep > lastSlashBeforeSep) {
      const between = trimmed.slice(hashBeforeSep + 1, sepIdx).trim();
      const baseBeforeHash = trimmed.slice(lastSlashBeforeSep + 1, hashBeforeSep);
      const betweenStartsLikeIdent = /^[A-Za-z_$]/.test(between);
      const betweenHasDot = between.includes(".");
      const baseHasDot = baseBeforeHash.includes(".");
      if (betweenStartsLikeIdent && (!betweenHasDot || baseHasDot)) {
        splitAt = hashBeforeSep;
        sepLen = 1;
      } else {
        splitAt = sepIdx;
        sepLen = 2;
      }
    } else {
      splitAt = sepIdx;
      sepLen = 2;
    }
  } else {
    const hashIdx = trimmed.lastIndexOf("#");
    if (hashIdx >= 0) {
      splitAt = hashIdx;
      sepLen = 1;
    }
  }
  if (splitAt <= 0) return null;
  const filePath = trimmed.slice(0, splitAt).trim();
  if (!filePath) return null;
  return {
    filePath,
    namesPart: trimmed.slice(splitAt + sepLen),
  };
}

function parseRangeShorthand(raw: string): { path: string; ranges: Array<[number, number]> } {
  const trimmed = raw.trim();
  const match = /^(.+):(\d+(?:-\d+)?(?:\s*,\s*\d+(?:-\d+)?)*)$/.exec(trimmed);
  if (!match || !match[1].trim()) {
    throw new Error(
      `Invalid range spec "${raw}". Expected "path:start-end" or "path:start1-end1,start2-end2".`,
    );
  }
  const filePath = match[1].trim();
  const ranges: Array<[number, number]> = match[2].split(",").map((part) => {
    const seg = part.trim();
    const dash = seg.indexOf("-");
    if (dash === -1) {
      const n = Number(seg);
      return [n, n];
    }
    return [Number(seg.slice(0, dash)), Number(seg.slice(dash + 1))];
  });
  return { path: filePath, ranges };
}

function normalizeContainerName(kind: string, rawName: string): string {
  let name = rawName.trim();
  if (kind === "impl") {
    if (name.startsWith("<")) {
      let angle = 0;
      for (let k = 0; k < name.length; k++) {
        if (name[k] === "<") angle++;
        else if (name[k] === ">") {
          angle--;
          if (angle === 0) {
            name = name.slice(k + 1).trim();
            break;
          }
        }
      }
    }
    name = name.replace(/\s+where\b[\s\S]*$/, "").trim();
    const forMatch = /\s+for\s+([\s\S]+)$/.exec(name);
    if (forMatch?.[1]) {
      name = forMatch[1].trim();
    }
    name = name.replace(/^(?:&(?:\s*'[A-Za-z_]\w*)?(?:\s+mut\b)?\s*)+/, "").trim();
  }
  const ltIdx = name.indexOf("<");
  if (ltIdx > 0) {
    name = name.slice(0, ltIdx).trim();
  }
  return name;
}

const normalizeQualifiedSep = (name: string): string => name.replace(/::/g, ".");
const CONTAINER_SYMBOL_KINDS = new Set([
  "class",
  "interface",
  "struct",
  "impl",
  "trait",
  "mod",
  "namespace",
  "module",
]);

interface SliceRangeRequest {
  path: string;
  ranges: Array<[number, number]>;
}

interface SliceSymbolRequest {
  path: string;
  names: string[];
}

interface SlicesPayload {
  outlines?: string[];
  symbols?: Array<string | SliceSymbolRequest>;
  slices?: Array<string | SliceRangeRequest>;
  ranges?: Array<string | SliceRangeRequest>;
  lineRanges?: string[];
  mode?: "outline" | "skeleton";
  maxBytes?: number;
}

function parseSymbolRequestItem(item: string | SliceSymbolRequest): SliceSymbolRequest {
  if (typeof item !== "string") {
    if (!item || typeof item.path !== "string" || !Array.isArray(item.names)) {
      throw new Error('Symbol request must be "path::sym1,Cls.m" or { path, names: [...] }.');
    }
    return { path: item.path, names: item.names.map(String).filter(Boolean) };
  }
  const split = splitSymbolShorthandSpec(item);
  if (!split) {
    throw new Error(`Invalid symbol shorthand "${item}". Expected "path::sym1,Cls.m" or "path#sym".`);
  }
  const names = split.namesPart
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (names.length === 0) {
    throw new Error(`No symbol names found in "${item}".`);
  }
  return { path: split.filePath, names };
}

async function handleSlices(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const outlines: string[] = [];
    const rangeReqs: SliceRangeRequest[] = [];
    const symbolReqs: SliceSymbolRequest[] = [];
    let outlineMode: "outline" | "skeleton" =
      (extractFlagValue(args, "--mode", "-m") ?? "outline").toLowerCase() === "skeleton"
        ? "skeleton"
        : "outline";
    let maxBytes = Number.parseInt(
      extractFlagValue(args, "--max-bytes") ?? String(ctx.ptcInternal ? 512 * 1024 : 16000),
      10,
    );

    const hasJsonInput =
      hasFlag(args, "--stdin") || extractFlagValue(args, "--args-file") !== undefined;
    if (hasJsonInput) {
      const payload = loadJsonPayload<SlicesPayload>(args, ctx, { fallbackToPipedStdin: false });
      if (Array.isArray(payload.outlines)) {
        outlines.push(...payload.outlines.map(String).filter(Boolean));
      }
      if (Array.isArray(payload.symbols)) {
        for (const s of payload.symbols) symbolReqs.push(parseSymbolRequestItem(s));
      }
      const rawRanges = [
        ...(Array.isArray(payload.slices) ? payload.slices : []),
        ...(Array.isArray(payload.ranges) ? payload.ranges : []),
        ...(Array.isArray(payload.lineRanges) ? payload.lineRanges : []),
      ];
      for (const r of rawRanges) {
        if (typeof r === "string") rangeReqs.push(parseRangeShorthand(r));
        else if (r && typeof r.path === "string" && Array.isArray(r.ranges)) {
          rangeReqs.push({ path: r.path, ranges: r.ranges });
        }
      }
      if (payload.mode === "skeleton" || payload.mode === "outline") {
        outlineMode = payload.mode;
      }
      if (typeof payload.maxBytes === "number" && payload.maxBytes > 0) {
        maxBytes = Math.trunc(payload.maxBytes);
      }
    }

    for (const raw of extractAllFlagValues(args, "--outlines")) {
      for (const p of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
        outlines.push(p);
      }
    }
    for (const raw of extractAllFlagValues(args, "--symbols")) {
      // Allow semicolon-separated file specs: "a.ts::foo,bar;b.ts::baz"
      for (const part of raw.split(";").map((s) => s.trim()).filter(Boolean)) {
        symbolReqs.push(parseSymbolRequestItem(part));
      }
    }
    for (const raw of extractAllFlagValues(args, "--ranges")) {
      for (const part of raw.split(";").map((s) => s.trim()).filter(Boolean)) {
        rangeReqs.push(parseRangeShorthand(part));
      }
    }

    if (outlines.length === 0 && rangeReqs.length === 0 && symbolReqs.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          'Usage: gwh slices [--outlines a.ts,b.ts] [--symbols "a.ts::foo,Cls.m"] [--ranges "a.ts:10-40"] [--mode outline|skeleton] [--args-file <json>|--stdin]\n',
      };
    }

    if (!Number.isFinite(maxBytes) || maxBytes <= 0) maxBytes = 16000;

    const fileCache = new Map<
      string,
      { buf: Buffer; lines: string[]; displayPath: string }
    >();
    const loadCachedFile = (rawPath: string) => {
      const { absPath, displayPath } = resolveWorkspacePath(ctx.cwd, rawPath);
      const cached = fileCache.get(absPath);
      if (cached) return { absPath, ...cached };
      if (!fs.existsSync(absPath)) {
        throw new Error(`File not found: ${displayPath}`);
      }
      const buf = fs.readFileSync(absPath);
      const decoded = decodeTextBuffer(buf, displayPath);
      const lines = decoded.text.split("\n");
      const entry = { buf, lines, displayPath };
      fileCache.set(absPath, entry);
      return { absPath, ...entry };
    };

    const sectionEntries: OutlineOrSkeletonSection[] = [];
    const readStateUpdated: string[] = [];

    for (const rawPath of outlines) {
      try {
        const { absPath, displayPath, lines } = loadCachedFile(rawPath);
        const symbols = extractSymbolsFromLines(absPath, lines);
        const sec =
          outlineMode === "skeleton"
            ? buildSkeletonSection(displayPath, absPath, lines, symbols)
            : formatStandardOutlineSection(displayPath, lines, symbols);
        sectionEntries.push(sec);
      } catch (err) {
        sectionEntries.push({
          kind: "static",
          fullText: `## ${outlineMode === "skeleton" ? "Skeleton" : "Outline"}: ${rawPath}\nERROR: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    for (const req of rangeReqs) {
      try {
        const { absPath, displayPath, buf, lines } = loadCachedFile(req.path);
        const totalLines = lines.length;
        const blocks: string[] = [];
        let readValidRange = false;
        for (const range of req.ranges) {
          const rawStart = Math.trunc(Number(range[0]));
          const rawEnd = Math.trunc(Number(range[1]));
          if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) {
            blocks.push(`ERROR: invalid range [${String(range[0])}, ${String(range[1])}]`);
            continue;
          }
          const start = Math.max(1, rawStart);
          const end = Math.min(totalLines, rawEnd);
          if (start > totalLines) {
            blocks.push(`--- L${rawStart}-L${rawEnd} (out of bounds; file has ${totalLines} lines) ---`);
            continue;
          }
          if (end < start) {
            blocks.push(`ERROR: startLine (${rawStart}) > endLine (${rawEnd})`);
            continue;
          }
          readValidRange = true;
          const width = String(end).length;
          const snippet = [`--- L${start}-L${end} (of ${totalLines}) ---`];
          for (let ln = start; ln <= end; ln++) {
            const num = String(ln).padStart(width, " ");
            snippet.push(`${num}: ${lines[ln - 1] ?? ""}`);
          }
          blocks.push(snippet.join("\n"));
        }
        if (readValidRange) {
          recordReadStateForSlice(ctx.cwd, absPath, displayPath, buf);
          readStateUpdated.push(displayPath);
        }
        sectionEntries.push({
          kind: "static",
          fullText: `## Slice: ${displayPath} (${totalLines} lines)\n${blocks.join("\n")}`,
        });
      } catch (err) {
        sectionEntries.push({
          kind: "static",
          fullText: `## Slice: ${req.path}\nERROR: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    for (const req of symbolReqs) {
      try {
        const { absPath, displayPath, buf, lines } = loadCachedFile(req.path);
        const totalLines = lines.length;
        const allSymbols = extractSymbolsFromLines(absPath, lines);
        const qualified: Array<{
          sym: CodeSymbol;
          qualifiedName: string;
          immediateName: string;
          qualifiedNorm: string;
          immediateNorm: string;
          rawNorm: string;
        }> = [];
        const containerStack: Array<{ name: string; endLine: number; depth: number }> = [];
        for (const sym of allSymbols) {
          while (
            containerStack.length > 0 &&
            (containerStack[containerStack.length - 1].endLine < sym.startLine ||
              containerStack[containerStack.length - 1].depth >= sym.depth)
          ) {
            containerStack.pop();
          }
          const immediateParent =
            containerStack.length > 0 ? containerStack[containerStack.length - 1].name : "";
          const fullChain = containerStack.map((c) => c.name).join(".");
          const alreadyPrefixed =
            immediateParent.length > 0 &&
            (sym.name.startsWith(`${immediateParent}.`) ||
              sym.name.startsWith(`${immediateParent}::`));
          const qualifiedName = alreadyPrefixed
            ? sym.name
            : fullChain
              ? `${fullChain}.${sym.name}`
              : sym.name;
          const immediateName = alreadyPrefixed
            ? sym.name
            : immediateParent
              ? `${immediateParent}.${sym.name}`
              : sym.name;
          qualified.push({
            sym,
            qualifiedName,
            immediateName,
            qualifiedNorm: normalizeQualifiedSep(qualifiedName),
            immediateNorm: normalizeQualifiedSep(immediateName),
            rawNorm: normalizeQualifiedSep(sym.name),
          });
          if (CONTAINER_SYMBOL_KINDS.has(sym.kind)) {
            const containerName = normalizeContainerName(sym.kind, sym.name);
            if (containerName) {
              containerStack.push({
                name: containerName,
                endLine: sym.endLine,
                depth: sym.depth,
              });
            }
          }
        }

        const blocks: string[] = [];
        let foundAnySymbol = false;
        for (const rawQuery of req.names) {
          const q = rawQuery.trim();
          const qNorm = normalizeQualifiedSep(q);
          const qLower = q.toLowerCase();
          const qNormLower = qNorm.toLowerCase();
          let hits = qualified.filter(
            (item) =>
              item.qualifiedName === q ||
              item.immediateName === q ||
              item.sym.name === q ||
              item.qualifiedNorm === qNorm ||
              item.immediateNorm === qNorm ||
              item.rawNorm === qNorm,
          );
          if (hits.length === 0) {
            hits = qualified.filter(
              (item) =>
                item.qualifiedName.toLowerCase() === qLower ||
                item.immediateName.toLowerCase() === qLower ||
                item.sym.name.toLowerCase() === qLower ||
                item.qualifiedNorm.toLowerCase() === qNormLower ||
                item.immediateNorm.toLowerCase() === qNormLower ||
                item.rawNorm.toLowerCase() === qNormLower,
            );
          }
          if (hits.length === 0) {
            hits = qualified.filter(
              (item) => item.sym.detail && item.sym.detail.toLowerCase().includes(qLower),
            );
          }
          if (hits.length === 0) {
            const sample = qualified
              .slice(0, 12)
              .map((x) => `${x.qualifiedName}(L${x.sym.startLine})`)
              .join(", ");
            blocks.push(
              `--- Symbol '${q}' NOT FOUND ---\nAvailable symbols: ${sample || "(none)"}`,
            );
            continue;
          }
          foundAnySymbol = true;
          const shownHits = hits.slice(0, 3);
          for (const hit of shownHits) {
            const start = Math.max(1, hit.sym.startLine);
            const end = Math.min(totalLines, hit.sym.endLine);
            const width = String(end).length;
            const detailTag = hit.sym.detail ? ` ${hit.sym.detail}` : "";
            const snippet = [
              `--- [${hit.sym.kind}] ${hit.qualifiedName}${detailTag} L${start}-L${end} (of ${totalLines}) ---`,
            ];
            for (let ln = start; ln <= end; ln++) {
              const num = String(ln).padStart(width, " ");
              snippet.push(`${num}: ${lines[ln - 1] ?? ""}`);
            }
            blocks.push(snippet.join("\n"));
          }
          if (hits.length > shownHits.length) {
            blocks.push(`... (+${hits.length - shownHits.length} more matches for '${q}')`);
          }
        }

        if (foundAnySymbol) {
          recordReadStateForSlice(ctx.cwd, absPath, displayPath, buf);
          readStateUpdated.push(displayPath);
        }

        sectionEntries.push({
          kind: "static",
          fullText: `## Symbols: ${displayPath} (${totalLines} lines)\n${blocks.join("\n")}`,
        });
      } catch (err) {
        sectionEntries.push({
          kind: "static",
          fullText: `## Symbols: ${req.path}\nERROR: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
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
      const availChars = Math.max(256, maxBytes - separator.length * (sectionEntries.length - 1));
      const charBudgets = computeWaterFillBudgets(charSizes, availChars);
      const byteBudgets = computeWaterFillBudgets(byteSizes, availBytes);
      const packed = sectionEntries.map((entry, idx) => {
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
      rendered = fitSectionsToByteBudget(packed, maxBytes, maxBytes, separator);
    }

    const data = {
      sections: sectionEntries.map((s) => s.fullText),
      readStateUpdated: [...new Set(readStateUpdated)],
      text: rendered,
    };

    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: rendered + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}

// ============================================================================
// Command 4: search / batch_search (Up to 20 parallel heterogeneous queries)
// ============================================================================

type BatchQueryType = "text" | "regex" | "symbol" | "related" | "glob" | "fuzzy" | "git";

interface BatchSearchQuery {
  type?: BatchQueryType;
  pattern?: string;
  query?: string;
  path?: string;
  glob?: string;
  fileType?: string;
  typeFilter?: string;
  caseSensitive?: boolean;
  ignoreCase?: boolean;
  enclosing?: boolean;
  outputMode?: "content" | "files" | "count";
  maxResults?: number;
  contextLines?: number;
  gitArgs?: string[];
}

const READONLY_GIT_SUBCOMMANDS = new Set([
  "log",
  "status",
  "diff",
  "show",
  "blame",
  "branch",
  "rev-parse",
  "ls-files",
  "shortlog",
  "describe",
  "tag",
]);

function splitSimpleArgs(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

async function executeHeterogeneousQuery(
  q: BatchSearchQuery,
  index: number,
  cwd: string,
  getWalkedFiles: () => readonly WalkedFile[],
): Promise<BudgetedSection> {
  const type: BatchQueryType = q.type ?? "text";
  const pattern = (q.pattern ?? q.query ?? "").trim();
  const relPath = q.path ?? ".";
  const maxResults = Math.max(1, Math.min(200, Math.trunc(q.maxResults ?? 40)));
  const ignoreCase =
    q.ignoreCase !== undefined ? Boolean(q.ignoreCase) : q.caseSensitive === false;
  const header = `### [${index + 1}] ${type}: ${pattern || "(default)"}${relPath !== "." ? ` (in ${relPath})` : ""}`;

  try {
    const { absPath: targetAbs, displayPath: targetDisplay } = resolveWorkspacePath(cwd, relPath);

    if (type === "related") {
      if (!pattern) return { text: `${header}\nERROR: 'pattern' (file path) is required` };
      const res = await runRelatedQuery({
        header,
        pattern,
        baseCwd: cwd,
        searchRoot: targetDisplay,
        remainingMs: 2000,
        searchText: makeReverseSearchCallback(cwd, getWalkedFiles()),
      });
      return res;
    }

    if (type === "glob") {
      const globPat = pattern || "**/*";
      const files = getWalkedFiles().filter((f) => {
        if (targetDisplay !== ".") {
          if (f.relPosix !== targetDisplay && !f.relPosix.startsWith(targetDisplay + "/")) {
            return false;
          }
        }
        const relFromRoot =
          targetDisplay === "."
            ? f.relPosix
            : f.relPosix.startsWith(targetDisplay + "/")
              ? f.relPosix.slice(targetDisplay.length + 1)
              : f.relPosix;
        return matchesGlob(relFromRoot, globPat) || matchesGlob(f.relPosix, globPat);
      });
      files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.relPosix.localeCompare(b.relPosix));
      if (files.length === 0) return { text: `${header}\n(no files matched)` };
      const shown = files.slice(0, maxResults).map((f) => f.relPosix);
      const extra = files.length > shown.length ? `\n... (+${files.length - shown.length} more)` : "";
      return { text: `${header}\n${shown.join("\n")}${extra}` };
    }

    if (type === "fuzzy") {
      if (!pattern) return { text: `${header}\nERROR: 'pattern' is required for fuzzy query` };
      const all = getWalkedFiles()
        .filter(
          (f) =>
            targetDisplay === "." ||
            f.relPosix === targetDisplay ||
            f.relPosix.startsWith(targetDisplay + "/"),
        )
        .map((f) => f.relPosix);
      const ranked = rankFuzzyPaths(pattern, all, maxResults);
      if (ranked.matches.length === 0) return { text: `${header}\n(no fuzzy matches)` };
      const lines = ranked.matches.map((m) => m.path);
      const extra =
        ranked.totalMatched > ranked.matches.length
          ? `\n... (+${ranked.totalMatched - ranked.matches.length} more)`
          : "";
      return { text: `${header}\n${lines.join("\n")}${extra}` };
    }

    if (type === "git") {
      const gitTokens = Array.isArray(q.gitArgs)
        ? q.gitArgs.map(String)
        : pattern
          ? splitSimpleArgs(pattern)
          : ["status", "-s"];
      const sub = gitTokens[0] ?? "";
      if (!READONLY_GIT_SUBCOMMANDS.has(sub)) {
        return {
          text: `${header}\nERROR: Read-only git subcommands only (${[...READONLY_GIT_SUBCOMMANDS].join(", ")})`,
        };
      }
      const res = await execGitNonInteractiveAsync(
        ["--no-optional-locks", "-c", "core.quotePath=false", "--no-pager", ...gitTokens],
        cwd,
        3000,
        256 * 1024,
      );
      if (res.error) return { text: `${header}\nERROR: ${res.error}` };
      if (res.timedOut) return { text: `${header}\nERROR: git timed out` };
      if (res.exitCode !== 0) {
        return { text: `${header}\nERROR: ${(res.stderr || "git failed").trim()}` };
      }
      const out = res.stdout.trimEnd();
      return { text: `${header}\n${out || "(empty)"}` };
    }

    if (!pattern) return { text: `${header}\nERROR: 'pattern' is required` };
    if (!fs.existsSync(targetAbs)) {
      return { text: `${header}\nERROR: Path not found: ${targetDisplay}` };
    }

    const fileType = q.fileType ?? q.typeFilter;
    const isSymbol = type === "symbol";
    const effectivePattern = isSymbol ? buildSymbolRegexPattern(pattern) : pattern;
    const scanCap = isSymbol ? Math.max(SYMBOL_SCAN_CAP, maxResults) : Math.max(maxResults, 60);

    const searchRes = await runStructuredSearch({
      cwd,
      targetAbs,
      targetDisplay,
      pattern: effectivePattern,
      fixedStrings: type === "text",
      ignoreCase,
      globFilter: q.glob,
      typeFilter: fileType,
      contextLines: q.enclosing ? 0 : (q.contextLines ?? 0),
      maxMatches: scanCap,
    });

    if (isSymbol) {
      if (q.enclosing) {
        return await buildEnclosingSection({
          header,
          baseCwd: cwd,
          files: searchRes.files,
          extractSymbols,
          symbolMode: { symbol: pattern, caseSensitive: !ignoreCase, maxResults },
          scanTruncated: searchRes.truncated,
        });
      }
      return buildSymbolSection({
        header,
        files: searchRes.files,
        symbol: pattern,
        caseSensitive: !ignoreCase,
        maxResults,
        scanTruncated: searchRes.truncated,
        formatSnippet: formatSearchSnippet,
      });
    }

    if (q.enclosing) {
      return await buildEnclosingSection({
        header,
        baseCwd: cwd,
        files: searchRes.files,
        extractSymbols,
        scanTruncated: searchRes.truncated,
      });
    }

    if (searchRes.files.length === 0) {
      return { text: `${header}\n(no matches)` };
    }

    const outMode = q.outputMode ?? "content";
    if (outMode === "files") {
      const shown = searchRes.files.slice(0, maxResults).map((f) => f.file);
      const extra =
        searchRes.files.length > shown.length
          ? `\n... (+${searchRes.files.length - shown.length} more files)`
          : "";
      return { text: `${header}\n${shown.join("\n")}${extra}` };
    }
    if (outMode === "count") {
      const lines = searchRes.files.slice(0, maxResults).map((f) => {
        const cnt = f.lines.filter((l) => l.isMatch).length;
        return `${f.file}: ${cnt}`;
      });
      return { text: `${header}\n${lines.join("\n")}` };
    }

    const linesOut: string[] = [header];
    let emittedMatches = 0;
    let omittedMatches = 0;
    for (const fm of searchRes.files) {
      let fileHeaderEmitted = false;
      for (const l of fm.lines) {
        if (l.isMatch) {
          if (emittedMatches >= maxResults) {
            omittedMatches += 1;
            continue;
          }
          emittedMatches += 1;
        } else if (emittedMatches >= maxResults) {
          continue;
        }
        if (!fileHeaderEmitted) {
          linesOut.push(fm.file);
          fileHeaderEmitted = true;
        }
        const marker = l.isMatch ? ":" : "-";
        linesOut.push(`  ${l.lineNumber}${marker} ${formatSearchSnippet(l)}`);
      }
    }
    if (omittedMatches > 0 || searchRes.truncated) {
      linesOut.push(
        `... (+${omittedMatches}${searchRes.truncated ? "+" : ""} more matches omitted)`,
      );
    }
    return { text: linesOut.join("\n") };
  } catch (err) {
    return { text: `${header}\nERROR: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function handleBatchSearch(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const raw = loadJsonPayload<
      BatchSearchQuery[] | { queries?: BatchSearchQuery[]; maxBytes?: number }
    >(args, ctx, { fallbackToPipedStdin: true });
    const queries = Array.isArray(raw) ? raw : raw.queries;
    if (!Array.isArray(queries) || queries.length === 0) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          'Error: `gwh search` expects a non-empty JSON array (or `{ "queries": [...] }`) of up to 20 queries.\n',
      };
    }
    if (queries.length > 20) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: Too many queries (${queries.length}); maximum is 20 per call.\n`,
      };
    }

    let walkedCache: WalkedFile[] | undefined;
    const getWalkedFiles = (): readonly WalkedFile[] => {
      if (!walkedCache) {
        walkedCache = walkWorkspaceFiles(ctx.cwd, ctx.cwd, { skipReference: true });
      }
      return walkedCache;
    };

    const sections = await Promise.all(
      queries.map((q, idx) => executeHeterogeneousQuery(q, idx, ctx.cwd, getWalkedFiles)),
    );

    const maxBytesFlag = extractFlagValue(args, "--max-bytes");
    const payloadMaxBytes = !Array.isArray(raw) ? raw.maxBytes : undefined;
    const defaultBudget = ctx.ptcInternal ? 2 * 1024 * 1024 : ctx.config.budgets.grepSpillBytes;
    const maxBytes =
      maxBytesFlag !== undefined
        ? Math.max(512, Number.parseInt(maxBytesFlag, 10) || defaultBudget)
        : typeof payloadMaxBytes === "number" && payloadMaxBytes > 0
          ? Math.trunc(payloadMaxBytes)
          : defaultBudget;

    const separator = "\n\n";
    const rawJoined = sections.map((s) => s.text).join(separator);

    let fitted = rawJoined;
    if (utf8Bytes(rawJoined) > maxBytes) {
      const sepBytes = utf8Bytes(separator) * Math.max(0, sections.length - 1);
      const byteBudgets = computeWaterFillBudgets(
        sections.map((s) => utf8Bytes(s.text)),
        Math.max(256, maxBytes - sepBytes),
      );
      const fittedParts = sections.map((sec, idx) => {
        const b = byteBudgets[idx] ?? 0;
        if (utf8Bytes(sec.text) <= b) return sec.text;
        if (sec.customFit) {
          const custom = sec.customFit(b, b);
          if (custom !== null) return custom;
        }
        return truncateWithByteNotice(sec.text, b);
      });
      fitted = fitSectionsToByteBudget(fittedParts, maxBytes, maxBytes, separator);
    }

    if (!ctx.ptcInternal && utf8Bytes(rawJoined) > ctx.config.budgets.grepSpillBytes && maxBytes > ctx.config.budgets.grepSpillBytes) {
      const spilled = spillOutputToArtifact(ctx.cwd, "search", rawJoined, 2048);
      return {
        exitCode: EXIT_CODES.OK,
        stdout: spilled.output + "\n",
        data: { queryCount: queries.length, spilledPath: spilled.displayPath },
      };
    }

    const data = {
      queryCount: queries.length,
      results: sections.map((s) => s.text),
      text: fitted,
    };

    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: fitted + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}

// ============================================================================
// Command 5: pack (ZCode context.mjs bounded context packager)
// ============================================================================

const ENTRYPOINT_PRIORITY_NAMES = new Set([
  "index.ts",
  "index.tsx",
  "index.js",
  "index.mjs",
  "main.ts",
  "main.py",
  "main.go",
  "main.rs",
  "mod.rs",
  "lib.rs",
  "__init__.py",
  "types.ts",
  "contract.ts",
  "contract.md",
  "readme.md",
]);

function readSkeletonOrOutlineForPack(
  absPath: string,
  displayPath: string,
): OutlineOrSkeletonSection | null {
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return null;
    const buf = fs.readFileSync(absPath);
    if (isBinaryBuffer(buf)) return null;
    const decoded = decodeTextBuffer(buf, displayPath);
    const lines = decoded.text.split("\n");
    const symbols = extractSymbolsFromLines(absPath, lines);
    return buildSkeletonSection(displayPath, absPath, lines, symbols);
  } catch {
    return null;
  }
}

async function handlePack(args: string[], ctx: CliContext): Promise<CommandResult> {
  try {
    const valueFlags = new Set(["--budget", "-b"]);
    const positionals = getPositionalArgs(args, valueFlags);
    const targetInput = positionals[0];
    if (!targetInput) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh pack <file|dir> [--budget 16000] [--deps] [--no-deps]\n",
      };
    }

    const { absPath: targetAbs, displayPath: targetDisplay } = resolveWorkspacePath(
      ctx.cwd,
      targetInput,
    );
    if (!fs.existsSync(targetAbs)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Target not found: ${targetDisplay}\n`,
      };
    }

    const budgetRaw = Number.parseInt(
      extractFlagValue(args, "--budget", "-b") ?? String(ctx.ptcInternal ? 64000 : 16000),
      10,
    );
    const budgetBytes = Number.isFinite(budgetRaw) && budgetRaw > 0 ? budgetRaw : 16000;
    const explicitDeps = hasFlag(args, "--deps");
    const noDeps = hasFlag(args, "--no-deps");
    const st = fs.statSync(targetAbs);

    const sections: OutlineOrSkeletonSection[] = [];
    const walkedAll = walkWorkspaceFiles(ctx.cwd, ctx.cwd, { skipReference: true });
    const searchCb = makeReverseSearchCallback(ctx.cwd, walkedAll);

    if (st.isFile()) {
      const includeDeps = !noDeps;
      const [localImports, reverseImporters, tests] = await Promise.all([
        findLocalImports(targetAbs, ctx.cwd),
        findReverseImporters(targetAbs, targetDisplay, ctx.cwd, ".", searchCb),
        findMatchingTests(targetDisplay, ctx.cwd),
      ]);

      const metaLines = [
        `# Context Pack: ${targetDisplay}`,
        `Direct local imports (${localImports.length}): ${localImports.join(", ") || "none"}`,
        `Reverse importers (${reverseImporters.length}): ${reverseImporters.slice(0, 15).join(", ") || "none"}${reverseImporters.length > 15 ? ` (+${reverseImporters.length - 15} more)` : ""}`,
        `Matching tests (${tests.length}): ${tests.join(", ") || "none"}`,
      ];
      sections.push({ kind: "static", fullText: metaLines.join("\n") });

      const targetSec = readSkeletonOrOutlineForPack(targetAbs, targetDisplay);
      if (targetSec) sections.push(targetSec);

      if (includeDeps && localImports.length > 0) {
        const depCap = explicitDeps ? 12 : 8;
        for (const depRel of localImports.slice(0, depCap)) {
          const { absPath: depAbs } = resolveWorkspacePath(ctx.cwd, depRel);
          const depSec = readSkeletonOrOutlineForPack(depAbs, depRel);
          if (depSec) {
            if (depSec.kind === "skeleton") {
              sections.push({
                ...depSec,
                header: depSec.header.replace(/^## Skeleton:/, "## Dependency Skeleton:"),
                fullText: depSec.fullText.replace(/^## Skeleton:/, "## Dependency Skeleton:"),
              });
            } else if (depSec.kind === "outline") {
              sections.push({
                ...depSec,
                header: depSec.header.replace(/^## Outline:/, "## Dependency Outline:"),
                fullText: depSec.fullText.replace(/^## Outline:/, "## Dependency Outline:"),
              });
            } else {
              sections.push(depSec);
            }
          }
        }
      }

      const rendered = packSectionsToByteBudget(sections, budgetBytes);
      const data = {
        kind: "file",
        target: targetDisplay,
        imports: localImports,
        importedBy: reverseImporters,
        tests,
        budgetBytes,
        actualBytes: utf8Bytes(rendered),
        text: rendered,
      };
      if (ctx.json) {
        return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
      }
      return { exitCode: EXIT_CODES.OK, stdout: rendered + "\n", data };
    }

    // Directory target
    const dirFiles = walkWorkspaceFiles(ctx.cwd, targetAbs, { skipReference: true });
    dirFiles.sort((a, b) => {
      const aPrio = ENTRYPOINT_PRIORITY_NAMES.has(path.posix.basename(a.relPosix).toLowerCase())
        ? 0
        : 1;
      const bPrio = ENTRYPOINT_PRIORITY_NAMES.has(path.posix.basename(b.relPosix).toLowerCase())
        ? 0
        : 1;
      return aPrio - bPrio || a.relPosix.localeCompare(b.relPosix);
    });

    const dirFileSet = new Set(dirFiles.map((f) => f.relPosix));
    const maxDirFiles = 20;
    const chosenFiles = dirFiles.slice(0, maxDirFiles);

    const externalDepsSet = new Set<string>();
    const reverseImportersSet = new Set<string>();

    if (explicitDeps || !noDeps) {
      await Promise.all(
        chosenFiles.slice(0, 12).map(async (f) => {
          const imps = await findLocalImports(f.absPath, ctx.cwd);
          for (const imp of imps) {
            if (!dirFileSet.has(imp)) externalDepsSet.add(imp);
          }
        }),
      );
      await Promise.all(
        chosenFiles.slice(0, 6).map(async (f) => {
          const revs = await findReverseImporters(f.absPath, f.relPosix, ctx.cwd, ".", searchCb);
          for (const r of revs) {
            if (!dirFileSet.has(r)) reverseImportersSet.add(r);
          }
        }),
      );
    }

    const externalDeps = [...externalDepsSet].sort();
    const reverseImporters = [...reverseImportersSet].sort();

    const headerLines = [
      `# Context Pack: ${targetDisplay}/ (${dirFiles.length} file${dirFiles.length === 1 ? "" : "s"})`,
      `Files: ${dirFiles.slice(0, 25).map((f) => f.relPosix).join(", ")}${dirFiles.length > 25 ? ` (+${dirFiles.length - 25} more)` : ""}`,
      `External local dependencies (${externalDeps.length}): ${externalDeps.slice(0, 15).join(", ") || "none"}`,
      `External reverse importers (${reverseImporters.length}): ${reverseImporters.slice(0, 15).join(", ") || "none"}`,
    ];
    sections.push({ kind: "static", fullText: headerLines.join("\n") });

    for (const f of chosenFiles) {
      const sec = readSkeletonOrOutlineForPack(f.absPath, f.relPosix);
      if (sec) sections.push(sec);
    }

    if (explicitDeps && externalDeps.length > 0) {
      for (const depRel of externalDeps.slice(0, 6)) {
        const { absPath: depAbs } = resolveWorkspacePath(ctx.cwd, depRel);
        const depSec = readSkeletonOrOutlineForPack(depAbs, depRel);
        if (depSec) {
          sections.push(
            depSec.kind === "skeleton"
              ? {
                  ...depSec,
                  header: depSec.header.replace(/^## Skeleton:/, "## Dependency Skeleton:"),
                  fullText: depSec.fullText.replace(/^## Skeleton:/, "## Dependency Skeleton:"),
                }
              : depSec,
          );
        }
      }
    }

    const rendered = packSectionsToByteBudget(sections, budgetBytes);
    const data = {
      kind: "directory",
      target: targetDisplay,
      fileCount: dirFiles.length,
      files: chosenFiles.map((f) => f.relPosix),
      externalDeps,
      reverseImporters,
      budgetBytes,
      actualBytes: utf8Bytes(rendered),
      text: rendered,
    };

    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return { exitCode: EXIT_CODES.OK, stdout: rendered + "\n", data };
  } catch (err) {
    return handleSearchError(err);
  }
}

function packSectionsToByteBudget(
  sections: readonly OutlineOrSkeletonSection[],
  maxBytes: number,
): string {
  const separator = "\n\n";
  const raw = sections.map((s) => s.fullText).join(separator);
  if (utf8Bytes(raw) <= maxBytes) return raw;

  const sepBytes = utf8Bytes(separator) * Math.max(0, sections.length - 1);
  const availBytes = Math.max(256, maxBytes - sepBytes);
  const charSizes = sections.map((s) => s.fullText.length);
  const byteSizes = sections.map((s) => utf8Bytes(s.fullText));
  const charBudgets = computeWaterFillBudgets(charSizes, availBytes);
  const byteBudgets = computeWaterFillBudgets(byteSizes, availBytes);

  const fitted = sections.map((entry, idx) => {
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

  return fitSectionsToByteBudget(fitted, maxBytes, maxBytes, separator);
}

export const intelCommands: Record<string, CommandHandler> = {
  symbol: handleSymbol,
  related: handleRelated,
  slices: handleSlices,
  search: handleBatchSearch,
  batch_search: handleBatchSearch,
  pack: handlePack,
};
