import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { JobExecutionMode, JobMeta, JobStatus } from "../types.js";
import { atomicWriteBufferSync } from "./encoding.js";
import { getStateDir, toDisplayPath } from "./paths.js";
import { isPidAlive } from "./process-tree.js";

export function getJobsDir(cwd: string): string {
  return path.join(getStateDir(cwd), "jobs");
}

export function getJobDir(cwd: string, jobId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error(`Invalid job id: "${jobId}"`);
  }
  return path.join(getJobsDir(cwd), jobId);
}

export function getJobMetaPath(cwd: string, jobId: string): string {
  return path.join(getJobDir(cwd, jobId), "meta.json");
}

export function getJobLogPath(cwd: string, jobId: string): string {
  return path.join(getJobDir(cwd, jobId), "output.log");
}

export function getJobExitPath(cwd: string, jobId: string): string {
  return path.join(getJobDir(cwd, jobId), "exit.json");
}

export function allocateJob(
  cwd: string,
  command: string,
  executionMode: JobExecutionMode,
  maxRunMs: number,
): JobMeta {
  const id = `job-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  const jobDir = getJobDir(cwd, id);
  fs.mkdirSync(jobDir, { recursive: true });
  const logAbs = getJobLogPath(cwd, id);
  fs.writeFileSync(logAbs, "");

  const startedAt = new Date();
  const meta: JobMeta = {
    id,
    command,
    cwd: path.resolve(cwd),
    status: "starting",
    executionMode,
    startedAt: startedAt.toISOString(),
    deadlineAt: new Date(startedAt.getTime() + maxRunMs).toISOString(),
    logPath: toDisplayPath(cwd, logAbs),
    outputBytes: 0,
    lastReadOffset: 0,
    consecutiveEmptyPolls: 0,
    maxRunMs,
  };
  saveJobMeta(cwd, meta);
  return meta;
}

export function saveJobMeta(cwd: string, meta: JobMeta): void {
  const metaPath = getJobMetaPath(cwd, meta.id);
  atomicWriteBufferSync(metaPath, Buffer.from(JSON.stringify(meta, null, 2) + "\n", "utf8"));
}

export function loadJobMeta(cwd: string, jobId: string): JobMeta | undefined {
  let metaPath: string;
  try {
    metaPath = getJobMetaPath(cwd, jobId);
  } catch {
    return undefined;
  }
  if (!fs.existsSync(metaPath)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(metaPath, "utf8")) as JobMeta;
  } catch {
    return undefined;
  }
}

export function isTerminalJobStatus(status: JobStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "timed_out" ||
    status === "canceled" ||
    status === "lost"
  );
}

/**
 * Reconciles a job's persisted metadata against `exit.json`, `output.log`, and live PIDs.
 * Marks crashed/orphaned jobs as `lost` instead of leaving them stuck in `running`.
 */
export function reconcileJobMeta(cwd: string, meta: JobMeta): JobMeta {
  let updated = { ...meta };
  let dirty = false;

  const logAbs = getJobLogPath(cwd, meta.id);
  if (fs.existsSync(logAbs)) {
    try {
      const sz = fs.statSync(logAbs).size;
      if (sz !== updated.outputBytes) {
        updated.outputBytes = sz;
        dirty = true;
      }
    } catch {
      // ignore
    }
  }

  const exitPath = getJobExitPath(cwd, meta.id);
  if (!isTerminalJobStatus(updated.status) && fs.existsSync(exitPath)) {
    try {
      const exitInfo = JSON.parse(fs.readFileSync(exitPath, "utf8")) as {
        status?: JobStatus;
        exitCode?: number | null;
        endedAt?: string;
        durationMs?: number;
      };
      if (exitInfo.status) updated.status = exitInfo.status;
      if (exitInfo.exitCode !== undefined) updated.exitCode = exitInfo.exitCode;
      if (exitInfo.endedAt) updated.endedAt = exitInfo.endedAt;
      if (exitInfo.durationMs !== undefined) updated.durationMs = exitInfo.durationMs;
      if (updated.completionOrigin !== "foreground") {
        updated.unreadCompleted = true;
      }
      dirty = true;
    } catch {
      // ignore malformed exit.json during write
    }
  }

  if (!isTerminalJobStatus(updated.status)) {
    const workerAlive = isPidAlive(updated.workerPid);
    const childAlive = isPidAlive(updated.childPid);
    const ageMs = Date.now() - Date.parse(updated.startedAt);
    // Give newly spawned workers 2s grace before declaring lost if workerPid hasn't been written yet
    if (
      (updated.workerPid !== undefined && !workerAlive && !childAlive) ||
      (updated.workerPid === undefined && ageMs > 5_000)
    ) {
      updated.status = "lost";
      updated.endedAt = updated.endedAt ?? new Date().toISOString();
      updated.durationMs = updated.durationMs ?? Math.max(0, ageMs);
      updated.unreadCompleted = true;
      dirty = true;
    }
  }

  if (dirty) {
    try {
      saveJobMeta(cwd, updated);
    } catch {
      // non-fatal
    }
  }

  return updated;
}

export function listJobs(cwd: string): JobMeta[] {
  const dir = getJobsDir(cwd);
  if (!fs.existsSync(dir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const jobs: JobMeta[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const loaded = loadJobMeta(cwd, entry.name);
    if (!loaded) continue;
    jobs.push(reconcileJobMeta(cwd, loaded));
  }
  jobs.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return jobs;
}

export function summarizeActiveAndUnreadJobs(cwd: string): {
  running: JobMeta[];
  unreadCompleted: JobMeta[];
} {
  const all = listJobs(cwd);
  const running = all.filter((j) => j.status === "running" || j.status === "starting");
  const unreadCompleted = all.filter(
    (j) => isTerminalJobStatus(j.status) && j.unreadCompleted === true,
  );
  return { running, unreadCompleted };
}
