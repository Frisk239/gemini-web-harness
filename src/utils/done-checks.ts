/**
 * Typed completion criteria (ported & adapted from MiniMax Code `done-checks.ts`, MIT).
 *
 * Supports machine-verifiable assertions against workspace files:
 * - `file_exists`: verifies target file exists (even if >32 MiB)
 * - `contains`: verifies all required substrings appear in file
 * - `not_contains`: verifies none of the forbidden substrings appear in file
 * - `heading`: verifies all required Markdown heading substrings appear
 * - `regex`: verifies regex pattern matches file contents
 * - `json_valid`: verifies file parses cleanly as JSON
 *
 * Also supports MiniMax's `⟦check:{json}⟧` trailing criterion syntax inside
 * `.harness/working-memory/<task>/spec.md`.
 */
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { DoneCheckSpec } from "../types.js";
import { isPathInside, resolveWorkspacePath } from "./paths.js";

export type DoneCheck =
  | { readonly kind: "file_exists"; readonly file: string; readonly label?: string }
  | { readonly kind: "contains"; readonly file: string; readonly all: readonly string[]; readonly label?: string }
  | { readonly kind: "not_contains"; readonly file: string; readonly any: readonly string[]; readonly label?: string }
  | { readonly kind: "heading"; readonly file: string; readonly all: readonly string[]; readonly label?: string }
  | {
      readonly kind: "regex";
      readonly file: string;
      readonly pattern: string;
      readonly flags?: string;
      readonly label?: string;
    }
  | { readonly kind: "json_valid"; readonly file: string; readonly label?: string };

export function toDoneCheck(spec: DoneCheckSpec): DoneCheck {
  return spec;
}

export interface DoneCriterion {
  readonly text: string;
  readonly check?: DoneCheck;
}

export interface DoneCheckResult {
  readonly criterion: string;
  readonly check: DoneCheck;
  readonly passed: boolean;
  /**
   * The check could not run: no delivered/workspace file matches `file`, or the file
   * cannot be read / exceeds MAX_CHECK_BYTES. Escalates to judgement (PARTIAL) instead of silent pass.
   */
  readonly unchecked?: true;
  readonly detail: string;
}

export interface UnreadableDeliverable {
  readonly unreadable: "too_large" | "failed";
  readonly bytes?: number;
  readonly error?: string;
}

export type ReadDeliverable = (
  filePath: string,
) => Promise<string | UnreadableDeliverable | undefined>;

export type SizeDeliverable = (filePath: string) => Promise<number | undefined>;

const MARK = /\s*⟦check:(\{.*\})⟧\s*$/u;
export const MAX_CHECK_BYTES = 32 * 1024 * 1024;

function nonEmptyStrings(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === "string" && item.trim().length > 0)
  );
}

/** Whether a value is a well-formed DoneCheck; invalid objects are rejected cleanly. */
export function isDoneCheck(value: unknown): value is DoneCheck {
  if (typeof value !== "object" || value === null) return false;
  const check = value as Record<string, unknown>;
  if (typeof check.file !== "string" || !check.file.trim()) return false;
  switch (check.kind) {
    case "file_exists":
    case "json_valid":
      return true;
    case "contains":
    case "heading":
      return nonEmptyStrings(check.all);
    case "not_contains":
      return nonEmptyStrings(check.any);
    case "regex":
      if (typeof check.pattern !== "string" || check.pattern.length === 0) return false;
      if (check.flags !== undefined && typeof check.flags !== "string") return false;
      try {
        new RegExp(check.pattern, typeof check.flags === "string" ? check.flags : "u");
        return true;
      } catch {
        return false;
      }
    default:
      return false;
  }
}

export function encodeCriterion(text: string, check?: DoneCheck): string {
  const trimmed = text.trim();
  return check ? `${trimmed} ⟦check:${JSON.stringify(check)}⟧` : trimmed;
}

export function parseCriterion(raw: string): DoneCriterion {
  const match = MARK.exec(raw);
  if (!match?.[1]) return { text: raw.trim() };
  try {
    const check: unknown = JSON.parse(match[1]);
    if (isDoneCheck(check)) return { text: raw.slice(0, match.index).trim(), check };
  } catch {
    // Malformed mark stays plain human text
  }
  return { text: raw.trim() };
}

export function criterionText(raw: string): string {
  return parseCriterion(raw).text;
}

/**
 * Resolves a check's `file` against `delivered` paths: exact match, unique suffix match,
 * or unique basename match. Falls back to `file` itself when `allowDirectWorkspacePath` is true.
 */
export function matchDeliverable(
  file: string,
  delivered: readonly string[],
  allowDirectWorkspacePath = true,
): string | undefined {
  const name = file.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (delivered.length > 0) {
    const exact = delivered.find((p) => p.replace(/\\/g, "/").replace(/^\.\//, "") === name);
    if (exact) return exact;
    const suffix = delivered.filter((p) => p.replace(/\\/g, "/").endsWith(`/${name}`));
    if (suffix.length === 1) return suffix[0];
    const named = delivered.filter((p) => basename(p) === basename(name));
    if (named.length === 1) return named[0];
  }
  return allowDirectWorkspacePath ? name : undefined;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

/** Workspace-confined deliverable reader rejecting `..` and symlink escapes. */
export function deliverableReader(workspaceDir: string): ReadDeliverable {
  return async (targetPath) => {
    let absPath: string;
    try {
      const resolved = resolveWorkspacePath(workspaceDir, targetPath);
      if (!isPathInside(workspaceDir, resolved.absPath)) {
        return { unreadable: "failed", error: "path escapes workspace" };
      }
      absPath = resolved.absPath;
    } catch (err) {
      return {
        unreadable: "failed",
        error: err instanceof Error ? err.message : String(err),
      };
    }

    try {
      const info = await stat(absPath);
      if (!info.isFile()) return { unreadable: "failed", error: "not a regular file" };
      if (info.size > MAX_CHECK_BYTES) return { unreadable: "too_large", bytes: info.size };
      return (await readFile(absPath)).toString("utf8");
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      return { unreadable: "failed", error: code ?? String(error) };
    }
  };
}

/** Workspace-confined file size lookup without reading contents. */
export function deliverableSize(workspaceDir: string): SizeDeliverable {
  return async (targetPath) => {
    try {
      const { absPath } = resolveWorkspacePath(workspaceDir, targetPath);
      const info = await stat(absPath);
      return info.isFile() ? info.size : undefined;
    } catch {
      return undefined;
    }
  };
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function uncheckedDetail(
  file: string,
  matchedPath: string | undefined,
  result: UnreadableDeliverable | undefined,
): string {
  if (matchedPath === undefined) return `No delivered file matched "${file}"; unchecked.`;
  if (!result) return `File "${matchedPath}" does not exist on disk.`;
  if (result.unreadable === "too_large") {
    return `File "${matchedPath}" is ${megabytes(result.bytes ?? 0)} (> ${megabytes(MAX_CHECK_BYTES)} limit); unchecked.`;
  }
  return `Failed reading "${matchedPath}" (${result.error ?? "unknown error"}); unchecked.`;
}

function extractMarkdownHeadings(text: string): string[] {
  return text
    .split(/\r?\n/u)
    .map((line) => /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/u.exec(line)?.[1])
    .filter((line): line is string => line !== undefined);
}

function evaluateCheckOutcome(check: DoneCheck, content: string): string {
  switch (check.kind) {
    case "file_exists":
      return "";
    case "contains": {
      const missing = check.all.filter((needle) => !content.includes(needle));
      return missing.length > 0 ? `missing: ${missing.join(", ")}` : "";
    }
    case "not_contains": {
      const found = check.any.filter((needle) => content.includes(needle));
      return found.length > 0 ? `forbidden text found: ${found.join(", ")}` : "";
    }
    case "heading": {
      const titles = extractMarkdownHeadings(content);
      const missing = check.all.filter((needle) => !titles.some((t) => t.includes(needle)));
      return missing.length > 0 ? `missing heading(s): ${missing.join(", ")}` : "";
    }
    case "regex": {
      const re = new RegExp(check.pattern, check.flags ?? "u");
      return re.test(content) ? "" : `regex /${check.pattern}/${check.flags ?? "u"} did not match`;
    }
    case "json_valid": {
      try {
        JSON.parse(content.replace(/^\uFEFF/, ""));
        return "";
      } catch (err) {
        return `invalid JSON: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }
}

export function failedCheck(result: DoneCheckResult): boolean {
  return !result.passed && !result.unchecked;
}

export function formatDefaultCriterionLabel(check: DoneCheck): string {
  switch (check.kind) {
    case "file_exists":
      return `file_exists(${check.file})`;
    case "contains":
      return `contains(${check.file}: ${check.all.join(", ")})`;
    case "not_contains":
      return `not_contains(${check.file}: ${check.any.join(", ")})`;
    case "heading":
      return `heading(${check.file}: ${check.all.join(", ")})`;
    case "regex":
      return `regex(${check.file}: /${check.pattern}/${check.flags ?? "u"})`;
    case "json_valid":
      return `json_valid(${check.file})`;
  }
}

async function runSingleCheck(
  criterion: string,
  check: DoneCheck,
  delivered: readonly string[],
  read: ReadDeliverable,
  options?: { allowDirectWorkspacePath?: boolean; missingFileIsFailure?: boolean },
): Promise<DoneCheckResult> {
  const matchedPath = matchDeliverable(
    check.file,
    delivered,
    options?.allowDirectWorkspacePath ?? true,
  );
  const content = matchedPath === undefined ? undefined : await read(matchedPath);

  if (check.kind === "file_exists") {
    if (content !== undefined && (typeof content === "string" || content.unreadable === "too_large")) {
      return { criterion, check, passed: true, detail: "" };
    }
    if (content === undefined && options?.missingFileIsFailure) {
      return {
        criterion,
        check,
        passed: false,
        detail: `Required file missing on disk: ${matchedPath ?? check.file}`,
      };
    }
  }

  if (typeof content !== "string") {
    const detail = uncheckedDetail(check.file, matchedPath, content);
    if (content === undefined && options?.missingFileIsFailure) {
      return { criterion, check, passed: false, detail };
    }
    return { criterion, check, passed: false, unchecked: true, detail };
  }

  const detail = evaluateCheckOutcome(check, content);
  return { criterion, check, passed: detail === "", detail };
}

/** Runs every `⟦check:{...}⟧` criterion in `criteria`; plain criteria are skipped. */
export async function runDoneChecks(
  criteria: readonly string[],
  delivered: readonly string[],
  read: ReadDeliverable,
  options?: { allowDirectWorkspacePath?: boolean; missingFileIsFailure?: boolean },
): Promise<DoneCheckResult[]> {
  const results: DoneCheckResult[] = [];
  for (const raw of criteria) {
    const { text, check } = parseCriterion(raw);
    if (!check) continue;
    results.push(await runSingleCheck(text || formatDefaultCriterionLabel(check), check, delivered, read, options));
  }
  return results;
}

/** Runs an explicit array of typed `DoneCheck` objects (from `--assert`, `--assert-file`, or `config.verify.doneChecks`). */
export async function runTypedDoneChecks(
  checks: readonly DoneCheck[],
  delivered: readonly string[],
  read: ReadDeliverable,
  options?: { allowDirectWorkspacePath?: boolean; missingFileIsFailure?: boolean },
): Promise<DoneCheckResult[]> {
  const results: DoneCheckResult[] = [];
  for (const check of checks) {
    results.push(
      await runSingleCheck(formatDefaultCriterionLabel(check), check, delivered, read, options),
    );
  }
  return results;
}
