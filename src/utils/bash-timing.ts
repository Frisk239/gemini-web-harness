// Ported from MiniMax-AI/minimax-code (MIT):
// packages/agent-tools/src/desktop/local-bash-timing.ts

export const DEFAULT_FOREGROUND_BASH_TIMEOUT_SECONDS = 120;
export const MAX_FOREGROUND_BASH_TIMEOUT_SECONDS = 300;
export const MAX_MANAGED_BASH_TIMEOUT_SECONDS = 3_600;
export const MAX_BASH_TIMEOUT_SECONDS = 2_147_483;
/** Most seconds an explicit background command runs; a longer request is capped and stated. */
export const MAX_EXPLICIT_BACKGROUND_BASH_TIMEOUT_SECONDS = 86_400;
export const DEFAULT_FOREGROUND_BASH_SOFT_YIELD_MS = 60_000;

export interface LocalBashTiming {
  commandTimeoutSeconds?: number;
  requestedTimeoutSeconds?: number;
  commandTimerStartedAt?: number;
  commandDeadlineAt?: number;
}

export function resolveLocalBashTiming(
  timeout: number | undefined,
  mode: "direct_foreground" | "managed_foreground" | "explicit_background",
  maxManagedSeconds: number = MAX_MANAGED_BASH_TIMEOUT_SECONDS,
  maxForegroundSeconds: number = MAX_FOREGROUND_BASH_TIMEOUT_SECONDS,
): LocalBashTiming {
  const normalizedTimeout =
    mode === "managed_foreground" &&
    timeout !== undefined &&
    (!Number.isFinite(timeout) || timeout <= 0)
      ? undefined
      : timeout;
  if (
    normalizedTimeout !== undefined &&
    (!Number.isFinite(normalizedTimeout) ||
      normalizedTimeout <= 0 ||
      (mode === "direct_foreground" && normalizedTimeout > MAX_BASH_TIMEOUT_SECONDS))
  ) {
    throw new Error(
      `timeout must be a finite positive number of seconds, at most ${MAX_BASH_TIMEOUT_SECONDS}.`,
    );
  }
  const commandTimeoutSeconds =
    mode === "explicit_background"
      ? normalizedTimeout === undefined
        ? MAX_EXPLICIT_BACKGROUND_BASH_TIMEOUT_SECONDS
        : Math.min(normalizedTimeout, MAX_EXPLICIT_BACKGROUND_BASH_TIMEOUT_SECONDS)
      : mode === "managed_foreground"
        ? Math.min(normalizedTimeout ?? maxManagedSeconds, maxManagedSeconds)
        : Math.min(
            normalizedTimeout ?? DEFAULT_FOREGROUND_BASH_TIMEOUT_SECONDS,
            MAX_FOREGROUND_BASH_TIMEOUT_SECONDS,
            maxForegroundSeconds,
          );
  return {
    commandTimeoutSeconds,
    ...(normalizedTimeout !== undefined && normalizedTimeout !== commandTimeoutSeconds
      ? { requestedTimeoutSeconds: normalizedTimeout }
      : {}),
  };
}

export function bashTimeoutMs(seconds: number): string {
  return `${Math.round(seconds * 1000)}ms`;
}

export function validateBashCommand(command: string): void {
  if (typeof command !== "string" || command.trim().length === 0) {
    throw new Error("command must be a non-empty shell command.");
  }
}

export async function raceCompletionWithSoftYield<T>(
  completion: Promise<T>,
  softYieldMs: number,
): Promise<{ status: "completed"; value: T } | { status: "yielded" }> {
  let timer: NodeJS.Timeout | undefined;
  const yieldPromise = new Promise<{ status: "yielded" }>((resolve) => {
    timer = setTimeout(() => resolve({ status: "yielded" }), Math.max(50, softYieldMs));
  });
  try {
    return await Promise.race([
      completion.then((value) => ({ status: "completed" as const, value })),
      yieldPromise,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
