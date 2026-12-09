/**
 * Deterministic adaptive per-source health, learned safe limits, and gradual
 * post-cooldown ramp-up (`COOLING -> PROBING -> RAMP_1 -> RAMP_2 -> STEADY`).
 */

export type RecoveryStage = 'STEADY' | 'COOLING' | 'PROBING' | 'RAMP_1' | 'RAMP_2';

export type FailureCategory = 'CONTENT_DEFECT' | 'RATE_LIMIT' | 'ANTI_SCRAPE' | 'INFRA_TRANSIENT';

export interface FailureClassification {
  category: FailureCategory;
  isContentDefect: boolean;
  isMaintenance: boolean;
  isRateLimitLike: boolean;
  patternKey: string;
}

export interface AdaptiveSourceProfile {
  source: string;
  baseRps: number;
  baseConcurrency: number;
  adaptiveRps: number;
  adaptiveConcurrency: number;
  minIntervalMs: number;
  batchSizeFactor: number;
  learnedSafeRps: number | null;
  learnedSafeConcurrency: number | null;
  recoveryStage: RecoveryStage;
  recoverySuccessStreak: number;
  degradationCount24h: number;
  pausedTaskTypes: string[];
  health: string;
  cooldownUntil: Date | null;
}

export interface HealthRowState {
  source: string;
  health: string;
  consecutiveFailures: number;
  cooldownUntil: Date | null;
  adaptiveRps: number | null;
  adaptiveConcurrency: number | null;
  minIntervalMs: number;
  batchSizeFactor: number;
  recoveryStage: RecoveryStage;
  recoverySuccessStreak: number;
  degradationCount24h: number;
  lastDegradedAt: Date | null;
  lastRecoveredAt: Date | null;
  lastRampAt: Date | null;
  learnedSafeRps: number | null;
  learnedSafeConcurrency: number | null;
  pausedTaskTypes: string[];
  failurePatterns: Record<string, number>;
}

export const RAMP_1_MIN_SUCCESS_STREAK = 5;
export const RAMP_1_MIN_OBSERVE_MS = 10 * 60_000;
export const RAMP_2_MIN_SUCCESS_STREAK = 12;
export const RAMP_2_MIN_OBSERVE_MS = 20 * 60_000;
export const STEADY_MIN_OBSERVE_FOR_NUDGE_MS = 2 * 60_000;
export const STEADY_MIN_SUCCESS_FOR_NUDGE = 4;
export const MAX_ADAPTIVE_COOLDOWN_SECONDS = 6 * 3600;
export const MIN_SAFE_RPS = 0.25;

const CONTENT_DEFECT_REGEX = /^(?:INVALID_PAGE_MANIFEST|PAGE_HTTP_404|PAGE_HTTP_403|PAGE_HTTP_422|PAGE_NON_IMAGE_RESPONSE|CHAPTER_CONTENT_INVALID_PLACEHOLDER|WORK_PROSE_NOVEL_WITHOUT_COMIC_PAGES|CATALOG_SOURCE_TIMEOUT|METADATA_SOURCE_TIMEOUT|CROSS_SOURCE_SEARCH_TIMEOUT|CROSS_SOURCE_DETAILS_TIMEOUT|SOURCE_PAGE_MANIFEST_CHANGED|UNSUPPORTED_ANIMATED_MEDIA|CLIENT_SIDE_ANTI_SCRAPE_BLOCKED|CHAPTER_OWNED_BY_OTHER_ORIGIN|CHAPTER_DISPLAY_NUMBER|CHAPTER_NUMBER_COLLISION)/;
const CONTENT_DEFECT_BODY_REGEX = /Cada página deve ter no máximo|Formato não permitido|Dimensões inválidas|Imagens animadas|Input Buffer is empty|Host rate-limit wait exceeded|HTTP 404(?:\s*[-:]|\s+(?:for|from))|returned 0 (?:pages|images)|PNG incompleto|Skipping novel chapter|access denied \(/i;
const RATE_LIMIT_REGEX = /\b429\b|RATE_LIMIT|Too Many Requests|retry_after/i;

export function extractPatternKey(message: string): string {
  const clean = String(message || 'UNKNOWN').trim();
  if (/^PAGE_HTTP_404/i.test(clean)) return 'PAGE_HTTP_404';
  if (/^PAGE_HTTP_403/i.test(clean)) return 'PAGE_HTTP_403';
  if (/^INVALID_PAGE_MANIFEST/i.test(clean)) return 'INVALID_PAGE_MANIFEST';
  if (/^CATALOG_SOURCE_TIMEOUT/i.test(clean)) return 'CATALOG_SOURCE_TIMEOUT';
  if (/^CHAPTER_MANIFEST_TIMEOUT/i.test(clean)) return 'CHAPTER_MANIFEST_TIMEOUT';
  if (/^MANHASTRO_INVALID_CHAPTER_RESPONSE/i.test(clean)) return 'MANHASTRO_INVALID_CHAPTER_RESPONSE';
  if (/^CLIENT_SIDE_ANTI_SCRAPE_BLOCKED/i.test(clean)) return 'CLIENT_SIDE_ANTI_SCRAPE_BLOCKED';
  if (/^SOURCE_MAINTENANCE_BLOCKED/i.test(clean)) return 'SOURCE_MAINTENANCE_BLOCKED';
  if (/Imagens animadas/i.test(clean)) return 'ANIMATED_MEDIA';
  if (RATE_LIMIT_REGEX.test(clean)) return 'RATE_LIMIT';
  if (/aborted due to timeout|ETIMEDOUT/i.test(clean)) return 'TIMEOUT';
  if (/fetch failed|ECONNRESET|ENOTFOUND|ECONNREFUSED/i.test(clean)) return 'NETWORK_ERROR';
  if (/API_BLOCK|CLOUDFLARE|TURNSTILE|403/i.test(clean)) return 'HTTP_BLOCK';
  return clean.slice(0, 48).replace(/[^A-Za-z0-9_:-]/g, '_') || 'UNKNOWN';
}

export function classifySourceFailure(message: string, retryAfterSeconds = 0): FailureClassification {
  const msg = String(message || 'SOURCE_FAILURE');
  const isMaintenance = /^SOURCE_MAINTENANCE_BLOCKED/.test(msg);
  const isRateLimitLike = retryAfterSeconds > 0 || RATE_LIMIT_REGEX.test(msg);
  const isAntiScrape = /^CLIENT_SIDE_ANTI_SCRAPE_BLOCKED/.test(msg);
  const isContentDefect =
    !isRateLimitLike
    && !isMaintenance
    && (CONTENT_DEFECT_REGEX.test(msg) || CONTENT_DEFECT_BODY_REGEX.test(msg));

  const category: FailureCategory = isContentDefect
    ? (isAntiScrape ? 'ANTI_SCRAPE' : 'CONTENT_DEFECT')
    : isRateLimitLike
      ? 'RATE_LIMIT'
      : 'INFRA_TRANSIENT';

  return {
    category,
    isContentDefect,
    isMaintenance,
    isRateLimitLike,
    patternKey: extractPatternKey(msg),
  };
}

/** Deterministic +-15% jitter seeded by source + failure count so tests are reproducible. */
export function applyDeterministicJitter(seconds: number, seedKey: string, factor = 0.15): number {
  let hash = 2166136261;
  for (let i = 0; i < seedKey.length; i++) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const unit = ((hash >>> 0) % 1000) / 1000; // [0, 1)
  const multiplier = 1 - factor + unit * (2 * factor);
  return Math.max(1, Math.round(seconds * multiplier));
}

export function progressiveCooldownSeconds(
  consecutiveFailures: number,
  retryAfterSeconds: number,
  isMaintenance: boolean,
  source: string,
): number {
  if (retryAfterSeconds > 0) {
    return Math.min(MAX_ADAPTIVE_COOLDOWN_SECONDS, Math.max(5, Math.round(retryAfterSeconds + 2)));
  }
  if (isMaintenance) return 1800;
  let base = 0;
  if (consecutiveFailures >= 25) base = 3600;
  else if (consecutiveFailures >= 10) base = 1800;
  else if (consecutiveFailures >= 6) base = 600;
  else if (consecutiveFailures >= 4) base = 180;
  else if (consecutiveFailures >= 3) base = 60;
  else return 0;
  return Math.min(
    MAX_ADAPTIVE_COOLDOWN_SECONDS,
    applyDeterministicJitter(base, `${source}:${consecutiveFailures}`),
  );
}

export function roundRps(value: number): number {
  return Math.max(MIN_SAFE_RPS, Math.round(value * 100) / 100);
}

export function computeAdaptiveFailurePatch(input: {
  source: string;
  baseRps: number;
  baseConcurrency: number;
  current: Partial<HealthRowState> | null;
  message: string;
  retryAfterSeconds: number;
  nowMs?: number;
}): {
  health: string;
  cooldownSeconds: number;
  recoveryStage: RecoveryStage;
  adaptiveRps: number;
  adaptiveConcurrency: number;
  minIntervalMs: number;
  batchSizeFactor: number;
  learnedSafeRps: number | null;
  learnedSafeConcurrency: number | null;
  degradationCount24h: number;
  isContentDefect: boolean;
  isMaintenance: boolean;
  patternKey: string;
} {
  const nowMs = input.nowMs ?? Date.now();
  const classification = classifySourceFailure(input.message, input.retryAfterSeconds);
  const prev = input.current || {};
  const baseRps = Math.max(MIN_SAFE_RPS, Number(input.baseRps) || 2.0);
  const baseConc = Math.max(1, Math.floor(Number(input.baseConcurrency) || 2));
  const currRps = Math.min(baseRps, Math.max(MIN_SAFE_RPS, Number(prev.adaptiveRps || prev.learnedSafeRps || baseRps)));
  const currConc = Math.min(baseConc, Math.max(1, Math.floor(Number(prev.adaptiveConcurrency || prev.learnedSafeConcurrency || baseConc))));
  const currMinInterval = Math.max(0, Number(prev.minIntervalMs || 0));
  const currBatchFactor = Math.max(0.25, Math.min(1.0, Number(prev.batchSizeFactor || 1.0)));

  if (classification.isContentDefect) {
    // Chapter-specific 404/403/manifest/animated/anti-scrape defects never poison source health.
    return {
      health: String(prev.health || 'HEALTHY'),
      cooldownSeconds: 0,
      recoveryStage: (prev.recoveryStage as RecoveryStage) || 'STEADY',
      adaptiveRps: currRps,
      adaptiveConcurrency: currConc,
      minIntervalMs: currMinInterval,
      batchSizeFactor: currBatchFactor,
      learnedSafeRps: prev.learnedSafeRps ?? null,
      learnedSafeConcurrency: prev.learnedSafeConcurrency ?? null,
      degradationCount24h: Number(prev.degradationCount24h || 0),
      isContentDefect: true,
      isMaintenance: false,
      patternKey: classification.patternKey,
    };
  }

  const prevFailures = Math.max(0, Number(prev.consecutiveFailures || 0));
  const nextFailures = prevFailures + 1;
  const wasRecovering = prev.recoveryStage === 'RAMP_1' || prev.recoveryStage === 'RAMP_2' || prev.health === 'RECOVERING';
  const prevDegradedRecent = prev.lastDegradedAt && (nowMs - prev.lastDegradedAt.getTime()) < 24 * 3600_000;
  const baseDeg24h = prevDegradedRecent ? Number(prev.degradationCount24h || 0) : 0;

  const cooldownSeconds = progressiveCooldownSeconds(
    nextFailures,
    input.retryAfterSeconds,
    classification.isMaintenance,
    input.source,
  );

  // Isolated 1st transient failure trims pressure slightly without flipping healthy state immediately
  // (HTTP 429 or failure during recovery ramp marks DEGRADED / COOLING immediately).
  const isIsolatedFirstTransient = nextFailures === 1 && !classification.isRateLimitLike && !classification.isMaintenance && !wasRecovering;
  const nextHealth = input.retryAfterSeconds > 0
    ? 'RATE_LIMITED'
    : isIsolatedFirstTransient
      ? String(prev.health || 'HEALTHY')
      : 'DEGRADED';

  const shrinkFactor = wasRecovering ? 0.70 : (classification.isRateLimitLike || nextFailures >= 2 ? 0.65 : 0.90);
  const nextRps = roundRps(currRps * shrinkFactor);
  const nextConc = (wasRecovering || classification.isRateLimitLike || nextFailures >= 2)
    ? Math.max(1, Math.floor(currConc * (wasRecovering ? 0.5 : 0.6)))
    : currConc;
  const nextMinInterval = Math.min(
    1500,
    isIsolatedFirstTransient ? Math.max(currMinInterval, 50) : Math.max(150, currMinInterval + 150),
  );
  const nextBatchFactor = Math.max(0.35, Math.round(Math.min(currBatchFactor, nextRps / baseRps) * 100) / 100);
  const entersCooldown = cooldownSeconds > 0 || input.retryAfterSeconds > 0;
  const nextStage: RecoveryStage = entersCooldown ? 'COOLING' : ((prev.recoveryStage as RecoveryStage) || 'STEADY');
  const nextDeg24h = isIsolatedFirstTransient ? baseDeg24h : baseDeg24h + 1;

  let nextLearnedRps = prev.learnedSafeRps ?? null;
  let nextLearnedConc = prev.learnedSafeConcurrency ?? null;
  if (wasRecovering || nextDeg24h >= 2 || classification.isRateLimitLike) {
    nextLearnedRps = nextLearnedRps != null ? Math.min(nextLearnedRps, nextRps) : nextRps;
    nextLearnedConc = nextLearnedConc != null ? Math.min(nextLearnedConc, nextConc) : nextConc;
  }

  return {
    health: nextHealth,
    cooldownSeconds,
    recoveryStage: nextStage,
    adaptiveRps: nextRps,
    adaptiveConcurrency: nextConc,
    minIntervalMs: nextMinInterval,
    batchSizeFactor: nextBatchFactor,
    learnedSafeRps: nextLearnedRps,
    learnedSafeConcurrency: nextLearnedConc,
    degradationCount24h: nextDeg24h,
    isContentDefect: false,
    isMaintenance: classification.isMaintenance,
    patternKey: classification.patternKey,
  };
}

export function computeProbeRecoveredPatch(input: {
  baseRps: number;
  baseConcurrency: number;
  current: Partial<HealthRowState> | null;
}): {
  health: 'RECOVERING';
  recoveryStage: 'RAMP_1';
  adaptiveRps: number;
  adaptiveConcurrency: number;
  minIntervalMs: number;
  batchSizeFactor: number;
  learnedSafeRps: number;
  learnedSafeConcurrency: number;
} {
  const prev = input.current || {};
  const baseRps = Math.max(MIN_SAFE_RPS, Number(input.baseRps) || 2.0);
  const baseConc = Math.max(1, Math.floor(Number(input.baseConcurrency) || 2));
  const safeRps = Math.min(baseRps, Math.max(MIN_SAFE_RPS, Number(prev.learnedSafeRps || Math.max(MIN_SAFE_RPS, baseRps * 0.7))));
  const safeConc = Math.min(baseConc, Math.max(1, Math.floor(Number(prev.learnedSafeConcurrency || Math.max(1, Math.ceil(baseConc * 0.6))))));
  return {
    health: 'RECOVERING',
    recoveryStage: 'RAMP_1',
    adaptiveRps: roundRps(safeRps * 0.35),
    adaptiveConcurrency: 1,
    minIntervalMs: Math.max(500, Number(prev.minIntervalMs || 500)),
    batchSizeFactor: 0.35,
    learnedSafeRps: safeRps,
    learnedSafeConcurrency: safeConc,
  };
}

export function computeSuccessTransition(input: {
  baseRps: number;
  baseConcurrency: number;
  current: Partial<HealthRowState>;
  nowMs?: number;
}): {
  health: string;
  recoveryStage: RecoveryStage;
  recoverySuccessStreak: number;
  adaptiveRps: number;
  adaptiveConcurrency: number;
  minIntervalMs: number;
  batchSizeFactor: number;
  learnedSafeRps: number | null;
  learnedSafeConcurrency: number | null;
  promotedToSteady: boolean;
  advancedRamp: boolean;
} {
  const nowMs = input.nowMs ?? Date.now();
  const prev = input.current;
  const baseRps = Math.max(MIN_SAFE_RPS, Number(input.baseRps) || 2.0);
  const baseConc = Math.max(1, Math.floor(Number(input.baseConcurrency) || 2));
  const safeRps = prev.learnedSafeRps != null ? Math.min(baseRps, Math.max(MIN_SAFE_RPS, prev.learnedSafeRps)) : baseRps;
  const safeConc = prev.learnedSafeConcurrency != null ? Math.min(baseConc, Math.max(1, prev.learnedSafeConcurrency)) : baseConc;
  const stage: RecoveryStage = (prev.recoveryStage as RecoveryStage) || 'STEADY';
  const nextStreak = Math.max(0, Number(prev.recoverySuccessStreak || 0)) + 1;
  const lastRampMs = prev.lastRampAt?.getTime() ?? 0;
  const elapsedMs = Math.max(0, nowMs - lastRampMs);

  // An expired COOLING source whose probe hasn't run yet enters RAMP_1 instead of jumping to full capacity.
  if (stage === 'COOLING' || stage === 'PROBING') {
    return {
      health: 'RECOVERING',
      recoveryStage: 'RAMP_1',
      recoverySuccessStreak: 1,
      adaptiveRps: roundRps(safeRps * 0.35),
      adaptiveConcurrency: 1,
      minIntervalMs: Math.max(500, Number(prev.minIntervalMs || 500)),
      batchSizeFactor: 0.35,
      learnedSafeRps: safeRps,
      learnedSafeConcurrency: safeConc,
      promotedToSteady: false,
      advancedRamp: true,
    };
  }

  if (stage === 'RAMP_1') {
    if (nextStreak >= RAMP_1_MIN_SUCCESS_STREAK && elapsedMs >= RAMP_1_MIN_OBSERVE_MS) {
      return {
        health: 'RECOVERING',
        recoveryStage: 'RAMP_2',
        recoverySuccessStreak: 0,
        adaptiveRps: roundRps(safeRps * 0.65),
        adaptiveConcurrency: Math.max(1, Math.ceil(safeConc * 0.5)),
        minIntervalMs: Math.max(250, Math.round(Number(prev.minIntervalMs || 500) * 0.6)),
        batchSizeFactor: 0.65,
        learnedSafeRps: safeRps,
        learnedSafeConcurrency: safeConc,
        promotedToSteady: false,
        advancedRamp: true,
      };
    }
    return {
      health: 'RECOVERING',
      recoveryStage: 'RAMP_1',
      recoverySuccessStreak: nextStreak,
      adaptiveRps: roundRps(prev.adaptiveRps || safeRps * 0.35),
      adaptiveConcurrency: 1,
      minIntervalMs: Math.max(250, Number(prev.minIntervalMs || 500)),
      batchSizeFactor: 0.35,
      learnedSafeRps: safeRps,
      learnedSafeConcurrency: safeConc,
      promotedToSteady: false,
      advancedRamp: false,
    };
  }

  if (stage === 'RAMP_2') {
    if (nextStreak >= RAMP_2_MIN_SUCCESS_STREAK && elapsedMs >= RAMP_2_MIN_OBSERVE_MS) {
      return {
        health: 'HEALTHY',
        recoveryStage: 'STEADY',
        recoverySuccessStreak: 0,
        adaptiveRps: roundRps(safeRps),
        adaptiveConcurrency: safeConc,
        minIntervalMs: Math.max(0, Math.round(Number(prev.minIntervalMs || 0) * 0.35)),
        batchSizeFactor: 1.0,
        learnedSafeRps: safeRps,
        learnedSafeConcurrency: safeConc,
        promotedToSteady: true,
        advancedRamp: true,
      };
    }
    return {
      health: 'RECOVERING',
      recoveryStage: 'RAMP_2',
      recoverySuccessStreak: nextStreak,
      adaptiveRps: roundRps(prev.adaptiveRps || safeRps * 0.65),
      adaptiveConcurrency: Math.max(1, Math.ceil(safeConc * 0.5)),
      minIntervalMs: Math.max(150, Number(prev.minIntervalMs || 250)),
      batchSizeFactor: 0.65,
      learnedSafeRps: safeRps,
      learnedSafeConcurrency: safeConc,
      promotedToSteady: false,
      advancedRamp: false,
    };
  }

  // STEADY: gently honor learned safe limit, decay minIntervalMs, and nudge both RPS and concurrency upward toward base caps.
  const lastDegMs = prev.lastDegradedAt?.getTime() ?? 0;
  const lastRampMsSteady = prev.lastRampAt?.getTime() ?? 0;
  const stableAnchorMs = Math.max(lastDegMs, lastRampMsSteady);
  const stableLongEnough = !stableAnchorMs || (nowMs - stableAnchorMs) >= STEADY_MIN_OBSERVE_FOR_NUDGE_MS;
  let nextLearnedRps = prev.learnedSafeRps ?? null;
  let nextLearnedConc = prev.learnedSafeConcurrency ?? null;
  let nextAdaptiveRps = prev.adaptiveRps != null ? Math.min(safeRps, prev.adaptiveRps) : safeRps;
  let nextAdaptiveConc = prev.adaptiveConcurrency != null ? Math.min(safeConc, Math.max(1, prev.adaptiveConcurrency)) : safeConc;
  let finalStreak = nextStreak;
  let nudged = false;
  const isThrottled =
    (nextLearnedRps != null && nextLearnedRps < baseRps)
    || (nextLearnedConc != null && nextLearnedConc < baseConc)
    || nextAdaptiveRps < baseRps
    || nextAdaptiveConc < baseConc;
  if (isThrottled && stableLongEnough && nextStreak >= STEADY_MIN_SUCCESS_FOR_NUDGE) {
    const bumpedRps = Math.min(baseRps, roundRps(Math.max((nextLearnedRps ?? nextAdaptiveRps) * 1.35, (nextLearnedRps ?? nextAdaptiveRps) + 0.4)));
    nextLearnedRps = bumpedRps >= baseRps ? null : bumpedRps;
    nextAdaptiveRps = bumpedRps;
    const bumpedConc = Math.min(baseConc, Math.max(1, (nextLearnedConc ?? nextAdaptiveConc) + 1));
    nextLearnedConc = bumpedConc >= baseConc ? null : bumpedConc;
    nextAdaptiveConc = bumpedConc;
    finalStreak = 0;
    nudged = true;
  }

  const rawMinInterval = Math.max(0, Number(prev.minIntervalMs || 0));
  const decayedMinInterval = rawMinInterval <= 100 ? 0 : Math.round(rawMinInterval * 0.5);

  return {
    health: 'HEALTHY',
    recoveryStage: 'STEADY',
    recoverySuccessStreak: finalStreak,
    adaptiveRps: roundRps(nextAdaptiveRps),
    adaptiveConcurrency: nextAdaptiveConc,
    minIntervalMs: Math.min(decayedMinInterval, 250),
    batchSizeFactor: 1.0,
    learnedSafeRps: nextLearnedRps,
    learnedSafeConcurrency: nextLearnedConc,
    promotedToSteady: false,
    advancedRamp: nudged,
  };
}
