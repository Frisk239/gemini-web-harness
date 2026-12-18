import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  BackupEntry,
  BackupFileRecord,
  HarnessConfig,
  ReadStateEntry,
  ReminderEvent,
  RunHistoryEntry,
  RuntimeMeta,
  TodoItem,
  VerifyLastRecord,
} from "../types.js";
import { atomicWriteBufferSync } from "./encoding.js";
import {
  getBackupsDir,
  getStateDir,
  normalizePathKey,
  resolveWorkspacePath,
} from "./paths.js";

const DEFAULT_META: RuntimeMeta = {
  callCount: 0,
  opsSinceTodoUpdate: 0,
  lastHandoffReminderAtCall: 0,
};

function stateFilePath(cwd: string, filename: string): string {
  return path.join(getStateDir(cwd), filename);
}

function readJsonState<T>(cwd: string, filename: string, fallback: T): T {
  const filePath = stateFilePath(cwd, filename);
  if (!fs.existsSync(filePath)) return structuredClone(fallback);
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return structuredClone(fallback);
  }
}

function writeJsonState(cwd: string, filename: string, value: unknown): void {
  const filePath = stateFilePath(cwd, filename);
  const data = Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
  atomicWriteBufferSync(filePath, data);
}

// --- Read State ---

export function loadReadState(cwd: string): Record<string, ReadStateEntry> {
  return readJsonState<Record<string, ReadStateEntry>>(cwd, "read_state.json", {});
}

export function saveReadState(cwd: string, state: Record<string, ReadStateEntry>): void {
  writeJsonState(cwd, "read_state.json", state);
}

export function getReadStateEntry(cwd: string, absPath: string): ReadStateEntry | undefined {
  const state = loadReadState(cwd);
  return state[normalizePathKey(absPath)];
}

export function recordReadState(cwd: string, absPath: string, entry: ReadStateEntry): void {
  const state = loadReadState(cwd);
  const key = normalizePathKey(absPath);
  delete state[key];
  state[key] = entry;
  // Cap map size to 500 entries (oldest pruned)
  const keys = Object.keys(state);
  if (keys.length > 500) {
    for (const oldKey of keys.slice(0, keys.length - 500)) {
      delete state[oldKey];
    }
  }
  saveReadState(cwd, state);
}

// --- Todos ---

export function loadTodos(cwd: string): TodoItem[] {
  return readJsonState<TodoItem[]>(cwd, "todos.json", []);
}

export function saveTodos(cwd: string, todos: TodoItem[]): void {
  writeJsonState(cwd, "todos.json", todos);
  const meta = loadMeta(cwd);
  meta.opsSinceTodoUpdate = 0;
  saveMeta(cwd, meta);
}

// --- Dirty Files ---

export function loadDirtyFiles(cwd: string): string[] {
  return readJsonState<string[]>(cwd, "dirty_files.json", []);
}

export function markDirtyFile(cwd: string, displayPath: string): void {
  const normalized = displayPath.replace(/\\/g, "/");
  const dirty = loadDirtyFiles(cwd);
  if (!dirty.includes(normalized)) {
    dirty.push(normalized);
    writeJsonState(cwd, "dirty_files.json", dirty);
  }
}

export function clearDirtyFiles(cwd: string): void {
  writeJsonState(cwd, "dirty_files.json", []);
}

// --- Verify Last Record ---

export function loadVerifyLast(cwd: string): VerifyLastRecord | undefined {
  const filePath = stateFilePath(cwd, "verify_last.json");
  if (!fs.existsSync(filePath)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as VerifyLastRecord;
  } catch {
    return undefined;
  }
}

export function saveVerifyLast(cwd: string, record: VerifyLastRecord): void {
  writeJsonState(cwd, "verify_last.json", record);
}

// --- Run History & 6-Signal Runaway Detection ---

export function loadRunHistory(cwd: string): RunHistoryEntry[] {
  return readJsonState<RunHistoryEntry[]>(cwd, "run_history.json", []);
}

export function appendRunHistory(cwd: string, entry: RunHistoryEntry): RunHistoryEntry[] {
  const history = loadRunHistory(cwd);
  history.push(entry);
  const trimmed = history.slice(-20);
  writeJsonState(cwd, "run_history.json", trimmed);
  return trimmed;
}

export function normalizeCommandForHistory(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

/**
 * 6-signal runaway / doom-loop detector (including A->B->A->B cycle).
 */
export function detectRunaway(history: readonly RunHistoryEntry[]): string | undefined {
  const len = history.length;
  if (len < 2) return undefined;
  const last = history[len - 1];

  // Signal 1: Identical command + identical output repeated >= 2 times consecutively
  const prev = history[len - 2];
  if (
    last.normalizedCommand === prev.normalizedCommand &&
    last.outputSha256 === prev.outputSha256
  ) {
    return "identical command produced identical output twice in a row";
  }

  // Signal 2: Alternating A -> B -> A -> B (abab) cycle in last 4 commands
  if (len >= 4) {
    const a1 = history[len - 4];
    const b1 = history[len - 3];
    const a2 = history[len - 2];
    const b2 = history[len - 1];
    if (
      a1.normalizedCommand !== b1.normalizedCommand &&
      a1.normalizedCommand === a2.normalizedCommand &&
      b1.normalizedCommand === b2.normalizedCommand
    ) {
      return "alternating A->B->A->B command cycle detected";
    }
  }

  // Signal 3: Same command failing >= 3 times in last 5 runs
  const recent5 = history.slice(-5);
  if (last.isError) {
    const sameCmdErrors = recent5.filter(
      (h) => h.isError && h.normalizedCommand === last.normalizedCommand,
    ).length;
    if (sameCmdErrors >= 3) {
      return `same command failed ${sameCmdErrors} times in the last ${recent5.length} runs`;
    }
  }

  // Signal 4: Same error output hash repeated >= 3 times in last 5 runs
  if (last.isError) {
    const sameErrHash = recent5.filter(
      (h) => h.isError && h.outputSha256 === last.outputSha256,
    ).length;
    if (sameErrHash >= 3) {
      return `identical error signature repeated ${sameErrHash} times in recent runs`;
    }
  }

  // Signal 5: >= 5 consecutive failing commands
  if (len >= 5 && recent5.every((h) => h.isError)) {
    return "5 consecutive failing commands detected";
  }

  // Signal 6: Identical command repeated >= 4 times in last 6 runs regardless of output
  const recent6 = history.slice(-6);
  const sameCmdCount = recent6.filter(
    (h) => h.normalizedCommand === last.normalizedCommand,
  ).length;
  if (sameCmdCount >= 4) {
    return `command repeated ${sameCmdCount} times in the last ${recent6.length} runs`;
  }

  return undefined;
}

// --- Rolling 50-Step Backups / Undo ---

export function loadBackups(cwd: string): BackupEntry[] {
  return readJsonState<BackupEntry[]>(cwd, "backups.json", []);
}

export function saveBackups(cwd: string, backups: BackupEntry[]): void {
  writeJsonState(cwd, "backups.json", backups);
}

export interface BackupTargetInput {
  absPath: string;
  displayPath: string;
  movedFrom?: string;
}

export function backupBeforeMutate(
  cwd: string,
  op: "write" | "edit" | "patch",
  targets: readonly BackupTargetInput[],
  maxSteps = 50,
): BackupEntry {
  const backupsDir = getBackupsDir(cwd);
  fs.mkdirSync(backupsDir, { recursive: true });

  const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const files: BackupFileRecord[] = [];

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    const existed = fs.existsSync(target.absPath);
    if (existed) {
      const backupFileName = `${id}-${i}.bak`;
      const backupFullPath = path.join(backupsDir, backupFileName);
      fs.copyFileSync(target.absPath, backupFullPath);
      files.push({
        path: target.displayPath.replace(/\\/g, "/"),
        existed: true,
        backupFile: backupFileName,
        ...(target.movedFrom ? { movedFrom: target.movedFrom.replace(/\\/g, "/") } : {}),
      });
    } else {
      files.push({
        path: target.displayPath.replace(/\\/g, "/"),
        existed: false,
        ...(target.movedFrom ? { movedFrom: target.movedFrom.replace(/\\/g, "/") } : {}),
      });
    }
  }

  const entry: BackupEntry = {
    id,
    timestamp: new Date().toISOString(),
    op,
    files,
  };

  const backups = loadBackups(cwd);
  backups.push(entry);

  while (backups.length > maxSteps) {
    const removed = backups.shift();
    if (removed) {
      for (const f of removed.files) {
        if (f.backupFile) {
          const p = path.join(backupsDir, f.backupFile);
          try {
            if (fs.existsSync(p)) fs.unlinkSync(p);
          } catch {
            // best effort cleanup
          }
        }
      }
    }
  }

  saveBackups(cwd, backups);
  return entry;
}

export function listUndo(cwd: string): BackupEntry[] {
  return loadBackups(cwd);
}

export interface RestoreUndoResult {
  restoredEntries: BackupEntry[];
  restoredFiles: string[];
  deletedCreatedFiles: string[];
}

export function restoreUndo(
  cwd: string,
  options: { steps?: number; id?: string },
): RestoreUndoResult {
  const backups = loadBackups(cwd);
  if (backups.length === 0) {
    throw new Error("No undo snapshots available.");
  }

  let toRestore: BackupEntry[];
  let remaining: BackupEntry[];

  if (options.id) {
    const idx = backups.findIndex((b) => b.id === options.id);
    if (idx === -1) {
      throw new Error(`Undo snapshot not found: ${options.id}`);
    }
    toRestore = backups.slice(idx).reverse();
    remaining = backups.slice(0, idx);
  } else {
    const steps = Math.max(1, options.steps ?? 1);
    if (steps > backups.length) {
      throw new Error(`Requested ${steps} undo steps, but only ${backups.length} snapshots exist.`);
    }
    toRestore = backups.slice(backups.length - steps).reverse();
    remaining = backups.slice(0, backups.length - steps);
  }

  const backupsDir = getBackupsDir(cwd);
  const restoredFiles: string[] = [];
  const deletedCreatedFiles: string[] = [];

  for (const entry of toRestore) {
    for (const fileRec of [...entry.files].reverse()) {
      const { absPath } = resolveWorkspacePath(cwd, fileRec.path);
      if (fileRec.existed && fileRec.backupFile) {
        const bakPath = path.join(backupsDir, fileRec.backupFile);
        if (!fs.existsSync(bakPath)) {
          throw new Error(`Backup blob missing for ${fileRec.path}: ${fileRec.backupFile}`);
        }
        const data = fs.readFileSync(bakPath);
        atomicWriteBufferSync(absPath, data);
        restoredFiles.push(fileRec.path);
      } else if (!fileRec.existed) {
        if (fs.existsSync(absPath)) {
          fs.unlinkSync(absPath);
          deletedCreatedFiles.push(fileRec.path);
        }
      }
      if (fileRec.backupFile) {
        const bakPath = path.join(backupsDir, fileRec.backupFile);
        try {
          if (fs.existsSync(bakPath)) fs.unlinkSync(bakPath);
        } catch {
          // ignore
        }
      }
    }
  }

  saveBackups(cwd, remaining);
  return { restoredEntries: toRestore, restoredFiles, deletedCreatedFiles };
}

// --- Runtime Meta & Event-Driven Reminders ---

export function loadMeta(cwd: string): RuntimeMeta {
  return {
    ...DEFAULT_META,
    ...readJsonState<Partial<RuntimeMeta>>(cwd, "meta.json", DEFAULT_META),
  };
}

export function saveMeta(cwd: string, meta: RuntimeMeta): void {
  writeJsonState(cwd, "meta.json", meta);
}

export function bumpCallCount(
  cwd: string,
  options?: { mutatingOrRun?: boolean; todoUpdated?: boolean; command?: string },
): RuntimeMeta {
  const meta = loadMeta(cwd);
  meta.callCount += 1;
  if (options?.command) meta.lastCommand = options.command;
  if (options?.todoUpdated) {
    meta.opsSinceTodoUpdate = 0;
  } else if (options?.mutatingOrRun) {
    meta.opsSinceTodoUpdate += 1;
  }
  saveMeta(cwd, meta);
  return meta;
}

/**
 * Emits concise 1-line `<harness-reminder>` tags ONLY for state-driven events:
 * 1. 6-signal runaway / doom-loop (incl. abab cycle)
 * 2. External stale-read after `run`
 * 3. Unverified dirty files
 * 4. Todo drift (>= threshold mutating/run ops when todos exist)
 * 5. Long-session handoff (every N calls)
 * 6. Background job anti-polling guard (consecutive 0-byte polls while running)
 */
export function getReminders(
  cwd: string,
  event: ReminderEvent,
  config: HarnessConfig,
): string[] {
  if (!config.reminders.enabled) return [];

  const reminders: string[] = [];

  if (event.runawayReason) {
    reminders.push(
      `<harness-reminder event="runaway">Loop signal (${event.runawayReason}): pause and change approach calmly (no catastrophizing); do not save transient errors to .harness/memory/.</harness-reminder>`,
    );
  }

  if (event.staleFilesAfterRun && event.staleFilesAfterRun.length > 0) {
    const shown = event.staleFilesAfterRun.slice(0, 5).join(", ");
    const extra =
      event.staleFilesAfterRun.length > 5
        ? ` (+${event.staleFilesAfterRun.length - 5} more)`
        : "";
    reminders.push(
      `<harness-reminder event="stale-read">Previously read files changed externally after run: ${shown}${extra}. Re-run gwh read before editing them.</harness-reminder>`,
    );
  }

  if (event.jobAntiPoll) {
    reminders.push(
      `<harness-reminder event="job-anti-poll">No new output since last check while job is still running; do other work or increase --wait (max 30000ms) instead of tight polling.</harness-reminder>`,
    );
  }

  if (event.imageBatchGuard && event.imageBatchGuard.count >= 3) {
    const { count, totalBytes, targetHint } = event.imageBatchGuard;
    const sizeNote =
      totalBytes !== undefined
        ? ` (${totalBytes >= 1024 * 1024 ? `${(totalBytes / (1024 * 1024)).toFixed(2)} MB` : `${Math.round(totalBytes / 1024)} KB`})`
        : "";
    const targetArg = targetHint ? ` ${targetHint}` : " <dir>";
    reminders.push(
      `<harness-reminder event="image-batch-guard">Detected ${count} image files${sizeNote}. To prevent single-turn request payload crashes in Gemini Web, inspect at most 2 images per turn sequentially (do NOT read 3+ raw images in parallel in one turn). Optional helpers: \`media check${targetArg}\`, \`media thumb <files>\`, or \`media sheet${targetArg}\`. This is a temporary runtime reminder for this turn only; do not save it to Memory or Skills.</harness-reminder>`,
    );
  }

  const dirty = loadDirtyFiles(cwd);
  if (
    dirty.length > 0 &&
    !event.verified &&
    (event.mutated || event.command === "todo" || event.command === "verify")
  ) {
    reminders.push(
      `<harness-reminder event="unverified-dirty">${dirty.length} modified file(s) not yet verified; run \`gwh verify\` (or fresh test evidence) before claiming completion.</harness-reminder>`,
    );
  }

  const todos = loadTodos(cwd);
  const meta = loadMeta(cwd);
  const hasOpenTodos = todos.some((t) => t.status !== "completed");
  if (
    hasOpenTodos &&
    !event.todoUpdated &&
    meta.opsSinceTodoUpdate >= config.reminders.todoDriftThreshold
  ) {
    reminders.push(
      `<harness-reminder event="todo-drift">${meta.opsSinceTodoUpdate} edit/run ops since last todo update; refresh \`gwh todo write\` to keep progress accurate.</harness-reminder>`,
    );
  }

  const interval = config.reminders.handoffIntervalCalls;
  if (
    interval > 0 &&
    meta.callCount > 0 &&
    meta.callCount % interval === 0 &&
    meta.lastHandoffReminderAtCall !== meta.callCount
  ) {
    meta.lastHandoffReminderAtCall = meta.callCount;
    saveMeta(cwd, meta);
    reminders.push(
      `<harness-reminder event="handoff">Session reached ${meta.callCount} gwh calls; consider \`gwh handoff\` if context is heavy. Keep .harness/memory/ strictly for durable facts, never transient failures.</harness-reminder>`,
    );
  }

  return reminders;
}
