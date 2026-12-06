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

export const MAX_AUTO_RECOVERY_ROUNDS = 3;
export const RECOVERY_ROUND_COOLDOWN_HOURS = [1, 6, 24] as const;

export interface AutoRecoveryCycleSummary {
  closedResolved: number;
  healedFalseDegradedSources: number;
  cleanedStaleUploads: number;
  wokenTransientBlocked: number;
  requeuedOrphanDrafts: number;
  queuedCrossSourceDiscovery: number;
  recoveryRunsUpdated: number;
}

const TRANSIENT_OR_RECOVERABLE_PREFIXES = [
  'UPLOAD_OUTCOME_UNKNOWN%',
  'LEASE_EXPIRED%',
  'ALL_ROUTES_UNHEALTHY%',
  'SOURCE_NOT_READY%',
  'MAX_ATTEMPTS_EXHAUSTED%',
  'CHAPTER_MANIFEST_TIMEOUT%',
  'CATALOG_SOURCE_TIMEOUT%',
  'fetch failed%',
  'The operation was aborted due to timeout%',
  'MANHASTRO_INVALID_CHAPTER_RESPONSE%',
  'Imagens animadas%',
  'UNSUPPORTED_ANIMATED_MEDIA%',
  'PAGE_HTTP_403%',
  'INVALID_PAGE_MANIFEST%',
];

export async function runDeterministicAutoRecoveryCycle(
  db: Pick<pg.Pool, 'connect' | 'query'>,
  refreshReadyWorks: (client: pg.PoolClient, workKeys: string[]) => Promise<void>,
  options: {
    batchLimit?: number;
    crossSourceLimit?: number;
    runDeepMaintenance?: boolean;
  } = {},
): Promise<AutoRecoveryCycleSummary> {
  const limit = Math.max(10, Math.min(250, options.batchLimit ?? 50));
  const crossSourceLimit = Math.max(1, Math.min(50, options.crossSourceLimit ?? 15));
  const summary: AutoRecoveryCycleSummary = {
    closedResolved: 0,
    healedFalseDegradedSources: 0,
    cleanedStaleUploads: 0,
    wokenTransientBlocked: 0,
    requeuedOrphanDrafts: 0,
    queuedCrossSourceDiscovery: 0,
    recoveryRunsUpdated: 0,
  };

  const client = await db.connect();
  const touchedWorkKeys: string[] = [];
  try {
    await client.query('BEGIN');

    // Strategy 1: Auto-close BLOCKED / RETRY_WAIT tasks whose canonical chapter is ACTUALLY
    // published in public.chapters AND has >= 1 page row in public.pages.
    const closed = await client.query<{ work_key: string }>(`
      WITH resolved AS (
        SELECT t.id, t.work_key
        FROM importer_lite_tasks t
        WHERE t.task_type = 'IMPORT_CHAPTER'
          AND t.state IN ('BLOCKED', 'RETRY_WAIT')
          AND t.work_id IS NOT NULL
          AND t.chapter_key IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM chapters c
            WHERE c.work_id = t.work_id
              AND c.canonical_chapter_key = t.chapter_key
              AND c.published_at IS NOT NULL
              AND EXISTS (SELECT 1 FROM pages p WHERE p.chapter_id = c.id)
          )
        ORDER BY t.updated_at ASC
        LIMIT $1
        FOR UPDATE OF t SKIP LOCKED
      )
      UPDATE importer_lite_tasks t
         SET state = 'DONE',
             reason = NULL,
             lease_owner = NULL,
             lease_until = NULL,
             checkpoint = t.checkpoint || '{"autoClosedResolved":true}'::jsonb,
             updated_at = now()
        FROM resolved
       WHERE t.id = resolved.id
      RETURNING resolved.work_key
    `, [Math.min(500, limit * 4)]);
    summary.closedResolved = closed.rowCount || 0;
    for (const r of closed.rows) touchedWorkKeys.push(r.work_key);

    // Strategy 2: Heal sources stuck as DEGRADED with consecutive_failures = 0 (legacy defect leakage)
    const healed = await client.query(`
      UPDATE importer_lite_source_health
         SET health = 'HEALTHY',
             cooldown_until = NULL,
             recovery_stage = 'STEADY',
             last_error = NULL,
             updated_at = now()
       WHERE health = 'DEGRADED'
         AND consecutive_failures = 0
         AND (cooldown_until IS NULL OR cooldown_until <= now())
         AND (
           last_error IS NULL
           OR last_error LIKE 'PAGE_HTTP_403%'
           OR last_error LIKE 'PAGE_HTTP_404%'
           OR last_error LIKE 'INVALID_PAGE_MANIFEST%'
           OR last_error LIKE '%returned 0 pages%'
           OR last_error LIKE '%Imagens animadas%'
         )
    `).catch(() => ({ rowCount: 0 }));
    summary.healedFalseDegradedSources = healed.rowCount || 0;

    // Strategy 3: Bounded staggered wake of recoverable BLOCKED IMPORT_CHAPTER tasks
    // Strictly skips identity/ownership collisions, external anti-scrape/prose/licensed, and >=3 rounds.
    const woken = await client.query<{ id: string; work_key: string }>(`
      WITH candidates AS MATERIALIZED (
        SELECT t.id, t.work_key,
               COALESCE((t.checkpoint->>'autoRecoveryRounds')::int, 0) AS prev_rounds
        FROM importer_lite_tasks t
        WHERE t.task_type = 'IMPORT_CHAPTER'
          AND t.state = 'BLOCKED'
          AND t.monitoring = false
          AND t.work_id IS NOT NULL
          AND t.chapter_key IS NOT NULL
          AND COALESCE((t.checkpoint->>'autoRecoveryRounds')::int, 0) < $2
          AND COALESCE(t.reason, '') NOT LIKE 'CHAPTER_OWNED_BY_OTHER_ORIGIN%'
          AND COALESCE(t.reason, '') NOT LIKE 'CHAPTER_DISPLAY_NUMBER%'
          AND COALESCE(t.reason, '') NOT LIKE 'CHAPTER_NUMBER_COLLISION%'
          AND COALESCE(t.reason, '') NOT LIKE 'WORK_PROSE_NOVEL%'
          AND COALESCE(t.reason, '') NOT LIKE 'CHAPTER_CONTENT_INVALID_PLACEHOLDER%'
          AND COALESCE(t.reason, '') NOT LIKE '%LICENSED%'
          AND COALESCE(t.reason, '') LIKE ANY($3::text[])
          AND t.updated_at <= now() - (
            CASE COALESCE((t.checkpoint->>'autoRecoveryRounds')::int, 0)
              WHEN 0 THEN interval '5 minutes'
              WHEN 1 THEN interval '1 hour'
              WHEN 2 THEN interval '6 hours'
              ELSE interval '24 hours'
            END
          )
          AND (
            NOT EXISTS (
              SELECT 1 FROM importer_lite_chapter_sources cs WHERE cs.work_id = t.work_id AND cs.canonical_chapter_key = t.chapter_key
            )
            OR EXISTS (
              SELECT 1
              FROM importer_lite_chapter_sources cs
              JOIN importer_sources s ON s.id = cs.source
              LEFT JOIN importer_lite_source_health h ON h.source = cs.source
              WHERE cs.work_id = t.work_id
                AND cs.canonical_chapter_key = t.chapter_key
                AND cs.confirmed = true
                AND COALESCE(cs.has_chapter, true) = true
                AND s.enabled = true
                AND COALESCE(s.status, 'ACTIVE') <> 'DISABLED'
                AND COALESCE(s.chapter_ingestion_enabled, true) = true
                AND COALESCE(h.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())
                AND (h.cooldown_until IS NULL OR h.cooldown_until <= now())
            )
          )
        ORDER BY t.priority ASC, t.updated_at ASC, t.id ASC
        LIMIT $1
        FOR UPDATE OF t SKIP LOCKED
      ),
      numbered AS (
        SELECT id, work_key, prev_rounds, row_number() OVER () AS rn
        FROM candidates
      ),
      cleaned_uploads AS (
        DELETE FROM importer_lite_uploads u
        USING numbered c
        WHERE u.task_id = c.id
          AND u.state IN ('UNKNOWN', 'INTENT', 'RETRYABLE')
          AND u.updated_at < now() - interval '5 minutes'
          AND NOT EXISTS (SELECT 1 FROM media m WHERE m.id = u.media_id)
        RETURNING u.task_id
      ),
      updated AS (
        UPDATE importer_lite_tasks t
           SET state = 'READY',
               priority = LEAST(t.priority, 2),
               attempts = 0,
               reason = NULL,
               lease_owner = NULL,
               lease_until = NULL,
               next_run_at = now() + (c.rn * interval '2 seconds'),
               checkpoint = (t.checkpoint - 'selectedSource' - 'sourceChapterId') || jsonb_build_object(
                 'autoRecoveryRounds', c.prev_rounds + 1,
                 'lastAutoRecoveredAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
               ),
               updated_at = now()
          FROM numbered c
         WHERE t.id = c.id
        RETURNING t.id, t.work_key, (SELECT count(*)::int FROM cleaned_uploads cu WHERE cu.task_id = t.id) AS cleaned_cnt
      )
      SELECT id, work_key, cleaned_cnt FROM updated
    `, [limit, MAX_AUTO_RECOVERY_ROUNDS, TRANSIENT_OR_RECOVERABLE_PREFIXES]);

    summary.wokenTransientBlocked = woken.rowCount || 0;
    for (const r of woken.rows as Array<{ id: string; work_key: string; cleaned_cnt?: number }>) {
      summary.cleanedStaleUploads += Number(r.cleaned_cnt || 0);
      touchedWorkKeys.push(r.work_key);
    }

    // Strategy 4 (deep maintenance): Re-queue empty IMPORTER orphan drafts (never MANUAL / SCAN)
    if (options.runDeepMaintenance !== false) {
      const hasOrphanDraft = await client.query<{ found: boolean }>(`
        SELECT EXISTS (
          SELECT 1
          FROM chapters c
          WHERE c.origin = 'IMPORTER'
            AND c.published_at IS NULL
            AND c.canonical_chapter_key IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.chapter_id = c.id)
        ) AS found
      `).then((r) => Boolean(r.rows[0]?.found)).catch(() => false);
      const orphans = hasOrphanDraft ? await client.query<{ work_key: string }>(`
        WITH orphan_drafts AS (
          SELECT c.work_id,
                 c.canonical_chapter_key,
                 min(c.display_number) AS display_number,
                 min(c.chapter_order_key) AS order_key,
                 min(c.chapter_kind) AS chapter_kind,
                 min(c.edition) AS edition,
                 min(c.language) AS language,
                 min(c.title) AS title
          FROM chapters c
          WHERE c.origin = 'IMPORTER'
            AND c.published_at IS NULL
            AND c.canonical_chapter_key IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.chapter_id = c.id)
            AND EXISTS (
              SELECT 1
              FROM importer_lite_chapter_sources cs
              JOIN importer_sources s ON s.id = cs.source
              LEFT JOIN importer_lite_source_health h ON h.source = cs.source
              WHERE cs.work_id = c.work_id
                AND cs.canonical_chapter_key = c.canonical_chapter_key
                AND cs.confirmed = true
                AND COALESCE(cs.has_chapter, true) = true
                AND s.enabled = true
                AND COALESCE(s.status, 'ACTIVE') <> 'DISABLED'
                AND COALESCE(s.chapter_ingestion_enabled, true) = true
                AND COALESCE(h.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                AND (h.cooldown_until IS NULL OR h.cooldown_until <= now())
            )
            AND NOT EXISTS (
              SELECT 1 FROM importer_lite_tasks ot
              WHERE ot.work_id = c.work_id
                AND ot.chapter_key = c.canonical_chapter_key
                AND ot.task_type = 'IMPORT_CHAPTER'
                AND ot.state IN ('READY', 'RUNNING', 'RETRY_WAIT')
            )
          GROUP BY c.work_id, c.canonical_chapter_key
          ORDER BY min(c.created_at) ASC
          LIMIT $1
        ),
        reopened AS (
          UPDATE importer_lite_tasks t
             SET state = 'READY',
                 priority = 2,
                 attempts = 0,
                 reason = NULL,
                 lease_owner = NULL,
                 lease_until = NULL,
                 next_run_at = now(),
                 checkpoint = (t.checkpoint - 'selectedSource' - 'sourceChapterId') || '{"orphanRequeued":true}'::jsonb,
                 updated_at = now()
            FROM orphan_drafts od
           WHERE t.work_id = od.work_id
             AND t.chapter_key = od.canonical_chapter_key
             AND t.task_type = 'IMPORT_CHAPTER'
             AND t.state = 'BLOCKED'
             AND COALESCE((t.checkpoint->>'autoRecoveryRounds')::int, 0) < $2
             AND COALESCE(t.reason, '') NOT LIKE 'CHAPTER_OWNED_BY_OTHER_ORIGIN%'
             AND COALESCE(t.reason, '') NOT LIKE 'WORK_PROSE_NOVEL%'
          RETURNING t.work_key, t.work_id, t.chapter_key
        ),
        inserted AS (
          INSERT INTO importer_lite_tasks (
            task_type, work_id, work_key, chapter_key, priority, base_priority, idempotency_key, payload, checkpoint
          )
          SELECT 'IMPORT_CHAPTER',
                 od.work_id,
                 'work:' || od.work_id::text,
                 od.canonical_chapter_key,
                 2,
                 2,
                 'lite:chapter:' || od.work_id::text || ':' || od.canonical_chapter_key,
                 jsonb_build_object(
                   'workId', od.work_id::text,
                   'displayNumber', COALESCE(od.display_number, '0'),
                   'orderKey', COALESCE(od.order_key, 'n|0|0000000000'),
                   'chapterKind', COALESCE(od.chapter_kind, 'chapter'),
                   'edition', COALESCE(od.edition, 'default'),
                   'language', COALESCE(od.language, 'pt-BR'),
                   'chapterTitle', COALESCE(od.title, ''),
                   'orphanRecovery', true
                 ),
                 '{"orphanRequeued":true}'::jsonb
          FROM orphan_drafts od
          WHERE NOT EXISTS (
            SELECT 1 FROM reopened r WHERE r.work_id = od.work_id AND r.chapter_key = od.canonical_chapter_key
          )
          AND NOT EXISTS (
            SELECT 1 FROM importer_lite_tasks ex WHERE ex.idempotency_key = 'lite:chapter:' || od.work_id::text || ':' || od.canonical_chapter_key
          )
          ON CONFLICT (idempotency_key) DO NOTHING
          RETURNING work_key
        )
        SELECT work_key FROM reopened
        UNION ALL
        SELECT work_key FROM inserted
      `, [Math.min(50, limit), MAX_AUTO_RECOVERY_ROUNDS]) : { rowCount: 0, rows: [] as Array<{ work_key: string }> };

      summary.requeuedOrphanDrafts = orphans.rowCount || 0;
      for (const r of orphans.rows) touchedWorkKeys.push(r.work_key);

      // Strategy 5: Queue bounded P2 cross-source discovery for single-source BLOCKED works
      const hasBlockedImport = await client.query<{ found: boolean }>(`
        SELECT EXISTS (
          SELECT 1 FROM importer_lite_tasks t
          WHERE t.task_type = 'IMPORT_CHAPTER' AND t.state = 'BLOCKED' AND t.work_id IS NOT NULL
        ) AS found
      `).then((r) => Boolean(r.rows[0]?.found)).catch(() => false);
      const crossSource = hasBlockedImport ? await client.query<{ work_key: string }>(`
        WITH target_works AS (
          SELECT DISTINCT t.work_id
          FROM importer_lite_tasks t
          WHERE t.task_type = 'IMPORT_CHAPTER'
            AND t.state = 'BLOCKED'
            AND t.work_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1
              FROM importer_lite_tasks dt
              WHERE dt.idempotency_key = 'lite:metadata:cross-source:v7:' || t.work_id::text
                AND dt.state IN ('READY', 'RUNNING', 'RETRY_WAIT')
            )
            AND (
              SELECT count(DISTINCT m.source)
              FROM importer_work_mappings m
              JOIN importer_sources s ON s.id = m.source
              WHERE m.work_id = t.work_id
                AND s.enabled = true
                AND COALESCE(s.status, 'ACTIVE') <> 'DISABLED'
            ) < 2
          LIMIT $1
        )
        INSERT INTO importer_lite_tasks (
          task_type, work_id, work_key, priority, base_priority, idempotency_key, max_attempts, payload, checkpoint
        )
        SELECT 'CATALOG',
               tw.work_id,
               'work:' || tw.work_id::text,
               2,
               2,
               'lite:metadata:cross-source:v7:' || tw.work_id::text,
               16,
               jsonb_build_object(
                 'workId', tw.work_id::text,
                 'metadataEnrichment', true,
                 'metadataEnrichmentVersion', 7,
                 'metadataCrossSourceDiscovery', true,
                 'blockedWorkRecovery', true
               ),
               '{}'::jsonb
        FROM target_works tw
        ON CONFLICT (idempotency_key) DO UPDATE
          SET state = 'READY',
              priority = LEAST(importer_lite_tasks.priority, 2),
              reason = NULL,
              next_run_at = now(),
              updated_at = now()
        WHERE importer_lite_tasks.state = 'DONE'
          AND importer_lite_tasks.updated_at < now() - interval '6 hours'
        RETURNING work_key
      `, [crossSourceLimit]).catch(() => ({ rowCount: 0, rows: [] as Array<{ work_key: string }> })) : { rowCount: 0, rows: [] as Array<{ work_key: string }> };

      summary.queuedCrossSourceDiscovery = crossSource.rowCount || 0;
      for (const r of crossSource.rows) touchedWorkKeys.push(r.work_key);
    }

    // Strategy 6: Update live progress on DISPATCHED importer_recovery_runs (graceful if table absent in old fixtures)
    const runsUpdated = await client.query(`
      UPDATE public.importer_recovery_runs r
         SET completed_recovered_count = (
               SELECT count(*)::int
               FROM unnest(r.tracked_task_ids) AS tid
               JOIN public.importer_lite_tasks t ON t.id = tid
               WHERE t.state = 'DONE'
                 AND t.work_id IS NOT NULL
                 AND (
                   t.task_type <> 'IMPORT_CHAPTER'
                   OR EXISTS (
                     SELECT 1 FROM public.chapters c
                     WHERE c.work_id = t.work_id
                       AND c.canonical_chapter_key = t.chapter_key
                       AND c.published_at IS NOT NULL
                       AND EXISTS (SELECT 1 FROM public.pages p WHERE p.chapter_id = c.id)
                   )
                 )
             ),
             status = CASE
               WHEN cardinality(r.tracked_task_ids) = 0 THEN 'COMPLETED'
               WHEN NOT EXISTS (
                 SELECT 1 FROM unnest(r.tracked_task_ids) AS tid
                 JOIN public.importer_lite_tasks t ON t.id = tid
                 WHERE t.state IN ('READY', 'RUNNING', 'RETRY_WAIT')
               ) THEN 'COMPLETED'
               ELSE r.status
             END,
             finished_at = CASE
               WHEN cardinality(r.tracked_task_ids) = 0 OR NOT EXISTS (
                 SELECT 1 FROM unnest(r.tracked_task_ids) AS tid
                 JOIN public.importer_lite_tasks t ON t.id = tid
                 WHERE t.state IN ('READY', 'RUNNING', 'RETRY_WAIT')
               ) THEN COALESCE(r.finished_at, now())
               ELSE r.finished_at
             END,
             updated_at = now()
       WHERE r.status = 'DISPATCHED'
    `).catch(() => ({ rowCount: 0 }));
    summary.recoveryRunsUpdated = runsUpdated.rowCount || 0;

    if (touchedWorkKeys.length > 0) {
      await refreshReadyWorks(client, [...new Set(touchedWorkKeys)]);
    }

    await client.query('COMMIT');
    return summary;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
