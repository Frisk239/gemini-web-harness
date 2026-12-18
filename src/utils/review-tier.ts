/**
 * Deterministic runtime-counted review tier (verbatim port from MiniMax Code `review-tier.ts`, MIT).
 *
 * The runtime computes how heavy a verification/review pass should be from observable facts
 * (file count, total bytes, unautomated judgment criteria) rather than letting the model guess.
 */

import type { ReviewTier } from "../types.js";
export type { ReviewTier };

export interface ReviewTierSignals {
  readonly fileCount: number;
  readonly totalBytes: number;
  /** Criteria without a machine check (unchecked or plain prose criteria). */
  readonly judgmentCriteria: number;
}

export const HEAVY_TIER_BYTES = 200_000;

const REVIEW_TIER_LIMITS = {
  light: { files: 3, bytes: 1500, judgment: 2 },
  heavy: { bytes: HEAVY_TIER_BYTES, manyFiles: 20, manyFilesBytes: 100_000 },
} as const;

export function reviewTier(signals: ReviewTierSignals): ReviewTier {
  const { light, heavy } = REVIEW_TIER_LIMITS;
  if (
    signals.totalBytes >= heavy.bytes ||
    (signals.fileCount >= heavy.manyFiles && signals.totalBytes >= heavy.manyFilesBytes)
  ) {
    return "heavy";
  }
  if (
    signals.fileCount <= light.files &&
    signals.totalBytes <= light.bytes &&
    signals.judgmentCriteria <= light.judgment
  ) {
    return "light";
  }
  return "standard";
}
