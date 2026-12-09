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

export const MAX_AUTO_RECOVERY_ROUNDS = 3;
export const RECOVERY_ROUND_COOLDOWN_HOURS = [1, 6, 24] as const;
export const RECOVERY_MAX_REEVALUATION_HOURS = 72;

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

const TRANSIENT_OR_RECOVERABLE_PREFIXES = [
  'UPLOAD_OUTCOME_UNKNOWN%',
  'LEASE_EXPIRED%',
  'ALL_ROUTES_UNHEALTHY%',
  'SOURCE_NOT_READY%',
  'SOURCE_MAINTENANCE_BLOCKED%',
  'MAX_ATTEMPTS_EXHAUSTED%',
  'CHAPTER_MANIFEST_TIMEOUT%',
  'CATALOG_SOURCE_TIMEOUT%',
  'CROSS_SOURCE%',
  'METADATA_SOURCE_UNAVAILABLE_AFTER_RECHECK%',
  'METADATA_SOURCE_PARSER_ERROR%',
  'CLIENT_SIDE_ANTI_SCRAPE_BLOCKED%',
  'NO_CONFIRMED_ROUTE%',
  'fetch failed%',
  'The operation was aborted due to timeout%',
  'MANHASTRO_INVALID_CHAPTER_RESPONSE%',
  'Imagens animadas%',
  'Cada página deve ter%',
  'Dimensões inválidas%',
  'Formato não permitido%',
  'UNSUPPORTED_ANIMATED_MEDIA%',
  'PAGE_NON_IMAGE_RESPONSE%',
  'PAGE_HTTP_403%',
  'PAGE_HTTP_404%',
  'PAGE_HTTP_429%',
  'PAGE_HTTP_5%',
  'INVALID_PAGE_MANIFEST%',
  'Conflict or low confidence%',
  'AMBIGUOUS_CATALOG_MATCH%',
  'CATALOG_METADATA_PARSER_ERROR%',
  'WORK_PRESENTATION_INCOMPLETE%',
  'CHAPTER_NUMBER_COLLISION%',
  'CHAPTER_OWNED_BY_OTHER_ORIGIN%',
  'HTTP %',
  'MangoToons HTTP %',
  'Hentai da Tia HTTP %',
  'DropeScan HTTP %',
  'Rate limited%',
  'WEBP_%',
  'IMAGE_NORMALIZE_TIMEOUT%',
  'RSS_PRESSURE_%',
];

const EXTERNAL_NON_PUBLISHABLE_REASONS = [
  'WORK_PROSE_NOVEL%',
  'CHAPTER_CONTENT_INVALID_PLACEHOLDER%',
  '%LICENSED%',
];

const HUMAN_REVIEW_REASONS = [
  'Conflict or low confidence%',
  'AMBIGUOUS_CATALOG_MATCH%',
  'Marked as AMBIGUOUS%',
  'METADATA_ENRICHMENT_AMBIGUOUS%',
];

const SOURCE_DEFECT_REGEX =
  '^(?:PAGE_HTTP_40[34]|PAGE_HTTP_422|INVALID_PAGE_MANIFEST|CLIENT_SIDE_ANTI_SCRAPE_BLOCKED|PAGE_NON_IMAGE_RESPONSE)|(?:Formato não permitido|Cada página deve ter|Dimensões inválidas|Imagens animadas)';

function nextReevaluationExprSql(): string {
  // Progressive re-evaluation interval: round 0 -> 5m, 1 -> 15m, 2 -> 2h, 3 -> 12h, 4 -> 24h, >=5 -> 72h.
  // Reached works with active MANUAL recovery runs bypass cooldown wait.
  return `CASE COALESCE((t.checkpoint->>'recoveryAttempts')::int, (t.checkpoint->>'autoRecoveryRounds')::int, 0)
    WHEN 0 THEN interval '5 minutes'
    WHEN 1 THEN interval '15 minutes'
    WHEN 2 THEN interval '2 hours'
    WHEN 3 THEN interval '12 hours'
    WHEN 4 THEN interval '24 hours'
    ELSE interval '72 hours'
  END`;
}

export async function runDeterministicAutoRecoveryCycle(
  db: Pick<pg.Pool, 'connect' | 'query'>,
  refreshReadyWorks: (client: pg.PoolClient, workKeys: string[]) => Promise<void>,
  options: {
    batchLimit?: number;
    crossSourceLimit?: number;
    runDeepMaintenance?: boolean;
    activeManualRunId?: string | null;
    maxInFlightRecoveryReady?: number;
  } = {},
): Promise<AutoRecoveryCycleSummary> {
  const limit = Math.max(10, Math.min(350, options.batchLimit ?? 250));
  const crossSourceLimit = Math.max(1, Math.min(250, options.crossSourceLimit ?? 150));
  const maxInFlightRecoveryReady = Math.max(200, options.maxInFlightRecoveryReady ?? 3500);
  const summary: AutoRecoveryCycleSummary = {
    closedResolved: 0,
    healedFalseDegradedSources: 0,
    cleanedStaleUploads: 0,
    wokenTransientBlocked: 0,
    requeuedOrphanDrafts: 0,
    queuedCrossSourceDiscovery: 0,
    recoveryRunsUpdated: 0,
    continuousBatchesDispatched: 0,
    reconstructedTasks: 0,
  };

  const client = await db.connect();
  const touchedWorkKeys: string[] = [];
  const newlyDispatchedTaskIds: string[] = [];
  let batchClosedCount = 0;
  let batchOrphansCount = 0;
  let batchCrossSourceCount = 0;
  let batchWokenCount = 0;

  try {
    await client.query('BEGIN');

    // Check active continuous MANUAL_GLOBAL / MANUAL_CONTEXTUAL recovery run if not explicitly passed
    let activeRunId = options.activeManualRunId ?? null;
    let manualForceBypassCooldown = false;
    if (!activeRunId) {
      await client.query('SAVEPOINT sp_active_run');
      const activeRunRes = await client.query<{ id: string; trigger_type: string }>(`
        SELECT id::text AS id, trigger_type
        FROM public.importer_recovery_runs
        WHERE continuous = true
          AND status IN ('PENDING', 'RUNNING', 'DISPATCHED')
        ORDER BY created_at DESC
        LIMIT 1
      `).catch(async () => {
        await client.query('ROLLBACK TO SAVEPOINT sp_active_run').catch(() => {});
        return { rows: [] as Array<{ id: string; trigger_type: string }> };
      });
      await client.query('RELEASE SAVEPOINT sp_active_run').catch(() => {});
      if (activeRunRes.rows[0]?.id) {
        activeRunId = activeRunRes.rows[0].id;
        manualForceBypassCooldown = true;
      }
    } else {
      manualForceBypassCooldown = true;
    }

    // Strategy 1a: Auto-close BLOCKED / RETRY_WAIT IMPORT_CHAPTER tasks whose canonical chapter
    // is ALREADY published with >= 1 valid page row.
    const closedChapters = await client.query<{ work_key: string }>(`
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
              AND (
                c.canonical_chapter_key = t.chapter_key
                OR (
                  split_part(t.chapter_key, '|', 3) = 'chapter'
                  AND c.display_number = split_part(t.chapter_key, '|', 4)
                )
              )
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
             checkpoint = (COALESCE(t.checkpoint, '{}'::jsonb) - 'recoveryState')
               || '{"autoClosedResolved":true}'::jsonb,
             updated_at = now()
        FROM resolved
       WHERE t.id = resolved.id
      RETURNING resolved.work_key
    `, [Math.max(500, limit * 3)]);
    batchClosedCount += closedChapters.rowCount || 0;
    for (const r of closedChapters.rows) touchedWorkKeys.push(r.work_key);

    // Strategy 1b: Auto-close empty IMPORTER orphan drafts that already have a duplicate PUBLISHED
    // chapter with >= 1 page on the same (work_id, canonical_chapter_key). Strictly origin='IMPORTER'.
    if (options.runDeepMaintenance !== false) {
      await client.query(`
        WITH dup_drafts AS (
          SELECT c.id
          FROM chapters c
          WHERE c.origin = 'IMPORTER'
            AND c.published_at IS NULL
            AND c.canonical_chapter_key IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.chapter_id = c.id)
            AND EXISTS (
              SELECT 1
              FROM chapters pub
              WHERE pub.work_id = c.work_id
                AND pub.canonical_chapter_key = c.canonical_chapter_key
                AND pub.id <> c.id
                AND pub.published_at IS NOT NULL
                AND EXISTS (SELECT 1 FROM pages pp WHERE pp.chapter_id = pub.id)
            )
          ORDER BY c.created_at ASC
          LIMIT $1
          FOR UPDATE OF c SKIP LOCKED
        )
        DELETE FROM chapters c
        USING dup_drafts d
        WHERE c.id = d.id
      `, [Math.max(500, limit * 3)]).catch(() => {});
    }

    // Strategy 1c: Close non-actionable legacy CATALOG obsolete junk (disabled source, auth-title capture, historical absence).
    // NEVER auto-close AMBIGUOUS or Conflict/low confidence tasks that require human disambiguation.
    if (options.runDeepMaintenance !== false) {
      const closedObsoleteCatalog = await client.query<{ work_key: string }>(`
        WITH obsolete_cat AS (
          SELECT t.id, t.work_key
          FROM importer_lite_tasks t
          WHERE t.task_type = 'CATALOG'
            AND t.state = 'BLOCKED'
            AND (
              COALESCE(t.reason, '') LIKE 'SOURCE_DISABLED%'
              OR COALESCE(t.reason, '') LIKE 'INVALID_EDITORIAL_TITLE: Title is an authentication%'
              OR COALESCE(t.reason, '') LIKE 'HISTORICAL_METADATA_IRRECOVERABLE%'
              OR (
                COALESCE(t.reason, '') LIKE 'HTTP 404 from %'
                AND t.payload->>'source' IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM importer_sources ds
                  WHERE ds.id = t.payload->>'source' AND (ds.enabled = false OR COALESCE(ds.status, '') = 'DISABLED')
                )
              )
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
               checkpoint = (COALESCE(t.checkpoint, '{}'::jsonb) - 'recoveryState')
                 || '{"autoClosedResolved":true,"closedAsObsolete":true}'::jsonb,
               updated_at = now()
          FROM obsolete_cat
         WHERE t.id = obsolete_cat.id
        RETURNING obsolete_cat.work_key
      `, [Math.max(200, limit)]).catch(() => ({ rowCount: 0, rows: [] as Array<{ work_key: string }> }));
      batchClosedCount += closedObsoleteCatalog.rowCount || 0;
      for (const r of closedObsoleteCatalog.rows) touchedWorkKeys.push(r.work_key);
    }

    // Strategy 1b: Block dead retried P0 chapter tasks (>=2 attempts on permanent/defect reasons)
    // so stale 404/403/invalid-manifest P0 backlog does not bury readyP0FreshDue.
    const deadP0Blocked = await client.query<{ work_key: string }>(`
      WITH dead_p0 AS (
        SELECT id, work_key
        FROM importer_lite_tasks
        WHERE priority = 0
          AND state = 'READY'
          AND task_type = 'IMPORT_CHAPTER'
          AND attempts >= 2
          AND reason ~ '^(?:PAGE_HTTP_404|PAGE_HTTP_403|INVALID_PAGE_MANIFEST|PAGE_NON_IMAGE_RESPONSE)'
        ORDER BY updated_at ASC
        LIMIT 200
        FOR UPDATE SKIP LOCKED
      )
      UPDATE importer_lite_tasks t
         SET state = 'BLOCKED',
             lease_owner = NULL,
             lease_until = NULL,
             updated_at = now()
        FROM dead_p0
       WHERE t.id = dead_p0.id
      RETURNING dead_p0.work_key
    `).catch(() => ({ rows: [] as Array<{ work_key: string }> }));
    for (const r of deadP0Blocked.rows) touchedWorkKeys.push(r.work_key);

    // Strategy 2: Heal sources stuck on single-work -novel 403s OR whose cooldown already expired
    const healedNovel = await client.query(`
      UPDATE importer_lite_source_health
         SET health = 'HEALTHY',
             cooldown_until = NULL,
             consecutive_failures = 0,
             recovery_stage = 'STEADY',
             last_error = NULL,
             updated_at = now()
       WHERE health IN ('DEGRADED', 'RECOVERING')
         AND last_error LIKE '%-novel%'
    `).catch(() => ({ rowCount: 0 }));

    const healed = await client.query(`
      UPDATE importer_lite_source_health
         SET health = CASE
               WHEN last_error LIKE 'PAGE_HTTP_%' OR last_error LIKE 'INVALID_PAGE_MANIFEST%' OR last_error LIKE '%returned 0 pages%'
                 OR last_error LIKE '%Imagens animadas%' OR last_error LIKE '%prose novel%' OR consecutive_failures = 0
                 OR last_error LIKE 'WEBP_%' OR last_error LIKE 'IMAGE_NORMALIZE_TIMEOUT%' OR last_error LIKE 'RSS_PRESSURE_%'
                 THEN 'HEALTHY'
               ELSE 'RECOVERING'
             END,
             cooldown_until = NULL,
             consecutive_failures = CASE
               WHEN last_error LIKE 'PAGE_HTTP_%' OR last_error LIKE 'INVALID_PAGE_MANIFEST%' OR last_error LIKE '%returned 0 pages%'
                 OR last_error LIKE 'WEBP_%' OR last_error LIKE 'IMAGE_NORMALIZE_TIMEOUT%' OR last_error LIKE 'RSS_PRESSURE_%'
                 THEN 0
               ELSE LEAST(consecutive_failures, 2)
             END,
             recovery_stage = CASE
               WHEN consecutive_failures = 0 OR last_error LIKE 'PAGE_HTTP_%' OR last_error LIKE 'INVALID_PAGE_MANIFEST%'
                 OR last_error LIKE 'WEBP_%' OR last_error LIKE 'IMAGE_NORMALIZE_TIMEOUT%' OR last_error LIKE 'RSS_PRESSURE_%'
                 THEN 'STEADY'
               ELSE 'PROBING'
             END,
             last_error = CASE WHEN consecutive_failures <= 2 OR last_error LIKE 'PAGE_HTTP_%'
               OR last_error LIKE 'WEBP_%' OR last_error LIKE 'IMAGE_NORMALIZE_TIMEOUT%' OR last_error LIKE 'RSS_PRESSURE_%'
               THEN NULL ELSE last_error END,
             updated_at = now()
       WHERE health IN ('DEGRADED', 'RECOVERING')
         AND (
           (cooldown_until IS NOT NULL AND cooldown_until <= now())
           OR (
             cooldown_until IS NULL
             AND (
               consecutive_failures = 0
               OR (
                 last_error IS NOT NULL
                 AND (
                   last_error LIKE 'PAGE_HTTP_403%'
                   OR last_error LIKE 'PAGE_HTTP_404%'
                   OR last_error LIKE 'INVALID_PAGE_MANIFEST%'
                   OR last_error LIKE '%returned 0 pages%'
                   OR last_error LIKE '%Imagens animadas%'
                   OR last_error LIKE '%prose novel%'
                   OR last_error LIKE 'WEBP_%'
                   OR last_error LIKE 'IMAGE_NORMALIZE_TIMEOUT%'
                   OR last_error LIKE 'RSS_PRESSURE_%'
                 )
               )
             )
           )
         )
    `).catch(() => ({ rowCount: 0 }));
    const syncedSplitBrain = await client.query(`
      UPDATE importer_sources s
         SET status = 'ACTIVE',
             cooldown_until = NULL,
             blocked_reason = NULL,
             updated_at = now()
        FROM importer_lite_source_health h
       WHERE h.source = s.id
         AND s.enabled = true
         AND s.status = 'COOLDOWN'
         AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())
         AND h.health IN ('HEALTHY', 'RECOVERING')
         AND (h.cooldown_until IS NULL OR h.cooldown_until <= now())
    `).catch(() => ({ rowCount: 0 }));
    summary.healedFalseDegradedSources = (healedNovel.rowCount || 0) + (healed.rowCount || 0) + (syncedSplitBrain.rowCount || 0);

    // Strategy 5a/5b (run BEFORE Strategy 3 so currently BLOCKED tasks trigger missing
    // alternative-source syncs and cross-source v7 discovery before Strategy 3 wakes them to READY):
    // Check alt-mapping sync and cross-source discovery budgets INDEPENDENTLY
    // so queued cross-source v7 discovery never starves already-mapped alternative source syncs.
    if (options.runDeepMaintenance !== false) {
      const altSyncInFlightRes = await client.query<{ cnt: number }>(`
        SELECT count(*)::int AS cnt
        FROM importer_lite_tasks
        WHERE state = 'READY'
          AND task_type = 'CATALOG'
          AND priority = 2
          AND monitoring = false
          AND (checkpoint ? 'blockedChapterAltSync' OR checkpoint ? 'orphanRouteSync')
      `).catch(() => ({ rows: [{ cnt: 0 }] }));
      const altSyncBudget = Math.max(0, Math.min(crossSourceLimit, 300 - Number(altSyncInFlightRes.rows[0]?.cnt || 0)));

      // Strategy 5a: Sync already-mapped alternative active sources FIRST for works whose chapter
      // is blocked on a failing source (e.g. egotoons/hanamiheaven/neotoons/fleurblanche multi-mapped works).
      const syncMapped = altSyncBudget > 0
        ? await client.query<{ id: string; work_key: string }>(`
        WITH blocked_works AS MATERIALIZED (
          SELECT DISTINCT ON (t.work_id, t.chapter_key) t.work_id, t.chapter_key, t.updated_at
          FROM importer_lite_tasks t
          WHERE t.task_type = 'IMPORT_CHAPTER'
            AND t.state = 'BLOCKED'
            AND t.work_id IS NOT NULL
            AND (
              COALESCE(t.reason, '') ~ '^(?:PAGE_HTTP_40[34]|PAGE_HTTP_422|INVALID_PAGE_MANIFEST|CLIENT_SIDE_ANTI_SCRAPE_BLOCKED|NO_CONFIRMED_ROUTE|ALL_ROUTES_UNHEALTHY|MAX_ATTEMPTS_EXHAUSTED|UPLOAD_OUTCOME_UNKNOWN|PAGE_NON_IMAGE_RESPONSE|CHAPTER_MANIFEST_TIMEOUT|fetch failed|CHAPTER_NUMBER_COLLISION)'
              OR COALESCE(t.reason, '') ~ '(?:Formato não permitido|Cada página deve ter|Dimensões inválidas|Imagens animadas)'
            )
          ORDER BY t.work_id, t.chapter_key, t.updated_at ASC
        ),
        ordered_blocked AS (
          SELECT work_id, chapter_key
          FROM blocked_works
          ORDER BY updated_at ASC
          LIMIT $1 * 3
        ),
        alt_mappings AS (
          SELECT DISTINCT ON (m.work_id, m.source)
                 m.work_id, m.source, m.source_work_id
          FROM ordered_blocked bw
          JOIN importer_work_mappings m ON m.work_id = bw.work_id
          JOIN importer_sources s ON s.id = m.source
          LEFT JOIN importer_lite_source_health h ON h.source = m.source
          WHERE s.enabled = true
            AND COALESCE(s.status, 'ACTIVE') <> 'DISABLED'
            AND COALESCE(s.chapter_ingestion_enabled, true) = true
            AND COALESCE(h.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
            AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())
            AND (h.cooldown_until IS NULL OR h.cooldown_until <= now())
            AND NOT EXISTS (
              SELECT 1 FROM importer_lite_chapter_sources cs
              WHERE cs.work_id = bw.work_id
                AND cs.canonical_chapter_key = bw.chapter_key
                AND cs.source = m.source
            )
          LIMIT $1
        )
        INSERT INTO importer_lite_tasks (
          task_type, work_id, work_key, priority, base_priority, idempotency_key, max_attempts, payload, checkpoint
        )
        SELECT 'CATALOG',
               am.work_id,
               'work:' || am.work_id::text,
               2,
               2,
               'lite:catalog:' || am.source || ':' || am.source_work_id,
               8,
               jsonb_build_object(
                 'workId', am.work_id::text,
                 'source', am.source,
                 'sourceWorkId', am.source_work_id,
                 'blockedChapterAltSync', true
               ),
               jsonb_build_object('blockedChapterAltSync', true, 'recoveryState', 'SEARCHING_ALTERNATIVE')
        FROM alt_mappings am
        ON CONFLICT (idempotency_key) DO UPDATE
          SET state = 'READY',
              monitoring = false,
              priority = LEAST(importer_lite_tasks.priority, 2),
              attempts = 0,
              reason = NULL,
              next_run_at = now(),
              checkpoint = COALESCE(importer_lite_tasks.checkpoint, '{}'::jsonb) || '{"blockedChapterAltSync":true}'::jsonb,
              updated_at = now()
        WHERE (
            importer_lite_tasks.state IN ('DONE', 'BLOCKED', 'RETRY_WAIT')
            AND importer_lite_tasks.updated_at < now() - interval '30 minutes'
          )
          OR (
            importer_lite_tasks.state = 'READY'
            AND importer_lite_tasks.priority > 2
          )
        RETURNING id::text AS id, work_key
      `, [altSyncBudget]).catch(() => ({ rowCount: 0, rows: [] as Array<{ id: string; work_key: string }> }))
        : { rowCount: 0, rows: [] as Array<{ id: string; work_key: string }> };

      const crossSourceInFlightRes = await client.query<{ cnt: number }>(`
        SELECT count(*)::int AS cnt
        FROM importer_lite_tasks
        WHERE state = 'READY'
          AND task_type = 'CATALOG'
          AND priority = 2
          AND monitoring = false
          AND payload ? 'blockedWorkRecovery'
      `).catch(() => ({ rows: [{ cnt: 0 }] }));
      const crossSourceBudget = Math.max(0, Math.min(crossSourceLimit, 400 - Number(crossSourceInFlightRes.rows[0]?.cnt || 0)));

      // Strategy 5b: Queue bounded P2 cross-source discovery for ANY BLOCKED work lacking an unfailed healthy route
      const crossSource = crossSourceBudget > 0
        ? await client.query<{ id: string; work_key: string }>(`
        WITH target_works AS (
          SELECT DISTINCT t.work_id
          FROM importer_lite_tasks t
          WHERE t.task_type = 'IMPORT_CHAPTER'
            AND t.state = 'BLOCKED'
            AND t.work_id IS NOT NULL
            AND COALESCE(t.reason, '') NOT LIKE ALL($2::text[])
            AND NOT EXISTS (
              SELECT 1
              FROM importer_lite_tasks dt
              WHERE dt.idempotency_key = 'lite:metadata:cross-source:v7:' || t.work_id::text
                AND (
                  dt.state = 'RUNNING'
                  OR (dt.state = 'READY' AND dt.priority <= 2 AND dt.payload ? 'blockedWorkRecovery')
                  OR (dt.state IN ('DONE', 'BLOCKED') AND dt.updated_at >= now() - interval '2 hours')
                )
            )
            AND NOT EXISTS (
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
                AND cs.source <> COALESCE(t.checkpoint->>'selectedSource', '')
                AND NOT (cs.source = ANY(ARRAY(
                  SELECT jsonb_array_elements_text(
                    CASE WHEN jsonb_typeof(t.checkpoint->'failedSources') = 'array' THEN t.checkpoint->'failedSources' ELSE '[]'::jsonb END
                  )
                )))
            )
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
               jsonb_build_object('recoveryState', 'SEARCHING_ALTERNATIVE')
        FROM target_works tw
        ON CONFLICT (idempotency_key) DO UPDATE
          SET state = 'READY',
              monitoring = false,
              priority = LEAST(importer_lite_tasks.priority, 2),
              attempts = 0,
              reason = NULL,
              next_run_at = now(),
              payload = COALESCE(importer_lite_tasks.payload, '{}'::jsonb) || '{"blockedWorkRecovery":true}'::jsonb,
              checkpoint = (COALESCE(importer_lite_tasks.checkpoint, '{}'::jsonb) - 'checkedSources')
                || '{"recoveryState":"SEARCHING_ALTERNATIVE"}'::jsonb,
              updated_at = now()
        WHERE (
            importer_lite_tasks.state IN ('DONE', 'BLOCKED', 'RETRY_WAIT')
            AND importer_lite_tasks.updated_at < now() - interval '2 hours'
          )
          OR (
            importer_lite_tasks.state = 'READY'
            AND (importer_lite_tasks.priority > 2 OR NOT (importer_lite_tasks.payload ? 'blockedWorkRecovery'))
          )
        RETURNING id::text AS id, work_key
      `, [crossSourceBudget, EXTERNAL_NON_PUBLISHABLE_REASONS]).catch(() => ({ rowCount: 0, rows: [] as Array<{ id: string; work_key: string }> }))
        : { rowCount: 0, rows: [] as Array<{ id: string; work_key: string }> };

      batchCrossSourceCount = (syncMapped.rowCount || 0) + (crossSource.rowCount || 0);
      summary.queuedCrossSourceDiscovery = batchCrossSourceCount;
      for (const r of [...syncMapped.rows, ...crossSource.rows]) {
        touchedWorkKeys.push(r.work_key);
        newlyDispatchedTaskIds.push(r.id);
      }
    }

    // Strategy 3: Check current in-flight P1 recovery chapter backlog (never count P0 or CATALOG tasks!)
    const inFlightRes = await client.query<{ cnt: number }>(`
      SELECT count(*)::int AS cnt
      FROM importer_lite_tasks
      WHERE state = 'READY'
        AND priority = 2
        AND monitoring = false
        AND task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
        AND (checkpoint ? 'recoveryAttempts' OR checkpoint ? 'autoRecoveryRounds' OR checkpoint ? 'manualRecoveryRunId')
    `).catch(() => ({ rows: [{ cnt: 0 }] }));
    const currentRecoveryReady = Number(inFlightRes.rows[0]?.cnt || 0);
    const availableWakeBudget = currentRecoveryReady >= maxInFlightRecoveryReady
      ? 0
      : Math.min(limit, maxInFlightRecoveryReady - currentRecoveryReady);

    if (availableWakeBudget > 0) {
      // Clear p1_completed traps and wake ALL recoverable BLOCKED / stuck RETRY_WAIT tasks across
      // IMPORT_CHAPTER, CATALOG, and PUBLISH — ZERO permanent abandonment wall!
      const woken = await client.query<{ id: string; work_key: string; work_id: string | null; cleaned_cnt: number }>(`
        WITH raw_candidates AS (
          SELECT t.id,
                 t.work_key,
                 t.work_id,
                 t.task_type,
                 t.priority,
                 t.updated_at,
                 COALESCE((t.checkpoint->>'recoveryAttempts')::int, (t.checkpoint->>'autoRecoveryRounds')::int, 0) AS prev_rounds,
                 t.reason AS prev_reason,
                 CASE WHEN t.task_type = 'CATALOG' THEN 0 WHEN t.task_type = 'PUBLISH' THEN 1 ELSE 2 END AS task_type_rank,
                 (
                   t.task_type = 'IMPORT_CHAPTER'
                   AND t.work_id IS NOT NULL
                   AND EXISTS (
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
                       AND cs.source <> COALESCE(t.checkpoint->>'selectedSource', '')
                       AND NOT (cs.source = ANY(ARRAY(
                         SELECT jsonb_array_elements_text(
                           CASE WHEN jsonb_typeof(t.checkpoint->'failedSources') = 'array' THEN t.checkpoint->'failedSources' ELSE '[]'::jsonb END
                         )
                       )))
                   )
                 ) AS has_unfailed_healthy_route,
                 COALESCE(
                   (
                     SELECT cs.source
                     FROM importer_lite_chapter_sources cs
                     JOIN importer_sources s ON s.id = cs.source
                     LEFT JOIN importer_lite_source_health h ON h.source = cs.source
                     WHERE t.task_type = 'IMPORT_CHAPTER'
                       AND t.work_id IS NOT NULL
                       AND cs.work_id = t.work_id
                       AND cs.canonical_chapter_key = t.chapter_key
                       AND cs.confirmed = true
                       AND COALESCE(cs.has_chapter, true) = true
                       AND s.enabled = true
                       AND COALESCE(s.status, 'ACTIVE') <> 'DISABLED'
                       AND COALESCE(s.chapter_ingestion_enabled, true) = true
                       AND COALESCE(h.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                       AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())
                       AND (h.cooldown_until IS NULL OR h.cooldown_until <= now())
                     ORDER BY
                       CASE WHEN cs.source = COALESCE(t.checkpoint->>'selectedSource', '') THEN 1 ELSE 0 END ASC,
                       COALESCE(h.consecutive_failures, 0) ASC,
                       cs.source ASC
                     LIMIT 1
                   ),
                   NULLIF(t.payload->>'source', ''),
                   t.work_key
                 ) AS primary_source
          FROM importer_lite_tasks t
          WHERE t.task_type IN ('IMPORT_CHAPTER', 'CATALOG', 'PUBLISH')
            AND (
              t.state = 'BLOCKED'
              OR (t.state = 'RETRY_WAIT' AND t.monitoring = false AND t.next_run_at < now() - interval '2 minutes' AND (t.attempts > 0 OR t.reason IS NOT NULL))
            )
            AND t.monitoring = false
            AND COALESCE(t.reason, '') <> ''
            AND COALESCE(t.reason, '') NOT LIKE ALL($2::text[])
            AND COALESCE(t.reason, '') LIKE ANY($3::text[])
            AND COALESCE(t.reason, '') NOT LIKE 'Marked as AMBIGUOUS%'
            AND COALESCE(t.reason, '') NOT LIKE 'METADATA_ENRICHMENT_AMBIGUOUS%'
            AND COALESCE(t.reason, '') NOT LIKE 'AMBIGUOUS_CATALOG_MATCH%'
            AND (
              COALESCE(t.reason, '') NOT LIKE 'Conflict or low confidence%'
              OR COALESCE((t.checkpoint->>'recoveryAttempts')::int, (t.checkpoint->>'autoRecoveryRounds')::int, 0) < 1
            )
            AND NOT (
              t.task_type = 'IMPORT_CHAPTER'
              AND (
                SELECT count(*)
                FROM importer_lite_tasks ex
                WHERE ex.work_key = t.work_key
                  AND ex.state = 'READY'
                  AND ex.priority = 2
                  AND ex.monitoring = false
                  AND (ex.checkpoint ? 'manualRecoveryRunId' OR ex.checkpoint ? 'recoveryAttempts')
              ) >= 10
            )
            AND (
              t.task_type <> 'PUBLISH'
              OR COALESCE(t.reason, '') NOT LIKE 'WORK_PRESENTATION_INCOMPLETE%'
              OR EXISTS (
                SELECT 1
                FROM works w
                JOIN media cov ON cov.id = w.cover_id
                WHERE w.id = t.work_id
                  AND NULLIF(btrim(w.title), '') IS NOT NULL
              )
            )
            AND (
              ($4::boolean = true AND ($6::text IS NULL OR COALESCE(t.checkpoint->>'manualRecoveryRunId', '') IS DISTINCT FROM $6::text))
              OR COALESCE((t.checkpoint->>'recoveryAttempts')::int, (t.checkpoint->>'autoRecoveryRounds')::int, 0) < $5
            )
            AND (
              ($4::boolean = true AND ($6::text IS NULL OR COALESCE(t.checkpoint->>'manualRecoveryRunId', '') IS DISTINCT FROM $6::text))
              OR t.updated_at <= now() - (${nextReevaluationExprSql()})
              OR (
                t.task_type = 'IMPORT_CHAPTER'
                AND t.work_id IS NOT NULL
                AND COALESCE(t.reason, '') ~ $7::text
                AND EXISTS (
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
                    AND cs.source <> COALESCE(t.checkpoint->>'selectedSource', '')
                    AND NOT (cs.source = ANY(ARRAY(
                      SELECT jsonb_array_elements_text(
                        CASE WHEN jsonb_typeof(t.checkpoint->'failedSources') = 'array' THEN t.checkpoint->'failedSources' ELSE '[]'::jsonb END
                      )
                    )))
                )
              )
            )
            AND (
              t.task_type <> 'IMPORT_CHAPTER'
              OR t.work_id IS NULL
              OR NOT EXISTS (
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
                  AND (
                    COALESCE(t.reason, '') !~ $7::text
                    OR (
                      cs.source <> COALESCE(t.checkpoint->>'selectedSource', '')
                      AND NOT (cs.source = ANY(ARRAY(
                        SELECT jsonb_array_elements_text(
                          CASE WHEN jsonb_typeof(t.checkpoint->'failedSources') = 'array' THEN t.checkpoint->'failedSources' ELSE '[]'::jsonb END
                        )
                      )))
                    )
                    OR t.updated_at <= now() - (${nextReevaluationExprSql()})
                  )
              )
            )
          ORDER BY
            CASE WHEN t.task_type = 'CATALOG' THEN 0 WHEN t.task_type = 'PUBLISH' THEN 1 ELSE 2 END ASC,
            t.priority ASC,
            t.updated_at ASC,
            t.id ASC
          LIMIT GREATEST($1 * 8, 1200)
        ),
        per_work AS (
          SELECT *,
                 ROW_NUMBER() OVER (PARTITION BY work_key ORDER BY task_type_rank ASC, priority ASC, updated_at ASC, id ASC) AS work_rn
          FROM raw_candidates
        ),
        fair_interleaved AS (
          SELECT *,
                 ROW_NUMBER() OVER (PARTITION BY primary_source ORDER BY task_type_rank ASC, priority ASC, updated_at ASC, id ASC) AS src_rn
          FROM per_work
          WHERE work_rn <= 8
        ),
        ranked AS (
          SELECT id, work_key, work_id, task_type, prev_rounds, prev_reason, has_unfailed_healthy_route, src_rn, task_type_rank, priority, updated_at
          FROM fair_interleaved
          ORDER BY src_rn ASC, task_type_rank ASC, priority ASC, updated_at ASC, id ASC
          LIMIT $1
        ),
        candidates AS MATERIALIZED (
          SELECT locked.id, r.work_key, r.work_id, r.task_type, r.prev_rounds, r.prev_reason, r.has_unfailed_healthy_route
          FROM ranked r
          JOIN importer_lite_tasks locked ON locked.id = r.id
          ORDER BY r.src_rn ASC, r.task_type_rank ASC, r.priority ASC, r.updated_at ASC, locked.id ASC
          FOR UPDATE OF locked SKIP LOCKED
        ),
        numbered AS (
          SELECT id, work_key, work_id, task_type, prev_rounds, prev_reason, has_unfailed_healthy_route, row_number() OVER () AS rn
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
        unlocked_works AS (
          UPDATE importer_work_lifecycle lc
             SET p1_completed = false,
                 updated_at = now()
            FROM (SELECT DISTINCT work_id FROM numbered WHERE work_id IS NOT NULL) w
           WHERE lc.work_id = w.work_id
             AND lc.p1_completed = true
        ),
        updated AS (
          UPDATE importer_lite_tasks t
             SET state = 'READY',
                 -- Bulk recovery runs strictly at P1 (2) or STAFF (1) for active Staff requests; never assign priority 0
                 priority = CASE
                   WHEN t.work_id IS NOT NULL AND EXISTS (
                     SELECT 1 FROM importer_staff_requests sr
                     WHERE sr.work_id = t.work_id
                       AND sr.status IN ('QUEUED', 'IMPORTING', 'RETRYING', 'ACTIVE', 'BLOCKED')
                   ) THEN 1
                   ELSE 2
                 END,
                 attempts = 0,
                 max_attempts = GREATEST(t.max_attempts, 8),
                 reason = NULL,
                 lease_owner = NULL,
                 lease_until = NULL,
                 next_run_at = now() + (LEAST(c.rn, 60) * interval '1 second'),
                 checkpoint = (
                   COALESCE(t.checkpoint, '{}'::jsonb)
                   - 'selectedSource'
                   - 'sourceChapterId'
                   - 'coolingSources'
                 ) || CASE
                   WHEN c.has_unfailed_healthy_route THEN
                     jsonb_build_object(
                       'failedSources', COALESCE((
                         SELECT jsonb_agg(fs_val)
                         FROM (
                           SELECT DISTINCT elem AS fs_val
                           FROM (
                             SELECT jsonb_array_elements_text(
                               CASE WHEN jsonb_typeof(t.checkpoint->'failedSources') = 'array' THEN t.checkpoint->'failedSources' ELSE '[]'::jsonb END
                             ) AS elem
                             UNION ALL
                             SELECT v AS elem
                             FROM unnest(ARRAY[
                               NULLIF(t.checkpoint->>'selectedSource', ''),
                               NULLIF(t.checkpoint->>'lastFailedSource', '')
                             ]) AS v
                             WHERE v IS NOT NULL
                           ) merged_fs
                         ) clean_fs
                       ), '[]'::jsonb)
                     )
                   ELSE
                     jsonb_build_object('failedSources', '[]'::jsonb)
                 END || jsonb_build_object(
                   'autoRecoveryRounds', c.prev_rounds + 1,
                   'recoveryAttempts', c.prev_rounds + 1,
                   'recoveryState', 'RECOVERING',
                   'lastErrorReason', LEFT(COALESCE(c.prev_reason, ''), 240),
                   'lastAutoRecoveredAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                   'nextEvaluationAt', to_char((now() + interval '15 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                 ) || CASE WHEN $6::text IS NOT NULL THEN jsonb_build_object('manualRecoveryRunId', $6::text) ELSE '{}'::jsonb END,
                 updated_at = now()
            FROM numbered c
           WHERE t.id = c.id
          RETURNING t.id::text AS id, t.work_key, t.work_id::text AS work_id,
                    (SELECT count(*)::int FROM cleaned_uploads cu WHERE cu.task_id = t.id) AS cleaned_cnt
        )
        SELECT id, work_key, work_id, cleaned_cnt FROM updated
      `, [
        availableWakeBudget,
        EXTERNAL_NON_PUBLISHABLE_REASONS,
        TRANSIENT_OR_RECOVERABLE_PREFIXES,
        manualForceBypassCooldown,
        MAX_AUTO_RECOVERY_ROUNDS + 50,
        activeRunId,
        SOURCE_DEFECT_REGEX,
      ]);

      batchWokenCount = woken.rowCount || 0;
      summary.wokenTransientBlocked = batchWokenCount;
      for (const r of woken.rows) {
        summary.cleanedStaleUploads += Number(r.cleaned_cnt || 0);
        touchedWorkKeys.push(r.work_key);
        newlyDispatchedTaskIds.push(r.id);
      }
    }

    // Strategy 3b: Explicitly label exhausted external-waiting chapters as WAITING_EXTERNAL_RECHECK
    // with progressive nextEvaluationAt so nothing stays classified as permanent/irresolvivel.
    if (options.runDeepMaintenance !== false) {
      await client.query(`
        WITH waiting AS (
          SELECT t.id,
                 t.updated_at + (${nextReevaluationExprSql()}) AS eval_at
          FROM importer_lite_tasks t
          WHERE t.task_type = 'IMPORT_CHAPTER'
            AND t.state = 'BLOCKED'
            AND t.monitoring = false
            AND COALESCE(t.checkpoint->>'recoveryState', '') <> 'WAITING_EXTERNAL_RECHECK'
            AND COALESCE(t.reason, '') NOT LIKE ALL($1::text[])
            AND NOT EXISTS (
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
                AND cs.source <> COALESCE(t.checkpoint->>'selectedSource', '')
                AND NOT (cs.source = ANY(ARRAY(
                  SELECT jsonb_array_elements_text(
                    CASE WHEN jsonb_typeof(t.checkpoint->'failedSources') = 'array' THEN t.checkpoint->'failedSources' ELSE '[]'::jsonb END
                  )
                )))
            )
          LIMIT 250
          FOR UPDATE OF t SKIP LOCKED
        )
        UPDATE importer_lite_tasks t
           SET checkpoint = COALESCE(t.checkpoint, '{}'::jsonb) || jsonb_build_object(
                 'recoveryState', 'WAITING_EXTERNAL_RECHECK',
                 'nextEvaluationAt', to_char(GREATEST(w.eval_at, now() + interval '15 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
               ),
               updated_at = t.updated_at
          FROM waiting w
         WHERE t.id = w.id
      `, [EXTERNAL_NON_PUBLISHABLE_REASONS]).catch(() => {});
    }

    // Strategy 4: Re-queue empty IMPORTER orphan drafts (never MANUAL / SCAN)
    // Covers BOTH drafts with confirmed routes AND NO_TASK drafts whose works have active source mappings!
    if (options.runDeepMaintenance !== false && availableWakeBudget > 0) {
      const orphanLimit = Math.max(40, Math.min(200, availableWakeBudget));
      const orphans = await client.query<{ id: string; work_key: string }>(`
        WITH orphan_drafts AS (
          SELECT c.work_id,
                 c.canonical_chapter_key,
                 min(c.display_number) AS display_number,
                 min(c.chapter_order_key) AS order_key,
                 min(c.chapter_kind) AS chapter_kind,
                 min(c.edition) AS edition,
                 min(c.language) AS language,
                 min(c.title) AS title,
                 bool_or(EXISTS (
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
                     AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())
                     AND (h.cooldown_until IS NULL OR h.cooldown_until <= now())
                 )) AS has_active_chapter_route
          FROM chapters c
          WHERE c.origin = 'IMPORTER'
            AND c.published_at IS NULL
            AND c.canonical_chapter_key IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.chapter_id = c.id)
            AND (
              EXISTS (
                SELECT 1
                FROM importer_lite_chapter_sources cs
                JOIN importer_sources s ON s.id = cs.source
                WHERE cs.work_id = c.work_id
                  AND cs.canonical_chapter_key = c.canonical_chapter_key
                  AND s.enabled = true
                  AND COALESCE(s.status, 'ACTIVE') <> 'DISABLED'
              )
              OR EXISTS (
                SELECT 1
                FROM importer_work_mappings m
                JOIN importer_sources s ON s.id = m.source
                WHERE m.work_id = c.work_id
                  AND m.work_id IS NOT NULL
                  AND s.enabled = true
                  AND COALESCE(s.status, 'ACTIVE') <> 'DISABLED'
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM importer_lite_tasks ot
              WHERE ot.work_id = c.work_id
                AND ot.chapter_key = c.canonical_chapter_key
                AND ot.task_type = 'IMPORT_CHAPTER'
                AND (
                  ot.state IN ('READY', 'RUNNING', 'RETRY_WAIT')
                  OR (ot.state = 'BLOCKED' AND COALESCE(ot.reason, '') LIKE ANY($3::text[]))
                )
            )
          GROUP BY c.work_id, c.canonical_chapter_key
          ORDER BY bool_or(EXISTS (
            SELECT 1 FROM importer_lite_chapter_sources cs
            WHERE cs.work_id = c.work_id AND cs.canonical_chapter_key = c.canonical_chapter_key
          )) DESC, min(c.created_at) ASC
          LIMIT $1
        ),
        unlocked_orphan_works AS (
          UPDATE importer_work_lifecycle lc
             SET p1_completed = false,
                 updated_at = now()
            FROM (SELECT DISTINCT work_id FROM orphan_drafts WHERE work_id IS NOT NULL) w
           WHERE lc.work_id = w.work_id
             AND lc.p1_completed = true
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
                 checkpoint = (COALESCE(t.checkpoint, '{}'::jsonb) - 'selectedSource' - 'sourceChapterId' - 'coolingSources')
                   || jsonb_build_object(
                     'orphanRequeued', true,
                     'recoveryState', 'RECOVERING'
                   ) || CASE WHEN $2::text IS NOT NULL THEN jsonb_build_object('manualRecoveryRunId', $2::text) ELSE '{}'::jsonb END,
                 updated_at = now()
            FROM orphan_drafts od
           WHERE t.work_id = od.work_id
             AND t.chapter_key = od.canonical_chapter_key
             AND t.task_type = 'IMPORT_CHAPTER'
             AND t.state IN ('BLOCKED', 'DONE')
             AND COALESCE(t.reason, '') NOT LIKE 'CHAPTER_OWNED_BY_OTHER_ORIGIN%'
             AND COALESCE(t.reason, '') NOT LIKE ALL($3::text[])
          RETURNING t.id::text AS id, t.work_key
        ),
        inserted_chapters AS (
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
                 jsonb_build_object(
                   'orphanRequeued', true,
                   'recoveryState', 'RECOVERING'
                 ) || CASE WHEN $2::text IS NOT NULL THEN jsonb_build_object('manualRecoveryRunId', $2::text) ELSE '{}'::jsonb END
          FROM orphan_drafts od
          WHERE od.has_active_chapter_route = true
            AND NOT EXISTS (
              SELECT 1 FROM importer_lite_tasks ex
              WHERE ex.idempotency_key = 'lite:chapter:' || od.work_id::text || ':' || od.canonical_chapter_key
            )
          ON CONFLICT (idempotency_key) DO NOTHING
          RETURNING id::text AS id, work_key
        ),
        -- Works with mappings but missing chapter_sources routes need a CATALOG resync first
        catalog_resyncs AS (
          INSERT INTO importer_lite_tasks (
            task_type, work_id, work_key, priority, base_priority, idempotency_key, max_attempts, payload, checkpoint
          )
          SELECT DISTINCT ON (m.work_id, m.source)
                 'CATALOG',
                 m.work_id,
                 'work:' || m.work_id::text,
                 2,
                 2,
                 'lite:catalog:' || m.source || ':' || m.source_work_id,
                 8,
                 jsonb_build_object(
                   'workId', m.work_id::text,
                   'source', m.source,
                   'sourceWorkId', m.source_work_id,
                   'orphanRouteSync', true
                 ),
                 jsonb_build_object('orphanRouteSync', true, 'recoveryState', 'SEARCHING_ALTERNATIVE')
          FROM orphan_drafts od
          JOIN importer_work_mappings m ON m.work_id = od.work_id
          JOIN importer_sources s ON s.id = m.source
          LEFT JOIN importer_lite_source_health h ON h.source = m.source
          WHERE od.has_active_chapter_route = false
            AND s.enabled = true
            AND COALESCE(s.status, 'ACTIVE') <> 'DISABLED'
            AND COALESCE(h.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
          ON CONFLICT (idempotency_key) DO UPDATE
            SET state = 'READY',
                monitoring = false,
                priority = LEAST(importer_lite_tasks.priority, 2),
                attempts = 0,
                reason = NULL,
                next_run_at = now(),
                checkpoint = COALESCE(importer_lite_tasks.checkpoint, '{}'::jsonb) || '{"orphanRouteSync":true}'::jsonb,
                updated_at = now()
          WHERE (importer_lite_tasks.state IN ('DONE', 'BLOCKED', 'RETRY_WAIT')
            AND importer_lite_tasks.updated_at < now() - interval '30 minutes')
             OR (importer_lite_tasks.state = 'READY' AND importer_lite_tasks.priority > 2)
          RETURNING id::text AS id, work_key
        )
        SELECT id, work_key FROM reopened
        UNION ALL
        SELECT id, work_key FROM inserted_chapters
        UNION ALL
        SELECT id, work_key FROM catalog_resyncs
      `, [orphanLimit, activeRunId, EXTERNAL_NON_PUBLISHABLE_REASONS]).catch(() => ({ rowCount: 0, rows: [] as Array<{ id: string; work_key: string }> }));

      batchOrphansCount = orphans.rowCount || 0;
      summary.requeuedOrphanDrafts = batchOrphansCount;
      for (const r of orphans.rows) {
        touchedWorkKeys.push(r.work_key);
        newlyDispatchedTaskIds.push(r.id);
      }
    }

    // Strategy 2b: Controlled traceable reconstruction of defective/exhausted BLOCKED tasks.
    // Runs independently of generic retry budget so stale pre-fix defective tasks and CATALOG
    // failures on healthy sources are cleanly rebuilt with full traceability in checkpoint.
    let batchReconstructedCount = 0;
    if (options.runDeepMaintenance !== false) {
      const reconLimit = Math.max(50, Math.min(250, limit));
      const reconstructed = await client.query<{ id: string; work_key: string }>(`
        WITH candidates AS (
          SELECT t.id,
                 t.work_key,
                 t.work_id,
                 t.task_type,
                 t.reason AS prev_reason,
                 t.attempts AS prev_attempts,
                 (
                   t.task_type = 'IMPORT_CHAPTER'
                   AND t.work_id IS NOT NULL
                   AND EXISTS (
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
                       AND cs.source <> COALESCE(NULLIF(t.checkpoint->>'selectedSource', ''), NULLIF(t.checkpoint->>'lastFailedSource', ''), '')
                   )
                 ) AS has_alt_healthy_route
          FROM importer_lite_tasks t
          WHERE t.state = 'BLOCKED'
            AND t.monitoring = false
            AND COALESCE(t.reason, '') NOT LIKE ALL($2::text[])
            AND COALESCE(t.reason, '') NOT LIKE 'Marked as AMBIGUOUS%'
            AND COALESCE(t.reason, '') NOT LIKE 'Conflict or low confidence%'
            AND COALESCE(t.reason, '') NOT LIKE 'AMBIGUOUS_CATALOG_MATCH%'
            AND (
              (t.checkpoint->'reconstructedFrom'->>'reconstructedAt') IS NULL
              OR (t.checkpoint->'reconstructedFrom'->>'reconstructedAt')::timestamptz < now() - interval '6 hours'
            )
            AND (
              (
                t.task_type = 'IMPORT_CHAPTER'
                AND (
                  COALESCE(t.reason, '') LIKE 'CHAPTER_NUMBER_COLLISION%'
                  OR COALESCE(t.reason, '') LIKE 'UPLOAD_OUTCOME_UNKNOWN%'
                  OR COALESCE(t.reason, '') LIKE 'LEASE_EXPIRED%'
                  OR COALESCE(t.reason, '') LIKE 'CHAPTER_MANIFEST_TIMEOUT%'
                  OR COALESCE(t.reason, '') LIKE 'fetch failed%'
                  OR COALESCE(t.reason, '') LIKE 'Formato não permitido%'
                  OR COALESCE(t.reason, '') LIKE 'Cada página deve ter%'
                  OR COALESCE(t.reason, '') LIKE 'PAGE_HTTP_422%'
                  OR COALESCE(t.reason, '') LIKE 'The operation was aborted due to timeout%'
                  OR (
                    (
                      t.attempts >= t.max_attempts
                      OR COALESCE(t.reason, '') LIKE ANY(ARRAY[
                        'MAX_ATTEMPTS_EXHAUSTED%', 'NO_CONFIRMED_ROUTE%', 'ALL_ROUTES_UNHEALTHY%',
                        'PAGE_HTTP_403%', 'PAGE_HTTP_404%', 'INVALID_PAGE_MANIFEST%'
                      ])
                    )
                    AND t.work_id IS NOT NULL
                    AND EXISTS (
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
                        AND COALESCE(h.health, 'HEALTHY') = 'HEALTHY'
                        AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())
                        AND (h.cooldown_until IS NULL OR h.cooldown_until <= now())
                    )
                  )
                )
              )
              OR (
                t.task_type = 'CATALOG'
                AND COALESCE(t.reason, '') LIKE ANY(ARRAY[
                  'SOURCE_NOT_READY%', 'MANHASTRO_INVALID_CHAPTER_RESPONSE%',
                  'METADATA_SOURCE_EXTERNAL_RETRY_EXHAUSTED%', 'CATALOG_INPUT_INVALID%',
                  'Nexus request failed%', 'rawChapters.map%'
                ])
                AND NULLIF(t.payload->>'source', '') IS NOT NULL
                AND EXISTS (
                  SELECT 1
                  FROM importer_sources s
                  LEFT JOIN importer_lite_source_health h ON h.source = s.id
                  WHERE s.id = t.payload->>'source'
                    AND s.enabled = true
                    AND COALESCE(s.status, 'ACTIVE') = 'ACTIVE'
                    AND COALESCE(h.health, 'HEALTHY') = 'HEALTHY'
                    AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())
                    AND (h.cooldown_until IS NULL OR h.cooldown_until <= now())
                )
              )
            )
          ORDER BY
            CASE WHEN COALESCE(t.reason, '') LIKE 'CHAPTER_NUMBER_COLLISION%' THEN 0 ELSE 1 END ASC,
            t.updated_at ASC,
            t.id ASC
          LIMIT $1
          FOR UPDATE OF t SKIP LOCKED
        ),
        unlocked AS (
          UPDATE importer_work_lifecycle lc
             SET p1_completed = false,
                 updated_at = now()
            FROM (SELECT DISTINCT work_id FROM candidates WHERE work_id IS NOT NULL) w
           WHERE lc.work_id = w.work_id
             AND lc.p1_completed = true
        ),
        rebuilt AS (
          UPDATE importer_lite_tasks t
             SET state = 'READY',
                 priority = 2,
                 attempts = 0,
                 max_attempts = GREATEST(t.max_attempts, 8),
                 reason = NULL,
                 lease_owner = NULL,
                 lease_until = NULL,
                 next_run_at = now(),
                 checkpoint = (
                   COALESCE(t.checkpoint, '{}'::jsonb)
                   - 'pinnedSource'
                   - 'selectedSource'
                   - 'lastFailedSource'
                   - 'manualRecoveryRunId'
                   - 'failedSources'
                   - 'coolingSources'
                 ) || jsonb_build_object(
                   'recoveryState', 'RECONSTRUCTED',
                   'reconstructedFrom', jsonb_build_object(
                     'previousReason', LEFT(COALESCE(c.prev_reason, ''), 240),
                     'previousAttempts', c.prev_attempts,
                     'reconstructedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   ),
                   'failedSources', CASE
                     WHEN c.has_alt_healthy_route
                       AND NULLIF(COALESCE(t.checkpoint->>'lastFailedSource', t.checkpoint->>'selectedSource', ''), '') IS NOT NULL
                     THEN jsonb_build_array(COALESCE(NULLIF(t.checkpoint->>'lastFailedSource', ''), t.checkpoint->>'selectedSource'))
                     ELSE '[]'::jsonb
                   END
                 ) || CASE WHEN $3::text IS NOT NULL THEN jsonb_build_object('manualRecoveryRunId', $3::text) ELSE '{}'::jsonb END,
                 updated_at = now()
            FROM candidates c
           WHERE t.id = c.id
          RETURNING t.id::text AS id, t.work_key
        )
        SELECT id, work_key FROM rebuilt
      `, [reconLimit, EXTERNAL_NON_PUBLISHABLE_REASONS, activeRunId]).catch(() => ({ rowCount: 0, rows: [] as Array<{ id: string; work_key: string }> }));

      batchReconstructedCount = reconstructed.rowCount || 0;
      summary.reconstructedTasks = batchReconstructedCount;
      for (const r of reconstructed.rows) {
        touchedWorkKeys.push(r.work_key);
        newlyDispatchedTaskIds.push(r.id);
      }
    }

    // Strategy 6: Continuous multi-batch tracking on `importer_recovery_runs`.
    // Computes honest run metrics directly from per-run task markers without 2,000-UUID truncation.
    const batchDispatchedTotal = batchWokenCount + batchOrphansCount + batchCrossSourceCount + batchReconstructedCount;
    const remainingStats = await client.query<{
      remaining_eligible: number;
      external_waiting: number;
      review_waiting: number;
      next_eval: Date | null;
    }>(`
      SELECT
        count(*) FILTER (
          WHERE COALESCE(t.reason, '') NOT LIKE ALL($1::text[])
            AND COALESCE(t.reason, '') NOT LIKE ALL($2::text[])
            AND (
              $3::text IS NULL
              OR COALESCE(t.checkpoint->>'manualRecoveryRunId', '') IS DISTINCT FROM $3::text
              OR (
                t.task_type = 'IMPORT_CHAPTER'
                AND t.work_id IS NOT NULL
                AND EXISTS (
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
                    AND cs.source <> COALESCE(t.checkpoint->>'selectedSource', '')
                    AND NOT (cs.source = ANY(ARRAY(
                      SELECT jsonb_array_elements_text(
                        CASE WHEN jsonb_typeof(t.checkpoint->'failedSources') = 'array' THEN t.checkpoint->'failedSources' ELSE '[]'::jsonb END
                      )
                    )))
                )
              )
            )
        )::int AS remaining_eligible,
        count(*) FILTER (
          WHERE COALESCE(t.reason, '') LIKE ANY($1::text[])
        )::int AS external_waiting,
        count(*) FILTER (
          WHERE COALESCE(t.reason, '') LIKE ANY($2::text[])
        )::int AS review_waiting,
        min((t.checkpoint->>'nextEvaluationAt')::timestamptz) FILTER (
          WHERE t.checkpoint ? 'nextEvaluationAt'
        ) AS next_eval
      FROM importer_lite_tasks t
      WHERE t.state = 'BLOCKED' AND t.monitoring = false
    `, [EXTERNAL_NON_PUBLISHABLE_REASONS, HUMAN_REVIEW_REASONS, activeRunId]).catch(() => ({
      rows: [{ remaining_eligible: 0, external_waiting: 0, review_waiting: 0, next_eval: null }],
    }));
    const stats = remainingStats.rows[0] || {
      remaining_eligible: 0,
      external_waiting: 0,
      review_waiting: 0,
      next_eval: null,
    };

    await client.query('SAVEPOINT sp_runs_update');
    const runsUpdated = await client.query(`
      UPDATE public.importer_recovery_runs r
         SET completed_recovered_count = GREATEST(
               r.completed_recovered_count,
               COALESCE((
                 SELECT count(*)::int
                 FROM public.importer_lite_tasks t
                 WHERE (
                   (t.checkpoint ? 'manualRecoveryRunId' AND t.checkpoint->>'manualRecoveryRunId' = r.id::text)
                   OR t.id = ANY(r.tracked_task_ids)
                 )
                   AND t.state = 'DONE'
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
               ), 0)
             ),
             executed_count = GREATEST(
               r.executed_count,
               COALESCE((
                 SELECT count(*)::int
                 FROM public.importer_lite_tasks t
                 WHERE (
                   (t.checkpoint ? 'manualRecoveryRunId' AND t.checkpoint->>'manualRecoveryRunId' = r.id::text)
                   OR t.id = ANY(r.tracked_task_ids)
                 )
                   AND t.state IN ('DONE', 'BLOCKED', 'RETRY_WAIT')
                   AND (t.state <> 'RETRY_WAIT' OR t.attempts > 0)
               ), 0)
             ),
             batches_dispatched = r.batches_dispatched + CASE WHEN $1::int > 0 AND r.continuous = true AND r.id::text = $6::text THEN 1 ELSE 0 END,
             dispatched_count = r.dispatched_count + CASE WHEN r.id::text = $6::text THEN $1::int ELSE 0 END,
             closed_resolved_count = r.closed_resolved_count + $2::int,
             orphans_requeued_count = r.orphans_requeued_count + CASE WHEN r.id::text = $6::text THEN $3::int ELSE 0 END,
             cross_source_queued_count = r.cross_source_queued_count + CASE WHEN r.id::text = $6::text THEN $4::int ELSE 0 END,
             new_routes_discovered = COALESCE((
               SELECT count(*)::int
               FROM public.importer_lite_chapter_sources cs
               WHERE cs.created_at >= r.created_at
                 AND cs.work_id IN (
                   SELECT DISTINCT t.work_id
                   FROM public.importer_lite_tasks t
                   WHERE (
                     (t.checkpoint ? 'manualRecoveryRunId' AND t.checkpoint->>'manualRecoveryRunId' = r.id::text)
                     OR t.id = ANY(r.tracked_task_ids)
                   )
                     AND t.work_id IS NOT NULL
                 )
             ), r.new_routes_discovered),
             temporary_external_count = $7::int,
             human_review_count = $8::int,
             next_evaluation_at = $9::timestamptz,
             last_batch_at = CASE WHEN $1::int > 0 AND r.id::text = $6::text THEN now() ELSE r.last_batch_at END,
             tracked_task_ids = CASE
               WHEN r.id::text = $6::text AND cardinality($5::uuid[]) > 0 THEN
                 (SELECT array_agg(u) FROM (SELECT DISTINCT u FROM unnest(r.tracked_task_ids || $5::uuid[]) AS u LIMIT 2000) sub)
               ELSE r.tracked_task_ids
             END,
             status = CASE
               WHEN r.id::text <> $6::text AND r.status = 'DISPATCHED' AND r.created_at < now() - interval '10 minutes' THEN 'COMPLETED'
               WHEN r.continuous = true AND $10::int > 0 THEN 'RUNNING'
               WHEN cardinality(r.tracked_task_ids) = 0 AND $1::int = 0 AND $10::int = 0 THEN 'COMPLETED'
               WHEN NOT EXISTS (
                 SELECT 1 FROM public.importer_lite_tasks t
                 WHERE (
                   (t.checkpoint ? 'manualRecoveryRunId' AND t.checkpoint->>'manualRecoveryRunId' = r.id::text)
                   OR t.id = ANY(r.tracked_task_ids || CASE WHEN r.id::text = $6::text THEN $5::uuid[] ELSE '{}'::uuid[] END)
                 )
                   AND t.state IN ('READY', 'RUNNING', 'RETRY_WAIT')
               ) AND $10::int = 0 THEN 'COMPLETED'
               WHEN r.status = 'PENDING' AND ($1::int > 0 OR cardinality(r.tracked_task_ids) > 0) THEN 'RUNNING'
               ELSE r.status
             END,
             finished_at = CASE
               WHEN r.id::text <> $6::text AND r.status = 'DISPATCHED' AND r.created_at < now() - interval '10 minutes' THEN COALESCE(r.finished_at, now())
               WHEN NOT (r.continuous = true AND $10::int > 0)
                 AND NOT EXISTS (
                   SELECT 1 FROM public.importer_lite_tasks t
                   WHERE (
                     (t.checkpoint ? 'manualRecoveryRunId' AND t.checkpoint->>'manualRecoveryRunId' = r.id::text)
                     OR t.id = ANY(r.tracked_task_ids || CASE WHEN r.id::text = $6::text THEN $5::uuid[] ELSE '{}'::uuid[] END)
                   )
                     AND t.state IN ('READY', 'RUNNING', 'RETRY_WAIT')
                 )
                 AND $10::int = 0
               THEN COALESCE(r.finished_at, now())
               ELSE NULL
             END,
             updated_at = now()
       WHERE r.status IN ('PENDING', 'RUNNING', 'DISPATCHED')
    `, [
      batchDispatchedTotal,
      batchClosedCount,
      batchOrphansCount,
      batchCrossSourceCount,
      newlyDispatchedTaskIds,
      activeRunId || '00000000-0000-0000-0000-000000000000',
      stats.external_waiting,
      stats.review_waiting,
      stats.next_eval,
      stats.remaining_eligible,
    ]).catch(async () => {
      await client.query('ROLLBACK TO SAVEPOINT sp_runs_update').catch(() => {});
      return { rowCount: 0 };
    });
    await client.query('RELEASE SAVEPOINT sp_runs_update').catch(() => {});

    summary.closedResolved = batchClosedCount;
    summary.recoveryRunsUpdated = runsUpdated.rowCount || 0;
    summary.continuousBatchesDispatched = batchDispatchedTotal > 0 ? 1 : 0;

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
