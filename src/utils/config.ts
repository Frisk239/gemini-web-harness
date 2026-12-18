import fs from "node:fs";
import path from "node:path";
import type { DoneCheckSpec, HarnessConfig } from "../types.js";
import { getHarnessDir } from "./paths.js";

export const DEFAULT_CONFIG: HarnessConfig = {
  version: 2,
  verify: {
    commands: [],
    autoDetect: true,
    doneChecks: [],
  },
  exec: {
    softYieldSeconds: 0,
    maxBgSeconds: 86_400,
  },
  ptc: {
    maxToolCalls: 100,
    maxWallClockMs: 120_000,
    maxOuterResultBytes: 65_536,
    maxConsoleBytes: 16_384,
  },
  budgets: {
    bootBytes: 8000,
    skillCatalogBytes: 3200,
    readDefaultMaxBytes: 256 * 1024,
    readMaxTokens: 25_000,
    runSuccessSpillBytes: 30 * 1024,
    runErrorHeadBytes: 5 * 1024,
    runErrorTailBytes: 5 * 1024,
    grepSpillBytes: 20 * 1024,
  },
  reminders: {
    enabled: true,
    todoDriftThreshold: 8,
    handoffIntervalCalls: 25,
  },
  safety: {
    maxUndoSteps: 50,
    allowDestructivePatterns: [],
    blockForegroundSleepSeconds: 25,
  },
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseDoneChecks(raw: unknown): DoneCheckSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: DoneCheckSpec[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const kind = item.kind;
    const file = item.file;
    if (typeof kind !== "string" || typeof file !== "string" || file.trim().length === 0) continue;
    const label = typeof item.label === "string" ? item.label : undefined;
    if (kind === "file_exists" || kind === "json_valid") {
      out.push({ kind, file, ...(label ? { label } : {}) });
    } else if (kind === "contains" || kind === "heading") {
      const all = Array.isArray(item.all)
        ? item.all.filter((s): s is string => typeof s === "string")
        : [];
      if (all.length > 0) out.push({ kind, file, all, ...(label ? { label } : {}) });
    } else if (kind === "not_contains") {
      const any = Array.isArray(item.any)
        ? item.any.filter((s): s is string => typeof s === "string")
        : [];
      if (any.length > 0) out.push({ kind, file, any, ...(label ? { label } : {}) });
    } else if (kind === "regex" && typeof item.pattern === "string") {
      const flags = typeof item.flags === "string" ? item.flags : undefined;
      out.push({
        kind,
        file,
        pattern: item.pattern,
        ...(flags ? { flags } : {}),
        ...(label ? { label } : {}),
      });
    }
  }
  return out;
}

function mergeConfig(base: HarnessConfig, raw: Record<string, unknown>): HarnessConfig {
  const verifyRaw = isPlainObject(raw.verify) ? raw.verify : {};
  const execRaw = isPlainObject(raw.exec) ? raw.exec : {};
  const ptcRaw = isPlainObject(raw.ptc) ? raw.ptc : {};
  const budgetsRaw = isPlainObject(raw.budgets) ? raw.budgets : {};
  const remindersRaw = isPlainObject(raw.reminders) ? raw.reminders : {};
  const safetyRaw = isPlainObject(raw.safety) ? raw.safety : {};

  const num = (val: unknown, fallback: number): number =>
    typeof val === "number" && Number.isFinite(val) && val > 0 ? val : fallback;

  const nonNegNum = (val: unknown, fallback: number): number =>
    typeof val === "number" && Number.isFinite(val) && val >= 0 ? val : fallback;

  const pickNum = (keys: string[], fallback: number): number => {
    for (const k of keys) {
      if (k in budgetsRaw) {
        const n = num(budgetsRaw[k], -1);
        if (n > 0) return n;
      }
    }
    return fallback;
  };

  const strArr = (val: unknown, fallback: string[]): string[] =>
    Array.isArray(val) ? val.filter((item): item is string => typeof item === "string") : fallback;

  const parseVerifyCommands = (val: unknown, fallback: string[]): string[] => {
    if (!Array.isArray(val)) return fallback;
    const out: string[] = [];
    for (const item of val) {
      if (typeof item === "string" && item.trim().length > 0) {
        out.push(item.trim());
      } else if (
        isPlainObject(item) &&
        typeof item.command === "string" &&
        item.command.trim().length > 0
      ) {
        out.push(item.command.trim());
      }
    }
    return out;
  };

  return {
    version: typeof raw.version === "number" ? raw.version : base.version,
    verify: {
      commands: parseVerifyCommands(verifyRaw.commands, base.verify.commands),
      autoDetect:
        typeof verifyRaw.autoDetect === "boolean" ? verifyRaw.autoDetect : base.verify.autoDetect,
      doneChecks:
        verifyRaw.doneChecks !== undefined
          ? parseDoneChecks(verifyRaw.doneChecks)
          : base.verify.doneChecks,
    },
    exec: {
      softYieldSeconds: nonNegNum(execRaw.softYieldSeconds, base.exec.softYieldSeconds),
      maxBgSeconds: num(execRaw.maxBgSeconds, base.exec.maxBgSeconds),
    },
    ptc: {
      maxToolCalls: num(ptcRaw.maxToolCalls, base.ptc.maxToolCalls),
      maxWallClockMs: num(ptcRaw.maxWallClockMs, base.ptc.maxWallClockMs),
      maxOuterResultBytes: num(ptcRaw.maxOuterResultBytes, base.ptc.maxOuterResultBytes),
      maxConsoleBytes: num(ptcRaw.maxConsoleBytes, base.ptc.maxConsoleBytes),
    },
    budgets: {
      bootBytes: pickNum(["bootBytes", "boot_max_chars"], base.budgets.bootBytes),
      skillCatalogBytes: pickNum(
        ["skillCatalogBytes", "skill_catalog_max_chars"],
        base.budgets.skillCatalogBytes,
      ),
      readDefaultMaxBytes: pickNum(
        ["readDefaultMaxBytes", "read_default_bytes_gate"],
        base.budgets.readDefaultMaxBytes,
      ),
      readMaxTokens: pickNum(["readMaxTokens", "read_max_tokens"], base.budgets.readMaxTokens),
      runSuccessSpillBytes: pickNum(
        ["runSuccessSpillBytes", "run_success_spill_bytes"],
        base.budgets.runSuccessSpillBytes,
      ),
      runErrorHeadBytes: pickNum(
        ["runErrorHeadBytes", "run_error_head_chars"],
        base.budgets.runErrorHeadBytes,
      ),
      runErrorTailBytes: pickNum(
        ["runErrorTailBytes", "run_error_tail_chars"],
        base.budgets.runErrorTailBytes,
      ),
      grepSpillBytes: pickNum(["grepSpillBytes", "grep_spill_bytes"], base.budgets.grepSpillBytes),
    },
    reminders: {
      enabled:
        typeof remindersRaw.enabled === "boolean" ? remindersRaw.enabled : base.reminders.enabled,
      todoDriftThreshold: num(
        remindersRaw.todoDriftThreshold,
        base.reminders.todoDriftThreshold,
      ),
      handoffIntervalCalls: num(
        remindersRaw.handoffIntervalCalls,
        base.reminders.handoffIntervalCalls,
      ),
    },
    safety: {
      maxUndoSteps: num(safetyRaw.maxUndoSteps, base.safety.maxUndoSteps),
      allowDestructivePatterns: strArr(
        safetyRaw.allowDestructivePatterns,
        base.safety.allowDestructivePatterns,
      ),
      blockForegroundSleepSeconds: num(
        safetyRaw.blockForegroundSleepSeconds,
        base.safety.blockForegroundSleepSeconds,
      ),
    },
  };
}

export function getConfigPath(cwd: string): string {
  return path.join(getHarnessDir(cwd), "config.json");
}

export function loadConfig(cwd: string): HarnessConfig {
  const cfgPath = getConfigPath(cwd);
  if (!fs.existsSync(cfgPath)) {
    return structuredClone(DEFAULT_CONFIG);
  }
  try {
    const rawText = fs.readFileSync(cfgPath, "utf8");
    const parsed: unknown = JSON.parse(rawText);
    if (!isPlainObject(parsed)) {
      return structuredClone(DEFAULT_CONFIG);
    }
    return mergeConfig(DEFAULT_CONFIG, parsed);
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}
