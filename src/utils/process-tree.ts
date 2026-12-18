// Ported from zai-org/ZCode (Apache-2.0):
// - packages/adapters/src/exec/process-tree.ts
// - packages/adapters/src/exec/node-execution-adapter-process.ts (terminateProcessTree)

import { spawn, spawnSync, type ChildProcess } from "node:child_process";

const GENERIC_SIGTERM_TO_SIGKILL_MS = 750;
const POSIX_PROCESS_LOOKUP_TIMEOUT_MS = 500;
export const BASH_SIGTERM_TO_SIGKILL_MS = 1_500;

export async function signalPosixProcessTree(
  rootPid: number,
  signal: NodeJS.Signals,
): Promise<void> {
  if (!Number.isInteger(rootPid) || rootPid <= 1) return;
  await killPosixProcessTree(rootPid, signal).catch(() => undefined);
}

export function terminateGenericPosixProcessGroup(child: ChildProcess): void {
  if (!child.pid) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }

  setTimeout(() => {
    if (!child.pid || !isPosixProcessGroupAlive(child.pid)) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }, GENERIC_SIGTERM_TO_SIGKILL_MS).unref();
}

export function isPidAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/**
 * Kills an entire process tree by PID (Windows `taskkill /PID <pid> /T /F`,
 * POSIX 2-phase `SIGTERM` -> `SIGKILL` over `-pgid` + PPID BFS descendants).
 */
export async function terminatePidTree(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 1) return;

  if (platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("error", () => {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // ignore
        }
        resolve();
      });
      killer.once("close", () => resolve());
    });
    return;
  }

  await signalPosixProcessTree(pid, "SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // ignore
      }
      void signalPosixProcessTree(pid, "SIGKILL").then(resolve);
    }, BASH_SIGTERM_TO_SIGKILL_MS);
    timer.unref?.();
  });
}

/**
 * Synchronous Windows/POSIX process-tree kill helper for `gwh job stop`.
 */
export function terminatePidTreeSync(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): void {
  if (!Number.isInteger(pid) || pid <= 1) return;
  if (platform === "win32") {
    const res = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
      timeout: 5_000,
    });
    if (res.error) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // ignore
    }
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ignore
    }
  }
}

/**
 * Terminates a spawned ChildProcess and all of its descendants cleanly.
 */
export function terminateProcessTree(
  child: ChildProcess,
  useBashProcessTreeStop = true,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (!child.pid) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    return Promise.resolve();
  }

  if (platform === "win32") {
    return terminatePidTree(child.pid, platform);
  }

  if (!useBashProcessTreeStop) {
    terminateGenericPosixProcessGroup(child);
    return Promise.resolve();
  }

  return terminatePidTree(child.pid, platform);
}

function isPosixProcessGroupAlive(processGroupId: number): boolean {
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function killPosixProcessTree(rootPid: number, signal: NodeJS.Signals): Promise<void> {
  const descendants = await collectPosixDescendantPids(rootPid);
  try {
    process.kill(-rootPid, signal);
  } catch {
    try {
      process.kill(rootPid, signal);
    } catch {
      // root may have already exited
    }
  }
  for (const pid of descendants) {
    try {
      process.kill(pid, signal);
    } catch {
      // descendant may have exited
    }
  }
}

async function collectPosixDescendantPids(rootPid: number): Promise<Set<number>> {
  let stdout: string;
  try {
    stdout = await Promise.race([
      readPosixProcessTable(),
      new Promise<string>((resolve) => {
        const timer = setTimeout(() => resolve(""), POSIX_PROCESS_LOOKUP_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } catch {
    return new Set();
  }

  const childrenByParent = new Map<number, number[]>();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const parentPid = Number(match[2]);
    const children = childrenByParent.get(parentPid) ?? [];
    children.push(pid);
    childrenByParent.set(parentPid, children);
  }

  const descendants = new Set<number>();
  const queue = [rootPid];
  while (queue.length > 0) {
    const parentPid = queue.shift()!;
    for (const pid of childrenByParent.get(parentPid) ?? []) {
      if (pid <= 1 || pid === rootPid || descendants.has(pid)) continue;
      descendants.add(pid);
      queue.push(pid);
    }
  }
  return descendants;
}

function readPosixProcessTable(): Promise<string> {
  return new Promise((resolve, reject) => {
    let processTable: ChildProcess;
    try {
      processTable = spawn("ps", ["-A", "-o", "pid=", "-o", "ppid="], {
        cwd: "/",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      reject(error);
      return;
    }

    let stdout = "";
    processTable.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += chunk;
    });
    processTable.once("error", reject);
    processTable.once("close", () => resolve(stdout));
  });
}
