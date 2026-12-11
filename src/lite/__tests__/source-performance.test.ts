import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { AsyncSemaphore } from '../../core/concurrency.js';
import { readImageBody } from '../../core/bounded-body.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
import type { SourceRegistry } from '../../sources/registry.js';
import type { StorageProvider } from '../../storage/provider.js';
import { LiteExecutor } from '../executor.js';
import { LiteRepository } from '../repository.js';
import { LiteMemoryPressureGuard } from '../memory-pressure.js';
import { PageByteBudget } from '../page-byte-budget.js';
import { SourcePerformanceTracker } from '../source-performance.js';
import { selectChapterSource } from '../source-selector.js';
import type { ChapterSourceRoute } from '../types.js';

const MIB = 1024 * 1024;

function makeRoute(patch: Partial<ChapterSourceRoute>): ChapterSourceRoute {
  return {
    workId: '00000000-0000-4000-8000-000000000001',
    canonicalChapterKey: 'pt-br|default|chapter|1|-',
    source: 'nexus',
    sourceWorkId: 'w1',
    sourceChapterId: 'c1',
    language: 'pt-BR',
    edition: 'default',
    sourceRank: 100,
    confirmed: true,
    hasChapter: true,
    health: 'HEALTHY',
    cooldownUntil: null,
    ...patch,
  };
}

describe('SourcePerformanceTracker & Dynamic Fast/Slow Scheduling', () => {
  it('avoids premature classification on tiny samples and dynamically promotes/demotes with real evidence', () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: false });
    expect(tracker.getTier('unknown-scan')).toBe('NORMAL');

    // Only 3 slow pages: must remain NORMAL (no permanent punishment from small sample).
    for (let i = 0; i < 3; i++) {
      tracker.recordPageDownload('unknown-scan', 14_000, 500_000);
    }
    expect(tracker.getTier('unknown-scan')).toBe('NORMAL');

    // Sustained slow latency across >=12 pages transitions to SLOW.
    for (let i = 0; i < 12; i++) {
      tracker.recordPageDownload('unknown-scan', 14_000, 500_000);
    }
    expect(tracker.getTier('unknown-scan')).toBe('SLOW');

    // If the source genuinely recovers and sustains fast downloads, it promotes out of SLOW -> FAST.
    for (let i = 0; i < 30; i++) {
      tracker.recordPageDownload('unknown-scan', 900, 450_000);
    }
    tracker.recordChapterOutcome('unknown-scan', { succeeded: true, durationMs: 14_000, pageCount: 16 });
    tracker.recordChapterOutcome('unknown-scan', { succeeded: true, durationMs: 15_000, pageCount: 16 });
    expect(tracker.getTier('unknown-scan')).toBe('FAST');
  });

  it('keeps heavy high-duration chapter sources in SLOW even when per-page normalized duration looks medium', () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: true });
    expect(tracker.getTier('mangaflix')).toBe('SLOW');
    for (let i = 0; i < 12; i++) {
      tracker.recordPageDownload('mangaflix', 2_500, 600_000);
    }
    tracker.recordChapterOutcome('mangaflix', { succeeded: true, durationMs: 185_000, pageCount: 120 });
    tracker.recordChapterOutcome('mangaflix', { succeeded: true, durationMs: 210_000, pageCount: 130 });
    expect(tracker.getTier('mangaflix')).toBe('SLOW');
  });

  it('dynamically demotes a warm-start FAST source when upstream stalls or fails repeatedly', () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: true });
    expect(tracker.getTier('nexus')).toBe('FAST');
    expect(tracker.getTier('mangaflix')).toBe('SLOW');

    for (let i = 0; i < 4; i++) {
      tracker.recordChapterOutcome('nexus', { succeeded: false, durationMs: 35_000 });
    }
    expect(tracker.getTier('nexus')).toBe('SLOW');
  });

  it('prefers healthy FAST routes over SLOW routes even when SLOW has lower legacy sourceRank', () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: true });
    const routes: ChapterSourceRoute[] = [
      makeRoute({ source: 'mangaflix', sourceRank: 10, sourceChapterId: 'mf-1' }),
      makeRoute({ source: 'nexus', sourceRank: 100, sourceChapterId: 'nx-1' }),
    ];

    const selected = selectChapterSource(routes, { language: 'pt-BR', edition: 'default' }, new Date(), (s) => tracker.getSpeedRank(s));
    expect(selected.route?.source).toBe('nexus');
  });

  it('prioritizes fast sources on 75% of workers while keeping slow sources active in background and expanding when fast demand drops', () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: true });
    const executor = new LiteExecutor(
      {} as Pool,
      {} as LiteRepository,
      {} as SourceRegistry,
      {} as StorageProvider,
      '00000000-0000-4000-8000-000000000009',
      new AsyncSemaphore(24, 'test-downloads'),
      8,
      new AsyncSemaphore(80, 'test-buffers'),
      new HostRateLimiter(5),
      20,
    );
    executor.setPerformanceTracker(tracker);

    // High fast + slow demand across 20 workers:
    executor.setFairSourceDemandCounts(new Map([
      ['nexus', 50],
      ['taimumangas', 6],
      ['pizzariascan', 4],
      ['mangaflix', 30],
      ['mangotoons', 8],
      ['hipercool', 6],
    ]));

    const nexusCap = (executor as any).sourceSlot('nexus').capacity;
    const taimuCap = (executor as any).sourceSlot('taimumangas').capacity;
    const pizzariaCap = (executor as any).sourceSlot('pizzariascan').capacity;
    const mangaflixCap = (executor as any).sourceSlot('mangaflix').capacity;
    const mangotoonsCap = (executor as any).sourceSlot('mangotoons').capacity;
    const hipercoolCap = (executor as any).sourceSlot('hipercool').capacity;

    // Fast sources receive the bulk (15 of 20 workers), slow sources stay active in bounded background (1-2 each, 5 pool).
    expect(nexusCap + taimuCap + pizzariaCap).toBeGreaterThanOrEqual(15);
    expect(nexusCap).toBeGreaterThanOrEqual(10);
    expect(mangaflixCap).toBeGreaterThanOrEqual(1);
    expect(mangaflixCap).toBeLessThanOrEqual(2);
    expect(mangotoonsCap).toBeGreaterThanOrEqual(1);
    expect(hipercoolCap).toBeGreaterThanOrEqual(1);

    // Page wave concurrency: fast nexus gets 12, slow mangaflix gets 4 while fast demand exists, mega-chapters cap at 4.
    expect(executor.getPageConcurrencyForSource('nexus', 20)).toBe(12);
    expect(executor.getPageConcurrencyForSource('mangaflix', 20)).toBe(4);
    expect(executor.getPageConcurrencyForSource('nexus', 120)).toBe(4);

    // Work-conserving expansion: when fast sources drain to 0, slow sources expand automatically to use idle workers!
    executor.setFairSourceDemandCounts(new Map([
      ['mangaflix', 30],
      ['mangotoons', 8],
      ['hipercool', 6],
    ]));
    expect((executor as any).sourceSlot('mangaflix').capacity).toBe(6);
    expect((executor as any).sourceSlot('mangotoons').capacity).toBe(1);
    expect((executor as any).sourceSlot('hipercool').capacity).toBe(5);
    expect(executor.getPageConcurrencyForSource('mangaflix', 20)).toBe(8);
  });

  it('caps typical lengthless page upgrades at 4 MiB instead of locking 20 MiB per page', async () => {
    const budget = new PageByteBudget(48 * MIB);
    const reservation = await budget.reserve(512 * 1024, undefined, { completionHeadroomBytes: 1 * MIB });

    let chunks = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunks >= 3) {
          controller.close();
          return;
        }
        chunks++;
        controller.enqueue(new Uint8Array(512 * 1024)); // 1.5 MiB total
      },
    });

    const bytes = await readImageBody(new Response(stream), { reservation });
    expect(bytes.byteLength).toBe(1.5 * MIB);
    expect(reservation.reservedBytes).toBe(4 * MIB);
    reservation.completeBody(bytes.byteLength);
    expect(reservation.reservedBytes).toBe(1.5 * MIB);
    reservation.release();
  });

  it('keeps 624 MiB DIScloud container in NORMAL state at 405 MiB RSS with 128 MiB byte budget', () => {
    const buffers = new AsyncSemaphore(80, 'mem-624-buffers');
    const bytes = new PageByteBudget(128 * MIB);
    const guard = new LiteMemoryPressureGuard(buffers, bytes, 80, 128 * MIB, 624);

    const normalAt405 = guard.sample({
      rss: 405 * MIB,
      heapUsed: 140 * MIB,
      heapTotal: 190 * MIB,
      external: 24 * MIB,
      arrayBuffers: 18 * MIB,
    });
    expect(normalAt405.state).toBe('NORMAL');
    expect(buffers.capacity).toBe(80);
    expect(bytes.capacityBytes).toBe(128 * MIB);

    const reducedAt495 = guard.sample({
      rss: 495 * MIB,
      heapUsed: 200 * MIB,
      heapTotal: 250 * MIB,
      external: 48 * MIB,
      arrayBuffers: 40 * MIB,
    });
    expect(reducedAt495.state).toBe('REDUCED');
    expect(buffers.capacity).toBe(48);
    expect(bytes.capacityBytes).toBe(64 * MIB);
  });

  it('starts mangaflix in warm-start slow priors while allowing manhastro as NORMAL and bounds slow sources in P1 Focus Group relaxation', async () => {
    const tracker = new SourcePerformanceTracker();
    expect(tracker.getTier('manhastro')).toBe('NORMAL');
    expect(tracker.getTier('mangaflix')).toBe('SLOW');
    expect(tracker.getTier('nocturnesummer')).toBe('FAST');
    expect(tracker.getTier('taimumangas')).toBe('FAST');
    expect(tracker.getTier('mrtenzus')).toBe('NORMAL');

    const rows = [
      ...Array.from({ length: 20 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-0000000001${String(idx).padStart(2, '0')}`,
        work_id: `00000000-0000-4000-8000-0000000001${String(idx).padStart(2, '0')}`,
        remaining_chapters: 10,
        oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
        runnable_sources: ['mangaflix'],
        has_recorded_routes: true,
      })),
      ...Array.from({ length: 15 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-0000000002${String(idx).padStart(2, '0')}`,
        work_id: `00000000-0000-4000-8000-0000000002${String(idx).padStart(2, '0')}`,
        remaining_chapters: 10,
        oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
        runnable_sources: ['nocturnesummer'],
        has_recorded_routes: true,
      })),
      ...Array.from({ length: 15 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-0000000003${String(idx).padStart(2, '0')}`,
        work_id: `00000000-0000-4000-8000-0000000003${String(idx).padStart(2, '0')}`,
        remaining_chapters: 10,
        oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
        runnable_sources: ['mrtenzus'],
        has_recorded_routes: true,
      })),
    ];
    const mockDb = {
      query: async (sql: string) => (sql.includes('WITH current_focus_works AS') ? { rows } : { rows: [] }),
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 10,
      maxPerSource: 8,
      sourceTiers: tracker.getTierMap(['mangaflix', 'nocturnesummer', 'mrtenzus']),
    });
    expect(snap.focusWorkCount).toBe(10);
    expect(snap.focusSources.mangaflix || 0).toBeLessThanOrEqual(2);
    expect((snap.focusSources.nocturnesummer || 0) + (snap.focusSources.mrtenzus || 0)).toBeGreaterThanOrEqual(8);
  });

  it('normalizes multi-page webtoon chapter wall time so fast CDNs with 60-page chapters are not misclassified as SLOW', () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: false });
    for (let i = 0; i < 60; i++) {
      tracker.recordPageDownload('fast-webtoon-scan', 950, 420_000);
    }
    tracker.recordChapterOutcome('fast-webtoon-scan', { succeeded: true, durationMs: 42_000, pageCount: 60 });
    tracker.recordChapterOutcome('fast-webtoon-scan', { succeeded: true, durationMs: 44_000, pageCount: 60 });
    expect(tracker.getTier('fast-webtoon-scan')).toBe('FAST');
  });

  it('prevents 10 pinned GENERAL works or slow adult priors from locking ADULT_18 out at 0/10 cohort slots', async () => {
    const tracker = new SourcePerformanceTracker();
    const generalWorks = Array.from({ length: 12 }, (_, idx) => ({
      work_key: `work:00000000-0000-4000-8000-0000000010${String(idx).padStart(2, '0')}`,
      work_id: `00000000-0000-4000-8000-0000000010${String(idx).padStart(2, '0')}`,
      remaining_chapters: 50,
      oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
      content_rating: 'GENERAL',
      pub_chapter_count: 10,
      runnable_sources: ['manhastro'],
      has_recorded_routes: true,
    }));
    const adultWorks = Array.from({ length: 10 }, (_, idx) => ({
      work_key: `work:00000000-0000-4000-8000-0000000020${String(idx).padStart(2, '0')}`,
      work_id: `00000000-0000-4000-8000-0000000020${String(idx).padStart(2, '0')}`,
      remaining_chapters: 15,
      oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
      content_rating: 'ADULT_18',
      age_rating: 18,
      pub_chapter_count: 2,
      runnable_sources: ['hipercool'],
      has_recorded_routes: true,
    }));
    const pinnedIds = generalWorks.slice(0, 10).map((r) => ({ work_key: r.work_key }));
    const mockDb = {
      query: async (sql: string) => {
        if (sql.includes('FROM importer_work_lifecycle') && sql.includes('p1_cohort_pinned_at IS NOT NULL')) {
          return { rows: pinnedIds };
        }
        if (sql.includes('WITH current_focus_works AS')) {
          return { rows: [...generalWorks, ...adultWorks] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 10,
      maxPerSource: 4,
      categoryCaps: { normal: 5, adult: 5 },
      sourceTiers: tracker.getTierMap(['manhastro', 'hipercool']),
    });
    expect(snap.focusWorkCount).toBe(10);
    expect(snap.focusContentRatings?.GENERAL || 0).toBeLessThanOrEqual(5);
    expect(snap.focusContentRatings?.ADULT_18 || 0).toBe(5);
  });

  it('reports hard-saturated sources with extra in-flight claim counts before executor acquire runs', () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: true });
    const executor = new LiteExecutor(
      {} as Pool,
      {} as LiteRepository,
      {} as SourceRegistry,
      {} as StorageProvider,
      '00000000-0000-4000-8000-000000000009',
      new AsyncSemaphore(24, 'test-downloads'),
      8,
      new AsyncSemaphore(80, 'test-buffers'),
      new HostRateLimiter(5),
      12,
    );
    executor.setPerformanceTracker(tracker);
    const inFlight = new Map<string, number>([['mundohentai', 4], ['mangaflix', 2]]);
    const saturated = executor.getSaturatedFairSources(inFlight);
    expect(saturated).toContain('mundohentai');
    expect(saturated).toContain('mangaflix');
  });

  it('requires sustained fast chapters to leave SLOW and sheds excess pinned slow-source monopoly in 22-work focus cohorts', async () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: true });
    // Single short lucky chapter must not promote mangaflix out of SLOW
    for (let i = 0; i < 8; i++) tracker.recordPageDownload('mangaflix', 2_000, 300_000);
    tracker.recordChapterOutcome('mangaflix', { succeeded: true, durationMs: 28_000, pageCount: 16 });
    expect(tracker.getTier('mangaflix')).toBe('SLOW');

    const slowWorks = Array.from({ length: 18 }, (_, idx) => ({
      work_key: `work:00000000-0000-4000-8000-0000000030${String(idx).padStart(2, '0')}`,
      work_id: `00000000-0000-4000-8000-0000000030${String(idx).padStart(2, '0')}`,
      remaining_chapters: 30,
      oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
      content_rating: idx % 2 === 0 ? 'GENERAL' : 'ADULT_18',
      pub_chapter_count: 5,
      runnable_sources: ['mangaflix'],
      has_recorded_routes: true,
    }));
    const healthyNormal = ['nexus', 'manhastro', 'pizzariascan', 'covenscan', 'taimumangas', 'maidscan'].flatMap((src, sIdx) =>
      Array.from({ length: 4 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-000000004${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-000000004${sIdx}${idx}0`,
        remaining_chapters: 15,
        oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
        content_rating: 'GENERAL',
        pub_chapter_count: 4,
        runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const healthyAdult = ['nocturnesummer', 'fleurblanche', 'hanamiheaven', 'megahentai', 'mrtenzus', 'instahentai'].flatMap((src, sIdx) =>
      Array.from({ length: 4 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-000000005${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-000000005${sIdx}${idx}0`,
        remaining_chapters: 15,
        oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
        content_rating: 'ADULT_18',
        age_rating: 18,
        pub_chapter_count: 4,
        runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const pinnedSlow = slowWorks.slice(0, 14).map((w) => ({ work_key: w.work_key }));
    const mockDb = {
      query: async (sql: string) => {
        if (sql.includes('FROM importer_work_lifecycle') && sql.includes('p1_cohort_pinned_at IS NOT NULL')) {
          return { rows: pinnedSlow };
        }
        if (sql.includes('WITH current_focus_works AS')) {
          return { rows: [...slowWorks, ...healthyNormal, ...healthyAdult] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 22,
      maxPerSource: 4,
      categoryCaps: { normal: 11, adult: 11 },
      sourceTiers: tracker.getTierMap([
        'mangaflix', 'nexus', 'manhastro', 'pizzariascan', 'covenscan', 'taimumangas', 'maidscan',
        'nocturnesummer', 'fleurblanche', 'hanamiheaven', 'megahentai', 'mrtenzus', 'instahentai',
      ]),
    });
    expect(snap.focusWorkCount).toBe(22);
    expect(snap.focusSources.mangaflix || 0).toBeLessThanOrEqual(1);
    expect(Object.keys(snap.focusSources).length).toBeGreaterThanOrEqual(8);
  });

  it('fills open focus slots with NORMAL when ADULT_18 only has degraded works left, caps non-FAST mangotoons at 2, and boosts healthy ADULT_18 on manhastro', async () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: false });
    const makeWork = (prefix: string, idx: number, source: string, rating: 'GENERAL' | 'ADULT_18', degraded = false) => ({
      work_key: `work:00000000-0000-4000-8000-${prefix}${String(idx).padStart(8, '0')}`,
      work_id: `00000000-0000-4000-8000-${prefix}${String(idx).padStart(8, '0')}`,
      remaining_chapters: 30,
      oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
      content_rating: rating,
      age_rating: rating === 'ADULT_18' ? 18 : 0,
      pub_chapter_count: 5,
      runnable_sources: [source],
      healthy_runnable_sources: degraded ? [] : [source],
      has_recorded_routes: true,
    });
    const rows = [
      ...Array.from({ length: 6 }, (_, i) => makeWork('a001', i, 'manhastro', 'ADULT_18')),
      ...Array.from({ length: 10 }, (_, i) => makeWork('a002', i, 'fleurblanche', 'ADULT_18', true)),
      ...Array.from({ length: 8 }, (_, i) => makeWork('b001', i, 'mangotoons', 'GENERAL')),
      ...Array.from({ length: 8 }, (_, i) => makeWork('b002', i, 'pizzariascan', 'GENERAL')),
      ...Array.from({ length: 8 }, (_, i) => makeWork('b003', i, 'gomangas', 'GENERAL')),
      ...Array.from({ length: 8 }, (_, i) => makeWork('b004', i, 'reinomanga', 'GENERAL')),
    ];
    const mockDb = {
      query: async (sql: string) => (sql.includes('WITH current_focus_works AS') ? { rows } : { rows: [] }),
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 24,
      maxPerSource: 2,
      categoryCaps: { normal: 12, adult: 12 },
      sourceTiers: tracker.getTierMap(['manhastro', 'fleurblanche', 'mangotoons', 'pizzariascan', 'gomangas', 'reinomanga']),
    });
    expect(snap.focusWorkCount).toBeGreaterThanOrEqual(22);
    expect(snap.focusSources.mangotoons || 0).toBeLessThanOrEqual(2);
    // PR #1193 capped manhastro ADULT_18 at 4 in Pass 1-4 (fleurblanche is degraded), so >= 4 healthy ADULT_18 are boosted.
    expect(snap.focusContentRatings?.ADULT_18 || 0).toBeGreaterThanOrEqual(4);
    expect((snap.focusSources.pizzariascan || 0) + (snap.focusSources.gomangas || 0) + (snap.focusSources.reinomanga || 0)).toBeGreaterThanOrEqual(6);
  });
});
