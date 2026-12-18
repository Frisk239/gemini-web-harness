/**
 * Programmatic Tool Calling (`gwh ptc`) — Node 24 `node:vm` sandboxed runtime.
 *
 * Adapted from MiniMax Code (MIT License):
 * - packages/harness/src/agent-host/execution/ptc/contracts.ts
 * - packages/harness/src/agent-host/execution/ptc/runner/run-code-tool.ts
 * - packages/harness/src/agent-host/execution/ptc/session-store/store.ts
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { EXIT_CODES, type CliContext, type CommandHandler, type CommandResult } from "../types.js";
import { atomicWriteBufferSync } from "../utils/encoding.js";
import {
  extractFlagValue,
  getPositionalArgs,
  loadPayloadInput,
  utf8Bytes,
} from "../utils/output.js";
import { getStateDir, resolveWorkspacePath } from "../utils/paths.js";
import {
  createHarnessPtcArtifactWriter,
  PTC_RETURN_NOTICE_RESERVE_BYTES,
  ptcReturnTruncationNotice,
  spillPtcReturnValue,
  truncateUtf8,
  type PtcReturnSpill,
} from "../utils/return-spill.js";
import { shortenPtcReturnValue, type PtcReturnShortenReport } from "../utils/structured-return.js";
import { PtcSubcallScheduler, type PtcToolExecutionMode } from "../utils/subcall-scheduler.js";

// ============================================================================
// Dispatcher Hook (wired by src/index.ts)
// ============================================================================

export type PtcOpDispatcher = (
  cmd: string,
  args: string[],
  ctx: CliContext,
) => Promise<CommandResult>;

let registeredPtcDispatcher: PtcOpDispatcher | undefined;

export function registerPtcDispatcher(fn: PtcOpDispatcher): void {
  registeredPtcDispatcher = fn;
}

// ============================================================================
// Constants & Contracts
// ============================================================================

const PTC_SYNC_COMPUTE_TIMEOUT_MS = 1_000;
const PTC_MAX_WALL_CLOCK_MS = 600_000;
const PTC_MAX_CONCURRENT_TOOL_CALLS = 16;
const PTC_MAX_BRIDGE_MESSAGE_BYTES = 16 * 1024 * 1024;
const PTC_MAX_STORE_VALUE_BYTES = 4 * 1024 * 1024;
const PTC_STORE_FILENAME = "ptc-store.jsonl";
const PTC_HISTORY_FILENAME = "ptc_history.json";

const PTC_TOOL_CALL_LIMIT_EXCEEDED = "PTC_TOOL_CALL_LIMIT_EXCEEDED";
const PTC_RESULT_TOO_LARGE = "PTC_RESULT_TOO_LARGE";

export interface PtcChildResult {
  status: "complete" | "truncated" | "failed";
  isError: boolean;
  exitCode: number;
  output: string;
  data: unknown;
  truncation: {
    truncated: boolean;
    fullOutputPath?: string;
  };
  error?: {
    code: string;
    message: string;
    toolCallId?: string;
  };
}

interface CompletedMutationRecord {
  index: number;
  tool: string;
  summary: string;
  exitCode: number;
  filePath?: string;
}

interface PtcStoreRecord {
  key: string;
  value: unknown;
  desc?: string;
  ts: string;
  bytes: number;
}

interface PtcPayload {
  code: string;
  timeout_ms?: number;
  args?: unknown;
  description?: string;
}

// ============================================================================
// Cross-Realm JSON Validation (blocks __proto__/constructor/prototype, depth <= 100)
// ============================================================================

function isCrossRealmPlainObject(value: unknown, vmObjProto: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null || (vmObjProto !== undefined && proto === vmObjProto);
}

export function isPtcJsonValue(value: unknown, vmObjProto?: unknown, depth = 0): boolean {
  if (depth > 100) return false;
  if (value === null || value === undefined || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!isPtcJsonValue(value[i], vmObjProto, depth + 1)) return false;
    }
    return true;
  }
  if (!isCrossRealmPlainObject(value, vmObjProto)) return false;
  const ownKeys = Object.getOwnPropertyNames(value);
  for (const key of ownKeys) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return false;
    if (!isPtcJsonValue(value[key], vmObjProto, depth + 1)) return false;
  }
  return true;
}

function normalizeHostJsonValue(value: unknown, vmObjProto?: unknown): unknown {
  if (value === undefined) return null;
  if (!isPtcJsonValue(value, vmObjProto)) {
    throw new Error(
      "PTC return value must be JSON-serializable (finite numbers, plain objects/arrays, depth <= 100, no __proto__/constructor/prototype keys).",
    );
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return null;
  return JSON.parse(serialized);
}

// ============================================================================
// Transactional Session Store (.harness/state/ptc-store.jsonl)
// ============================================================================

function loadCommittedStore(cwd: string): Map<string, PtcStoreRecord> {
  const storePath = path.join(getStateDir(cwd), PTC_STORE_FILENAME);
  const map = new Map<string, PtcStoreRecord>();
  if (!fs.existsSync(storePath)) return map;
  try {
    const raw = fs.readFileSync(storePath, "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const rec = JSON.parse(trimmed) as PtcStoreRecord;
        if (rec && typeof rec.key === "string") {
          map.set(rec.key, rec);
        }
      } catch {
        // skip corrupted trailing line
      }
    }
  } catch {
    // non-fatal
  }
  return map;
}

function commitStagedStore(cwd: string, stagedWrites: readonly PtcStoreRecord[]): void {
  if (stagedWrites.length === 0) return;
  const stateDir = getStateDir(cwd);
  fs.mkdirSync(stateDir, { recursive: true });
  const storePath = path.join(stateDir, PTC_STORE_FILENAME);
  const existing = fs.existsSync(storePath) ? fs.readFileSync(storePath, "utf8") : "";
  const lines = stagedWrites.map((rec) => JSON.stringify(rec)).join("\n") + "\n";
  const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  atomicWriteBufferSync(storePath, Buffer.from(`${existing}${prefix}${lines}`, "utf8"));
}

function appendPtcHistory(
  cwd: string,
  entry: {
    timestamp: string;
    description?: string;
    status: string;
    toolCalls: number;
    mutatedFiles?: string[];
  },
): void {
  try {
    const stateDir = getStateDir(cwd);
    fs.mkdirSync(stateDir, { recursive: true });
    const historyPath = path.join(stateDir, PTC_HISTORY_FILENAME);
    let list: unknown[] = [];
    if (fs.existsSync(historyPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(historyPath, "utf8"));
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
    list.push(entry);
    const trimmed = list.slice(-20);
    atomicWriteBufferSync(historyPath, Buffer.from(JSON.stringify(trimmed, null, 2) + "\n", "utf8"));
  } catch {
    // non-fatal
  }
}

// ============================================================================
// Payload Parsing
// ============================================================================

function loadPtcPayload(args: string[], ctx: CliContext): PtcPayload {
  const fileFlag = extractFlagValue(args, "--file", "-f");
  if (fileFlag) {
    const { absPath } = resolveWorkspacePath(ctx.cwd, fileFlag);
    if (!fs.existsSync(absPath)) {
      throw new Error(`PTC script file not found: ${fileFlag}`);
    }
    const raw = fs.readFileSync(absPath, "utf8").replace(/^\uFEFF/, "");
    if (fileFlag.toLowerCase().endsWith(".json")) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && typeof (parsed as PtcPayload).code === "string") {
        return parsed as PtcPayload;
      }
      throw new Error(`JSON file "${fileFlag}" must contain a string "code" property.`);
    }
    return { code: raw };
  }

  const payload = loadPayloadInput(args, ctx, { fallbackToPipedStdin: true });
  if (payload.source !== "none" && payload.raw.trim().length > 0) {
    const trimmed = payload.raw.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          if (typeof obj.code === "string") {
            return {
              code: obj.code,
              timeout_ms: typeof obj.timeout_ms === "number" ? obj.timeout_ms : undefined,
              args: obj.args,
              description: typeof obj.description === "string" ? obj.description : undefined,
            };
          }
        }
      } catch {
        // Fall through: raw JS code may start with `{` (block statement)
      }
    }
    return { code: payload.raw };
  }

  const valueFlags = new Set(["--args-file", "--file", "-f", "--timeout", "--max-calls", "--max-bytes"]);
  const positionals = getPositionalArgs(args, valueFlags);
  if (positionals.length > 0) {
    return { code: positionals.join(" ") };
  }

  throw new Error(
    "Expected JS script body or JSON `{ code, timeout_ms?, args?, description? }` via --args-file <path>, --file <script.mjs>, or --stdin.",
  );
}

// ============================================================================
// Child Tool Argument Builders
// ============================================================================

function asRecord(input: unknown): Record<string, unknown> {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}

function getStringField(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return undefined;
}

function formatChildArgSummary(toolName: string, input: unknown): string {
  if (typeof input === "string") return `${toolName}(${JSON.stringify(input.slice(0, 80))})`;
  const obj = asRecord(input);
  const p = getStringField(obj, "path", "file_path", "filePath", "command", "cmd", "name", "id");
  return p ? `${toolName}(${p.slice(0, 80)})` : `${toolName}(...)`;
}

function formatCompletedBeforeFailure(mutations: readonly CompletedMutationRecord[]): string {
  if (mutations.length === 0) return "";
  const lines = [
    "[Completed before failure — DO NOT redo]:",
    ...mutations.map(
      (m) => `  #${m.index} ${m.summary} (exit ${m.exitCode})`,
    ),
  ];
  return lines.join("\n");
}

// ============================================================================
// Main `gwh ptc` Handler
// ============================================================================

async function handlePtc(args: string[], ctx: CliContext): Promise<CommandResult> {
  if (!registeredPtcDispatcher) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: "Error: PTC dispatcher is not initialized.\n",
    };
  }
  const dispatch = registeredPtcDispatcher;

  let payload: PtcPayload;
  try {
    payload = loadPtcPayload(args, ctx);
  } catch (err) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: `Error: ${err instanceof Error ? err.message : String(err)}\n`,
    };
  }

  const timeoutSecFlag = extractFlagValue(args, "--timeout");
  const defaultWallClockMs = ctx.config.ptc?.maxWallClockMs ?? 120_000;
  let wallClockMs = defaultWallClockMs;
  if (timeoutSecFlag !== undefined) {
    const sec = Number.parseFloat(timeoutSecFlag);
    if (Number.isFinite(sec) && sec > 0) wallClockMs = Math.trunc(sec * 1000);
  } else if (typeof payload.timeout_ms === "number" && Number.isFinite(payload.timeout_ms) && payload.timeout_ms > 0) {
    wallClockMs = Math.trunc(payload.timeout_ms);
  }
  wallClockMs = Math.max(500, Math.min(PTC_MAX_WALL_CLOCK_MS, wallClockMs));

  const maxCallsFlag = extractFlagValue(args, "--max-calls");
  const maxToolCalls = Math.max(
    1,
    Number.parseInt(maxCallsFlag ?? String(ctx.config.ptc?.maxToolCalls ?? 100), 10) || 100,
  );

  const maxBytesFlag = extractFlagValue(args, "--max-bytes");
  const maxOuterResultBytes = Math.max(
    2048,
    Number.parseInt(maxBytesFlag ?? String(ctx.config.ptc?.maxOuterResultBytes ?? 65536), 10) ||
      65536,
  );
  const maxConsoleBytes = Math.max(1024, ctx.config.ptc?.maxConsoleBytes ?? 16384);

  const ptcRunId = `ptc-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const scheduler = new PtcSubcallScheduler(PTC_MAX_CONCURRENT_TOOL_CALLS);
  const abortController = new AbortController();
  const activeGuestTimers = new Set<ReturnType<typeof setTimeout>>();

  // Transactional session store state
  const committedStore = loadCommittedStore(ctx.cwd);
  const stagedStore = new Map<string, PtcStoreRecord>();
  const stagedOrder: PtcStoreRecord[] = [];

  // Console capture
  const consoleLines: string[] = [];
  let consoleBytesUsed = 0;
  let consoleTruncated = false;

  const appendConsole = (level: string, vals: unknown[]) => {
    if (consoleTruncated) return;
    const rendered = vals
      .map((v) => {
        if (typeof v === "string") return v;
        try {
          return JSON.stringify(v);
        } catch {
          return String(v);
        }
      })
      .join(" ");
    const line = level === "log" ? rendered : `[${level}] ${rendered}`;
    const lineBytes = utf8Bytes(line) + 1;
    if (consoleBytesUsed + lineBytes > maxConsoleBytes) {
      const rem = maxConsoleBytes - consoleBytesUsed;
      if (rem > 32) {
        consoleLines.push(truncateUtf8(line, rem - 28) + " [console output truncated]");
      } else {
        consoleLines.push("[console output truncated]");
      }
      consoleTruncated = true;
      return;
    }
    consoleLines.push(line);
    consoleBytesUsed += lineBytes;
  };

  // Call counters & mutation log
  let admittedToolCalls = 0;
  const completedMutations: CompletedMutationRecord[] = [];
  const mutatedFilesSet = new Set<string>();

  const invokeChild = async (
    toolLabel: string,
    cmd: string,
    cmdArgs: string[],
    mode: PtcToolExecutionMode,
    options?: {
      stdinText?: string;
      mutating?: boolean;
      summaryInput?: unknown;
      filePath?: string;
    },
  ): Promise<PtcChildResult> => {
    const callIdx = admittedToolCalls + 1;
    const callId = `${ptcRunId}-c${callIdx}`;

    if (admittedToolCalls >= maxToolCalls) {
      return {
        status: "failed",
        isError: true,
        exitCode: EXIT_CODES.ERROR,
        output: "",
        data: {},
        truncation: { truncated: false },
        error: {
          code: PTC_TOOL_CALL_LIMIT_EXCEEDED,
          message: `PTC refused this call after reaching the ${maxToolCalls}-call limit; it was not executed.`,
          toolCallId: callId,
        },
      };
    }

    if (abortController.signal.aborted) {
      return {
        status: "failed",
        isError: true,
        exitCode: EXIT_CODES.ERROR,
        output: "",
        data: {},
        truncation: { truncated: false },
        error: {
          code: "PTC_ABORTED",
          message: "PTC execution timed out or was cancelled.",
          toolCallId: callId,
        },
      };
    }

    admittedToolCalls += 1;

    try {
      const res = await scheduler.run(
        mode,
        async (signal) => {
          const childCtx: CliContext = {
            ...ctx,
            json: false,
            stdinText: options?.stdinText,
            ptcInternal: true,
            abortSignal: signal,
          };
          return await dispatch(cmd, cmdArgs, childCtx);
        },
        abortController.signal,
      );

      if (options?.mutating) {
        completedMutations.push({
          index: callIdx,
          tool: toolLabel,
          summary: formatChildArgSummary(toolLabel, options.summaryInput),
          exitCode: res.exitCode,
          filePath: options.filePath,
        });
        if (res.exitCode === 0 && options.filePath) {
          mutatedFilesSet.add(options.filePath);
        }
      }

      const stdout = (res.stdout ?? "").trimEnd();
      const stderr = (res.stderr ?? "").trimEnd();
      const output = [stdout, stderr].filter(Boolean).join("\n");
      const isError = res.exitCode !== 0;

      // Detect artifact spill path if child spilled anyway
      const spillMatch = /<persisted-output[^>]*\bpath="([^"]+)"/.exec(output);
      const truncated = Boolean(spillMatch);

      let data: unknown = res.data !== undefined ? res.data : {};
      if (res.data === undefined && stdout.startsWith("{")) {
        try {
          data = JSON.parse(stdout);
        } catch {
          data = {};
        }
      }

      const childResult: PtcChildResult = {
        status: isError ? "failed" : truncated ? "truncated" : "complete",
        isError,
        exitCode: res.exitCode,
        output,
        data,
        truncation: spillMatch ? { truncated: true, fullOutputPath: spillMatch[1] } : { truncated },
        ...(isError
          ? {
              error: {
                code: `EXIT_${res.exitCode}`,
                message: stderr || stdout || `${toolLabel} exited with code ${res.exitCode}`,
                toolCallId: callId,
              },
            }
          : {}),
      };

      // Enforce 16 MiB bridge cap per child result
      const serializedSize = utf8Bytes(JSON.stringify(childResult));
      if (serializedSize > PTC_MAX_BRIDGE_MESSAGE_BYTES) {
        return {
          status: "failed",
          isError: true,
          exitCode: res.exitCode,
          output: "",
          data: {},
          truncation: { truncated: true },
          error: {
            code: PTC_RESULT_TOO_LARGE,
            message: `PTC child result is ${serializedSize} bytes, over the ${PTC_MAX_BRIDGE_MESSAGE_BYTES}-byte per-call limit, so it was not delivered; the tool itself ran. Narrow the arguments and retry.`,
            toolCallId: callId,
          },
        };
      }

      return childResult;
    } catch (err) {
      return {
        status: "failed",
        isError: true,
        exitCode: EXIT_CODES.ERROR,
        output: "",
        data: {},
        truncation: { truncated: false },
        error: {
          code: "PTC_CHILD_ERROR",
          message: err instanceof Error ? err.message : String(err),
          toolCallId: callId,
        },
      };
    }
  };

  // Build exposed `tools` API (parallel read/search, sequential write/exec)
  const makeSubcommandGroup = (
    cmdName: string,
    parallelSubs: ReadonlySet<string>,
    mutatingSubs: ReadonlySet<string>,
    subHelpers: Record<string, (input?: unknown) => { sub: string; args: string[]; stdinText?: string }>,
  ) => {
    const fn = async (input: unknown): Promise<PtcChildResult> => {
      const obj = asRecord(input);
      const sub = getStringField(obj, "action", "sub", "subcommand", "op") ?? "";
      const extraArgs = Array.isArray(obj.args) ? obj.args.map(String) : [];
      const helper = subHelpers[sub];
      if (helper) {
        const built = helper(input);
        const mode: PtcToolExecutionMode = parallelSubs.has(built.sub) ? "parallel" : "sequential";
        return invokeChild(`${cmdName}.${built.sub}`, cmdName, [built.sub, ...built.args], mode, {
          stdinText: built.stdinText,
          mutating: mutatingSubs.has(built.sub),
          summaryInput: input,
        });
      }
      const mode: PtcToolExecutionMode = parallelSubs.has(sub) ? "parallel" : "sequential";
      const stdinText =
        typeof obj.stdin === "string"
          ? obj.stdin
          : obj.payload !== undefined
            ? JSON.stringify(obj.payload)
            : undefined;
      return invokeChild(
        sub ? `${cmdName}.${sub}` : cmdName,
        cmdName,
        sub ? [sub, ...extraArgs] : extraArgs,
        mode,
        { stdinText, mutating: mutatingSubs.has(sub), summaryInput: input },
      );
    };

    for (const [subName, builder] of Object.entries(subHelpers)) {
      (fn as unknown as Record<string, unknown>)[subName] = async (input?: unknown) => {
        const built = builder(input);
        const mode: PtcToolExecutionMode = parallelSubs.has(built.sub) ? "parallel" : "sequential";
        return invokeChild(`${cmdName}.${built.sub}`, cmdName, [built.sub, ...built.args], mode, {
          stdinText: built.stdinText,
          mutating: mutatingSubs.has(built.sub),
          summaryInput: input,
        });
      };
    }
    return fn;
  };

  const tools = {
    // --- PARALLEL READ / INTEL TOOLS ---
    read: async (input: unknown): Promise<PtcChildResult> => {
      const obj = typeof input === "string" ? { path: input } : asRecord(input);
      const target = getStringField(obj, "path", "file_path", "filePath") ?? "";
      const a: string[] = target ? [target] : [];
      if (obj.offset !== undefined) a.push("--offset", String(obj.offset));
      if (obj.limit !== undefined) a.push("--limit", String(obj.limit));
      if (obj.noDedup || obj.no_dedup) a.push("--no-dedup");
      return invokeChild("read", "read", a, "parallel", { summaryInput: input });
    },

    grep: async (input: unknown, extraOpts?: unknown): Promise<PtcChildResult> => {
      const obj =
        typeof input === "string"
          ? { ...asRecord(extraOpts), pattern: input }
          : asRecord(input);
      const pat = getStringField(obj, "pattern", "query") ?? "";
      const a: string[] = pat ? [pat] : [];
      const p = getStringField(obj, "path", "dir");
      if (p) a.push(p);
      const mode = getStringField(obj, "mode", "outputMode");
      if (mode) a.push("-m", mode);
      const g = getStringField(obj, "glob");
      if (g) a.push("-g", g);
      const t = getStringField(obj, "type", "fileType");
      if (t) a.push("-t", t);
      if (obj.ignoreCase || obj.ignore_case) a.push("-i");
      if (obj.multiline) a.push("-U");
      if (obj.onlyMatching || obj.only_matching) a.push("-o");
      if (obj.context !== undefined) a.push("-C", String(obj.context));
      if (obj.before !== undefined) a.push("-B", String(obj.before));
      if (obj.after !== undefined) a.push("-A", String(obj.after));
      if (obj.limit !== undefined) a.push("--limit", String(obj.limit));
      if (obj.offset !== undefined) a.push("--offset", String(obj.offset));
      return invokeChild("grep", "grep", a, "parallel", { summaryInput: input });
    },

    glob: async (input: unknown, extraOpts?: unknown): Promise<PtcChildResult> => {
      const obj =
        typeof input === "string"
          ? { ...asRecord(extraOpts), pattern: input }
          : asRecord(input);
      const pat = getStringField(obj, "pattern") ?? "**/*";
      const a: string[] = [pat];
      const dir = getStringField(obj, "dir", "path");
      if (dir) a.push(dir);
      const sort = getStringField(obj, "sort");
      if (sort) a.push("--sort", sort);
      if (obj.limit !== undefined) a.push("--limit", String(obj.limit));
      return invokeChild("glob", "glob", a, "parallel", { summaryInput: input });
    },

    outline: async (input: unknown): Promise<PtcChildResult> => {
      const a: string[] = [];
      if (typeof input === "string") {
        a.push(input);
      } else if (Array.isArray(input)) {
        a.push(...input.map(String));
      } else {
        const obj = asRecord(input);
        const paths = Array.isArray(obj.paths)
          ? obj.paths.map(String)
          : getStringField(obj, "path", "file_path", "filePath")
            ? [getStringField(obj, "path", "file_path", "filePath")!]
            : [];
        a.push(...paths);
        const mode = getStringField(obj, "mode");
        if (mode) a.push("--mode", mode);
        if (obj.maxBytes !== undefined) a.push("--max-bytes", String(obj.maxBytes));
        if (obj.limit !== undefined) a.push("--limit", String(obj.limit));
      }
      return invokeChild("outline", "outline", a, "parallel", { summaryInput: input });
    },

    skeleton: async (input: unknown): Promise<PtcChildResult> => {
      const a: string[] = [];
      if (typeof input === "string") {
        a.push(input);
      } else if (Array.isArray(input)) {
        a.push(...input.map(String));
      } else {
        const obj = asRecord(input);
        const paths = Array.isArray(obj.paths)
          ? obj.paths.map(String)
          : getStringField(obj, "path", "file_path", "filePath")
            ? [getStringField(obj, "path", "file_path", "filePath")!]
            : [];
        a.push(...paths);
        if (obj.maxBytes !== undefined) a.push("--max-bytes", String(obj.maxBytes));
      }
      a.push("--mode", "skeleton");
      return invokeChild("skeleton", "outline", a, "parallel", { summaryInput: input });
    },

    symbol: async (input: unknown, extraOpts?: unknown): Promise<PtcChildResult> => {
      const obj =
        typeof input === "string"
          ? { ...asRecord(extraOpts), name: input }
          : asRecord(input);
      const name = getStringField(obj, "name", "symbol", "pattern") ?? "";
      const a: string[] = name ? [name] : [];
      const p = getStringField(obj, "path");
      if (p) a.push(p);
      if (obj.enclosing) a.push("--enclosing");
      if (obj.ignoreCase || obj.ignore_case) a.push("-i");
      const g = getStringField(obj, "glob");
      if (g) a.push("-g", g);
      const t = getStringField(obj, "type", "fileType");
      if (t) a.push("-t", t);
      if (obj.limit !== undefined) a.push("--limit", String(obj.limit));
      return invokeChild("symbol", "symbol", a, "parallel", { summaryInput: input });
    },

    related: async (input: unknown): Promise<PtcChildResult> => {
      const obj = typeof input === "string" ? { path: input } : asRecord(input);
      const p = getStringField(obj, "path", "filePath", "file_path") ?? "";
      const a: string[] = p ? [p] : [];
      const root = getStringField(obj, "searchRoot", "root");
      if (root) a.push("--path", root);
      return invokeChild("related", "related", a, "parallel", { summaryInput: input });
    },

    slices: async (input: unknown): Promise<PtcChildResult> => {
      return invokeChild("slices", "slices", ["--stdin"], "parallel", {
        stdinText: JSON.stringify(input ?? {}),
        summaryInput: input,
      });
    },

    search: async (input: unknown): Promise<PtcChildResult> => {
      return invokeChild("search", "search", ["--stdin"], "parallel", {
        stdinText: JSON.stringify(input ?? []),
        summaryInput: input,
      });
    },

    batch_search: async (input: unknown): Promise<PtcChildResult> => {
      return invokeChild("batch_search", "batch_search", ["--stdin"], "parallel", {
        stdinText: JSON.stringify(input ?? []),
        summaryInput: input,
      });
    },

    pack: async (input: unknown): Promise<PtcChildResult> => {
      const obj = typeof input === "string" ? { path: input } : asRecord(input);
      const target = getStringField(obj, "path", "target") ?? "";
      const a: string[] = target ? [target] : [];
      if (obj.budget !== undefined) a.push("--budget", String(obj.budget));
      if (obj.deps === true) a.push("--deps");
      if (obj.deps === false) a.push("--no-deps");
      return invokeChild("pack", "pack", a, "parallel", { summaryInput: input });
    },

    stat: async (input: unknown): Promise<PtcChildResult> => {
      const paths =
        typeof input === "string"
          ? [input]
          : Array.isArray(input)
            ? input.map(String)
            : Array.isArray(asRecord(input).paths)
              ? (asRecord(input).paths as unknown[]).map(String)
              : getStringField(asRecord(input), "path", "file_path")
                ? [getStringField(asRecord(input), "path", "file_path")!]
                : [];
      return invokeChild("stat", "stat", paths, "parallel", { summaryInput: input });
    },

    media: makeSubcommandGroup(
      "media",
      new Set(["info", "check"]),
      new Set(["sheet", "thumb"]),
      {
        info: (input) => {
          const obj = typeof input === "string" ? { target: input } : asRecord(input);
          const t = getStringField(obj, "target", "path", "dir") ?? ".";
          const a = [t];
          if (obj.recursive) a.push("--recursive");
          return { sub: "info", args: a };
        },
        check: (input) => {
          const obj = typeof input === "string" ? { target: input } : asRecord(input);
          const t = getStringField(obj, "target", "path", "dir") ?? ".";
          const a = [t];
          if (obj.recursive) a.push("--recursive");
          return { sub: "check", args: a };
        },
        sheet: (input) => {
          const obj = typeof input === "string" ? { target: input } : asRecord(input);
          const t = getStringField(obj, "target", "path", "dir") ?? ".";
          const a = [t];
          if (obj.cols !== undefined) a.push("--cols", String(obj.cols));
          if (obj.rows !== undefined) a.push("--rows", String(obj.rows));
          if (obj.maxKb !== undefined) a.push("--max-kb", String(obj.maxKb));
          if (obj.outDir) a.push("--out-dir", String(obj.outDir));
          if (obj.recursive) a.push("--recursive");
          return { sub: "sheet", args: a };
        },
        thumb: (input) => {
          const obj = typeof input === "string" ? { target: input } : asRecord(input);
          const targets = Array.isArray(obj.paths)
            ? obj.paths.map(String)
            : [getStringField(obj, "target", "path") ?? "."];
          const a = [...targets];
          if (obj.maxDim !== undefined) a.push("--max-dim", String(obj.maxDim));
          if (obj.maxKb !== undefined) a.push("--max-kb", String(obj.maxKb));
          if (obj.outDir) a.push("--out-dir", String(obj.outDir));
          return { sub: "thumb", args: a };
        },
      },
    ),

    // --- HYBRID PARALLEL/SEQUENTIAL COMMAND GROUPS ---
    ctx: makeSubcommandGroup(
      "ctx",
      new Set(["search", "stats"]),
      new Set(["index", "purge"]),
      {
        search: (input) => {
          const obj = typeof input === "string" ? { query: input } : asRecord(input);
          const q = getStringField(obj, "query", "pattern") ?? "";
          const a: string[] = q ? [q] : [];
          if (obj.limit !== undefined) a.push("--limit", String(obj.limit));
          return { sub: "search", args: a };
        },
        stats: () => ({ sub: "stats", args: [] }),
        index: (input) => {
          const obj = typeof input === "string" ? { path: input } : asRecord(input);
          const p = getStringField(obj, "path");
          return { sub: "index", args: p ? [p] : [] };
        },
        purge: () => ({ sub: "purge", args: [] }),
      },
    ),

    todo: makeSubcommandGroup(
      "todo",
      new Set(["read"]),
      new Set(["write", "clear"]),
      {
        read: () => ({ sub: "read", args: [] }),
        write: (input) => ({
          sub: "write",
          args: ["--stdin"],
          stdinText: JSON.stringify(input ?? []),
        }),
        clear: () => ({ sub: "clear", args: [] }),
      },
    ),

    memory: makeSubcommandGroup(
      "memory",
      new Set(["list", "read", "check"]),
      new Set(["write", "remove"]),
      {
        list: () => ({ sub: "list", args: [] }),
        read: (input) => {
          const name = typeof input === "string" ? input : (getStringField(asRecord(input), "name", "key") ?? "");
          return { sub: "read", args: name ? [name] : [] };
        },
        check: () => ({ sub: "check", args: [] }),
        write: (input) => {
          const obj = asRecord(input);
          const name = getStringField(obj, "name", "key") ?? "";
          const content = getStringField(obj, "content", "value") ?? "";
          const a = name ? [name, "--stdin"] : ["--stdin"];
          return { sub: "write", args: a, stdinText: content };
        },
        remove: (input) => {
          const name = typeof input === "string" ? input : (getStringField(asRecord(input), "name", "key") ?? "");
          return { sub: "remove", args: name ? [name] : [] };
        },
      },
    ),

    job: makeSubcommandGroup(
      "job",
      new Set(["list", "status", "log"]),
      new Set(["stop", "clean"]),
      {
        list: (input) => {
          const status = getStringField(asRecord(input), "status");
          return { sub: "list", args: status ? ["--status", status] : [] };
        },
        status: (input) => {
          const id = typeof input === "string" ? input : (getStringField(asRecord(input), "id", "jobId") ?? "");
          return { sub: "status", args: id ? [id] : [] };
        },
        log: (input) => {
          const obj = typeof input === "string" ? { id: input } : asRecord(input);
          const id = getStringField(obj, "id", "jobId") ?? "";
          const a: string[] = id ? [id] : [];
          if (obj.offset !== undefined) a.push("--offset", String(obj.offset));
          if (obj.limit !== undefined) a.push("--limit", String(obj.limit));
          if (obj.wait !== undefined) a.push("--wait", String(obj.wait));
          return { sub: "log", args: a };
        },
        stop: (input) => {
          const obj = typeof input === "string" ? { id: input } : asRecord(input);
          const id = getStringField(obj, "id", "jobId") ?? "";
          const a: string[] = id ? [id] : [];
          const reason = getStringField(obj, "reason");
          if (reason) a.push("--reason", reason);
          return { sub: "stop", args: a };
        },
        clean: (input) => {
          const all = Boolean(asRecord(input).all);
          return { sub: "clean", args: all ? ["--all"] : [] };
        },
      },
    ),

    // --- SEQUENTIAL MUTATING / EXEC TOOLS ---
    edit: async (input: unknown): Promise<PtcChildResult> => {
      const obj = asRecord(input);
      const target = getStringField(obj, "path", "file_path", "filePath");
      const a: string[] = [];
      if (target) a.push(target);
      if (obj.replaceAll || obj.replace_all) a.push("--replace-all");
      if (obj.force) a.push("--force");
      if (obj.diff) a.push("--diff");
      a.push("--stdin");
      return invokeChild("edit", "edit", a, "sequential", {
        stdinText: JSON.stringify(obj),
        mutating: true,
        summaryInput: input,
        filePath: target,
      });
    },

    write: async (input: unknown): Promise<PtcChildResult> => {
      const obj = asRecord(input);
      const target = getStringField(obj, "path", "file_path", "filePath") ?? "";
      const content = typeof obj.content === "string" ? obj.content : "";
      const a: string[] = target ? [target] : [];
      if (obj.force) a.push("--force");
      a.push("--stdin");
      return invokeChild("write", "write", a, "sequential", {
        stdinText: content,
        mutating: true,
        summaryInput: input,
        filePath: target || undefined,
      });
    },

    patch: async (input: unknown): Promise<PtcChildResult> => {
      const obj = typeof input === "string" ? { patch: input } : asRecord(input);
      const text = typeof obj.patch === "string" ? obj.patch : typeof obj.content === "string" ? obj.content : "";
      const a: string[] = [];
      if (obj.dryRun || obj.dry_run) a.push("--dry-run");
      if (obj.force) a.push("--force");
      if (obj.diff) a.push("--diff");
      a.push("--stdin");
      return invokeChild("patch", "patch", a, "sequential", {
        stdinText: text,
        mutating: !obj.dryRun && !obj.dry_run,
        summaryInput: input,
      });
    },

    run: async (input: unknown): Promise<PtcChildResult> => {
      const obj = typeof input === "string" ? { command: input } : asRecord(input);
      const cmdStr = getStringField(obj, "command", "cmd") ?? "";
      // Forced foreground only inside PTC (no auto-promotion / no --bg)
      const a: string[] = [];
      if (obj.timeout !== undefined) a.push("--timeout", String(obj.timeout));
      if (obj.allowDestructive || obj.allow_destructive) a.push("--allow-destructive");
      a.push("--stdin");
      return invokeChild("run", "run", a, "sequential", {
        stdinText: cmdStr,
        mutating: true,
        summaryInput: cmdStr,
      });
    },
  };

  // Safe VM sandbox (NO process, require, fs, child_process, Buffer, fetch, eval/Function)
  const guestConsole = {
    log: (...vals: unknown[]) => appendConsole("log", vals),
    info: (...vals: unknown[]) => appendConsole("info", vals),
    warn: (...vals: unknown[]) => appendConsole("warn", vals),
    error: (...vals: unknown[]) => appendConsole("error", vals),
  };

  let vmObjectProto: unknown;

  const storeFn = (key: unknown, value: unknown, desc?: unknown): { key: string; bytes: number } => {
    if (typeof key !== "string" || key.trim().length === 0) {
      throw new Error("store(key, value, desc?) requires a non-empty string key.");
    }
    if (!isPtcJsonValue(value, vmObjectProto)) {
      throw new Error(
        `store("${key}", ...) value must be JSON-serializable with no reserved keys (__proto__/constructor/prototype).`,
      );
    }
    const cleanVal = value === undefined ? null : JSON.parse(JSON.stringify(value));
    const jsonBytes = utf8Bytes(JSON.stringify(cleanVal));
    if (jsonBytes > PTC_MAX_STORE_VALUE_BYTES) {
      throw new Error(
        `store("${key}", ...) value (${jsonBytes} bytes) exceeds ${PTC_MAX_STORE_VALUE_BYTES}-byte limit.`,
      );
    }
    const rec: PtcStoreRecord = {
      key: key.trim(),
      value: cleanVal,
      ...(typeof desc === "string" && desc.trim().length > 0 ? { desc: desc.trim() } : {}),
      ts: new Date().toISOString(),
      bytes: jsonBytes,
    };
    stagedStore.set(rec.key, rec);
    stagedOrder.push(rec);
    return { key: rec.key, bytes: jsonBytes };
  };

  const loadFn = (key: unknown): unknown => {
    if (typeof key !== "string" || key.trim().length === 0) return undefined;
    const k = key.trim();
    const rec = stagedStore.get(k) ?? committedStore.get(k);
    if (!rec) return undefined;
    return structuredClone(rec.value);
  };

  const safeSetTimeout = (fn: () => void, ms = 0): number => {
    const delay = Math.max(0, Math.min(wallClockMs, Number(ms) || 0));
    const t = setTimeout(() => {
      activeGuestTimers.delete(t);
      if (!abortController.signal.aborted) {
        try {
          fn();
        } catch {
          // ignore timer callback errors after exit
        }
      }
    }, delay);
    activeGuestTimers.add(t);
    return activeGuestTimers.size;
  };

  const sandbox: Record<string, unknown> = {
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    structuredClone,
    atob,
    btoa,
    setTimeout: safeSetTimeout,
    clearTimeout: () => {
      /* timers auto-cleared on exit */
    },
    __gwh_tools: tools,
    __gwh_console: guestConsole,
    __gwh_store: storeFn,
    __gwh_load: loadFn,
    __gwh_args: payload.args !== undefined ? structuredClone(payload.args) : undefined,
    __gwh_run: undefined,
  };

  const vmCtx = vm.createContext(sandbox, {
    name: "gwh-ptc-sandbox",
    codeGeneration: { strings: false, wasm: false },
  });
  vmObjectProto = vm.runInContext("Object.prototype", vmCtx);

  let timedOut = false;
  let guestError: string | undefined;
  let rawReturnValue: unknown = undefined;

  const cleanupTimers = () => {
    for (const t of activeGuestTimers) clearTimeout(t);
    activeGuestTimers.clear();
  };

  const wallTimer = setTimeout(() => {
    timedOut = true;
    const err = new Error(`PTC execution exceeded wall-clock timeout (${wallClockMs}ms).`);
    abortController.abort(err);
    scheduler.stop(err);
  }, wallClockMs);

  try {
    const script = new vm.Script(
      `__gwh_run = (async (tools, console, store, load, args) => {\n${payload.code}\n})(__gwh_tools, __gwh_console, __gwh_store, __gwh_load, __gwh_args);`,
      {
        filename: "gwh-ptc.js",
        importModuleDynamically: () => {
          throw new Error("Dynamic import() is disabled inside gwh ptc sandbox.");
        },
      },
    );

    // Run synchronous preamble under 1000ms compute guard
    script.runInContext(vmCtx, { timeout: PTC_SYNC_COMPUTE_TIMEOUT_MS });
    const runPromise = Promise.resolve(sandbox.__gwh_run);

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      abortController.signal.addEventListener(
        "abort",
        () => reject(abortController.signal.reason ?? new Error("PTC execution timed out.")),
        { once: true },
      );
    });

    rawReturnValue = await Promise.race([runPromise, timeoutPromise]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (timedOut || /Script execution timed out/i.test(msg)) {
      timedOut = true;
      guestError = msg;
      abortController.abort(err);
      scheduler.stop(err);
    } else {
      guestError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    }
  } finally {
    clearTimeout(wallTimer);
    cleanupTimers();
    if (!timedOut) {
      await scheduler.drain();
    }
  }

  // Transactional session store commit:
  // Commit on completion OR guest error; DISCARD staged writes on timeout/cancel!
  const storeCommitted = !timedOut && stagedOrder.length > 0;
  if (storeCommitted) {
    try {
      commitStagedStore(ctx.cwd, stagedOrder);
    } catch {
      // non-fatal
    }
  }

  const statusLabel = timedOut ? "timed_out" : guestError ? "failed" : "completed";
  appendPtcHistory(ctx.cwd, {
    timestamp: new Date().toISOString(),
    description: payload.description,
    status: statusLabel,
    toolCalls: admittedToolCalls,
    mutatedFiles: [...mutatedFilesSet],
  });

  const consoleText = consoleLines.join("\n");
  const failureSummary =
    (timedOut || guestError) && completedMutations.length > 0
      ? formatCompletedBeforeFailure(completedMutations)
      : "";

  // Failure or timeout path
  if (timedOut || guestError) {
    const errPayload = {
      status: statusLabel,
      error: guestError ?? "PTC execution failed.",
      toolCalls: admittedToolCalls,
      storeCommitted,
      stagedKeysDiscarded: timedOut ? [...stagedStore.keys()] : [],
      console: consoleText,
      completedBeforeFailureSummary: failureSummary || undefined,
      completedMutations,
    };

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stdout: JSON.stringify(errPayload, null, 2) + "\n",
        data: errPayload,
        reminderEvent: completedMutations.length > 0 ? { mutated: true } : undefined,
      };
    }

    const stderrParts = [`Error: PTC ${statusLabel}: ${guestError ?? "unknown error"}`];
    if (consoleText) stderrParts.push(`--- console ---\n${consoleText}`);
    if (failureSummary) stderrParts.push(failureSummary);
    if (timedOut && stagedStore.size > 0) {
      stderrParts.push(
        `[ptc store] Discarded ${stagedStore.size} uncommitted key(s) due to timeout.`,
      );
    }
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: stderrParts.join("\n") + "\n",
      data: errPayload,
      reminderEvent: completedMutations.length > 0 ? { mutated: true } : undefined,
    };
  }

  // Validate & serialize return value
  let cleanReturn: unknown;
  try {
    cleanReturn = normalizeHostJsonValue(rawReturnValue, vmObjectProto);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const failParts = [`Error: Invalid PTC return value: ${msg}`];
    if (failureSummary) failParts.push(failureSummary);
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr: failParts.join("\n") + "\n",
      reminderEvent: completedMutations.length > 0 ? { mutated: true } : undefined,
    };
  }

  const returnJson = JSON.stringify(cleanReturn);
  const returnBytes = utf8Bytes(returnJson);
  let shownJson = returnJson;
  let shortenReport: PtcReturnShortenReport | undefined;
  let spillResult: PtcReturnSpill | undefined;
  let truncationNotice = "";

  if (returnBytes > maxOuterResultBytes) {
    const shortenBudget = Math.max(512, maxOuterResultBytes - PTC_RETURN_NOTICE_RESERVE_BYTES);
    const shortened = shortenPtcReturnValue(returnJson, shortenBudget);
    shownJson = shortened.text;
    shortenReport = shortened.report;
    spillResult = await spillPtcReturnValue(
      { sessionId: "gwh", turnId: ptcRunId, toolCallId: ptcRunId },
      returnJson,
      createHarnessPtcArtifactWriter(ctx.cwd),
    );
    truncationNotice = ptcReturnTruncationNotice(
      utf8Bytes(shownJson),
      returnBytes,
      spillResult,
      shortenReport,
    );
  }

  const storedKeys = storeCommitted ? [...stagedStore.keys()] : [];
  const dataPayload = {
    status: "completed",
    toolCalls: admittedToolCalls,
    storedKeys,
    console: consoleText,
    result: spillResult ? JSON.parse(safeJsonFallback(shownJson)) : cleanReturn,
    truncated: Boolean(spillResult),
    ...(spillResult && "path" in spillResult
      ? { spillPath: spillResult.path, artifactId: spillResult.artifactId }
      : {}),
    ...(truncationNotice ? { truncationNotice } : {}),
  };

  if (ctx.json) {
    return {
      exitCode: EXIT_CODES.OK,
      stdout: JSON.stringify(dataPayload, null, 2) + "\n",
      data: dataPayload,
      reminderEvent: completedMutations.length > 0 ? { mutated: true } : undefined,
    };
  }

  const outParts: string[] = [];
  if (consoleText) {
    outParts.push(`--- console ---\n${consoleText}`);
  }
  if (spillResult) {
    outParts.push(shownJson);
    outParts.push(truncationNotice);
  } else {
    const pretty = JSON.stringify(cleanReturn, null, 2);
    outParts.push(utf8Bytes(pretty) <= maxOuterResultBytes ? pretty : returnJson);
  }
  if (storedKeys.length > 0) {
    outParts.push(`[ptc store committed: ${storedKeys.join(", ")}]`);
  }

  return {
    exitCode: EXIT_CODES.OK,
    stdout: outParts.join("\n") + "\n",
    data: dataPayload,
    reminderEvent: completedMutations.length > 0 ? { mutated: true } : undefined,
  };
}

function safeJsonFallback(text: string): string {
  try {
    JSON.parse(text);
    return text;
  } catch {
    return JSON.stringify(text);
  }
}

export const ptcCommands: Record<string, CommandHandler> = {
  ptc: handlePtc,
};
