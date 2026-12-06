/**
 * Centralized Deterministic Auto-Recovery Engine for Importer Lite.
 *
 * Handles:
 *  1) Closing already-published chapters (with real pages) out of BLOCKED / RETRY_WAIT.
 *  2) Cleaning stale unconfirmed UNKNOWN / INTENT / RETRYABLE upload slots (>5m old).
 *  3) Healing false DEGRADED source states caused only by chapter content defects.
 *  4) Bounded staggered wake of transient / rate-limited / expired-lease / max-attempts tasks
 *     (up to MAX_AUTO_RECOVERY_ROUNDS = 3, exponential backoff 1h -> 6h -> 24h, P2 priority).
 *  5) Re-queuing empty IMPORTER orphan drafts (0 pages, unpublished, origin='IMPORTER') safely.
 *  6) Queuing bounded P2 cross-source discovery for single-source BLOCKED works.
 *  7) Processing / updating progress on `importer_recovery_runs`.
 */
import pg from 'pg';
export declare const MAX_AUTO_RECOVERY_ROUNDS = 3;
export declare const RECOVERY_ROUND_COOLDOWN_HOURS: readonly [1, 6, 24];
export interface AutoRecoveryCycleSummary {
    closedResolved: number;
    healedFalseDegradedSources: number;
    cleanedStaleUploads: number;
    wokenTransientBlocked: number;
    requeuedOrphanDrafts: number;
    queuedCrossSourceDiscovery: number;
    recoveryRunsUpdated: number;
}
export declare function runDeterministicAutoRecoveryCycle(db: Pick<pg.Pool, 'connect' | 'query'>, refreshReadyWorks: (client: pg.PoolClient, workKeys: string[]) => Promise<void>, options?: {
    batchLimit?: number;
    crossSourceLimit?: number;
    runDeepMaintenance?: boolean;
}): Promise<AutoRecoveryCycleSummary>;
