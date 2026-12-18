export const EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  STALE_OR_UNREAD: 2,
  AMBIGUOUS_OR_NOT_FOUND: 3,
  ENCODING_OR_BINARY: 4,
  BLOCKED_DESTRUCTIVE: 5,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export type DoneCheckSpec =
  | { kind: "file_exists"; file: string; label?: string }
  | { kind: "contains"; file: string; all: string[]; label?: string }
  | { kind: "not_contains"; file: string; any: string[]; label?: string }
  | { kind: "heading"; file: string; all: string[]; label?: string }
  | { kind: "regex"; file: string; pattern: string; flags?: string; label?: string }
  | { kind: "json_valid"; file: string; label?: string };

export interface HarnessConfig {
  version: number;
  verify: {
    commands: string[];
    autoDetect: boolean;
    doneChecks: DoneCheckSpec[];
  };
  exec: {
    softYieldSeconds: number;
    maxBgSeconds: number;
  };
  ptc: {
    maxToolCalls: number;
    maxWallClockMs: number;
    maxOuterResultBytes: number;
    maxConsoleBytes: number;
  };
  budgets: {
    bootBytes: number;
    skillCatalogBytes: number;
    readDefaultMaxBytes: number;
    readMaxTokens: number;
    runSuccessSpillBytes: number;
    runErrorHeadBytes: number;
    runErrorTailBytes: number;
    grepSpillBytes: number;
  };
  reminders: {
    enabled: boolean;
    todoDriftThreshold: number;
    handoffIntervalCalls: number;
  };
  safety: {
    maxUndoSteps: number;
    allowDestructivePatterns: string[];
    blockForegroundSleepSeconds: number;
  };
}

export interface CliContext {
  cwd: string;
  globalHome: string;
  config: HarnessConfig;
  json: boolean;
  stdinText?: string;
  /** True when invoked in-process from `gwh ptc` (suppresses stdout reminders & allows uncapped reads). */
  ptcInternal?: boolean;
  /** Optional abort signal propagated from `gwh ptc` wall-clock timeout. */
  abortSignal?: AbortSignal;
}

export interface CommandResult {
  exitCode: number;
  stdout?: string;
  stderr?: string;
  suppressReminders?: boolean;
  reminderEvent?: Partial<ReminderEvent>;
  /** Optional structured data returned directly to in-process `gwh ptc` callers. */
  data?: unknown;
}

export type CommandHandler = (
  args: string[],
  ctx: CliContext,
) => Promise<number | CommandResult>;

export type ReadSourceTool = "Read" | "Edit" | "Write" | "Bash";

export interface ReadStateEntry {
  path: string;
  mtimeMs: number;
  size: number;
  sha256: string;
  isPartialView: boolean;
  sourceTool?: ReadSourceTool;
  offset?: number;
  limit?: number;
  readAt: string;
}

export type TodoStatus = "pending" | "in_progress" | "completed";
export type TodoPriority = "high" | "medium" | "low";

export interface TodoItem {
  content: string;
  status: TodoStatus;
  priority?: TodoPriority;
}

export interface BackupFileRecord {
  path: string;
  existed: boolean;
  backupFile?: string;
  movedFrom?: string;
}

export interface BackupEntry {
  id: string;
  timestamp: string;
  op: "write" | "edit" | "patch";
  files: BackupFileRecord[];
}

export interface RunHistoryEntry {
  timestamp: string;
  command: string;
  normalizedCommand: string;
  exitCode: number;
  outputSha256: string;
  isError: boolean;
}

export interface RuntimeMeta {
  callCount: number;
  opsSinceTodoUpdate: number;
  lastHandoffReminderAtCall: number;
  lastCommand?: string;
}

export type JobStatus =
  | "starting"
  | "running"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "canceled"
  | "lost";

export type JobExecutionMode = "explicit_bg" | "auto_promoted" | "foreground";

export interface JobMeta {
  id: string;
  command: string;
  cwd: string;
  status: JobStatus;
  executionMode: JobExecutionMode;
  workerPid?: number;
  childPid?: number;
  startedAt: string;
  endedAt?: string;
  deadlineAt?: string;
  durationMs?: number;
  exitCode?: number | null;
  logPath: string;
  outputBytes: number;
  lastReadOffset: number;
  consecutiveEmptyPolls: number;
  unreadCompleted?: boolean;
  completionOrigin?: "foreground" | "background";
  stopReason?: string;
  maxRunMs: number;
}

export type ReviewTier = "light" | "standard" | "heavy";
export type VerifyVerdict = "PASS" | "FAIL" | "PARTIAL";

export interface VerifyCommandOutcome {
  command: string;
  exitCode: number;
  passed: boolean;
  durationMs: number;
  output?: string;
}

export interface VerifyDoneCheckOutcome {
  kind: string;
  file: string;
  label?: string;
  status: "passed" | "failed" | "unchecked";
  detail?: string;
}

export interface VerifyLastRecord {
  timestamp: string;
  passed: boolean;
  verdict: VerifyVerdict;
  reviewTier: ReviewTier;
  autoDetectedStack?: string;
  checks: VerifyCommandOutcome[];
  doneChecks: VerifyDoneCheckOutcome[];
  openTodos: TodoItem[];
  conflictFiles: string[];
  dirtyFilesCount: number;
  nextAction?: string;
}

export interface RuntimeState {
  readState: Record<string, ReadStateEntry>;
  todos: TodoItem[];
  runHistory: RunHistoryEntry[];
  backups: BackupEntry[];
  dirtyFiles: string[];
  meta: RuntimeMeta;
}

export interface ReminderEvent {
  command: string;
  subcommand?: string;
  mutated?: boolean;
  verified?: boolean;
  todoUpdated?: boolean;
  staleFilesAfterRun?: string[];
  runawayReason?: string;
  jobAntiPoll?: boolean;
  imageBatchGuard?: {
    count: number;
    totalBytes?: number;
    targetHint?: string;
  };
}
