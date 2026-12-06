import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { PERMANENTLY_RETIRED_SOURCES } from '../../core/source-audit-bootstrap.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
import { convertAnimatedWebpToStaticWebp } from '../../storage/webp-optimizer.js';
import {
  classifySourceFailure,
  computeAdaptiveFailurePatch,
  computeProbeRecoveredPatch,
  computeSuccessTransition,
  MAX_ADAPTIVE_COOLDOWN_SECONDS,
  progressiveCooldownSeconds,
} from '../adaptive-health.js';
import { MAX_AUTO_RECOVERY_ROUNDS, runDeterministicAutoRecoveryCycle } from '../error-recovery.js';
import { LiteExecutor } from '../executor.js';
import { LiteRepository } from '../repository.js';
import { selectableChapterSources } from '../source-selector.js';
import type { ChapterSourceRoute } from '../types.js';

const schemaV3 = readFileSync(resolve(process.cwd(), 'src/lite/__tests__/fixtures/schema-v3.sql'), 'utf8');
const adaptiveMigration = readFileSync(
  resolve(process.cwd(), 'migrations/20261206120000_importer_adaptive_health_and_recovery.sql'),
  'utf8',
);
const continuousRecoveryMigration = readFileSync(
  resolve(process.cwd(), 'migrations/20261206180000_importer_continuous_recovery_and_panel_perf.sql'),
  'utf8',
);
const runIdAndCrossSourceMigration = readFileSync(
  resolve(process.cwd(), 'migrations/20261206220000_importer_recovery_run_id_and_cross_source_idx.sql'),
  'utf8',
);

function poolFor(db: PGlite): Pick<Pool, 'query' | 'connect'> {
  return {
    query: (text: string, values?: unknown[]) => db.query(text, values),
    connect: async () => ({
      query: (text: string, values?: unknown[]) => db.query(text, values),
      release: () => {},
    }),
  } as unknown as Pick<Pool, 'query' | 'connect'>;
}

describe('Onda 5 Self-Healing Autonomous Importer', () => {
  it('classifies chapter defects separately from source infra/rate-limit failures', () => {
    expect(classifySourceFailure('PAGE_HTTP_403').isContentDefect).toBe(true);
    expect(classifySourceFailure('Imagens animadas não são aceitas.').isContentDefect).toBe(true);
    expect(classifySourceFailure('CLIENT_SIDE_ANTI_SCRAPE_BLOCKED').isContentDefect).toBe(true);
    expect(classifySourceFailure('Manhastro returned 0 pages for ch 5').isContentDefect).toBe(true);

    expect(classifySourceFailure('The operation was aborted due to timeout').isContentDefect).toBe(false);
    expect(classifySourceFailure('HTTP 429 Too Many Requests', 30)).toMatchObject({
      category: 'RATE_LIMIT',
      isRateLimitLike: true,
      isContentDefect: false,
    });
  });

  it('keeps permanently retired source list accurate and preserves paused sources', () => {
    expect(PERMANENTLY_RETIRED_SOURCES.size).toBe(16);
    expect(PERMANENTLY_RETIRED_SOURCES.has('hentaitokyo')).toBe(true);
    expect(PERMANENTLY_RETIRED_SOURCES.has('maidscan')).toBe(true);
    expect(PERMANENTLY_RETIRED_SOURCES.has('kuro')).toBe(true);
    expect(PERMANENTLY_RETIRED_SOURCES.has('mediocretoons')).toBe(false);
  });

  it('applies progressive jittered cooldowns, reduces capacity, and preserves learned safe limits', () => {
    const cd1 = progressiveCooldownSeconds(1, 0, false, 'src-x');
    const cd3 = progressiveCooldownSeconds(3, 0, false, 'src-x');
    const cd10 = progressiveCooldownSeconds(10, 0, false, 'src-x');
    expect(cd1).toBe(0);
    expect(cd3).toBeGreaterThanOrEqual(50);
    expect(cd3).toBeLessThanOrEqual(70);
    expect(cd10).toBeGreaterThanOrEqual(1500);
    expect(cd10).toBeLessThanOrEqual(MAX_ADAPTIVE_COOLDOWN_SECONDS);

    // 1st isolated infra timeout trims RPS mildly without marking DEGRADED
    const first = computeAdaptiveFailurePatch({
      source: 'src-x',
      baseRps: 3.0,
      baseConcurrency: 4,
      current: null,
      message: 'The operation was aborted due to timeout',
      retryAfterSeconds: 0,
    });
    expect(first.health).toBe('HEALTHY');
    expect(first.adaptiveRps).toBeLessThan(3.0);

    // Repeated infra/rate-limit failure learns a sticky lower safe cap
    const repeat = computeAdaptiveFailurePatch({
      source: 'src-x',
      baseRps: 3.0,
      baseConcurrency: 4,
      current: {
        health: 'DEGRADED',
        consecutiveFailures: 3,
        adaptiveRps: 1.95,
        adaptiveConcurrency: 2,
        degradationCount24h: 1,
        lastDegradedAt: new Date(),
      },
      message: 'HTTP 429 Too Many Requests',
      retryAfterSeconds: 45,
    });
    expect(repeat.health).toBe('RATE_LIMITED');
    expect(repeat.recoveryStage).toBe('COOLING');
    expect(repeat.learnedSafeRps).not.toBeNull();
    expect(repeat.learnedSafeRps!).toBeLessThan(2.0);
    expect(repeat.learnedSafeConcurrency).toBeLessThanOrEqual(2);
  });

  it('transitions gradually through PROBING -> RAMP_1 -> RAMP_2 -> STEADY and drops back on failure', () => {
    const t0 = Date.now();
    const probePass = computeProbeRecoveredPatch({
      baseRps: 3.0,
      baseConcurrency: 4,
      current: { learnedSafeRps: 1.5, learnedSafeConcurrency: 2, minIntervalMs: 600 },
    });
    expect(probePass).toMatchObject({
      health: 'RECOVERING',
      recoveryStage: 'RAMP_1',
      adaptiveConcurrency: 1,
    });
    expect(probePass.adaptiveRps).toBeCloseTo(0.52, 2);

    // Too soon -> stays RAMP_1 even after streak
    const premature = computeSuccessTransition({
      baseRps: 3.0,
      baseConcurrency: 4,
      current: {
        ...probePass,
        recoverySuccessStreak: 5,
        lastRampAt: new Date(t0),
      },
      nowMs: t0 + 2 * 60_000,
    });
    expect(premature.recoveryStage).toBe('RAMP_1');

    // After 10+ minutes and >=5 streak -> RAMP_2
    const toRamp2 = computeSuccessTransition({
      baseRps: 3.0,
      baseConcurrency: 4,
      current: {
        ...probePass,
        recoverySuccessStreak: 4,
        lastRampAt: new Date(t0),
      },
      nowMs: t0 + 11 * 60_000,
    });
    expect(toRamp2.recoveryStage).toBe('RAMP_2');
    expect(toRamp2.health).toBe('RECOVERING');

    // If a failure happens during RAMP_1/RAMP_2 -> drops learned ceiling further & returns COOLING
    const relapse = computeAdaptiveFailurePatch({
      source: 'src-relapse',
      baseRps: 3.0,
      baseConcurrency: 4,
      current: {
        health: 'RECOVERING',
        recoveryStage: 'RAMP_1',
        consecutiveFailures: 2,
        learnedSafeRps: 1.5,
        learnedSafeConcurrency: 2,
        adaptiveRps: 0.53,
        adaptiveConcurrency: 1,
        degradationCount24h: 2,
        lastDegradedAt: new Date(t0),
      },
      message: 'HTTP 503 Service Unavailable',
      retryAfterSeconds: 0,
    });
    expect(relapse.recoveryStage).toBe('COOLING');
    expect(relapse.learnedSafeRps!).toBeLessThan(1.5);

    // After 20+ minutes and >=12 streak -> STEADY (HEALTHY), capped at learnedSafeRps
    const toSteady = computeSuccessTransition({
      baseRps: 3.0,
      baseConcurrency: 4,
      current: {
        health: 'RECOVERING',
        recoveryStage: 'RAMP_2',
        recoverySuccessStreak: 11,
        learnedSafeRps: 1.5,
        learnedSafeConcurrency: 2,
        adaptiveRps: 0.98,
        adaptiveConcurrency: 1,
        minIntervalMs: 360,
        batchSizeFactor: 0.65,
        lastRampAt: new Date(t0),
      },
      nowMs: t0 + 21 * 60_000,
    });
    expect(toSteady.recoveryStage).toBe('STEADY');
    expect(toSteady.health).toBe('HEALTHY');
    expect(toSteady.adaptiveRps).toBeLessThanOrEqual(1.5);
  });

  it('deprioritizes per-chapter failedSources in selectableChapterSources', () => {
    const routes: ChapterSourceRoute[] = [
      {
        source: 'src-a', sourceChapterId: 'a1', canonicalChapterKey: 'pt-br|default|chapter|1|-',
        workId: 'w1', sourceRank: 0, health: 'HEALTHY', confirmed: true, hasChapter: true,
      },
      {
        source: 'src-b', sourceChapterId: 'b1', canonicalChapterKey: 'pt-br|default|chapter|1|-',
        workId: 'w1', sourceRank: 5, health: 'RECOVERING', confirmed: true, hasChapter: true,
      },
    ];
    const picked = selectableChapterSources(routes, {}, new Date(), undefined, ['src-a']);
    expect(picked.routes.map((r) => r.source)).toEqual(['src-b', 'src-a']);
  });

  it('honors minIntervalMs and adaptive ceiling in HostRateLimiter', async () => {
    const limiter = new HostRateLimiter(5.0);
    limiter.setHostRate('slow.example', 5.0);
    limiter.applyAdaptiveCeiling('slow.example', 1.25, 120);
    expect(limiter.getHostRate('slow.example')).toBe(1.25);
    for (let i = 0; i < 20; i++) limiter.recordSuccess('slow.example');
    expect(limiter.getHostRate('slow.example')).toBeLessThanOrEqual(1.25);
  });

  it('converts multi-frame animated WebP into static WebP cleanly', async () => {
    const raw1 = Buffer.alloc(16 * 16 * 4, 200);
    const raw2 = Buffer.alloc(16 * 16 * 4, 60);
    const animatedMock = await sharp(Buffer.concat([raw1, raw2]), {
      raw: { width: 16, height: 32, channels: 4, pageHeight: 16 },
    }).webp().toBuffer();
    const converted = await convertAnimatedWebpToStaticWebp(animatedMock);
    expect(converted.info.mime).toBe('image/webp');
    expect(converted.info.width).toBe(16);
    const meta = await sharp(Buffer.from(converted.bytes)).metadata();
    expect(meta.pages ?? 1).toBe(1);
  });

  it('persists adaptive caps across restart, closes published errors, requeues IMPORTER orphans only, and enforces unique MANUAL_GLOBAL run', async () => {
    const db = new PGlite();
    await db.exec(schemaV3);
    await db.exec(adaptiveMigration);
    await db.exec(continuousRecoveryMigration);
    const pool = poolFor(db);
    const repo = new LiteRepository(pool);

    const wId = '00000000-0000-4000-8000-0000000000aa';
    const userId = '00000000-0000-4000-8000-000000000001';
    const chPubId = '00000000-0000-4000-8000-0000000000b1';
    const chOrphanId = '00000000-0000-4000-8000-0000000000b2';
    const chManualId = '00000000-0000-4000-8000-0000000000b3';
    const pageId = '00000000-0000-4000-8000-0000000000c1';
    const mediaId = '00000000-0000-4000-8000-0000000000d1';

    await db.query(`INSERT INTO importer_sources(id, name, base_url, enabled, status, rate_limit_per_second)
      VALUES ('src-healthy','Healthy','https://healthy.example',true,'ACTIVE',3.0),
             ('src-retired','Retired','https://retired.example',false,'DISABLED',2.0)`);
    expect(await repo.enabledSources()).toEqual(['src-healthy']);

    // Simulate repeated failure + probe recovery -> persistent profile reload across "restart"
    await repo.recordSourceFailure('src-healthy', { retryAfter: 30, message: 'HTTP_429' });
    await repo.recordSourceProbeRecovered('src-healthy');
    const profilesAfterRestart = await repo.loadAdaptiveSourceProfiles();
    const prof = profilesAfterRestart.find((p) => p.source === 'src-healthy')!;
    expect(prof).toMatchObject({ health: 'RECOVERING', recoveryStage: 'RAMP_1', adaptiveConcurrency: 1 });

    await db.query(`INSERT INTO works(id, title, slug, content_rating, published) VALUES ($1::uuid, 'Test Work', 'test-work', 'GENERAL', true)`, [wId]);
    await db.query(`INSERT INTO media(id, provider, provider_key, mime, width, height, bytes, sha256, created_by, storage_ready, purpose)
      VALUES ($1::uuid, 'telegram', 'pk', 'image/webp', 800, 1200, 1200, 'sha', $2::uuid, true, 'chapter')`, [mediaId, userId]);
    // 1) Published chapter with real page (linked to a stale BLOCKED task -> must auto-close to DONE)
    await db.query(`INSERT INTO chapters(id, work_id, number, display_number, canonical_chapter_key, chapter_order_key, origin, published_at)
      VALUES ($1::uuid, $2::uuid, 1, '1', 'pt-br|default|chapter|1|-', 'n|0|0000000001', 'IMPORTER', now())`, [chPubId, wId]);
    await db.query(`INSERT INTO pages(chapter_id, position, media_id, width, height) VALUES ($1::uuid, 1, $2::uuid, 800, 1200)`, [chPubId, mediaId]);
    // 2) Empty IMPORTER orphan draft (no task yet -> must be queued at P2)
    await db.query(`INSERT INTO chapters(id, work_id, number, display_number, canonical_chapter_key, chapter_order_key, origin, published_at)
      VALUES ($1::uuid, $2::uuid, 2, '2', 'pt-br|default|chapter|2|-', 'n|0|0000000002', 'IMPORTER', NULL)`, [chOrphanId, wId]);
    // 3) Empty MANUAL draft (MUST NOT be queued!)
    await db.query(`INSERT INTO chapters(id, work_id, number, display_number, canonical_chapter_key, chapter_order_key, origin, published_at)
      VALUES ($1::uuid, $2::uuid, 3, '3', 'pt-br|default|chapter|3|-', 'n|0|0000000003', 'MANUAL', NULL)`, [chManualId, wId]);

    await db.query(`INSERT INTO importer_lite_chapter_sources(work_id, canonical_chapter_key, source, source_work_id, source_chapter_id, confirmed, has_chapter)
      VALUES ($1::uuid, 'pt-br|default|chapter|2|-', 'src-healthy', 'sw1', 'sc2', true, true),
             ($1::uuid, 'pt-br|default|chapter|3|-', 'src-healthy', 'sw1', 'sc3', true, true),
             ($1::uuid, 'pt-br|default|chapter|4|-', 'src-healthy', 'sw1', 'sc4', true, true)`, [wId]);

    // Blocked task on ch 1 (already published!) + ch 4 (stale >10m UPLOAD_OUTCOME_UNKNOWN) + ch 5 (blocked at >=3 rounds, NO permanent abandonment!)
    const veryOldTs = new Date(Date.now() - 15 * 60 * 60_000).toISOString();
    await db.query(`INSERT INTO importer_lite_tasks(task_type, work_id, work_key, chapter_key, state, priority, base_priority, idempotency_key, reason, checkpoint, updated_at)
      VALUES ('IMPORT_CHAPTER', $1::uuid, 'work:'||$1::text, 'pt-br|default|chapter|1|-', 'BLOCKED', 2, 2, 't-pub', 'MAX_ATTEMPTS_EXHAUSTED', '{}'::jsonb, $2::timestamptz),
             ('IMPORT_CHAPTER', $1::uuid, 'work:'||$1::text, 'pt-br|default|chapter|4|-', 'BLOCKED', 2, 2, 't-unk', 'UPLOAD_OUTCOME_UNKNOWN:1', '{"autoRecoveryRounds":1}'::jsonb, $2::timestamptz),
             ('IMPORT_CHAPTER', $1::uuid, 'work:'||$1::text, 'pt-br|default|chapter|5|-', 'BLOCKED', 2, 2, 't-cap', 'MAX_ATTEMPTS_EXHAUSTED', $3::jsonb, $2::timestamptz)`,
      [wId, veryOldTs, JSON.stringify({ autoRecoveryRounds: MAX_AUTO_RECOVERY_ROUNDS })]);

    const res = await runDeterministicAutoRecoveryCycle(
      pool,
      async () => {},
      { batchLimit: 50, crossSourceLimit: 10, runDeepMaintenance: true },
    );
    expect(res.closedResolved).toBe(1);
    expect(res.wokenTransientBlocked).toBe(2);
    expect(res.requeuedOrphanDrafts).toBe(1);

    const tasks = await db.query<{ idempotency_key: string; state: string; priority: number }>(
      `SELECT idempotency_key, state, priority FROM importer_lite_tasks ORDER BY idempotency_key`,
    );
    const byKey = new Map(tasks.rows.map((r) => [r.idempotency_key, r]));
    expect(byKey.get('t-pub')?.state).toBe('DONE');
    expect(byKey.get('t-unk')?.state).toBe('READY');
    expect(byKey.get('t-cap')?.state).toBe('READY'); // No permanent MAX_AUTO_RECOVERY_ROUNDS abandonment!
    expect(byKey.get(`lite:chapter:${wId}:pt-br|default|chapter|2|-`)).toMatchObject({ state: 'READY', priority: 2 });
    expect(byKey.has(`lite:chapter:${wId}:pt-br|default|chapter|3|-`)).toBe(false); // MANUAL untouched!

    // Unique MANUAL_GLOBAL active run lock
    await db.query(`INSERT INTO importer_recovery_runs(trigger_type, requested_by, status) VALUES ('MANUAL_GLOBAL', $1::uuid, 'RUNNING')`, [userId]);
    await expect(
      db.query(`INSERT INTO importer_recovery_runs(trigger_type, requested_by, status) VALUES ('MANUAL_GLOBAL', $1::uuid, 'RUNNING')`, [userId]),
    ).rejects.toThrow();

    await db.close();
  }, 30_000);

  it('preserves failedSources for unfailed routes, syncs split-brain sources, decouples alt-sync vs v7, and prioritizes blockedWorkRecovery', async () => {
    const db = new PGlite();
    await db.exec(schemaV3);
    await db.exec(adaptiveMigration);
    await db.exec(continuousRecoveryMigration);
    await db.exec(runIdAndCrossSourceMigration);
    const pool = poolFor(db) as Pool;
    const repo = new LiteRepository(pool);

    const wId = '00000000-0000-4000-8000-0000000002aa';
    const wOldGeneric = '00000000-0000-4000-8000-0000000002bb';
    const userId = '00000000-0000-4000-8000-000000000001';
    const runId = '00000000-0000-4000-8000-000000000999';

    // Split-brain COOLDOWN source whose health is already HEALTHY -> must sync back to ACTIVE
    await db.query(`INSERT INTO importer_sources(id, name, base_url, enabled, status, rate_limit_per_second)
      VALUES ('src-bad','Bad','https://bad.example',true,'ACTIVE',2.0),
             ('src-good','Good','https://good.example',true,'COOLDOWN',2.0),
             ('src-alt','Alt','https://alt.example',true,'ACTIVE',2.0)`);
    await db.query(`INSERT INTO importer_lite_source_health(source, health, recovery_stage) VALUES ('src-good','HEALTHY','STEADY')`);

    await db.query(`INSERT INTO works(id, title, slug, content_rating, published)
      VALUES ($1::uuid, 'Chef Dual', 'chef-dual', 'GENERAL', true),
             ($2::uuid, 'Old Generic', 'old-generic', 'GENERAL', true)`, [wId, wOldGeneric]);
    await db.query(`INSERT INTO importer_work_mappings(work_id, source, source_work_id, source_slug, source_title)
      VALUES ($1::uuid, 'src-bad', 'sw-bad', 'chef-dual', 'Chef Dual'), ($1::uuid, 'src-alt', 'sw-alt', 'chef-dual', 'Chef Dual')`, [wId]);
    await db.query(`INSERT INTO importer_lite_chapter_sources(work_id, canonical_chapter_key, source, source_work_id, source_chapter_id, confirmed, has_chapter)
      VALUES ($1::uuid, 'pt-br|default|chapter|1|-', 'src-bad', 'sw-bad', 'sc-bad-1', true, true),
             ($1::uuid, 'pt-br|default|chapter|1|-', 'src-good', 'sw-good', 'sc-good-1', true, true)`, [wId]);

    // Blocked chapter on src-bad even though src-good is confirmed & unfailed
    await db.query(`INSERT INTO importer_lite_tasks(task_type, work_id, work_key, chapter_key, state, priority, base_priority, idempotency_key, reason, checkpoint)
      VALUES ('IMPORT_CHAPTER', $1::uuid, 'work:'||$1::text, 'pt-br|default|chapter|1|-', 'BLOCKED', 2, 2, 't-403', 'PAGE_HTTP_403', '{"selectedSource":"src-bad","failedSources":["src-bad"]}'::jsonb),
             ('IMPORT_CHAPTER', $1::uuid, 'work:'||$1::text, 'pt-br|default|chapter|2|-', 'BLOCKED', 2, 2, 't-only-bad', 'MAX_ATTEMPTS_EXHAUSTED', '{"selectedSource":"src-bad","failedSources":["src-bad"]}'::jsonb)`, [wId]);

    // Older completed v7 task with stale checkedSources -> must reopen & strip checkedSources
    await db.query(`INSERT INTO importer_lite_tasks(task_type, work_id, work_key, state, priority, base_priority, idempotency_key, next_run_at, payload, checkpoint, updated_at)
      VALUES ('CATALOG', $1::uuid, 'work:'||$1::text, 'DONE', 3, 3, 'lite:metadata:cross-source:v7:'||$1::text, now() - interval '1 hour', '{}'::jsonb, '{"checkedSources":["src-bad"]}'::jsonb, now() - interval '2 hours'),
             ('CATALOG', $2::uuid, 'work:'||$2::text, 'READY', 3, 3, 'lite:metadata:cross-source:v7:'||$2::text, '2026-10-22T00:00:00Z', '{}'::jsonb, '{}'::jsonb, now() - interval '2 hours')`,
      [wId, wOldGeneric]);

    await db.query(`INSERT INTO importer_recovery_runs(id, trigger_type, requested_by, status, continuous) VALUES ($1::uuid, 'MANUAL_GLOBAL', $2::uuid, 'RUNNING', true)`, [runId, userId]);

    const res = await runDeterministicAutoRecoveryCycle(pool, async () => {}, { batchLimit: 50, crossSourceLimit: 20, runDeepMaintenance: true });
    expect(res.healedFalseDegradedSources).toBeGreaterThanOrEqual(1);

    // 1) Split-brain src-good became ACTIVE
    const srcGoodRow = (await db.query(`SELECT status FROM importer_sources WHERE id = 'src-good'`)).rows[0] as any;
    expect(srcGoodRow.status).toBe('ACTIVE');

    // 2) t-403 woke up AND kept src-bad in failedSources!
    const t403 = (await db.query(`SELECT state, checkpoint FROM importer_lite_tasks WHERE idempotency_key = 't-403'`)).rows[0] as any;
    expect(t403.state).toBe('READY');
    expect(t403.checkpoint.failedSources).toContain('src-bad');
    expect(t403.checkpoint.manualRecoveryRunId).toBe(runId);

    // 3) Alt-mapping src-alt was queued despite v7 also being queued independently
    const altSync = (await db.query(`SELECT state, payload FROM importer_lite_tasks WHERE idempotency_key = 'lite:catalog:src-alt:sw-alt'`)).rows[0] as any;
    expect(altSync?.state).toBe('READY');
    expect(altSync?.payload?.blockedChapterAltSync).toBe(true);

    // 4) v7 task was reopened AND checkedSources was cleared + blockedWorkRecovery flagged
    const v7 = (await db.query(`SELECT state, priority, payload, checkpoint FROM importer_lite_tasks WHERE idempotency_key = $1`, [`lite:metadata:cross-source:v7:${wId}`])).rows[0] as any;
    expect(v7.state).toBe('READY');
    expect(v7.priority).toBe(2);
    expect(v7.payload.blockedWorkRecovery).toBe(true);
    expect(v7.checkpoint.checkedSources).toBeUndefined();

    // 5) claimCrossSourceMetadataDiscovery claims blockedWorkRecovery BEFORE older generic 2026-10-22 P2 task
    const claimed = await repo.claimCrossSourceMetadataDiscovery('test-worker', 90);
    expect(claimed?.idempotencyKey).toBe(`lite:metadata:cross-source:v7:${wId}`);

    await db.close();
  }, 30_000);

  it('handles moved-work chapters_pkey collisions without throwing READER_MIGRATION', async () => {
    const db = new PGlite();
    await db.exec(schemaV3);
    await db.exec(adaptiveMigration);
    await db.exec(continuousRecoveryMigration);
    const pool = poolFor(db) as Pool;
    const repo = new LiteRepository(pool);

    const wOrig = 'e83dbccd-a69b-4d88-b77f-6de47444c080';
    const wMoved = '6bb8e1dd-780e-498e-8641-4c81a31d1128';
    await db.query(`INSERT INTO works(id, title, slug, content_rating, published)
      VALUES ($1::uuid, 'Orig', 'orig', 'GENERAL', true), ($2::uuid, 'Moved', 'moved', 'GENERAL', true)`, [wOrig, wMoved]);

    // Pre-insert the canonical UUID computed for (wOrig, chapter 113) under wMoved (simulating moved/split work!)
    await db.query(`INSERT INTO chapters(id, work_id, number, display_number, canonical_chapter_key, chapter_order_key, origin)
      VALUES ('8429d79b-7acd-51dc-9dd1-c638de62f2dd'::uuid, $1::uuid, 113, '113', 'pt-br|default|chapter|113|-', 'n|0|113', 'IMPORTER')`, [wMoved]);

    const executor = new LiteExecutor(pool, repo, { get: () => undefined } as any, {
      upload: async () => 'unused', healthCheck: async () => true, getProviderKey: () => 'telegram',
    } as any, '00000000-0000-4000-8000-000000000001', { acquire: async () => ({ release: () => {} }) } as any);

    const createdId = await (executor as any).createOrLoadChapter({
      id: '00000000-0000-4000-8000-000000000777',
      taskType: 'IMPORT_CHAPTER',
      workId: wOrig,
      workKey: `work:${wOrig}`,
      chapterKey: 'pt-br|default|chapter|113|-',
      priority: 'P1',
      basePriority: 'P1',
      state: 'RUNNING',
      idempotencyKey: 'moved-collision-test',
      nextRunAt: new Date(),
      attempts: 1,
      maxAttempts: 8,
      monitoring: false,
      payload: { displayNumber: '113', language: 'pt-BR', edition: 'default', chapterKind: 'chapter' },
      checkpoint: {},
    }, null);

    expect(createdId).toBeTruthy();
    expect(createdId).not.toBe('8429d79b-7acd-51dc-9dd1-c638de62f2dd');
    const origRow = (await db.query(`SELECT id FROM chapters WHERE work_id = $1::uuid AND canonical_chapter_key = 'pt-br|default|chapter|113|-'`, [wOrig])).rows[0] as any;
    expect(origRow.id).toBe(createdId);

    await db.close();
  }, 30_000);

  it('clears unknown/partial upload receipts on UPLOAD_OUTCOME_UNKNOWN and fails over across sources in same claim', async () => {
    const clearCalls: Array<{ taskId: string; src: string; reason: string }> = [];
    const finished: Array<any> = [];
    const routes: ChapterSourceRoute[] = [
      { source: 'src-fail', sourceWorkId: 'sw1', sourceChapterId: 'c1', canonicalChapterKey: 'pt-br|default|chapter|1|-', workId: 'w1', sourceRank: 0, health: 'HEALTHY', confirmed: true, hasChapter: true },
      { source: 'src-ok', sourceWorkId: 'sw2', sourceChapterId: 'c2', canonicalChapterKey: 'pt-br|default|chapter|1|-', workId: 'w1', sourceRank: 1, health: 'HEALTHY', confirmed: true, hasChapter: true },
    ];
    const mockRepo: any = {
      chapterRoutesSnapshot: async () => ({ routes, legacy: null, hasUploadReceipts: true }),
      uploadReceipts: async () => new Map([[1, { position: 1, state: 'UNKNOWN', mediaId: null, storageReady: false, bytes: 0, mime: null, sha256: null, mediaSha256: null }]]),
      clearPartialUploadForFallback: async (taskId: string, src: string, reason: string) => {
        clearCalls.push({ taskId, src, reason });
      },
      checkpoint: async () => true,
      markUploadRetryable: async () => {},
      recordSourceFailure: async () => {},
      recordSourceSuccess: async () => {},
      completeImportAndPublish: async () => true,
      completeImportAndEnqueuePublish: async () => true,
      finish: async (_t: any, _w: any, res: any) => { finished.push(res); },
      enqueue: async () => ({ inserted: false, task: null }),
    };
    const mockRegistry: any = {
      get: (id: string) => {
        if (id === 'src-fail') {
          return {
            fetchChapterPages: async () => ['https://fail.example/1.png'],
            getImageHeaders: () => ({}),
          };
        }
        return {
          fetchChapterPages: async () => { throw new Error('SECOND_ROUTE_REACHED'); },
          getImageHeaders: () => ({}),
        };
      },
    };
    const mockDb: any = {
      query: async (sql: string) => {
        if (sql.includes('importer_lite_chapter_sources')) {
          return {
            rows: [
              {
                source: 'src-fail', source_work_id: 'sw1', source_chapter_id: 'c1',
                canonical_chapter_key: 'pt-br|default|chapter|1|-', work_id: 'w1',
                language: 'pt-BR', edition: 'default', source_rank: 0, confirmed: true, has_chapter: true,
                created_at: new Date().toISOString(), health: 'HEALTHY', cooldown_until: null,
                enabled: true, status: 'ACTIVE', source_cooldown: null, chapter_ingestion_enabled: true,
                legacy_chapter_id: null, legacy_published_at: null, has_upload_receipts: true,
              },
              {
                source: 'src-ok', source_work_id: 'sw2', source_chapter_id: 'c2',
                canonical_chapter_key: 'pt-br|default|chapter|1|-', work_id: 'w1',
                language: 'pt-BR', edition: 'default', source_rank: 1, confirmed: true, has_chapter: true,
                created_at: new Date().toISOString(), health: 'HEALTHY', cooldown_until: null,
                enabled: true, status: 'ACTIVE', source_cooldown: null, chapter_ingestion_enabled: true,
                legacy_chapter_id: null, legacy_published_at: null, has_upload_receipts: true,
              },
            ],
          };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    const executor = new LiteExecutor(
      mockDb,
      mockRepo,
      mockRegistry,
      { upload: async () => 'm1', healthCheck: async () => true, getProviderKey: () => 'telegram' } as any,
      '00000000-0000-4000-8000-000000000001',
      { acquire: async () => ({ release: () => {} }), capacity: 1, active: 0, queued: 0 } as any,
    );

    await executor.importChapter({
      id: '00000000-0000-4000-8000-000000000555',
      taskType: 'IMPORT_CHAPTER',
      workId: 'w1',
      workKey: 'work:w1',
      chapterKey: 'pt-br|default|chapter|1|-',
      priority: 'P1',
      basePriority: 'P1',
      state: 'RUNNING',
      idempotencyKey: 'unknown-receipt-failover',
      nextRunAt: new Date(),
      attempts: 1,
      maxAttempts: 8,
      monitoring: false,
      payload: { displayNumber: '1', language: 'pt-BR', edition: 'default', chapterKind: 'chapter' },
      checkpoint: {},
    }, 'worker-1');

    expect(clearCalls).toHaveLength(1);
    expect(clearCalls[0]).toMatchObject({ taskId: '00000000-0000-4000-8000-000000000555', src: 'src-fail' });
    expect(finished).toHaveLength(1);
    expect(finished[0].reason).toContain('SECOND_ROUTE_REACHED');
    expect(finished[0].checkpoint.failedSources).toEqual(['src-fail', 'src-ok']);
  });

  it('closes display_number published and obsolete catalog tasks, promotes RETRY_WAIT/READY v7, and reconstructs defective tasks with traceability', async () => {
    const db = new PGlite();
    await db.exec(schemaV3);
    await db.exec(adaptiveMigration);
    await db.exec(continuousRecoveryMigration);
    const pool = poolFor(db);
    const repo = new LiteRepository(pool);

    const wId = '00000000-0000-4000-8000-0000000000e1';
    const wLegacy = '00000000-0000-4000-8000-0000000000e2';
    const userId = '00000000-0000-4000-8000-000000000001';
    const mediaId = '00000000-0000-4000-8000-0000000000e9';
    const chId = '00000000-0000-4000-8000-0000000000ec';

    await db.query(`INSERT INTO importer_sources(id, name, base_url, enabled, status, rate_limit_per_second)
      VALUES ('src-bad','Bad','https://bad.example',true,'ACTIVE',2.0),
             ('src-alt','Alt','https://alt.example',true,'ACTIVE',2.0),
             ('src-off','Off','https://off.example',false,'DISABLED',2.0)`);
    await db.query(`INSERT INTO importer_lite_source_health(source, health, consecutive_failures)
      VALUES ('src-bad','DEGRADED',4), ('src-alt','HEALTHY',0)`);

    await db.query(`INSERT INTO works(id, title, slug, content_rating, published)
      VALUES ($1::uuid, 'Recon Work', 'recon-work', 'GENERAL', true),
             ($2::uuid, 'Obsolete Work', 'obsolete-work', 'GENERAL', true)`, [wId, wLegacy]);
    await db.query(`INSERT INTO media(id, provider, provider_key, mime, width, height, bytes, sha256, created_by, storage_ready, purpose)
      VALUES ($1::uuid, 'telegram', 'pk-rec', 'image/webp', 800, 1200, 1200, 'sha-rec', $2::uuid, true, 'chapter')`, [mediaId, userId]);

    // Published chapter matched via display_number='77' even if canonical_chapter_key differs slightly
    await db.query(`INSERT INTO chapters(id, work_id, number, display_number, canonical_chapter_key, chapter_order_key, origin, published_at)
      VALUES ($1::uuid, $2::uuid, 77, '77', 'en|default|chapter|77|-', 'n|0|0000000077', 'MANUAL', now())`, [chId, wId]);
    await db.query(`INSERT INTO pages(chapter_id, position, media_id, width, height) VALUES ($1::uuid, 1, $2::uuid, 800, 1200)`, [chId, mediaId]);

    await db.query(`INSERT INTO importer_work_mappings(work_id, source, source_work_id, source_slug, source_title, sync_status)
      VALUES ($1::uuid, 'src-alt', 'sw-alt', 'recon-work', 'Recon Work', 'SYNCED')`, [wId]);
    await db.query(`INSERT INTO importer_lite_chapter_sources(work_id, canonical_chapter_key, source, source_work_id, source_chapter_id, confirmed, has_chapter)
      VALUES ($1::uuid, 'pt-br|default|chapter|88|-', 'src-alt', 'sw-alt', 'sc88', true, true)`, [wId]);

    const oldTs = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    await db.query(`INSERT INTO importer_lite_tasks(task_type, work_id, work_key, chapter_key, state, priority, base_priority, idempotency_key, attempts, max_attempts, reason, payload, checkpoint, next_run_at, updated_at)
      VALUES
        ('IMPORT_CHAPTER', $1::uuid, 'work:'||$1::text, 'pt-br|default|chapter|77|-', 'BLOCKED', 2, 2, 't-disp', 3, 8, 'MAX_ATTEMPTS_EXHAUSTED', '{}'::jsonb, '{}'::jsonb, $3::timestamptz, $3::timestamptz),
        ('IMPORT_CHAPTER', $1::uuid, 'work:'||$1::text, 'pt-br|default|chapter|88|-', 'BLOCKED', 2, 2, 't-col', 5, 8, 'CHAPTER_NUMBER_COLLISION_REQUIRES_READER_MIGRATION', '{}'::jsonb, '{"lastFailedSource":"src-bad","selectedSource":"src-bad"}'::jsonb, $3::timestamptz, now() - interval '2 minutes'),
        ('IMPORT_CHAPTER', $1::uuid, 'work:'||$1::text, 'pt-br|default|chapter|89|-', 'BLOCKED', 2, 2, 't-missing-alt', 8, 8, 'PAGE_HTTP_403', '{}'::jsonb, '{"lastFailedSource":"src-bad","selectedSource":"src-bad"}'::jsonb, $3::timestamptz, $3::timestamptz),
        ('CATALOG', $2::uuid, 'work:'||$2::text, NULL, 'BLOCKED', 2, 2, 't-dis', 3, 8, 'SOURCE_DISABLED', '{"source":"src-off"}'::jsonb, '{}'::jsonb, $3::timestamptz, $3::timestamptz),
        ('CATALOG', $2::uuid, 'work:'||$2::text, NULL, 'BLOCKED', 2, 2, 't-amb', 3, 8, 'Marked as AMBIGUOUS in mapping table', '{"source":"src-alt"}'::jsonb, '{}'::jsonb, $3::timestamptz, $3::timestamptz),
        ('CATALOG', $1::uuid, 'work:'||$1::text, NULL, 'BLOCKED', 2, 2, 't-cat', 4, 8, 'MANHASTRO_INVALID_CHAPTER_RESPONSE', '{"source":"src-alt"}'::jsonb, '{}'::jsonb, $3::timestamptz, now() - interval '2 minutes'),
        ('CATALOG', $1::uuid, 'work:'||$1::text, NULL, 'RETRY_WAIT', 3, 3, 'lite:catalog:src-alt:sw-alt', 1, 8, 'RETRY', '{"source":"src-alt"}'::jsonb, '{}'::jsonb, $3::timestamptz, $3::timestamptz),
        ('CATALOG', $1::uuid, 'work:'||$1::text, NULL, 'READY', 3, 3, 'lite:metadata:cross-source:v7:'||$1::text, 0, 16, NULL, '{}'::jsonb, '{}'::jsonb, $3::timestamptz, $3::timestamptz)`,
      [wId, wLegacy, oldTs]);

    // Verify blockedOnly filter ignores generic P2 READY task before Strategy 5b promotes it
    expect(await repo.claimCrossSourceMetadataDiscovery('w-blocked-only', 90, { blockedOnly: true })).toBeNull();

    const res = await runDeterministicAutoRecoveryCycle(
      pool,
      async () => {},
      { batchLimit: 50, crossSourceLimit: 50, runDeepMaintenance: true },
    );
    expect(res.closedResolved).toBe(2); // t-disp (by display_number) + t-dis (SOURCE_DISABLED)
    expect(res.reconstructedTasks).toBeGreaterThanOrEqual(2); // t-col + t-cat

    const rows = (await db.query<{ idempotency_key: string; state: string; priority: number; attempts: number; payload: any; checkpoint: any }>(
      `SELECT idempotency_key, state, priority, attempts, payload, checkpoint FROM importer_lite_tasks`,
    )).rows;
    const byKey = new Map(rows.map((r) => [r.idempotency_key, r]));

    expect(byKey.get('t-disp')?.state).toBe('DONE');
    expect(byKey.get('t-dis')?.state).toBe('DONE');
    expect(byKey.get('t-dis')?.checkpoint?.closedAsObsolete).toBe(true);
    expect(byKey.get('t-amb')?.state).toBe('BLOCKED'); // AMBIGUOUS stays untouched for human review

    expect(byKey.get('t-col')?.state).toBe('READY');
    expect(byKey.get('t-col')?.attempts).toBe(0);
    expect(byKey.get('t-col')?.checkpoint?.reconstructedFrom?.previousReason).toContain('CHAPTER_NUMBER_COLLISION');
    expect(byKey.get('t-col')?.checkpoint?.failedSources).toEqual(['src-bad']);

    expect(byKey.get('t-cat')?.state).toBe('READY');
    expect(byKey.get('t-cat')?.checkpoint?.reconstructedFrom?.previousReason).toBe('MANHASTRO_INVALID_CHAPTER_RESPONSE');

    // Strategy 5a woke RETRY_WAIT mapped catalog & Strategy 5b promoted READY P2 v7 task
    expect(byKey.get('lite:catalog:src-alt:sw-alt')).toMatchObject({ state: 'READY', priority: 2 });
    const v7 = byKey.get(`lite:metadata:cross-source:v7:${wId}`)!;
    expect(v7.state).toBe('READY');
    expect(v7.priority).toBe(2);
    expect(v7.payload.blockedWorkRecovery).toBe(true);

    // blockedOnly claim now immediately picks the promoted v7 task
    const claimed = await repo.claimCrossSourceMetadataDiscovery('w-blocked-only', 90, { blockedOnly: true });
    expect(claimed?.idempotencyKey).toBe(`lite:metadata:cross-source:v7:${wId}`);

    await db.close();
  }, 30_000);
});
