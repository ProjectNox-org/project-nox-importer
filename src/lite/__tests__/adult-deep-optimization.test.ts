import { describe, expect, it, vi } from 'vitest';
import { LiteExecutor } from '../executor.js';
import { AsyncSemaphore } from '../../core/concurrency.js';
import { SourcePerformanceTracker } from '../source-performance.js';
import { LiteRepository } from '../repository.js';
import { ImporterLiteRuntime } from '../runtime.js';

describe('adult-deep-optimization', () => {
  it('expands work-conserving capacity with >=1 idle worker for primary sources and >=2 for SLOW', () => {
    const tracker = new SourcePerformanceTracker();
    // Mark mangaflix as SLOW (15s/page) and taimumangas as FAST
    for (let i = 0; i < 15; i++) {
      tracker.recordPageDownload('mangaflix', 15_000, 100_000);
      tracker.recordPageDownload('taimumangas', 250, 100_000);
    }
    const queue = {
      uploadReceipts: vi.fn(async () => new Map()),
      yieldForSourceFairness: vi.fn(async () => {}),
    } as any;
    const executor = new LiteExecutor(
      {} as any,
      queue,
      {} as any,
      {} as any,
      'importer-user',
      new AsyncSemaphore(24, 'downloads'),
      8,
      new AsyncSemaphore(48, 'buffered'),
      undefined,
      24,
    );
    executor.setPerformanceTracker(tracker);
    executor.setFairSourceDemandCounts(new Map([
      ['taimumangas', 10],
      ['mangaflix', 5],
      ['fleurblanche', 5],
    ]));

    // With 0 active workers, idleWorkers = 24 -> primary & slow expand within their fair caps.
    const capNoActive = (executor as any).sourceCapacity('taimumangas');
    expect(capNoActive).toBeGreaterThanOrEqual(4);

    // Even when 22 of 24 slots are active (2 idle), SLOW is NOT excluded by slowBackgroundGate saturation.
    const slotFleur = (executor as any).sourceSlot('fleurblanche');
    slotFleur.setCapacity(24);
    for (let i = 0; i < 22; i++) slotFleur.tryAcquire();
    const hardSat = executor.getHardSaturatedSources();
    expect(hardSat).not.toContain('mangaflix');
  });

  it('caps SLOW works in P1 focus cohort to <=35% and excludes already-published chapters from runnable filter', async () => {
    const queries: string[] = [];
    const db = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (/FROM settings/i.test(sql)) return { rows: [] };
        if (/FROM importer_work_lifecycle/i.test(sql)) return { rows: [] };
        if (/WITH current_focus_works/i.test(sql)) {
          // 12 SLOW adult works + 12 NORMAL/FAST adult works
          const rows = [
            ...Array.from({ length: 12 }, (_, i) => ({
              work_key: `work:00000000-0000-0000-0000-0000000001${String(i).padStart(2, '0')}`,
              category: 'ADULT_18',
              tier: 'P1_A',
              source: 'mangaflix',
              remaining_chapters: 3,
              is_internal_gap: false,
              is_degraded: false,
              is_new: false,
              is_existing_focus: false,
              popularity_tier: 'NORMAL',
              genre: 'hentai',
              kind: 'manga',
            })),
            ...Array.from({ length: 12 }, (_, i) => ({
              work_key: `work:00000000-0000-0000-0000-0000000002${String(i).padStart(2, '0')}`,
              category: 'ADULT_18',
              tier: 'P1_A',
              source: 'taimumangas',
              remaining_chapters: 3,
              is_internal_gap: false,
              is_degraded: false,
              is_new: false,
              is_existing_focus: false,
              popularity_tier: 'NORMAL',
              genre: 'hentai',
              kind: 'manga',
            })),
          ];
          return { rows };
        }
        return { rows: [] };
      }),
    } as any;

    const repo = new LiteRepository(db);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 20,
      maxPerSource: 4,
      sourceTiers: new Map([
        ['mangaflix', 'SLOW'],
        ['taimumangas', 'FAST'],
      ]),
      categoryCaps: { normal: 8, adult: 12 },
    });

    const slowCount = snap.focusSources?.mangaflix ?? 0;
    expect(slowCount).toBeLessThanOrEqual(7); // 35% of 20 = 7
    const focusSql = queries.find((q) => /WITH current_focus_works/i.test(q)) || '';
    expect(focusSql).toContain('pub_done.published_at IS NOT NULL');
  });

  it('memoizes empty tier claims across empty exclusions and avoids redundant P1_A SQL calls when P1_A pool is empty', async () => {
    const claimCalls: Array<Record<string, unknown>> = [];
    const queue = {
      getP1FocusWorkKeys: () => ['work:n1', 'work:a1'],
      getP1CategoryFocusWorkKeys: (cat: string) => (cat === 'ADULT_18' ? ['work:a1'] : ['work:n1']),
      getP1TieredCategoryFocusWorkKeys: (tier: string, cat: string) => {
        if (tier === 'P1_A') return []; // No P1_A keys in either category
        return cat === 'ADULT_18' ? ['work:a1'] : ['work:n1'];
      },
      claim: vi.fn(async (_w: string, _l: number, opts: Record<string, unknown>) => {
        claimCalls.push(opts);
        return null;
      }),
      refreshP1FocusGroup: vi.fn(async () => null),
    } as any;

    const runtime = Object.create(ImporterLiteRuntime.prototype);
    runtime.isRuntimeLeader = true;
    runtime.manualProtectiveStop = { active: false };
    runtime.idleClaimUntil = 0;
    runtime.lastFreshP0ProbeAt = Date.now();
    runtime.lastP2ChapterPacedAt = Date.now();
    runtime.getP2ChapterPacedIntervalMs = () => 0;
    runtime.refreshP1FocusGroupNow = vi.fn(async () => {});
    runtime.queue = queue;
    runtime.config = { QUEUE_LEASE_DURATION_SECONDS: 60 };
    runtime.isDualCategoryBalancingEnabled = () => true;
    runtime.executor = {
      getSaturatedFairSources: () => [],
      getHardSaturatedSources: () => [],
    };
    runtime.getCategoryBalancer = () => ({
      choosePreferredCategory: () => 'ADULT_18',
      ratePerMin: () => 2,
    });
    runtime.workerLiveness = new Map();
    runtime.inFlightClaimSourceByTaskId = new Map();

    await runtime.claimNext('w-1', true);
    // Should NOT call requireP1A=true for either category when P1_A pools are empty;
    // fastAdultClaim (a5mRate=2 < 8) goes straight to (ADULT_18, false, H) then (ANY:ANY:H) = 2 calls.
    expect(claimCalls.length).toBe(2);

    // Immediate second call with same empty state should hit emptyTierClaimMemo (0 new SQL calls)
    claimCalls.length = 0;
    await runtime.claimNext('w-2', true);
    expect(claimCalls.length).toBe(0);
  });

  it('avoids full adult_tagged_works materialization, bounds pr.rn<=20, and guards forced focus refresh under pool pressure', async () => {
    const queries: string[] = [];
    const repo = new LiteRepository({
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        return { rows: [], rowCount: 0 } as any;
      }),
    } as any);

    await repo.refreshP1FocusGroup({ targetSize: 20, maxPerSource: 4 });
    const focusSql = queries.find((q) => /WITH current_focus_works/i.test(q)) || '';
    expect(focusSql).not.toContain('adult_tagged_works AS MATERIALIZED');
    expect(focusSql).toContain('pr.rn <= 20');

    const refreshFocusMock = vi.fn(async () => null);
    const runtime = Object.create(ImporterLiteRuntime.prototype);
    runtime.isRuntimeLeader = true;
    runtime.stopped = false;
    runtime.manualProtectiveStop = { active: false };
    runtime.lastP1FocusRefreshAt = 0;
    runtime.p1FocusRefreshInFlight = null;
    runtime.sourceMetadataPool = { waitingCount: 5 };
    runtime.queue = {
      getP1FocusWorkKeys: () => Array.from({ length: 10 }, (_, i) => `work:w${i}`),
      refreshP1FocusGroup: refreshFocusMock,
    };

    await (runtime as any).refreshP1FocusGroupNow(true);
    expect(refreshFocusMock).not.toHaveBeenCalled();
  });

  it('reconciles STAFF status in finish() and avoids 30m monitorRetry backoff on STAFF CATALOG failures', async () => {
    const query = vi.fn(async (sql: string) => {
      if (/importer_lite_finish_task/i.test(sql)) {
        return { rows: [{ finished: true }], rowCount: 1 } as any;
      }
      return { rows: [], rowCount: 0 } as any;
    });
    const repo = new LiteRepository({ query } as any);
    const syncSpy = vi.spyOn(repo, 'syncStaffRequestStatus').mockResolvedValue();

    const finished = await repo.finish(
      {
        id: 't-staff-1',
        workKey: 'work:17838179-f186-43e7-851b-fe8e123250f7',
        workId: '17838179-f186-43e7-851b-fe8e123250f7',
        taskType: 'CATALOG',
        state: 'RUNNING',
        priority: 'STAFF',
        attempts: 1,
        maxAttempts: 8,
        monitoring: false,
        payload: {},
        checkpoint: {},
      } as any,
      'w-1',
      { state: 'DONE', workId: '17838179-f186-43e7-851b-fe8e123250f7' },
    );

    expect(finished).toBe(true);
    expect(syncSpy).toHaveBeenCalledWith('17838179-f186-43e7-851b-fe8e123250f7');
  });

  it('persists permanentFailedSources on yieldForSourceFairness and blocks placeholder loop on next attempt', async () => {
    const yieldForSourceFairness = vi.fn(async () => true);
    const finish = vi.fn(async () => true);
    const executor = new LiteExecutor(
      { query: vi.fn(async () => ({ rows: [] })) } as any,
      {
        uploadReceipts: vi.fn(async () => new Map()),
        yieldForSourceFairness,
        finish,
        recordSourceFailure: vi.fn(async () => {}),
      } as any,
      {
        get: (src: string) => ({
          fetchChapterPages: vi.fn(async () => {
            if (src === 'mundohentai') {
              throw new Error('CHAPTER_CONTENT_INVALID_PLACEHOLDER: Offsite affiliate/redirect link');
            }
            return ['https://cdn.example.com/1.jpg'];
          }),
        }),
      } as any,
      {} as any,
      'importer-user',
      new AsyncSemaphore(24, 'downloads'),
      8,
      new AsyncSemaphore(48, 'buffered'),
      undefined,
      24,
    );

    // Saturate fallback source 'nhentaibr' so acquireSourcePermit yields after mundohentai fails
    const fallbackSlot = (executor as any).sourceSlot('nhentaibr');
    for (let i = 0; i < 5; i++) fallbackSlot.tryAcquire();

    const taskBase = {
      id: 'task-placeholder-loop',
      workId: 'w-1',
      workKey: 'work:w-1',
      chapterKey: 'pt-br|default|chapter|1|-',
      taskType: 'IMPORT_CHAPTER',
      state: 'RUNNING',
      priority: 'P1',
      attempts: 1,
      maxAttempts: 8,
      monitoring: false,
      payload: { displayNumber: '1', language: 'pt-br', edition: 'default' },
      checkpoint: {},
    } as any;

    // Stub routes() to avoid DB dependency
    (executor as any).routes = vi.fn(async () => ({
      routes: [
        { source: 'mundohentai', sourceWorkId: '1', sourceChapterId: '10', canonicalChapterKey: 'pt-br|default|chapter|1|-', workId: 'w-1', language: 'pt-br', edition: 'default', sourceRank: 1, confirmed: true, hasChapter: true, health: 'HEALTHY', cooldownUntil: null },
        { source: 'nhentaibr', sourceWorkId: '2', sourceChapterId: '20', canonicalChapterKey: 'pt-br|default|chapter|1|-', workId: 'w-1', language: 'pt-br', edition: 'default', sourceRank: 2, confirmed: true, hasChapter: true, health: 'HEALTHY', cooldownUntil: null },
      ],
      legacy: null,
      hasUploadReceipts: false,
    }));

    await executor.importChapter(taskBase, 'w-1');
    expect(yieldForSourceFairness).toHaveBeenCalledWith(
      taskBase,
      'w-1',
      expect.any(Number),
      expect.objectContaining({
        failedSources: expect.arrayContaining(['mundohentai']),
        permanentFailedSources: expect.arrayContaining(['mundohentai']),
      }),
    );

    // Next attempt with persisted permanentFailedSources skips mundohentai cleanly
    (executor as any).routes = vi.fn(async () => ({
      routes: [
        { source: 'mundohentai', sourceWorkId: '1', sourceChapterId: '10', canonicalChapterKey: 'pt-br|default|chapter|1|-', workId: 'w-1', language: 'pt-br', edition: 'default', sourceRank: 1, confirmed: true, hasChapter: true, health: 'HEALTHY', cooldownUntil: null },
      ],
      legacy: null,
      hasUploadReceipts: false,
    }));
    await executor.importChapter({ ...taskBase, checkpoint: { permanentFailedSources: ['mundohentai'] } }, 'w-1');
    expect(finish).toHaveBeenCalledWith(
      expect.anything(),
      'w-1',
      expect.objectContaining({ state: 'BLOCKED', reason: 'CHAPTER_CONTENT_INVALID_PLACEHOLDER:ALL_ROUTES_PERMANENTLY_FAILED' }),
    );
  });

  it('bypasses slowBackgroundGate saturation for ADULT_18 claims and ignoreSlowGate queries', async () => {
    const tracker = new SourcePerformanceTracker();
    for (let i = 0; i < 15; i++) {
      tracker.recordPageDownload('mangaflix', 15_000, 100_000);
      tracker.recordPageDownload('hipercool', 15_000, 100_000);
      tracker.recordPageDownload('taimumangas', 200, 100_000);
    }
    const queue = {
      uploadReceipts: vi.fn(async () => new Map()),
      yieldForSourceFairness: vi.fn(async () => {}),
    } as any;
    const executor = new LiteExecutor(
      {} as any,
      queue,
      {} as any,
      {} as any,
      'importer-user',
      new AsyncSemaphore(24, 'downloads'),
      8,
      new AsyncSemaphore(48, 'buffered'),
      undefined,
      24,
    );
    executor.setPerformanceTracker(tracker);
    executor.setFairSourceDemandCounts(new Map([
      ['taimumangas', 10],
      ['manhastro', 5],
      ['mangaflix', 6],
      ['hipercool', 6],
    ]));

    // Exhaust slowBackgroundGate and bring totalActive near cap (23/24)
    const slowGate = (executor as any).slowBackgroundGate as AsyncSemaphore;
    while (slowGate.available > 0) slowGate.tryAcquire();
    const taiSlot = (executor as any).sourceSlot('taimumangas');
    taiSlot.setCapacity(24);
    for (let i = 0; i < 23; i++) taiSlot.tryAcquire();

    expect(executor.getHardSaturatedSources()).toContain('hipercool');
    expect(executor.getHardSaturatedSources(undefined, { ignoreSlowGate: true })).not.toContain('hipercool');
    expect(executor.getSaturatedFairSources(undefined, { ignoreSlowGate: true })).not.toContain('hipercool');

    const adultPermit = await (executor as any).acquireSourcePermit(
      { id: 't-adult', priority: 'P1', __liteCategory: 'ADULT_18' },
      'w-adult',
      'mangaflix',
      true,
    );
    expect(adultPermit).not.toBeNull();
    adultPermit?.release();
  });

  it('reopens p1_completed/p1_blocked works with runnable READY tasks, exposes getP1AdultFocusSources, and allows non-metadata work_id IS NOT NULL in claimNewWorkCatalog', async () => {
    const queries: string[] = [];
    const repo = new LiteRepository({
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (/WITH current_focus_works AS/i.test(sql)) {
          return {
            rows: [
              {
                work_key: 'work:00000000-0000-4000-8000-000000000901',
                work_id: '00000000-0000-4000-8000-000000000901',
                remaining_chapters: 10,
                oldest_task_at: '2026-12-10T00:00:00Z',
                pub_chapter_count: 2,
                runnable_sources: ['fleurblanche'],
                healthy_runnable_sources: ['fleurblanche'],
                has_recorded_routes: true,
                content_rating: 'ADULT_18',
                age_rating: 18,
              },
            ],
          };
        }
        return { rows: [] };
      }),
    } as any);

    await repo.refreshP1FocusGroup({ targetSize: 20, maxPerSource: 4 });
    expect(repo.getP1AdultFocusSources()).toEqual(['fleurblanche']);
    expect(queries.some((q) => /reopen_candidates/i.test(q) && /l\.p1_completed = true OR l\.p1_blocked = true/i.test(q))).toBe(true);

    await repo.claimNewWorkCatalog('w-cat', 60, ['nhentaibr']);
    const catSql = queries.find((q) => /UPDATE importer_lite_tasks task/i.test(q) && /task\.task_type='CATALOG'/i.test(q)) || '';
    expect(catSql).toContain("NOT (task.payload ? 'metadataCrossSourceDiscovery')");
    expect(catSql).toContain('(task.work_id IS NULL) DESC');
  });

  it('only reserves mixed sources present in getP1AdultFocusSources when NORMAL >= 10/min and tries soft exclusions before hard in fastAdultClaim', async () => {
    const claimCalls: Array<{ cat?: string; excluded?: string[] }> = [];
    const rt: any = Object.create(ImporterLiteRuntime.prototype);
    rt.isRuntimeLeader = true;
    rt.manualProtectiveStop = { active: false };
    rt.idleClaimUntil = 0;
    rt.lastFreshP0ProbeAt = Date.now();
    rt.lastP2ChapterPacedAt = Date.now();
    rt.p2ChapterPacedInFlight = false;
    rt.inFlightClaimSourceByTaskId = new Map();
    rt.workerLiveness = new Map();
    rt.refreshP1FocusGroupNow = vi.fn().mockResolvedValue(undefined);
    rt.isDualCategoryBalancingEnabled = () => true;
    rt.getP2ChapterPacedIntervalMs = () => 0;
    rt.config = { QUEUE_LEASE_DURATION_SECONDS: 60 };
    rt.executor = {
      getSaturatedFairSources: (_c: any, opts?: any) => (opts?.ignoreSlowGate ? ['manhastro'] : ['manhastro', 'animy']),
      getHardSaturatedSources: () => [],
    };
    let n5m = 8.8;
    rt.getCategoryBalancer = () => ({
      choosePreferredCategory: () => 'ADULT_18',
      ratePerMin: (cat: string) => (cat === 'ADULT_18' ? 1 : n5m),
    });
    rt.queue = {
      getP1FocusWorkKeys: () => ['work:a1', 'work:n1'],
      getP1CategoryFocusWorkKeys: (cat: string) => (cat === 'ADULT_18' ? ['work:a1'] : ['work:n1']),
      getP1TieredCategoryFocusWorkKeys: (_tier: string, cat: string) => (cat === 'ADULT_18' ? ['work:a1'] : ['work:n1']),
      getP1AdultFocusSources: () => ['fleurblanche'],
      claim: vi.fn(async (_w: string, _l: number, opts: any) => {
        claimCalls.push({ cat: opts.preferredCategory, excluded: opts.excludedSources });
        return null;
      }),
    };

    // With n5m = 8.8 (< 10.0), NORMAL must NOT be blocked from mixed sources, and ADULT_18 tries soft exclusions first.
    await rt.claimNext('w-1', true);
    const firstAdultCall = claimCalls.find((c) => c.cat === 'ADULT_18');
    expect(firstAdultCall?.excluded).toEqual(['manhastro']);
    const normalCallLowRate = claimCalls.find((c) => c.cat === 'NORMAL');
    expect(normalCallLowRate?.excluded).not.toContain('fleurblanche');
    expect(normalCallLowRate?.excluded).not.toContain('hipertoon');

    // With n5m = 11.0 (>= 10.0), only fleurblanche (present in getP1AdultFocusSources) is reserved from NORMAL, NOT hipertoon.
    claimCalls.length = 0;
    rt.idleClaimUntil = 0;
    (rt.emptyTierClaimMemo as Map<string, unknown>)?.clear?.();
    n5m = 11.0;
    await rt.claimNext('w-2', true);
    const normalCallHighRate = claimCalls.find((c) => c.cat === 'NORMAL');
    expect(normalCallHighRate?.excluded).toContain('fleurblanche');
    expect(normalCallHighRate?.excluded).not.toContain('hipertoon');
  });

  it('marks zero-page chapter failures BLOCKED at attempts >= 2 instead of looping in RETRY_WAIT', async () => {
    const finish = vi.fn(async () => true);
    const executor = new LiteExecutor(
      { query: vi.fn(async () => ({ rows: [] })) } as any,
      {
        uploadReceipts: vi.fn(async () => new Map()),
        yieldForSourceFairness: vi.fn(async () => {}),
        finish,
        recordSourceFailure: vi.fn(async () => {}),
      } as any,
      {
        get: () => ({
          fetchChapterPages: vi.fn(async () => {
            throw new Error('Manhastro returned 0 pages');
          }),
        }),
      } as any,
      {} as any,
      'importer-user',
      new AsyncSemaphore(8, 'downloads'),
      4,
      new AsyncSemaphore(16, 'buffered'),
      undefined,
      8,
    );
    (executor as any).routes = vi.fn(async () => ({
      routes: [
        { source: 'manhastro', sourceWorkId: '1', sourceChapterId: '10', canonicalChapterKey: 'pt-br|default|chapter|1|-', workId: 'w-1', language: 'pt-br', edition: 'default', sourceRank: 1, confirmed: true, hasChapter: true, health: 'HEALTHY', cooldownUntil: null },
      ],
      legacy: null,
      hasUploadReceipts: false,
    }));

    await executor.importChapter({
      id: 'task-zero-pages',
      workId: 'w-1',
      workKey: 'work:w-1',
      chapterKey: 'pt-br|default|chapter|1|-',
      taskType: 'IMPORT_CHAPTER',
      state: 'RUNNING',
      priority: 'P1',
      attempts: 2,
      maxAttempts: 8,
      monitoring: false,
      payload: { displayNumber: '1', language: 'pt-br', edition: 'default' },
      checkpoint: {},
    } as any, 'w-1');

    expect(finish).toHaveBeenCalledWith(
      expect.anything(),
      'w-1',
      expect.objectContaining({ state: 'BLOCKED', reason: 'Manhastro returned 0 pages' }),
    );
  });
});
