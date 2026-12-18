/**
 * Return-value artifact spill and structured truncation notice for `gwh ptc`.
 *
 * Adapted from MiniMax Code (MIT License):
 * packages/harness/src/agent-host/execution/ptc/return-spill.ts
 *
 * Saves the full return value as indented JSON to `.harness/state/artifacts/ptc-<id>.json`
 * so `gwh artifact read <id> --offset N` (or `gwh read`) pages cleanly by lines.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteBufferSync } from "./encoding.js";
import { getArtifactsDir, toDisplayPath } from "./paths.js";
import type { PtcReturnPathCount, PtcReturnShortenReport } from "./structured-return.js";

export type PtcReturnArtifactWriter = (input: {
  readonly sessionId: string;
  readonly turnId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly text: string;
  readonly originalBytes: number;
  readonly sensitive: boolean;
}) => Promise<{
  readonly reference: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}>;

export type PtcReturnSpill =
  | {
      readonly path: string;
      readonly artifactId?: string;
      readonly chunked: boolean;
    }
  | { readonly error: string };

/** Bytes kept free for the truncation note; a longer note lists fewer paths. */
export const PTC_RETURN_NOTICE_RESERVE_BYTES = 1024;

/** Paths listed per kind in the note, each at most this many characters. */
const NOTICE_PATHS = 3;
const NOTICE_PATH_CHARS = 120;

/**
 * Creates a harness artifact writer that persists indented JSON to
 * `.harness/state/artifacts/ptc-<id>.json`.
 */
export function createHarnessPtcArtifactWriter(cwd: string): PtcReturnArtifactWriter {
  return async (input) => {
    const artifactsDir = getArtifactsDir(cwd);
    fs.mkdirSync(artifactsDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const rand = crypto.randomBytes(3).toString("hex");
    const artifactId = `ptc-${ts}-${rand}`;
    const artifactPath = path.join(artifactsDir, `${artifactId}.json`);
    const body = input.text.endsWith("\n") ? input.text : `${input.text}\n`;
    atomicWriteBufferSync(artifactPath, Buffer.from(body, "utf8"));
    return {
      reference: toDisplayPath(cwd, artifactPath),
      metadata: { artifactId },
    };
  };
}

/**
 * Saves the whole return value as indented JSON so `gwh artifact read <id> --offset N`
 * pages cleanly by lines. A write failure is reported, never thrown.
 */
export async function spillPtcReturnValue(
  call: { readonly sessionId: string; readonly turnId: string; readonly toolCallId?: string },
  valueJson: string,
  write: PtcReturnArtifactWriter,
): Promise<PtcReturnSpill> {
  let text = valueJson;
  try {
    text = JSON.stringify(JSON.parse(valueJson), null, 2);
  } catch {
    // Not parseable here: save the exact text instead.
  }
  try {
    const artifact = await write({
      sessionId: call.sessionId,
      turnId: call.turnId,
      toolCallId: call.toolCallId ?? "unknown",
      toolName: "ptc",
      text,
      originalBytes: utf8Bytes(text),
      sensitive: false,
    });
    const artifactId =
      typeof artifact.metadata?.artifactId === "string"
        ? artifact.metadata.artifactId
        : undefined;
    return {
      path: artifact.reference,
      ...(artifactId ? { artifactId } : {}),
      chunked: artifact.metadata?.read_format === "chunked_jsonl_v1",
    };
  } catch (error) {
    const code = (error as { readonly code?: unknown } | undefined)?.code;
    return { error: typeof code === "string" ? code : "write_failed" };
  }
}

/**
 * Note after a shortened return value; says what was cut and where the rest
 * is, or that it is unavailable. Stays within PTC_RETURN_NOTICE_RESERVE_BYTES
 * by listing fewer paths if needed.
 */
export function ptcReturnTruncationNotice(
  shownBytes: number,
  totalBytes: number,
  spill: PtcReturnSpill | undefined,
  report?: PtcReturnShortenReport,
): string {
  const head = `[ptc result truncated: showing ${shownBytes} of ${totalBytes} bytes.`;
  if (!report || report.mode === "head") return `${head}${spillTail(spill)}]`;
  let notice = "";
  for (let paths = NOTICE_PATHS; paths >= 0; paths--) {
    notice = `${head} ${structuredSummary(report, paths)}${spillTail(spill)}]`;
    if (utf8Bytes(notice) <= PTC_RETURN_NOTICE_RESERVE_BYTES) break;
  }
  return notice;
}

function spillTail(spill: PtcReturnSpill | undefined): string {
  if (spill && "path" in spill) {
    const readHint = spill.artifactId
      ? `gwh artifact read ${spill.artifactId} --offset 1 --limit 120`
      : `gwh read ${spill.path} --offset 1 --limit 120`;
    const chunked = spill.chunked
      ? " Artifact format: chunked JSONL; concatenate each chunk row's text field in index order."
      : "";
    return ` The full return value is saved as indented JSON at ${spill.path}; read it via \`${readHint}\`, or return a smaller value.${chunked}`;
  }
  const lost = spill
    ? ` The full return value could not be saved (${spill.error}) and is unavailable.`
    : "";
  return ` Return a smaller value or aggregate inside the code.${lost}`;
}

function structuredSummary(report: PtcReturnShortenReport, paths: number): string {
  const at = (list: readonly PtcReturnPathCount[]) =>
    paths > 0 && list.length > 0
      ? ` (at ${list
          .slice(0, paths)
          .map((entry) => noticePath(entry.path))
          .join(", ")})`
      : "";
  const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);
  const parts = [
    report.omittedKeys > 0 || report.collapsedValues > 0
      ? "Some keys or nested values are omitted, as marked."
      : "Every key and the structure are kept.",
  ];
  if (report.cutStrings > 0) {
    parts.push(
      `${report.cutStrings} long ${plural(report.cutStrings, "string keeps only its", "strings keep only their")} start and end, ${plural(report.cutStrings, "marked", "each marked")} "…[N chars cut]…"${at(report.cutStringPaths)}.`,
    );
  }
  if (report.embeddedJson > 0) {
    parts.push(
      `JSON text inside ${report.embeddedJson} ${plural(report.embeddedJson, "string is", "strings is")} shown parsed and compacted.`,
    );
  }
  if (report.omittedItems > 0) {
    parts.push(
      `${report.omittedItems} array ${plural(report.omittedItems, "item is", "items are")} omitted, marked "…[N items omitted: index a–b]…"${at(report.omittedItemPaths)}.`,
    );
  }
  if (report.omittedKeys > 0) {
    parts.push(
      `${report.omittedKeys} object ${plural(report.omittedKeys, "key is", "keys are")} omitted, marked by a "…" key${at(report.omittedKeyPaths)}.`,
    );
  }
  if (report.collapsedValues > 0) {
    parts.push(
      `${report.collapsedValues} nested ${plural(report.collapsedValues, "value is", "values are")} replaced by "[object with N keys]" or "[array of N items]"${at(report.collapsedPaths)}.`,
    );
  }
  return parts.join(" ");
}

function noticePath(pathStr: string): string {
  if (pathStr.length <= NOTICE_PATH_CHARS) return pathStr;
  let end = NOTICE_PATH_CHARS - 1;
  const code = pathStr.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${pathStr.slice(0, end)}…`;
}

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/** Keeps the beginning of `value` within `maximumBytes`, never splitting a character. */
export function truncateUtf8(value: string, maximumBytes: number): string {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength <= maximumBytes) return value;
  return new TextDecoder().decode(bytes.slice(0, Math.max(0, maximumBytes)), { stream: true });
}
