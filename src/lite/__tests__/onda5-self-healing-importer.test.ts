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
});
