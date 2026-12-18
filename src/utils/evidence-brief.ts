/**
 * Bounded, provenance-tagged verification evidence brief
 * (pure core ported & adapted from MiniMax Code `evidence-brief.ts`, MIT).
 *
 * Guarantees:
 * - Hard rendered ceiling `<= 14_000` chars (`MAX_VERIFICATION_BRIEF_CHARS`).
 * - `<` and `>` escaped as `\u003c` / `\u003e` so untrusted text cannot forge XML tags.
 * - Middle-out eviction (`boundIndex`) retains earliest scope and latest evidence.
 * - Every record carries host-fixed `provenance: "harness_state"`.
 */
import type { ReviewTier } from "./review-tier.js";

export const MAX_VERIFICATION_BRIEF_CHARS = 14_000;

const MAX_CLAIM_CHARS = 2_000;
const MAX_CHANGE_CHARS = 4_000;
const MAX_COMMANDS_CHARS = 3_500;
const MAX_DIFF_STAT_CHARS = 2_000;
const MAX_CHANGE_ITEMS = 100;

export interface BoundedIndex<T> {
  items: T[];
  total: number;
  truncated: boolean;
}

export interface HarnessCommandEvidence {
  readonly provenance: "harness_state";
  readonly timestamp: string;
  readonly command: string;
  readonly exitCode: number;
  readonly isError: boolean;
}

export interface HarnessPtcEvidence {
  readonly provenance: "harness_state";
  readonly timestamp: string;
  readonly description?: string;
  readonly status: string;
  readonly toolCalls: number;
  readonly mutatedFiles?: readonly string[];
}

export interface HarnessVerifySummary {
  readonly provenance: "harness_state";
  readonly timestamp: string;
  readonly verdict: "PASS" | "FAIL" | "PARTIAL";
  readonly reviewTier: ReviewTier;
  readonly commandsPassed: number;
  readonly commandsTotal: number;
  readonly doneChecksPassed: number;
  readonly doneChecksFailed: number;
  readonly doneChecksUnchecked: number;
  readonly openTodos: number;
  readonly conflictFiles: number;
  readonly nextAction?: string;
}

export interface AssembleHarnessEvidenceInput {
  readonly workspace: string;
  readonly claim?: string;
  readonly baseRef?: string;
  readonly gitBranch?: string | null;
  readonly gitDiffStat?: string | null;
  readonly dirtyFiles: readonly string[];
  readonly commands: readonly Omit<HarnessCommandEvidence, "provenance">[];
  readonly ptcRuns?: readonly Omit<HarnessPtcEvidence, "provenance">[];
  readonly lastVerify?: Omit<HarnessVerifySummary, "provenance"> | null;
  readonly reviewTier: ReviewTier;
  readonly activeJobs?: readonly { id: string; status: string; command: string }[];
  readonly openTodos?: readonly { content: string; status: string }[];
}

interface MutableHarnessEvidenceBrief {
  readonly version: 2;
  readonly provenance: "harness_state";
  readonly generatedAt: string;
  readonly workspace: string;
  claim: string;
  baseRef?: string;
  git: {
    branch: string | null;
    diffStat?: string;
  };
  reviewTier: ReviewTier;
  lastVerify: HarnessVerifySummary | null;
  changes: {
    dirtyFiles: string[];
    truncated: boolean;
  };
  commandEvidence: BoundedIndex<HarnessCommandEvidence>;
  ptcEvidence: BoundedIndex<HarnessPtcEvidence>;
  activeJobs: Array<{ id: string; status: string; command: string }>;
  openTodos: Array<{ content: string; status: string }>;
  coverage: {
    briefTruncated: boolean;
    omittedContent: string;
  };
}

export interface AssembledEvidenceBrief {
  readonly serializedBrief: string;
  readonly briefChars: number;
  readonly truncated: boolean;
}

/** Escape `<` and `>` so untrusted strings cannot forge XML-like prompt boundaries. */
export function safeJsonStringify(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= 1) return "…".slice(0, Math.max(0, maxChars));
  return `${value.slice(0, maxChars - 1)}…`;
}

/** Middle-out eviction: keeps earliest scope and latest evidence rather than dropping the start or end. */
export function boundIndex<T>(items: readonly T[], maxChars: number, truncated = false): BoundedIndex<T> {
  const result: BoundedIndex<T> = { items: items.slice(), total: items.length, truncated };
  while (safeJsonStringify(result).length > maxChars && result.items.length > 0) {
    result.items.splice(Math.floor(result.items.length / 2), 1);
    result.truncated = true;
  }
  return result;
}

function capDirtyFiles(dirtyFiles: readonly string[]): { dirtyFiles: string[]; truncated: boolean } {
  let truncated = dirtyFiles.length > MAX_CHANGE_ITEMS;
  const kept = dirtyFiles.slice(0, MAX_CHANGE_ITEMS).map((p) => {
    const trimmed = truncateText(p, 300);
    if (trimmed !== p) truncated = true;
    return trimmed;
  });
  let serialized = safeJsonStringify({ dirtyFiles: kept, truncated });
  while (serialized.length > MAX_CHANGE_CHARS && kept.length > 0) {
    kept.splice(Math.floor(kept.length / 2), 1);
    truncated = true;
    serialized = safeJsonStringify({ dirtyFiles: kept, truncated });
  }
  return { dirtyFiles: kept, truncated };
}

function fitBrief(brief: MutableHarnessEvidenceBrief): { serialized: string; truncated: boolean } {
  let serialized = safeJsonStringify(brief);
  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS) {
    brief.coverage.briefTruncated = true;
  }

  // Monotonic trimming from lowest-priority/largest sections down until <= 14_000 chars
  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.ptcEvidence.items.length > 0) {
    brief.ptcEvidence.items.splice(Math.floor(brief.ptcEvidence.items.length / 2), 1);
    brief.ptcEvidence.truncated = true;
    serialized = safeJsonStringify(brief);
  }

  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.commandEvidence.items.length > 0) {
    brief.commandEvidence.items.splice(Math.floor(brief.commandEvidence.items.length / 2), 1);
    brief.commandEvidence.truncated = true;
    serialized = safeJsonStringify(brief);
  }

  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.changes.dirtyFiles.length > 0) {
    brief.changes.dirtyFiles.splice(Math.floor(brief.changes.dirtyFiles.length / 2), 1);
    brief.changes.truncated = true;
    serialized = safeJsonStringify(brief);
  }

  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.git.diffStat) {
    delete brief.git.diffStat;
    serialized = safeJsonStringify(brief);
  }

  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.openTodos.length > 0) {
    brief.openTodos.pop();
    serialized = safeJsonStringify(brief);
  }

  while (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.activeJobs.length > 0) {
    brief.activeJobs.pop();
    serialized = safeJsonStringify(brief);
  }

  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS && brief.baseRef) {
    delete brief.baseRef;
    serialized = safeJsonStringify(brief);
  }

  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS) {
    const overflow = serialized.length - MAX_VERIFICATION_BRIEF_CHARS;
    brief.claim = truncateText(brief.claim, Math.max(1, brief.claim.length - overflow - 16));
    serialized = safeJsonStringify(brief);
  }

  if (serialized.length > MAX_VERIFICATION_BRIEF_CHARS) {
    brief.lastVerify = null;
    serialized = safeJsonStringify(brief);
  }

  return { serialized, truncated: brief.coverage.briefTruncated };
}

export function assembleHarnessEvidenceBrief(
  input: AssembleHarnessEvidenceInput,
): AssembledEvidenceBrief {
  const claimRaw = input.claim?.trim() || "No explicit completion claim was supplied.";
  const claim = truncateText(claimRaw, MAX_CLAIM_CHARS);
  const baseRefRaw = input.baseRef?.trim();
  const baseRef = baseRefRaw ? truncateText(baseRefRaw, 128) : undefined;
  const diffStatRaw = input.gitDiffStat?.trim();
  const diffStat = diffStatRaw ? truncateText(diffStatRaw, MAX_DIFF_STAT_CHARS) : undefined;

  const changes = capDirtyFiles(input.dirtyFiles);
  const cmdItems: HarnessCommandEvidence[] = input.commands.map((c) => ({
    provenance: "harness_state",
    timestamp: c.timestamp,
    command: truncateText(c.command, 400),
    exitCode: c.exitCode,
    isError: c.isError,
  }));
  const commandEvidence = boundIndex(cmdItems, MAX_COMMANDS_CHARS);

  const ptcItems: HarnessPtcEvidence[] = (input.ptcRuns ?? []).map((p) => ({
    provenance: "harness_state",
    timestamp: p.timestamp,
    ...(p.description ? { description: truncateText(p.description, 200) } : {}),
    status: p.status,
    toolCalls: p.toolCalls,
    ...(p.mutatedFiles && p.mutatedFiles.length > 0
      ? { mutatedFiles: p.mutatedFiles.slice(0, 12).map((f) => truncateText(f, 200)) }
      : {}),
  }));
  const ptcEvidence = boundIndex(ptcItems, 2_000);

  const lastVerify: HarnessVerifySummary | null = input.lastVerify
    ? {
        provenance: "harness_state",
        ...input.lastVerify,
        ...(input.lastVerify.nextAction
          ? { nextAction: truncateText(input.lastVerify.nextAction, 300) }
          : {}),
      }
    : null;

  const activeJobs = (input.activeJobs ?? []).slice(0, 12).map((j) => ({
    id: j.id,
    status: j.status,
    command: truncateText(j.command, 160),
  }));

  const openTodos = (input.openTodos ?? []).slice(0, 15).map((t) => ({
    status: t.status,
    content: truncateText(t.content, 200),
  }));

  const brief: MutableHarnessEvidenceBrief = {
    version: 2,
    provenance: "harness_state",
    generatedAt: new Date().toISOString(),
    workspace: truncateText(input.workspace, 300),
    claim,
    ...(baseRef ? { baseRef } : {}),
    git: {
      branch: input.gitBranch ?? null,
      ...(diffStat ? { diffStat } : {}),
    },
    reviewTier: input.reviewTier,
    lastVerify,
    changes,
    commandEvidence,
    ptcEvidence,
    activeJobs,
    openTodos,
    coverage: {
      briefTruncated:
        claimRaw.length > MAX_CLAIM_CHARS ||
        (baseRefRaw?.length ?? 0) > 128 ||
        (diffStatRaw?.length ?? 0) > MAX_DIFF_STAT_CHARS ||
        changes.truncated ||
        commandEvidence.truncated ||
        ptcEvidence.truncated,
      omittedContent:
        "Raw file contents, full stdout/stderr bodies, and reasoning prose are omitted. Grounded exclusively in harness-owned .harness/state/ and read-only git metadata.",
    },
  };

  const fitted = fitBrief(brief);
  return {
    serializedBrief: fitted.serialized,
    briefChars: fitted.serialized.length,
    truncated: fitted.truncated,
  };
}
