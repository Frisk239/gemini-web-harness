// Detached Background Job Lifecycle (`gwh job list|status|log|stop|clean`)
// Incorporates ZCode TaskStop/TaskOutput guidance (Apache-2.0) and MiniMax background job semantics (MIT).

import fs from "node:fs";
import { EXIT_CODES, type CliContext, type CommandHandler, type CommandResult } from "../types.js";
import { decodeExecutionOutputBuffer } from "../utils/encoding.js";
import {
  getJobDir,
  getJobLogPath,
  isTerminalJobStatus,
  listJobs,
  loadJobMeta,
  reconcileJobMeta,
  saveJobMeta,
} from "../utils/job-store.js";
import {
  extractFlagValue,
  getPositionalArgs,
  hasFlag,
} from "../utils/output.js";
import { terminatePidTreeSync } from "../utils/process-tree.js";

const MAX_JOB_WAIT_MS = 30_000;
const DEFAULT_JOB_LOG_LIMIT_BYTES = 16_384;
const MAX_JOB_LOG_LIMIT_BYTES = 160_000;

export const TASK_STOP_LOOKUP_FAILURE_GUIDANCE =
  "This lookup failure does not mean the task has completed or stopped; use the full job_id returned when the task started (or check `gwh job list`) to stop it.";

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function readLogSlice(
  logAbs: string,
  offset: number,
  limitBytes: number,
): { text: string; bytesRead: number; fileSize: number; nextOffset: number; truncated: boolean } {
  if (!fs.existsSync(logAbs)) {
    return { text: "", bytesRead: 0, fileSize: 0, nextOffset: offset, truncated: false };
  }
  const st = fs.statSync(logAbs);
  const fileSize = st.size;
  const safeOffset = Math.max(0, Math.min(offset, fileSize));
  const available = fileSize - safeOffset;
  if (available <= 0) {
    return { text: "", bytesRead: 0, fileSize, nextOffset: safeOffset, truncated: false };
  }

  const toRead = Math.min(available, limitBytes);
  const buf = Buffer.alloc(toRead);
  const fd = fs.openSync(logAbs, "r");
  try {
    fs.readSync(fd, buf, 0, toRead, safeOffset);
  } finally {
    fs.closeSync(fd);
  }
  return {
    text: decodeExecutionOutputBuffer(buf).replace(/\r\n/g, "\n"),
    bytesRead: toRead,
    fileSize,
    nextOffset: safeOffset + toRead,
    truncated: available > toRead,
  };
}

function formatElapsed(startedAt: string, endedAt?: string): string {
  const start = Date.parse(startedAt);
  const end = endedAt ? Date.parse(endedAt) : Date.now();
  const ms = Math.max(0, end - start);
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

async function handleJob(args: string[], ctx: CliContext): Promise<CommandResult> {
  const positionals = getPositionalArgs(
    args,
    new Set(["--status", "--offset", "--limit", "--wait", "--tail", "--reason"]),
  );
  const sub = (positionals[0] ?? "list").toLowerCase();

  if (sub === "list" || sub === "ls") {
    const statusFilter = extractFlagValue(args, "--status")?.toLowerCase();
    let jobs = listJobs(ctx.cwd);
    if (statusFilter) {
      jobs = jobs.filter((j) => j.status.toLowerCase() === statusFilter);
    }
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(jobs, null, 2) + "\n", data: jobs };
    }
    if (jobs.length === 0) {
      return { exitCode: EXIT_CODES.OK, stdout: "No background jobs recorded.\n", data: [] };
    }
    const lines = jobs.map((j) => {
      const cmdPreview = j.command.replace(/\s+/g, " ").slice(0, 60);
      const unread = j.unreadCompleted ? " [unread]" : "";
      const exitStr = j.exitCode !== undefined && j.exitCode !== null ? ` exit=${j.exitCode}` : "";
      return `${j.id} | ${j.status}${unread}${exitStr} | pid:${j.childPid ?? j.workerPid ?? "-"} | ${formatElapsed(j.startedAt, j.endedAt)} | ${j.outputBytes}B | ${cmdPreview}`;
    });
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Background jobs (${jobs.length}):\n${lines.join("\n")}\n`,
      data: jobs,
    };
  }

  if (sub === "status") {
    const jobId = positionals[1];
    if (!jobId) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Usage: gwh job status <jobId>\n" };
    }
    const loaded = loadJobMeta(ctx.cwd, jobId);
    if (!loaded) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: No job found with ID: ${jobId}.\n`,
      };
    }
    const job = reconcileJobMeta(ctx.cwd, loaded);
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(job, null, 2) + "\n", data: job };
    }
    const lines = [
      `Job: ${job.id}`,
      `Status: ${job.status}${job.exitCode !== undefined && job.exitCode !== null ? ` (exit ${job.exitCode})` : ""}`,
      `Mode: ${job.executionMode} | PID: ${job.childPid ?? job.workerPid ?? "-"}`,
      `Elapsed: ${formatElapsed(job.startedAt, job.endedAt)} | Output: ${job.outputBytes} bytes (read offset: ${job.lastReadOffset})`,
      `Log: ${job.logPath}`,
      `Command: ${job.command}`,
    ];
    if (job.deadlineAt && !isTerminalJobStatus(job.status)) {
      lines.push(`Deadline: ${job.deadlineAt}`);
    }
    if (job.stopReason) {
      lines.push(`Stop reason: ${job.stopReason}`);
    }
    return { exitCode: EXIT_CODES.OK, stdout: lines.join("\n") + "\n", data: job };
  }

  if (sub === "log" || sub === "output") {
    const jobId = positionals[1];
    if (!jobId) {
      return {
        exitCode: EXIT_CODES.ERROR,
        stderr:
          "Usage: gwh job log <jobId> [--offset <bytes>] [--limit <bytes>] [--tail <bytes>] [--wait <ms<=30000>]\n",
      };
    }
    const loaded = loadJobMeta(ctx.cwd, jobId);
    if (!loaded) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: No job found with ID: ${jobId}.\n`,
      };
    }

    const offsetRaw = extractFlagValue(args, "--offset");
    const limitRaw = extractFlagValue(args, "--limit");
    const tailRaw = extractFlagValue(args, "--tail");
    const waitRaw = extractFlagValue(args, "--wait");

    const limitBytes = Math.min(
      MAX_JOB_LOG_LIMIT_BYTES,
      Math.max(256, Number.parseInt(limitRaw ?? String(DEFAULT_JOB_LOG_LIMIT_BYTES), 10) || DEFAULT_JOB_LOG_LIMIT_BYTES),
    );
    const waitMsRequested =
      waitRaw !== undefined
        ? Math.min(MAX_JOB_WAIT_MS, Math.max(0, Number.parseInt(waitRaw, 10) || 0))
        : 0;

    let job = reconcileJobMeta(ctx.cwd, loaded);
    const logAbs = getJobLogPath(ctx.cwd, jobId);

    // Optional bounded wait (<= 30s) until job finishes OR new bytes arrive
    if (waitMsRequested > 0 && !isTerminalJobStatus(job.status)) {
      const startSize = fs.existsSync(logAbs) ? fs.statSync(logAbs).size : 0;
      const deadline = Date.now() + waitMsRequested;
      while (Date.now() < deadline) {
        await waitMs(150);
        job = reconcileJobMeta(ctx.cwd, loadJobMeta(ctx.cwd, jobId) ?? job);
        const curSize = fs.existsSync(logAbs) ? fs.statSync(logAbs).size : 0;
        if (isTerminalJobStatus(job.status) || curSize > startSize) {
          break;
        }
      }
    }

    let startOffset: number;
    if (tailRaw !== undefined) {
      const tailBytes = Math.min(
        MAX_JOB_LOG_LIMIT_BYTES,
        Math.max(256, Number.parseInt(tailRaw, 10) || DEFAULT_JOB_LOG_LIMIT_BYTES),
      );
      const fileSize = fs.existsSync(logAbs) ? fs.statSync(logAbs).size : 0;
      startOffset = Math.max(0, fileSize - tailBytes);
    } else if (offsetRaw !== undefined) {
      startOffset = Math.max(0, Number.parseInt(offsetRaw, 10) || 0);
    } else {
      startOffset = job.lastReadOffset;
    }

    const slice = readLogSlice(logAbs, startOffset, limitBytes);

    // Update incremental cursor & anti-polling tracker
    let triggerAntiPoll = false;
    if (offsetRaw === undefined && tailRaw === undefined) {
      job.lastReadOffset = slice.nextOffset;
    }
    if (slice.bytesRead === 0 && !isTerminalJobStatus(job.status)) {
      job.consecutiveEmptyPolls = (job.consecutiveEmptyPolls ?? 0) + 1;
      if (job.consecutiveEmptyPolls >= 2) {
        triggerAntiPoll = true;
      }
    } else {
      job.consecutiveEmptyPolls = 0;
    }
    if (isTerminalJobStatus(job.status) && !slice.truncated) {
      job.unreadCompleted = false;
    }
    job.outputBytes = slice.fileSize;
    saveJobMeta(ctx.cwd, job);

    const retrievalStatus = isTerminalJobStatus(job.status)
      ? "success"
      : waitMsRequested > 0
        ? "timeout"
        : "not_ready";

    const data = {
      jobId: job.id,
      retrievalStatus,
      status: job.status,
      exitCode: job.exitCode ?? null,
      offset: startOffset,
      nextOffset: slice.nextOffset,
      bytesRead: slice.bytesRead,
      totalBytes: slice.fileSize,
      truncated: slice.truncated,
      logPath: job.logPath,
      output: slice.text,
    };

    if (ctx.json) {
      return {
        exitCode: EXIT_CODES.OK,
        stdout: JSON.stringify(data, null, 2) + "\n",
        reminderEvent: triggerAntiPoll ? { jobAntiPoll: true } : undefined,
        data,
      };
    }

    const header = `[Job ${job.id} | status:${job.status}${job.exitCode !== undefined && job.exitCode !== null ? ` exit:${job.exitCode}` : ""} | bytes:${startOffset}..${slice.nextOffset}/${slice.fileSize}${slice.truncated ? ` (more available; full log: ${job.logPath})` : ""}]`;
    const body = slice.text.length > 0 ? slice.text.trimEnd() : "(no new output)";
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `${header}\n${body}\n`,
      reminderEvent: triggerAntiPoll ? { jobAntiPoll: true } : undefined,
      data,
    };
  }

  if (sub === "stop" || sub === "kill") {
    const jobId = positionals[1];
    if (!jobId) {
      return { exitCode: EXIT_CODES.ERROR, stderr: "Usage: gwh job stop <jobId> [--reason \"...\"]\n" };
    }
    const loaded = loadJobMeta(ctx.cwd, jobId);
    if (!loaded) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: No job found with ID: ${jobId}. ${TASK_STOP_LOOKUP_FAILURE_GUIDANCE}\n`,
      };
    }
    const job = reconcileJobMeta(ctx.cwd, loaded);
    if (isTerminalJobStatus(job.status)) {
      return {
        exitCode: EXIT_CODES.AMBIGUOUS_OR_NOT_FOUND,
        stderr: `Error: Job ${job.id} is not running (status: ${job.status}).\n`,
      };
    }

    const reason = extractFlagValue(args, "--reason");
    // Mark canceled BEFORE killing so watchdog doesn't overwrite with failed
    job.status = "canceled";
    job.endedAt = new Date().toISOString();
    job.durationMs = Math.max(0, Date.now() - Date.parse(job.startedAt));
    job.unreadCompleted = false;
    if (reason) job.stopReason = reason;
    saveJobMeta(ctx.cwd, job);

    if (job.childPid) {
      terminatePidTreeSync(job.childPid, process.platform);
    }
    if (job.workerPid) {
      terminatePidTreeSync(job.workerPid, process.platform);
    }

    const data = { jobId: job.id, status: "canceled", command: job.command, reason };
    if (ctx.json) {
      return { exitCode: EXIT_CODES.OK, stdout: JSON.stringify(data, null, 2) + "\n", data };
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Successfully stopped job: ${job.id} (${job.command.slice(0, 80)})\n`,
      data,
    };
  }

  if (sub === "clean") {
    const cleanAll = hasFlag(args, "--all");
    const jobs = listJobs(ctx.cwd);
    let removed = 0;
    for (const j of jobs) {
      if (!isTerminalJobStatus(j.status)) {
        if (!cleanAll) continue;
        if (j.childPid) terminatePidTreeSync(j.childPid, process.platform);
        if (j.workerPid) terminatePidTreeSync(j.workerPid, process.platform);
      }
      try {
        fs.rmSync(getJobDir(ctx.cwd, j.id), { recursive: true, force: true });
        removed += 1;
      } catch {
        // ignore
      }
    }
    return {
      exitCode: EXIT_CODES.OK,
      stdout: `Cleaned ${removed} background job(s).\n`,
      data: { removed },
    };
  }

  return {
    exitCode: EXIT_CODES.ERROR,
    stderr: "Usage: gwh job <list | status <id> | log <id> [--offset N] [--limit N] [--tail N] [--wait ms] | stop <id> | clean [--all]>\n",
  };
}

export const jobsCommands: Record<string, CommandHandler> = {
  job: handleJob,
};
