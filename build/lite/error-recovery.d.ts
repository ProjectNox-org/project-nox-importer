/**
 * Centralized Deterministic Auto-Recovery & Continuous Drain Engine for Importer Lite.
 *
 * Key guarantees:
 *  1) Zero permanent "irresolvível" abandonment — every blocked/failing task receives a
 *     progressive re-evaluation schedule (5m -> 15m -> 2h -> 12h -> 24h -> 72h) and is
 *     immediately woken whenever a source recovers or a new route/mapping/alias arrives.
 *  2) Covers ALL task types (IMPORT_CHAPTER, CATALOG, PUBLISH) and ALL recoverable error
 *     families while respecting strict P0 (0) > STAFF (1) > P1 (2) > P2 (3) priority
 *     (bulk recovery runs at priority 2 and NEVER steals P0/STAFF).
 *  3) Closes tasks that are already published with >= 1 valid page or duplicative mappings.
 *  4) Re-queues ALL recoverable empty IMPORTER orphan drafts (0 pages, unpublished,
 *     origin='IMPORTER' — NEVER touching MANUAL or SCAN), including NO_TASK orphans
 *     with confirmed routes OR active work mappings.
 *  5) Continuously drives active `importer_recovery_runs` (`continuous = true`) across
 *     unlimited bounded batches in production even if the browser session disconnects.
 */
import pg from 'pg';
export declare const MAX_AUTO_RECOVERY_ROUNDS = 3;
export declare const RECOVERY_ROUND_COOLDOWN_HOURS: readonly [1, 6, 24];
export declare const RECOVERY_MAX_REEVALUATION_HOURS = 72;
export interface AutoRecoveryCycleSummary {
    closedResolved: number;
    healedFalseDegradedSources: number;
    cleanedStaleUploads: number;
    wokenTransientBlocked: number;
    requeuedOrphanDrafts: number;
    queuedCrossSourceDiscovery: number;
    recoveryRunsUpdated: number;
    continuousBatchesDispatched?: number;
    reconstructedTasks?: number;
}
export declare const NON_RECOVERABLE_REASONS: readonly ["CHAPTER_OWNED_BY_OTHER_ORIGIN%", "WORK_PROSE_NOVEL%", "CHAPTER_CONTENT_INVALID_PLACEHOLDER%", "CLIENT_SIDE_ANTI_SCRAPE_BLOCKED%", "UNSUPPORTED_ANIMATED_MEDIA%", "%LICENSED%"];
export declare function runDeterministicAutoRecoveryCycle(db: Pick<pg.Pool, 'connect' | 'query'>, refreshReadyWorks: (client: pg.PoolClient, workKeys: string[]) => Promise<void>, options?: {
    batchLimit?: number;
    crossSourceLimit?: number;
    runDeepMaintenance?: boolean;
    activeManualRunId?: string | null;
    maxInFlightRecoveryReady?: number;
}): Promise<AutoRecoveryCycleSummary>;
