import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { execCommands, runJobWorkerEntry } from "./commands/exec.js";
import { fsCommands } from "./commands/fs.js";
import { intelCommands } from "./commands/intel.js";
import { jobsCommands } from "./commands/jobs.js";
import { lifecycleCommands } from "./commands/lifecycle.js";
import { mediaCommands } from "./commands/media.js";
import { ptcCommands, registerPtcDispatcher } from "./commands/ptc.js";
import { registerBatchDispatcher, searchCommands } from "./commands/search.js";
import { skillsCommands } from "./commands/skills.js";
import { stateCommands } from "./commands/state.js";
import { verifyCommands } from "./commands/verify.js";
import {
  EXIT_CODES,
  type CliContext,
  type CommandHandler,
  type CommandResult,
  type ReminderEvent,
} from "./types.js";
import { loadConfig } from "./utils/config.js";
import { suggestClosestNames } from "./utils/output.js";
import { getGlobalHome } from "./utils/paths.js";
import { bumpCallCount, getReminders } from "./utils/state-store.js";

const GWH_VERSION = "2.1.0";

const ALL_COMMANDS: Record<string, CommandHandler> = {
  ...fsCommands,
  ...searchCommands,
  ...intelCommands,
  ...execCommands,
  ...jobsCommands,
  ...verifyCommands,
  ...mediaCommands,
  ...ptcCommands,
  ...stateCommands,
  ...skillsCommands,
  ...lifecycleCommands,
};

const STATEFUL_COMMANDS = new Set([
  "read",
  "write",
  "edit",
  "patch",
  "undo",
  "stat",
  "grep",
  "glob",
  "outline",
  "batch",
  "symbol",
  "related",
  "slices",
  "search",
  "batch_search",
  "pack",
  "ptc",
  "run",
  "checks",
  "job",
  "verify",
  "evidence",
  "media",
  "sheet",
  "artifact",
  "ctx",
  "todo",
  "memory",
  "wm",
  "handoff",
]);

const MUTATING_OR_RUN_COMMANDS = new Set(["write", "edit", "patch", "run", "checks", "ptc"]);

function normalizeResult(raw: number | CommandResult): CommandResult {
  if (typeof raw === "number") {
    return { exitCode: raw };
  }
  return raw;
}

async function dispatchInProcess(
  cmd: string,
  args: string[],
  ctx: CliContext,
): Promise<CommandResult> {
  const handler = ALL_COMMANDS[cmd];
  if (!handler) {
    return { exitCode: EXIT_CODES.ERROR, stderr: `Unknown command: ${cmd}\n` };
  }
  return normalizeResult(await handler(args, ctx));
}

registerBatchDispatcher(dispatchInProcess);
registerPtcDispatcher(dispatchInProcess);

function formatHelp(): string {
  return [
    `gwh ${GWH_VERSION} — Gemini Web Harness CLI (Node 24 zero-dep ESM)`,
    "",
    "Usage: gwh <command> [args...] [--json] [--cwd <dir>] [--no-reminders]",
    "",
    "Core FS:",
    "  read <path> [--offset N] [--limit N] [--no-dedup]",
    "  write <path> [--stdin | --args-file <p> | --content-file <p> | --content <s>] [--force]",
    "  edit [path] [--old <s> --new <s>] [--replace-all] [--force] [--diff] [--stdin | --args-file <p>]",
    "  patch [--dry-run] [--diff] [--force] --stdin | --args-file <p>",
    "  undo [list | --steps N | --id <id>]",
    "  stat <path> [path2...]",
    "",
    "Code Intelligence & Search:",
    "  grep <pattern> [path] [-m files|content|count] [-g glob] [-t type] [-i] [-U] [-o] [-C/-A/-B N] [--limit N] [--offset N]",
    "  glob <pattern> [dir] [--sort mtime|path] [--limit N]",
    "  outline <path...> [--mode outline|skeleton] [--max-bytes N]",
    "  symbol <name> [path] [--enclosing] [-i] [-g glob] [-t type] [--limit 40]",
    "  related <filePath> [--path <root>]",
    "  slices [--outlines a,b] [--symbols \"a.ts::foo,Cls.m\"] [--ranges \"a.ts:10-40\"] [--args-file <p>|--stdin]",
    "  search | batch_search --args-file <p> | --stdin",
    "  pack <file|dir> [--budget 16000] [--deps]",
    "  batch --stdin | --args-file <p>",
    "",
    "Programmatic Tool Calling:",
    "  ptc [--args-file <p> | --stdin | --file <script.mjs>] [--timeout N] [--max-calls 100]",
    "",
    "Execution, Background Jobs & Verification:",
    "  run [--bg] [--soft-yield [sec]] [--timeout N] [--allow-destructive] [--stdin | --args-file <p>] [--] <cmd...>",
    "  job <list | status <id> | log <id> [--offset N] [--limit N] [--tail N] [--wait ms] | stop <id> | clean [--all]>",
    "  checks [--cmd \"name=cmd\"]... [--stdin | --args-file <p>]",
    "  verify [--assert <json>] [--assert-file <p>] [--no-auto] [--allow-open-todos] [--allow-empty]",
    "  evidence [--claim \"...\"] [--base <ref>]",
    "  media <info|check|sheet|thumb> <dir|glob|files...> [--cols 3] [--rows 2] [--max-kb 480] (alias: sheet)",
    "  artifact <list | read <id> [--offset N] [--limit N] | clean>",
    "",
    "State, Knowledge & Continuity:",
    "  ctx <index|search|stats|purge> ...",
    "  todo <read|write|clear> ...",
    "  memory <list|read|write|remove|check> ...",
    "  wm <init|show|update|list> ...",
    "  handoff",
    "",
    "Skills, Workflows & Lifecycle:",
    "  skills <list|search|inspect|read|validate|import|export-zip> ...",
    "  workflows <list|render> ...",
    "  install [--global-home <dir>] [--sync-office] [--skip-shim]",
    "  init [targetDir] [--commit] [--thin] [--with-office] [--standalone] [--force]",
    "  boot [--budget 8000]",
    "",
    "Exit codes: 0=ok, 1=error, 2=stale/unread, 3=ambiguous/not-found, 4=encoding/binary, 5=blocked-destructive",
    "",
  ].join("\n");
}

function inferDefaultCwd(
  cwdExplicit: boolean,
  initialCwd: string,
  command: string | undefined,
): string {
  if (cwdExplicit || command === "init" || command === "install") {
    return initialCwd;
  }
  if (fs.existsSync(path.join(initialCwd, ".harness", "config.json"))) {
    return initialCwd;
  }
  let scriptPath: string | undefined;
  try {
    scriptPath = fileURLToPath(import.meta.url);
  } catch {
    scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : undefined;
  }
  if (!scriptPath) return initialCwd;

  const normalized = path.resolve(scriptPath).replace(/\\/g, "/");
  const pattern =
    process.platform === "win32" ? /\/\.harness\/bin\/gwh\.mjs$/i : /\/\.harness\/bin\/gwh\.mjs$/;
  if (!pattern.test(normalized)) {
    return initialCwd;
  }
  const inferredRoot = path.resolve(path.dirname(path.dirname(path.dirname(scriptPath))));
  return fs.existsSync(inferredRoot) ? inferredRoot : initialCwd;
}

function parseTopLevelArgs(argv: readonly string[]): {
  command?: string;
  cmdArgs: string[];
  cwd: string;
  cwdExplicit: boolean;
  json: boolean;
  noReminders: boolean;
  showHelp: boolean;
  showVersion: boolean;
} {
  let cwd = process.cwd();
  let cwdExplicit = false;
  let json = false;
  let noReminders = false;
  let showHelp = false;
  let showVersion = false;
  let command: string | undefined;
  const cmdArgs: string[] = [];

  let stopStealingGlobalFlags = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!command) {
      if (arg === "--help" || arg === "-h" || arg === "help") {
        showHelp = true;
        continue;
      }
      if (arg === "--version" || arg === "-v") {
        showVersion = true;
        continue;
      }
      if (arg === "--json") {
        json = true;
        continue;
      }
      if (arg === "--no-reminders") {
        noReminders = true;
        continue;
      }
      if (arg === "--cwd" && i + 1 < argv.length) {
        cwd = path.resolve(argv[i + 1]);
        cwdExplicit = true;
        i += 1;
        continue;
      }
      if (arg.startsWith("--cwd=")) {
        cwd = path.resolve(arg.slice("--cwd=".length));
        cwdExplicit = true;
        continue;
      }
      command = arg;
      if (command === "run") {
        stopStealingGlobalFlags = true;
      }
    } else {
      if (stopStealingGlobalFlags) {
        cmdArgs.push(arg);
        continue;
      }
      if (arg === "--") {
        stopStealingGlobalFlags = true;
        cmdArgs.push(arg);
        continue;
      }
      if (arg === "--json") {
        json = true;
        continue;
      }
      if (arg === "--no-reminders") {
        noReminders = true;
        continue;
      }
      if (arg === "--cwd" && i + 1 < argv.length) {
        cwd = path.resolve(argv[i + 1]);
        cwdExplicit = true;
        i += 1;
        continue;
      }
      if (arg.startsWith("--cwd=")) {
        cwd = path.resolve(arg.slice("--cwd=".length));
        cwdExplicit = true;
        continue;
      }
      cmdArgs.push(arg);
    }
  }

  return { command, cmdArgs, cwd, cwdExplicit, json, noReminders, showHelp, showVersion };
}

async function main(): Promise<void> {
  const parsed = parseTopLevelArgs(process.argv.slice(2));

  // Hidden detached background job worker entrypoint
  if (parsed.command === "__job-worker") {
    const jobId = parsed.cmdArgs[0];
    if (!jobId) process.exit(1);
    const code = await runJobWorkerEntry(parsed.cwd, jobId);
    process.exit(code);
  }

  if (parsed.showVersion) {
    process.stdout.write(`gwh ${GWH_VERSION}\n`);
    process.exit(EXIT_CODES.OK);
  }

  if (parsed.showHelp || !parsed.command) {
    process.stdout.write(formatHelp());
    process.exit(EXIT_CODES.OK);
  }

  const handler = ALL_COMMANDS[parsed.command];
  if (!handler) {
    const suggestions = suggestClosestNames(parsed.command, Object.keys(ALL_COMMANDS), 3, 3);
    const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
    process.stderr.write(
      `Error: Unknown command "${parsed.command}".${hint} Run \`gwh --help\` for usage.\n`,
    );
    process.exit(EXIT_CODES.ERROR);
  }

  const effectiveCwd = inferDefaultCwd(parsed.cwdExplicit, parsed.cwd, parsed.command);
  const config = loadConfig(effectiveCwd);
  const ctx: CliContext = {
    cwd: effectiveCwd,
    globalHome: getGlobalHome(),
    config,
    json: parsed.json,
  };

  let result: CommandResult;
  try {
    result = normalizeResult(await handler(parsed.cmdArgs, ctx));
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(EXIT_CODES.ERROR);
  }

  const isStateful = STATEFUL_COMMANDS.has(parsed.command);
  const subcommand = parsed.cmdArgs[0];
  const todoUpdated = parsed.command === "todo" && (subcommand === "write" || subcommand === "clear");

  if (isStateful) {
    try {
      bumpCallCount(ctx.cwd, {
        command: parsed.command,
        mutatingOrRun:
          MUTATING_OR_RUN_COMMANDS.has(parsed.command) || result.reminderEvent?.mutated === true,
        todoUpdated,
      });
    } catch {
      // Non-fatal if cwd is read-only
    }
  }

  if (result.stdout) {
    process.stdout.write(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr.endsWith("\n") ? result.stderr : `${result.stderr}\n`);
  }

  if (isStateful && !parsed.json && !parsed.noReminders && !result.suppressReminders) {
    const event: ReminderEvent = {
      command: parsed.command,
      subcommand,
      todoUpdated,
      ...result.reminderEvent,
    };
    try {
      const reminders = getReminders(ctx.cwd, event, config);
      if (reminders.length > 0) {
        const prefix = result.stdout && !result.stdout.endsWith("\n") ? "\n" : "";
        process.stdout.write(`${prefix}${reminders.join("\n")}\n`);
      }
    } catch {
      // Never fail a command due to reminder generation
    }
  }

  process.exit(result.exitCode);
}

void main();
