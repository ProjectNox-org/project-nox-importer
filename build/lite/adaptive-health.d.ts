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
export declare const RAMP_1_MIN_SUCCESS_STREAK = 5;
export declare const RAMP_1_MIN_OBSERVE_MS: number;
export declare const RAMP_2_MIN_SUCCESS_STREAK = 12;
export declare const RAMP_2_MIN_OBSERVE_MS: number;
export declare const STEADY_MIN_OBSERVE_FOR_NUDGE_MS: number;
export declare const STEADY_MIN_SUCCESS_FOR_NUDGE = 10;
export declare const MAX_ADAPTIVE_COOLDOWN_SECONDS: number;
export declare const MIN_SAFE_RPS = 0.25;
export declare function extractPatternKey(message: string): string;
export declare function classifySourceFailure(message: string, retryAfterSeconds?: number): FailureClassification;
/** Deterministic +-15% jitter seeded by source + failure count so tests are reproducible. */
export declare function applyDeterministicJitter(seconds: number, seedKey: string, factor?: number): number;
export declare function progressiveCooldownSeconds(consecutiveFailures: number, retryAfterSeconds: number, isMaintenance: boolean, source: string): number;
export declare function roundRps(value: number): number;
export declare function computeAdaptiveFailurePatch(input: {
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
};
export declare function computeProbeRecoveredPatch(input: {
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
};
export declare function computeSuccessTransition(input: {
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
};
