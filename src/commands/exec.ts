import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_CODES, type CliContext, type CommandHandler, type CommandResult } from "../types.js";
import {
  DEFAULT_FOREGROUND_BASH_SOFT_YIELD_MS,
  raceCompletionWithSoftYield,
  resolveLocalBashTiming,
} from "../utils/bash-timing.js";
import {
  applyExecutionTextEnv,
  decodeExecutionOutputBuffer,
  decodeTextBuffer,
  isBinaryBuffer,
  sha256Buffer,
  sha256String,
} from "../utils/encoding.js";
import {
  allocateJob,
  getJobExitPath,
  getJobLogPath,
  isTerminalJobStatus,
  loadJobMeta,
  reconcileJobMeta,
  saveJobMeta,
} from "../utils/job-store.js";
import {
  extractAllFlagValues,
  extractFlagValue,
  formatErrorWithHeadTail,
  getPositionalArgs,
  hasFlag,
  loadJsonPayload,
  loadPayloadInput,
  spillOutputToArtifact,
  truncateUtf8Tail,
  utf8Bytes,
} from "../utils/output.js";
import { getArtifactsDir, isPathInside, resolveWorkspacePath } from "../utils/paths.js";
import { terminateProcessTree } from "../utils/process-tree.js";
import { detectImageBatchInText } from "./media.js";
import {
  appendRunHistory,
  detectRunaway,
  getReadStateEntry,
  loadReadState,
  normalizeCommandForHistory,
  recordReadState,
} from "../utils/state-store.js";

// ============================================================================
// Destructive Command Blocklist & Foreground Sleep Guard (ADR-0006)
// ============================================================================

interface SafetyBlockResult {
  blocked: boolean;
  reason?: string;
}

const DESTRUCTIVE_RULES: Array<{ name: string; regex: RegExp }> = [
  {
    name: "git force push",
    regex: /\bgit\s+push\b[^\n;|&]*(?:\s--force(?:-with-lease|-if-includes)?\b|\s-f\b)/i,
  },
  {
    name: "git reset --hard",
    regex: /\bgit\s+reset\b[^\n;|&]*\s--hard\b/i,
  },
  {
    name: "git clean -f",
    regex: /\bgit\s+clean\b[^\n;|&]*\s-[a-zA-Z]*f/i,
  },
  {
    name: "deleting .git directory",
    regex:
      /\b(?:remove-item|ri|rm|del|erase|rd|rmdir)\b[^\n;|&]*(?:^|[\s"'\\/])\.git(?:[\s"'\\/]|$)/i,
  },
  {
    name: "disk formatting or partitioning",
    regex: /\b(?:format-volume|clear-disk|diskpart|format\s+[a-z]:)\b/i,
  },
  {
    name: "system shutdown or reboot",
    regex: /\b(?:stop-computer|restart-computer|shutdown\s+\/[sr]|shutdown\s+-[hr])\b/i,
  },
  {
    name: "registry deletion",
    regex: /\breg\s+delete\b/i,
  },
  {
    name: "root/home/wildcard recursive delete",
    regex:
      /\brm\b[^\n;|&]*(?:-[a-zA-Z]*(?:r[a-zA-Z]*f|f[a-zA-Z]*r)[a-zA-Z]*|(?:-[a-zA-Z]*r[a-zA-Z]*|--recursive)\s+(?:[^\n;|&]*\s)?(?:-[a-zA-Z]*f[a-zA-Z]*|--force)|(?:-[a-zA-Z]*f[a-zA-Z]*|--force)\s+(?:[^\n;|&]*\s)?(?:-[a-zA-Z]*r[a-zA-Z]*|--recursive))(?:\s+(?:--no-preserve-root|--preserve-root=\S+|--))*\s+["']?(?:\/+(?=\s|$|[;|&"'])|~(?=[/\s;|&"']|$)|\$HOME(?=[/\s;|&"']|$)|\*(?=\s|$|[;|&"']))/i,
  },
];

function checkRemoveOutsideWorkspace(command: string, cwd: string): string | undefined {
  const removeRegex = /\b(remove-item|ri|rm|del|erase|rd|rmdir)\b([^\n;|&]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = removeRegex.exec(command)) !== null) {
    const cmdName = (match[1] ?? "").toLowerCase();
    const isCmdStyleDelete =
      cmdName === "del" || cmdName === "erase" || cmdName === "rd" || cmdName === "rmdir";
    const rest = match[2] ?? "";
    const tokens = rest.match(/"[^"]+"|'[^']+'|\S+/g) ?? [];
    for (const rawTok of tokens) {
      const tok = rawTok.replace(/^["']|["']$/g, "");
      if (!tok || tok.startsWith("-")) continue;
      if (isCmdStyleDelete && /^\/[a-zA-Z](?::.*)?$/.test(tok)) continue;
      if (
        tok === "/" ||
        tok.startsWith("/") ||
        tok.includes("..") ||
        /^[a-zA-Z]:[\\/]/.test(tok) ||
        tok.startsWith("\\\\") ||
        tok.startsWith("~") ||
        /^\$(?:HOME|env:USERPROFILE|env:SystemRoot|env:ProgramFiles)/i.test(tok)
      ) {
        if (/^[a-zA-Z]:[\\/]/.test(tok) && isPathInside(cwd, tok)) {
          continue;
        }
        return `delete operation targets path outside connected workspace ("${tok}")`;
      }
    }
  }
  return undefined;
}

function checkForegroundSleep(command: string, minSeconds: number): string | undefined {
  const segments = command.split(/[;\n|&]+/);
  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;

    const msMatch =
      /\bstart-sleep\b[^\n;|&]*?(?:-milliseconds|-ms|-m)\s+(\d+(?:\.\d+)?)\b/i.exec(trimmed);
    if (msMatch) {
      const secs = Number.parseFloat(msMatch[1]) / 1000;
      if (Number.isFinite(secs) && secs >= minSeconds) {
        return `foreground sleep of ${secs}s (${msMatch[1]}ms) blocked (threshold >= ${minSeconds}s)`;
      }
      continue;
    }

    const patterns: RegExp[] = [
      /\bstart-sleep\b[^\n;|&]*?(?:-seconds|-s)?\s+(\d+(?:\.\d+)?)\b/i,
      /^sleep\s+(\d+(?:\.\d+)?)\b/i,
      /\btimeout(?:\.exe)?\s+\/t\s+(\d+)\b/i,
    ];
    for (const re of patterns) {
      const m = re.exec(trimmed);
      if (m) {
        const secs = Number.parseFloat(m[1]);
        if (Number.isFinite(secs) && secs >= minSeconds) {
          return `foreground sleep of ${secs}s blocked (threshold >= ${minSeconds}s)`;
        }
      }
    }
  }
  return undefined;
}

export function evaluateCommandSafety(
  command: string,
  cwd: string,
  allowDestructive: boolean,
  allowPatterns: readonly string[],
  sleepThreshold: number,
  isBackground = false,
): SafetyBlockResult {
  if (!isBackground) {
    const sleepReason = checkForegroundSleep(command, sleepThreshold);
    if (sleepReason) {
      return { blocked: true, reason: sleepReason };
    }
  }

  if (allowDestructive) return { blocked: false };

  for (const pat of allowPatterns) {
    try {
      if (new RegExp(pat, "i").test(command)) return { blocked: false };
    } catch {
      // ignore invalid user pattern
    }
  }

  for (const rule of DESTRUCTIVE_RULES) {
    if (rule.regex.test(command)) {
      return {
        blocked: true,
        reason: `destructive command blocked (${rule.name}). Pass --allow-destructive only with explicit user confirmation.`,
      };
    }
  }

  const outsideDelete = checkRemoveOutsideWorkspace(command, cwd);
  if (outsideDelete) {
    return {
      blocked: true,
      reason: `destructive command blocked (${outsideDelete}). Pass --allow-destructive only with explicit user confirmation.`,
    };
  }

  return { blocked: false };
}

// ============================================================================
// Semantic Non-Error Exit Code 1 (ZCode bash-semantics)
// ============================================================================

function semanticExitOneInterpretation(command: string): string | undefined {
  const segments = command
    .split(/[;\n|]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const last = segments[segments.length - 1] ?? "";
  const tokens = last.split(/\s+/);
  const cmdName = (tokens[0] ?? "").toLowerCase().replace(/\.exe$/, "");

  if (cmdName === "rg" || cmdName === "grep" || cmdName === "egrep" || cmdName === "fgrep") {
    return "No matches found";
  }
  if (cmdName === "diff") return "Files differ";
  if (cmdName === "test" || cmdName === "[") return "Condition is false";
  if (cmdName === "git") {
    const sub = tokens.slice(1).find((t) => !t.startsWith("-"))?.toLowerCase();
    if (sub === "grep") return "No matches found";
    if (sub === "diff") return "Files differ";
  }
  return undefined;
}

// ============================================================================
// Shell Runner (Windows PowerShell 5.1 UTF-8 + Process-Tree Kill + GB18030 Decode)
// ============================================================================

export function buildWrappedShellSpawn(command: string): {
  file: string;
  args: string[];
} {
  if (process.platform === "win32") {
    const wrapped = [
      "$global:LASTEXITCODE = 0",
      "[Console]::InputEncoding = [System.Text.Encoding]::UTF8",
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "$OutputEncoding = [System.Text.Encoding]::UTF8",
      command,
      "$__gwh_ok = $?",
      "if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
      "if (-not $__gwh_ok) { exit 1 }",
      "exit 0",
    ].join("\n");
    return {
      file: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", wrapped],
    };
  }
  return { file: "/bin/sh", args: ["-c", command] };
}

export interface ExecOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export function executeShellCommand(
  command: string,
  cwd: string,
  timeoutMs = 120_000,
  abortSignal?: AbortSignal,
): Promise<ExecOutput> {
  return new Promise((resolve) => {
    const started = Date.now();
    const spec = buildWrappedShellSpawn(command);
    const env = applyExecutionTextEnv({ ...process.env }, process.platform);

    const child = spawn(spec.file, spec.args, {
      cwd,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let settled = false;

    const killTree = () => {
      void terminateProcessTree(child, true, process.platform);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);

    const onAbort = () => {
      timedOut = true;
      killTree();
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    const finish = (code: number, extraErr?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
      const stdoutText = decodeExecutionOutputBuffer(Buffer.concat(stdoutChunks));
      const stderrText = extraErr
        ? extraErr
        : decodeExecutionOutputBuffer(Buffer.concat(stderrChunks));
      resolve({
        exitCode: timedOut ? 124 : code,
        stdout: stdoutText,
        stderr: stderrText,
        timedOut,
        durationMs: Date.now() - started,
      });
    };

    child.on("error", (err) => finish(1, `Failed to start shell: ${err.message}`));
    child.on("close", (code) => finish(code ?? 1));
  });
}

function combineOutput(stdout: string, stderr: string): string {
  const out = stdout.replace(/\r\n/g, "\n").trimEnd();
  const err = stderr.replace(/\r\n/g, "\n").trimEnd();
  if (out && err) return `${out}\n[stderr]\n${err}`;
  return out || err;
}

// ============================================================================
// ZCode Scoped Stale Check & Bash/PS5 Read Backfill (Apache-2.0 port)
// ============================================================================

const WRITE_COMMAND_MARKERS = new RegExp(
  [
    "--write",
    "--fix",
    "--in-place",
    "--auto-correct",
    "\\brun\\s+format\\b",
    "\\brun\\s+fix\\b",
    "\\b(yarn|pnpm)\\s+format\\b",
    "\\blint:file\\b",
    "\\blint:fix\\b",
    "\\bblack\\b",
    "\\bisort\\b",
    "\\bruff\\s+format\\b",
    "\\bcargo\\s+(fmt|fix)\\b",
    "\\brustfmt\\b",
    "\\bgo\\s+fmt\\b",
    "\\bterraform\\s+fmt\\b",
    "\\bdprint\\s+fmt\\b",
    "\\bswiftformat\\b",
    "\\bphpcbf\\b",
    // PowerShell / shell file mutators
    "\\bset-content\\b",
    "\\badd-content\\b",
    "\\bout-file\\b",
    "\\bsc\\s+",
    "\\bwriteAllText\\b",
    "\\bwriteFileSync\\b",
    "\\bsed\\s+-i\\b",
    "(?:^|[^2])>>?\\s*[^&\\s]",
    "\\bgit\\s+(?:checkout|restore|apply|merge|rebase|pull|stash)\\b",
    "\\b(?:mv|cp|move-item|copy-item|rename-item)\\b",
  ].join("|"),
  "i",
);

const MAX_BACKFILL_BYTES = 2 * 1024 * 1024;

function detectExternallyModifiedReadFiles(
  cwd: string,
  command: string,
  startedAtMs: number,
): string[] {
  const readState = loadReadState(cwd);
  const entries = Object.values(readState);
  if (entries.length === 0) return [];

  // Scope optimization: if the command clearly isn't mutating AND there are many read entries,
  // still check small workspaces (<20 entries) or whenever WRITE_COMMAND_MARKERS match.
  const isLikelyMutating = WRITE_COMMAND_MARKERS.test(command);
  if (!isLikelyMutating && entries.length > 20) {
    return [];
  }

  const stale: string[] = [];
  for (const entry of entries) {
    const absPath = path.resolve(cwd, entry.path);
    if (!fs.existsSync(absPath)) continue;
    try {
      const st = fs.statSync(absPath);
      const currentMtime = Math.floor(st.mtimeMs);
      if (isLikelyMutating) {
        if (currentMtime >= startedAtMs - 1000 && (currentMtime !== entry.mtimeMs || st.size !== entry.size)) {
          const hash = sha256Buffer(fs.readFileSync(absPath));
          if (hash !== entry.sha256) stale.push(entry.path);
        }
      } else if (currentMtime !== entry.mtimeMs || st.size !== entry.size) {
        const hash = sha256Buffer(fs.readFileSync(absPath));
        if (hash !== entry.sha256) stale.push(entry.path);
      }
    } catch {
      // ignore stat errors
    }
  }
  return stale;
}

/**
 * Backfills `read_state.json` (with `sourceTool: "Bash"`) when a non-truncated shell command
 * reads a workspace file via PowerShell `Get-Content`/`gc`/`type` or POSIX `cat`.
 * Only populates files not already in `read_state.json`.
 */
function backfillReadStateFromShell(cwd: string, command: string, wasTruncated: boolean): void {
  if (wasTruncated) return;
  // Reject pipelines/redirections that could truncate or transform output
  if (/[|>]/.test(command)) return;

  const segments = command
    .split(/[;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const seg of segments) {
    const m = /^(?:get-content|gc|type|cat)\s+(.+)$/i.exec(seg);
    if (!m) continue;
    const rawArgs = m[1].match(/"[^"]+"|'[^']+'|\S+/g) ?? [];
    const fileTokens: string[] = [];
    for (let i = 0; i < rawArgs.length; i += 1) {
      const tok = rawArgs[i];
      if (tok.startsWith("-")) {
        // Skip flags like -Raw, -Encoding UTF8, -Path
        if (/^-(?:encoding|delimiter)$/i.test(tok)) i += 1;
        if (/^-(?:totalcount|head|tail|first|last)$/i.test(tok)) {
          // Partial slice via Get-Content -Head/-Tail: skip backfill for this segment
          fileTokens.length = 0;
          break;
        }
        continue;
      }
      fileTokens.push(tok.replace(/^["']|["']$/g, ""));
    }

    for (const candidate of fileTokens) {
      try {
        const { absPath, displayPath } = resolveWorkspacePath(cwd, candidate);
        if (getReadStateEntry(cwd, absPath)) continue;
        if (!fs.existsSync(absPath)) continue;
        const st = fs.statSync(absPath);
        if (!st.isFile() || st.size > MAX_BACKFILL_BYTES) continue;
        const buf = fs.readFileSync(absPath);
        if (isBinaryBuffer(buf)) continue;
        const decoded = decodeTextBuffer(buf, displayPath);
        recordReadState(cwd, absPath, {
          path: displayPath,
          mtimeMs: Math.floor(st.mtimeMs),
          size: st.size,
          sha256: decoded.sha256,
          isPartialView: false,
          sourceTool: "Bash",
          readAt: new Date().toISOString(),
        });
      } catch {
        // Non-fatal backfill skip
      }
    }
  }
}

// ============================================================================
// Detached Watchdog Worker (`gwh __job-worker <jobId>`) & Zero-Re-Run Soft-Yield
// ============================================================================

function resolveCurrentScriptPath(): string {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    return path.resolve(process.argv[1] ?? "dist/gwh.mjs");
  }
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function waitForExitFile(
  cwd: string,
  jobId: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const exitPath = getJobExitPath(cwd, jobId);
  if (fs.existsSync(exitPath)) return Promise.resolve(true);

  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const finish = (val: boolean) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      signal?.removeEventListener("abort", onAbort);
      resolve(val);
    };
    const onAbort = () => finish(false);
    signal?.addEventListener("abort", onAbort, { once: true });

    const poll = setInterval(() => {
      if (fs.existsSync(exitPath)) {
        finish(true);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        finish(false);
      }
    }, 100);
  });
}

function spawnDetachedJobWorker(cwd: string, jobId: string): number | undefined {
  const scriptPath = resolveCurrentScriptPath();
  const worker = spawn(
    process.execPath,
    ["--no-warnings=ExperimentalWarning", scriptPath, "--cwd", cwd, "__job-worker", jobId],
    {
      cwd,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: applyExecutionTextEnv({ ...process.env }, process.platform),
    },
  );
  worker.unref();
  return worker.pid;
}

/**
 * Hidden entrypoint executed by detached job workers:
 * spawns the actual PowerShell/sh command, streams stdout/stderr directly to `output.log`,
 * enforces the hard watchdog deadline, and writes `exit.json` + updates `meta.json`.
 */
export async function runJobWorkerEntry(cwd: string, jobId: string): Promise<number> {
  const meta = loadJobMeta(cwd, jobId);
  if (!meta) return 1;

  const logAbs = getJobLogPath(cwd, jobId);
  const exitAbs = getJobExitPath(cwd, jobId);
  const startedMs = Date.now();

  const spec = buildWrappedShellSpawn(meta.command);
  const env = applyExecutionTextEnv({ ...process.env }, process.platform);

  // Open with "w" on Windows (per ZCode bash-file-output.ts: append-only handles fail on MSYS/Windows)
  const logFd = fs.openSync(logAbs, "w");
  const child = spawn(spec.file, spec.args, {
    cwd,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", logFd, logFd],
    env,
  });
  fs.closeSync(logFd);

  meta.workerPid = process.pid;
  meta.childPid = child.pid;
  meta.status = "running";
  saveJobMeta(cwd, meta);

  let timedOut = false;
  const maxRunMs = Math.max(1000, meta.maxRunMs);
  const watchdog = setTimeout(() => {
    timedOut = true;
    void terminateProcessTree(child, true, process.platform);
  }, maxRunMs);

  const exitCode = await new Promise<number | null>((resolve) => {
    child.once("error", (err) => {
      try {
        fs.appendFileSync(logAbs, `\nFailed to start shell: ${err.message}\n`, "utf8");
      } catch {
        // ignore
      }
      resolve(1);
    });
    child.once("close", (code) => resolve(code));
  });

  clearTimeout(watchdog);

  const endedAt = new Date().toISOString();
  const durationMs = Date.now() - startedMs;
  const outputBytes = fs.existsSync(logAbs) ? fs.statSync(logAbs).size : 0;

  // Re-read meta to avoid overwriting `canceled` or `auto_promoted` flags set externally
  const latest = loadJobMeta(cwd, jobId) ?? meta;
  const wasCanceled = latest.status === "canceled";
  const finalStatus = wasCanceled
    ? "canceled"
    : timedOut
      ? "timed_out"
      : exitCode === 0
        ? "succeeded"
        : "failed";

  const exitRecord = {
    status: finalStatus,
    exitCode: timedOut ? 124 : exitCode,
    endedAt,
    durationMs,
    outputBytes,
  };
  fs.writeFileSync(exitAbs, JSON.stringify(exitRecord, null, 2) + "\n", "utf8");

  latest.status = finalStatus;
  latest.exitCode = exitRecord.exitCode;
  latest.endedAt = endedAt;
  latest.durationMs = durationMs;
  latest.outputBytes = outputBytes;
  if (latest.completionOrigin !== "foreground") {
    latest.unreadCompleted = true;
  }
  saveJobMeta(cwd, latest);
  return 0;
}

// ============================================================================
// Command 1: run (foreground + --bg + --soft-yield)
// ============================================================================

async function handleRun(args: string[], ctx: CliContext): Promise<CommandResult> {
  let allowDestructive = false;
  let timeoutSecRaw: string | undefined;
  let useStdin = false;
  let argsFile: string | undefined;
  let runBg = false;
  let softYieldSec: number | undefined;
  let commandTokens: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      commandTokens = args.slice(i + 1);
      break;
    }
    if (arg === "--allow-destructive") {
      allowDestructive = true;
      continue;
    }
    if (arg === "--bg" || arg === "--background") {
      runBg = true;
      continue;
    }
    if (arg === "--soft-yield") {
      const next = args[i + 1];
      if (next !== undefined && /^\d+(?:\.\d+)?$/.test(next)) {
        softYieldSec = Number.parseFloat(next);
        i += 1;
      } else {
        softYieldSec = DEFAULT_FOREGROUND_BASH_SOFT_YIELD_MS / 1000;
      }
      continue;
    }
    if (arg.startsWith("--soft-yield=")) {
      const val = Number.parseFloat(arg.slice("--soft-yield=".length));
      softYieldSec = Number.isFinite(val) && val > 0 ? val : DEFAULT_FOREGROUND_BASH_SOFT_YIELD_MS / 1000;
      continue;
    }
    if (arg === "--stdin") {
      useStdin = true;
      continue;
    }
    if (arg === "--timeout" && i + 1 < args.length) {
      timeoutSecRaw = args[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith("--timeout=")) {
      timeoutSecRaw = arg.slice("--timeout=".length);
      continue;
    }
    if (arg === "--args-file" && i + 1 < args.length) {
      argsFile = args[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith("--args-file=")) {
      argsFile = arg.slice("--args-file=".length);
      continue;
    }
    commandTokens = args.slice(i);
    break;
  }

  let requestedTimeoutSec =
    timeoutSecRaw !== undefined ? Number.parseFloat(timeoutSecRaw) : undefined;
  if (requestedTimeoutSec !== undefined && (!Number.isFinite(requestedTimeoutSec) || requestedTimeoutSec <= 0)) {
    requestedTimeoutSec = undefined;
  }

  let command = "";
  const hasPayloadFlags = useStdin || argsFile !== undefined;

  if (hasPayloadFlags) {
    try {
      const payloadArgs: string[] = [];
      if (useStdin) payloadArgs.push("--stdin");
      if (argsFile !== undefined) payloadArgs.push("--args-file", argsFile);
      const payload = loadPayloadInput(payloadArgs, ctx);
      const trimmed = payload.raw.trim();
      if (trimmed.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmed) as {
            command?: string;
            allow_destructive?: boolean;
            timeout?: number;
            bg?: boolean;
            background?: boolean;
            soft_yield?: number;
          };
          if (typeof parsed.command === "string") {
            command = parsed.command;
            if (parsed.allow_destructive === true) allowDestructive = true;
            if (typeof parsed.timeout === "number" && parsed.timeout > 0) {
              requestedTimeoutSec = parsed.timeout;
            }
            if (parsed.bg === true || parsed.background === true) runBg = true;
            if (typeof parsed.soft_yield === "number" && parsed.soft_yield > 0) {
              softYieldSec = parsed.soft_yield;
            }
          } else {
            command = payload.raw;
          }
        } catch {
          command = payload.raw;
        }
      } else {
        command = payload.raw;
      }
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: ${err instanceof Error ? err.message : String(err)}\n`,
      };
    }
  } else {
    command = commandTokens.join(" ").trim();
  }

  if (!command) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr:
        "Usage: gwh run [--bg] [--soft-yield [sec]] [--timeout <sec>] [--allow-destructive] [--stdin | --args-file <path|->] [--] <command>\n",
    };
  }

  // PTC invariant: never auto-promote or detach inside `gwh ptc`
  if (ctx.ptcInternal) {
    runBg = false;
    softYieldSec = undefined;
  } else if (softYieldSec === undefined && !runBg && ctx.config.exec.softYieldSeconds > 0) {
    softYieldSec = ctx.config.exec.softYieldSeconds;
  }

  const safety = evaluateCommandSafety(
    command,
    ctx.cwd,
    allowDestructive,
    ctx.config.safety.allowDestructivePatterns,
    ctx.config.safety.blockForegroundSleepSeconds,
    runBg,
  );
  if (safety.blocked) {
    return {
      exitCode: EXIT_CODES.BLOCKED_DESTRUCTIVE,
      stderr: `Blocked: ${safety.reason}\n`,
    };
  }

  // ---- Path A: Explicit Background (`--bg`) or Soft-Yield (`--soft-yield`) via detached watchdog ----
  if (runBg || (softYieldSec !== undefined && softYieldSec > 0)) {
    const mode = runBg ? "explicit_background" : "managed_foreground";
    const timing = resolveLocalBashTiming(
      requestedTimeoutSec,
      mode,
      undefined,
      undefined,
    );
    const maxRunSec = Math.min(
      timing.commandTimeoutSeconds ?? ctx.config.exec.maxBgSeconds,
      ctx.config.exec.maxBgSeconds,
    );
    const maxRunMs = Math.max(1000, Math.round(maxRunSec * 1000));

    const meta = allocateJob(
      ctx.cwd,
      command,
      runBg ? "explicit_bg" : "foreground",
      maxRunMs,
    );
    const workerPid = spawnDetachedJobWorker(ctx.cwd, meta.id);
    if (workerPid && !meta.workerPid) {
      meta.workerPid = workerPid;
      saveJobMeta(ctx.cwd, meta);
    }

    // Brief startup wait so childPid is populated (up to 400ms)
    for (let i = 0; i < 8; i += 1) {
      const cur = loadJobMeta(ctx.cwd, meta.id);
      if (cur && (cur.childPid !== undefined || isTerminalJobStatus(cur.status))) break;
      await waitMs(50);
    }

    if (runBg) {
      const latest = reconcileJobMeta(ctx.cwd, loadJobMeta(ctx.cwd, meta.id) ?? meta);
      const data = {
        jobId: latest.id,
        status: latest.status,
        pid: latest.childPid ?? latest.workerPid,
        logPath: latest.logPath,
        deadlineAt: latest.deadlineAt,
      };
      if (ctx.json) {
        return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
      }
      return {
        exitCode: EXIT_CODES.OK,
        stdout: `Started background job ${latest.id} (status: ${latest.status}, pid: ${data.pid ?? "pending"}, log: ${latest.logPath}).\nInspect with: gwh job log ${latest.id} | gwh job status ${latest.id} | gwh job stop ${latest.id}\n`,
        data,
      };
    }

    // Managed foreground with zero-re-run soft-yield!
    const startedAtMs = Date.now();
    const yieldMs = Math.max(100, Math.round((softYieldSec ?? 60) * 1000));
    const waitAbort = new AbortController();
    let race: { status: "completed"; value: boolean } | { status: "yielded" };
    try {
      race = await raceCompletionWithSoftYield(
        waitForExitFile(ctx.cwd, meta.id, maxRunMs + 2_000, waitAbort.signal),
        yieldMs,
      );
    } finally {
      waitAbort.abort();
    }

    if (race.status === "yielded") {
      const latest = reconcileJobMeta(ctx.cwd, loadJobMeta(ctx.cwd, meta.id) ?? meta);
      if (!isTerminalJobStatus(latest.status)) {
        latest.executionMode = "auto_promoted";
        saveJobMeta(ctx.cwd, latest);
        const logAbs = getJobLogPath(ctx.cwd, meta.id);
        const rawLog = fs.existsSync(logAbs)
          ? decodeExecutionOutputBuffer(fs.readFileSync(logAbs))
          : "";
        const tail = rawLog.trim() ? truncateUtf8Tail(rawLog.trimEnd(), 2048) : "(no output yet)";
        const data = {
          jobId: latest.id,
          status: latest.status,
          executionMode: "auto_promoted",
          pid: latest.childPid ?? latest.workerPid,
          logPath: latest.logPath,
          preview: tail,
        };
        if (ctx.json) {
          return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
        }
        return {
          exitCode: EXIT_CODES.OK,
          stdout: `${tail}\n\n[Auto-promoted to background job ${latest.id} after ${softYieldSec}s (pid: ${data.pid ?? "unknown"}). Same process continues running; inspect with \`gwh job log ${latest.id}\` or \`gwh job status ${latest.id}\`, stop with \`gwh job stop ${latest.id}\`.]\n`,
          data,
        };
      }
    }

    // Finished before soft-yield threshold: deliver foreground result cleanly
    const latest = reconcileJobMeta(ctx.cwd, loadJobMeta(ctx.cwd, meta.id) ?? meta);
    latest.completionOrigin = "foreground";
    latest.unreadCompleted = false;
    saveJobMeta(ctx.cwd, latest);

    const logAbs = getJobLogPath(ctx.cwd, meta.id);
    const combined = fs.existsSync(logAbs)
      ? decodeExecutionOutputBuffer(fs.readFileSync(logAbs)).replace(/\r\n/g, "\n").trimEnd()
      : "";
    const exitCode = latest.exitCode ?? 0;
    const timedOut = latest.status === "timed_out";
    return finalizeRunOutput({
      cwd: ctx.cwd,
      ctx,
      command,
      combined,
      exitCode,
      timedOut,
      timeoutMs: maxRunMs,
      startedAtMs,
    });
  }

  // ---- Path B: Direct foreground execution ----
  const timing = resolveLocalBashTiming(requestedTimeoutSec, "direct_foreground");
  const timeoutMs = Math.max(1000, Math.round((timing.commandTimeoutSeconds ?? 120) * 1000));
  const startedAtMs = Date.now();
  const execRes = await executeShellCommand(command, ctx.cwd, timeoutMs, ctx.abortSignal);
  const combined = combineOutput(execRes.stdout, execRes.stderr);

  return finalizeRunOutput({
    cwd: ctx.cwd,
    ctx,
    command,
    combined,
    exitCode: execRes.exitCode,
    timedOut: execRes.timedOut,
    timeoutMs,
    startedAtMs,
  });
}

function finalizeRunOutput(input: {
  cwd: string;
  ctx: CliContext;
  command: string;
  combined: string;
  exitCode: number;
  timedOut: boolean;
  timeoutMs: number;
  startedAtMs: number;
}): CommandResult {
  const { cwd, ctx, command, combined, exitCode, timedOut, timeoutMs, startedAtMs } = input;
  const semanticNonErr =
    exitCode === 1 && !timedOut ? semanticExitOneInterpretation(command) : undefined;
  const isError = timedOut || (exitCode !== 0 && semanticNonErr === undefined);

  const history = appendRunHistory(cwd, {
    timestamp: new Date().toISOString(),
    command,
    normalizedCommand: normalizeCommandForHistory(command),
    exitCode,
    outputSha256: sha256String(combined),
    isError,
  });
  const runawayReason = detectRunaway(history);

  let wasTruncated = false;
  let renderedBody: string;
  if (combined.length === 0) {
    renderedBody = semanticNonErr
      ? `(completed with no output; ${semanticNonErr})`
      : "(completed with no output)";
  } else if (!isError) {
    if (!ctx.ptcInternal && utf8Bytes(combined) > ctx.config.budgets.runSuccessSpillBytes) {
      const spilled = spillOutputToArtifact(cwd, "run", combined, 2048);
      renderedBody = spilled.output;
      wasTruncated = true;
    } else {
      renderedBody = combined;
    }
  } else if (ctx.ptcInternal) {
    renderedBody = combined;
  } else {
    renderedBody = formatErrorWithHeadTail(
      combined,
      ctx.config.budgets.runErrorHeadBytes,
      ctx.config.budgets.runErrorTailBytes,
    );
    wasTruncated = renderedBody.length !== combined.length;
  }

  const staleFilesAfterRun = isError
    ? []
    : detectExternallyModifiedReadFiles(cwd, command, startedAtMs);
  if (!isError) {
    backfillReadStateFromShell(cwd, command, wasTruncated);
  }

  if (timedOut) {
    renderedBody += `\n[Command timed out after ${Math.round(timeoutMs / 1000)}s]`;
  } else if (isError) {
    renderedBody += `\n[Command exited with code ${exitCode}]`;
  }

  const imageBatchGuard = !isError ? detectImageBatchInText(cwd, combined) : undefined;

  return {
    exitCode: isError ? exitCode || 1 : EXIT_CODES.OK,
    stdout: renderedBody + "\n",
    reminderEvent: {
      staleFilesAfterRun,
      runawayReason,
      ...(imageBatchGuard ? { imageBatchGuard } : {}),
    },
    data: {
      exitCode: isError ? exitCode || 1 : 0,
      timedOut,
      output: renderedBody,
      staleFiles: staleFilesAfterRun,
    },
  };
}

// ============================================================================
// Command 2: checks (Concurrent independent commands)
// ============================================================================

interface CheckSpec {
  name: string;
  command: string;
}

async function handleChecks(args: string[], ctx: CliContext): Promise<CommandResult> {
  const allowDestructive = hasFlag(args, "--allow-destructive");
  const timeoutSecRaw = extractFlagValue(args, "--timeout");
  const timeoutMs =
    timeoutSecRaw !== undefined
      ? Math.max(1000, (Number.parseInt(timeoutSecRaw, 10) || 120) * 1000)
      : 120_000;

  const specs: CheckSpec[] = [];
  const cmdFlags = extractAllFlagValues(args, "--cmd");
  for (let i = 0; i < cmdFlags.length; i += 1) {
    const raw = cmdFlags[i];
    const eq = raw.indexOf("=");
    if (eq > 0) {
      specs.push({ name: raw.slice(0, eq).trim(), command: raw.slice(eq + 1).trim() });
    } else {
      specs.push({ name: `check-${i + 1}`, command: raw.trim() });
    }
  }

  if (specs.length === 0) {
    try {
      const payload = loadJsonPayload<Array<string | { name?: string; command?: string }>>(
        args,
        ctx,
        { fallbackToPipedStdin: true },
      );
      if (Array.isArray(payload)) {
        for (let i = 0; i < payload.length; i += 1) {
          const item = payload[i];
          if (typeof item === "string") {
            specs.push({ name: `check-${i + 1}`, command: item });
          } else if (item && typeof item.command === "string") {
            specs.push({ name: item.name ?? `check-${i + 1}`, command: item.command });
          }
        }
      }
    } catch (err) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: `Error: ${err instanceof Error ? err.message : String(err)}\n`,
      };
    }
  }

  if (specs.length === 0) {
    return {
      exitCode: EXIT_CODES.ERROR,
      stderr:
        'Usage: gwh checks --cmd "name=command" [--cmd ...] | --stdin | --args-file <path>\n',
    };
  }

  for (const spec of specs) {
    const safety = evaluateCommandSafety(
      spec.command,
      ctx.cwd,
      allowDestructive,
      ctx.config.safety.allowDestructivePatterns,
      ctx.config.safety.blockForegroundSleepSeconds,
    );
    if (safety.blocked) {
      return {
        exitCode: EXIT_CODES.BLOCKED_DESTRUCTIVE,
        stderr: `Blocked check "${spec.name}": ${safety.reason}\n`,
      };
    }
  }

  const results = await Promise.all(
    specs.map(async (spec) => {
      const res = await executeShellCommand(spec.command, ctx.cwd, timeoutMs, ctx.abortSignal);
      const combined = combineOutput(res.stdout, res.stderr);
      const ok = !res.timedOut && res.exitCode === 0;
      return { spec, res, combined, ok };
    }),
  );

  const failed = results.filter((r) => !r.ok);
  const summaryLines = results.map(
    (r) =>
      `[${r.ok ? "PASS" : "FAIL"}] ${r.spec.name} (${r.res.durationMs}ms, exit ${r.res.exitCode})`,
  );

  const errorDetails: string[] = [];
  for (const f of failed) {
    const truncated = formatErrorWithHeadTail(
      f.combined || "(no output)",
      ctx.config.budgets.runErrorHeadBytes,
      ctx.config.budgets.runErrorTailBytes,
    );
    errorDetails.push(`--- FAIL: ${f.spec.name} (${f.spec.command}) ---\n${truncated}`);
  }

  const out = [
    ...summaryLines,
    `Summary: ${results.length - failed.length}/${results.length} passed`,
    ...(errorDetails.length > 0 ? ["", ...errorDetails] : []),
  ].join("\n");

  return {
    exitCode: failed.length === 0 ? EXIT_CODES.OK : EXIT_CODES.ERROR,
    stdout: out + "\n",
    data: results.map((r) => ({
      name: r.spec.name,
      command: r.spec.command,
      passed: r.ok,
      exitCode: r.res.exitCode,
      durationMs: r.res.durationMs,
    })),
  };
}

// ============================================================================
// Command 3: artifact (list / read / clean)
// ============================================================================

async function handleArtifact(args: string[], ctx: CliContext): Promise<CommandResult> {
  const positionals = getPositionalArgs(args, new Set(["--offset", "--limit", "-o", "-l"]));
  const sub = positionals[0] ?? "list";
  const artifactsDir = getArtifactsDir(ctx.cwd);

  if (sub === "list") {
    if (!fs.existsSync(artifactsDir)) {
      return { exitCode: EXIT_CODES.OK, stdout: "No persisted artifacts.\n" };
    }
    const entries = fs
      .readdirSync(artifactsDir)
      .map((name) => {
        const full = path.join(artifactsDir, name);
        const st = fs.statSync(full);
        const id = name.replace(/\.(?:txt|json)$/, "");
        return { id, name, size: st.size, mtime: st.mtime.toISOString(), mtimeMs: st.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (entries.length === 0) {
      return { exitCode: EXIT_CODES.OK, stdout: "No persisted artifacts.\n" };
    }
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(entries, null, 2) + "\n" };
    }
    const lines = entries.map((e) => `${e.id} | ${e.size} bytes | ${e.mtime}`);
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Persisted artifacts (${entries.length}):\n${lines.join("\n")}\n`,
    };
  }

  if (sub === "read") {
    const id = positionals[1];
    if (!id) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr: "Usage: gwh artifact read <id> [--offset N] [--limit N]\n",
      };
    }
    if (id.includes("..") || id.includes("/") || id.includes("\\")) {
      return { exitCode: EXIT_CODES.ERROR, stderr: `Error: Invalid artifact id: "${id}".\n` };
    }

    const candidates = [
      path.join(artifactsDir, id),
      path.join(artifactsDir, `${id}.txt`),
      path.join(artifactsDir, `${id}.json`),
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (!found) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Artifact not found: ${id}\n`,
      };
    }

    const offsetRaw = Number.parseInt(extractFlagValue(args, "--offset", "-o") ?? "1", 10);
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? offsetRaw : 1;
    const limitRaw = Number.parseInt(extractFlagValue(args, "--limit", "-l") ?? "200", 10);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 200;

    const text = fs.readFileSync(found, "utf8").replace(/\r\n/g, "\n");
    const lines = text.split("\n");
    const total = lines.length > 0 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
    const startIdx = Math.min(offset - 1, total);
    const slice = lines.slice(startIdx, startIdx + limit);
    const numbered = slice.map((l, idx) => `${startIdx + idx + 1}\t${l}`);

    const header = `[Artifact ${id}: lines ${startIdx + 1}-${startIdx + slice.length} of ${total}]`;
    return { exitCode: EXIT_CODES.OK, stdout: `${header}\n${numbered.join("\n")}\n` };
  }

  if (sub === "clean") {
    if (!fs.existsSync(artifactsDir)) {
      return { exitCode: EXIT_CODES.OK, stdout: "Artifacts directory already clean.\n" };
    }
    const files = fs.readdirSync(artifactsDir);
    let removed = 0;
    for (const f of files) {
      try {
        fs.unlinkSync(path.join(artifactsDir, f));
        removed += 1;
      } catch {
        // ignore
      }
    }
    return { exitCode: EXIT_CODES.OK, stdout: `Cleaned ${removed} artifact(s).\n` };
  }

  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: "Usage: gwh artifact <list | read <id> [--offset N] [--limit N] | clean>\n",
  };
}

export const execCommands: Record<string, CommandHandler> = {
  run: handleRun,
  checks: handleChecks,
  artifact: handleArtifact,
};
