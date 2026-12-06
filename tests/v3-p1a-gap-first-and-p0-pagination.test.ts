import { describe, expect, it, vi } from 'vitest';
import { LiteRepository } from '../src/lite/repository.js';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';
import { canonicalChapterKey, chapterOrderKey } from '../src/lite/chapter-identity.js';
import { P0CycleCoordinator, InMemoryP0CyclePersistence, SourceCatalogMatcher } from '../src/lite/p0-cycle-coordinator.js';

describe('Requisito 35 (P1-A Lacunas Primeiro + Ordem Canônica) & Cobertura P0 Paginada', () => {
  it('scens 1-5 & 15: prioritizes fragmented P1-A internal-gap works strictly ahead of P1-B empty works across both categories at scale', async () => {
    const dbRows: any[] = [];
    // 2000 empty P1-B works competing for workers
    for (let i = 0; i < 60; i++) {
      dbRows.push({
        work_key: `work:empty-n-${i}`,
        work_id: `b0000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        runnable_sources: ['mangaflix'],
        healthy_runnable_sources: ['mangaflix'],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'GENERAL',
        age_rating: 12,
        genres: ['acao'],
        remaining_chapters: 1, // Even 1-chapter empty works must lose to P1-A gap works!
        pub_chapter_count: 0,
        max_pub_order_key: null,
        min_ready_order_key: chapterOrderKey({ displayNumber: '1' }),
        has_adult_only_source: false,
        oldest_task_at: new Date(Date.now() - 86_400_000),
      });
    }
    // Fragmented work `0, 1, 2, 9, 10, 22, 23` with gaps 3..8 and 11..21
    dbRows.push({
      work_key: 'work:frag-normal',
      work_id: 'a0000000-0000-4000-8000-000000000001',
      runnable_sources: ['nexus', 'taimumangas'],
      healthy_runnable_sources: ['nexus', 'taimumangas'],
      has_recorded_routes: true,
      work_kind: 'MANHWA',
      content_rating: 'GENERAL',
      age_rating: 12,
      genres: ['acao', 'fantasia'],
      remaining_chapters: 17, // 3..8 + 11..21
      pub_chapter_count: 7,
      max_pub_order_key: chapterOrderKey({ displayNumber: '23' }),
      min_ready_order_key: chapterOrderKey({ displayNumber: '3' }),
      has_adult_only_source: false,
      oldest_task_at: new Date(Date.now() - 3_600_000),
    });
    // Adult fragmented internal gap work
    dbRows.push({
      work_key: 'work:frag-adult',
      work_id: 'a1000000-0000-4000-8000-000000000001',
      runnable_sources: ['hanamiheaven', 'instahentai'],
      healthy_runnable_sources: ['hanamiheaven', 'instahentai'],
      has_recorded_routes: true,
      work_kind: 'MANGA',
      content_rating: 'ADULT_18',
      age_rating: 18,
      genres: ['hentai', 'romance'],
      remaining_chapters: 12,
      pub_chapter_count: 10,
      max_pub_order_key: chapterOrderKey({ displayNumber: '20' }),
      min_ready_order_key: chapterOrderKey({ displayNumber: '4' }),
      has_adult_only_source: true,
      oldest_task_at: new Date(Date.now() - 1_800_000),
    });
    // Trailing P1-A work (existing chapters, no internal gap)
    dbRows.push({
      work_key: 'work:tail-normal',
      work_id: 'a2000000-0000-4000-8000-000000000001',
      runnable_sources: ['mangaflix'],
      healthy_runnable_sources: ['mangaflix'],
      has_recorded_routes: true,
      work_kind: 'MANHWA',
      content_rating: 'GENERAL',
      age_rating: 12,
      genres: ['aventura'],
      remaining_chapters: 2,
      pub_chapter_count: 20,
      max_pub_order_key: chapterOrderKey({ displayNumber: '20' }),
      min_ready_order_key: chapterOrderKey({ displayNumber: '21' }),
      has_adult_only_source: false,
      oldest_task_at: new Date(Date.now() - 1_000_000),
    });

    const repo = new LiteRepository({
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('candidate_normal_works') && sql.includes('pub_stats')) {
          return { rows: dbRows };
        }
        return { rows: [] };
      }),
    } as any);

    const snap = await repo.refreshP1FocusGroup({ targetSize: 10 });
    expect(repo.getP1TieredCategoryFocusWorkKeys('P1_A', 'NORMAL')[0]).toBe('work:frag-normal');
    expect(repo.getP1TieredCategoryFocusWorkKeys('P1_A', 'ADULT_18')[0]).toBe('work:frag-adult');
    const p1BNormal = repo.getP1TieredCategoryFocusWorkKeys('P1_B', 'NORMAL');
    expect(p1BNormal.length).toBeGreaterThanOrEqual(5);
    expect(p1BNormal.length).toBeLessThanOrEqual(10);
    expect(snap.focusWorkKeys.length).toBeLessThanOrEqual(10);
    expect(p1BNormal.every((k) => k.startsWith('work:empty-n-'))).toBe(true);
    expect(snap.p1AGapPoolSizeNormal).toBe(2);
    expect(snap.p1AGapPoolSizeAdult).toBe(1);
    expect(snap.p1AInternalGapWorksInFocus).toBe(2);

    // Runtime claimNext MUST strictly pass P1-A pool first and NEVER touch P1-B while P1-A is ready!
    const rt: any = Object.create(ImporterLiteRuntime.prototype);
    rt.isRuntimeLeader = true;
    rt.manualProtectiveStop = { active: false };
    rt.idleClaimUntil = 0;
    rt.p1ClaimCounter = 0;
    rt.fairDemandImportPriority = null;
    rt.lastClaimFilteredByExclusions = false;
    rt.refreshP1FocusGroupNow = vi.fn().mockResolvedValue(undefined);
    rt.refreshSourceFairness = vi.fn().mockResolvedValue(false);
    rt.claimGate = { runExclusive: async (fn: any) => fn() };
    rt.config = { QUEUE_LEASE_DURATION_SECONDS: 300 };
    rt.executor = { getSaturatedFairSources: () => [], getHardSaturatedSources: () => [] };

    const claimedCalls: any[] = [];
    rt.queue = Object.assign(repo, {
      claim: vi.fn().mockImplementation(async (_w: string, _l: number, opts: any) => {
        claimedCalls.push(opts);
        // Simulate returning chapter 3 from fragmented work first!
        if (opts.focusWorkKeys?.includes('work:frag-normal') || opts.focusWorkKeys?.includes('work:frag-adult')) {
          return {
            id: 't-gap-3',
            taskType: 'IMPORT_CHAPTER',
            priority: 'P1',
            workId: 'a0000000-0000-4000-8000-000000000001',
            workKey: 'work:frag-normal',
            chapterKey: canonicalChapterKey({ displayNumber: '3', language: 'pt-br', edition: 'default' }),
            payload: { orderKey: chapterOrderKey({ displayNumber: '3' }), displayNumber: '3' },
          };
        }
        return null;
      }),
    });

    const firstTask = await rt.claimNext('worker-1', false);
    expect(firstTask?.id).toBe('t-gap-3');
    expect(claimedCalls).toHaveLength(1);
    // B-097: one non-strict focus claim roundtrip; P1-A ordering comes from focusWorkKeys (f181a188 #1057).
    expect(claimedCalls[0].strictFocus).toBe(false);
    expect(claimedCalls[0].focusWorkKeys).not.toContain('work:empty-n-0');
    expect(repo.getP1FocusGroupSnapshot().p1AClaims).toBe(1);
    expect(repo.getP1FocusGroupSnapshot().p1BClaims).toBe(0);
  });

  it('scens 6-14: ordered chapter key normalization, non-blocking blocked gap, strict P1-A barrier blocking P1-B, and P1-B only when P1-A pool is empty', async () => {
    // Canonical ordering invariants: 0 < 2 < 2.5 < 2.10 < 3 < 8.5 (special) < 9 < 11 < 21
    const seq = ['21', '11', '2', '9', '3', '2.10', '2.5', '0'].map((n) => ({
      n,
      k: chapterOrderKey({ displayNumber: n }),
    }));
    seq.push({ n: '8.5-extra', k: chapterOrderKey({ displayNumber: '8.5', kind: 'special', title: 'Extra' }) });
    seq.sort((a, b) => a.k.localeCompare(b.k));
    expect(seq.map((x) => x.n)).toEqual(['0', '2', '2.10', '2.5', '3', '8.5-extra', '9', '11', '21']);

    // enqueue() automatically populates missing orderKey so no task bypasses canonical sort in PostgreSQL
    const capturedParams: any[] = [];
    const clientMock = {
      query: vi.fn().mockImplementation(async (sql: string, params?: any[]) => {
        if (sql.includes('INSERT INTO importer_lite_tasks')) {
          capturedParams.push(params);
          return {
            rowCount: 1,
            rows: [{
              id: 't-ord',
              task_type: 'IMPORT_CHAPTER',
              work_id: 'w-1',
              work_key: 'work:w-1',
              chapter_key: params?.[3],
              priority: 2,
              base_priority: 2,
              state: 'READY',
              idempotency_key: 'idem-1',
              next_run_at: new Date(),
              attempts: 0,
              max_attempts: 8,
              payload: JSON.parse(params?.[9] || '{}'),
              checkpoint: {},
              monitoring: false,
              created_at: new Date(),
              updated_at: new Date(),
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      }),
      release: vi.fn(),
    };
    const repo = new LiteRepository({
      connect: vi.fn().mockResolvedValue(clientMock),
      query: vi.fn().mockResolvedValue({ rows: [] }),
    } as any);

    await repo.enqueue({
      taskType: 'IMPORT_CHAPTER',
      workId: '00000000-0000-4000-8000-000000000001',
      workKey: 'work:00000000-0000-4000-8000-000000000001',
      chapterKey: canonicalChapterKey({ displayNumber: '7', language: 'pt-br', edition: 'default' }),
      priority: 'P1',
      idempotencyKey: 'idem-7',
      payload: { displayNumber: '7', source: 'fonte-b' },
    });
    const insertedPayload = JSON.parse(capturedParams[0][9]);
    expect(insertedPayload.orderKey).toBe(chapterOrderKey({ displayNumber: '7' }));

    // Requisito 35 as of 0a8fec0b (#1058): within a category P1-A is ALWAYS tried first (requireP1A=true); only when that
    // claim returns null (blocked gap / saturated) may the same category's P1-B run. See seg01 'claims ADULT_18 P1-B ahead of...'. (B-097)
    const rt: any = Object.create(ImporterLiteRuntime.prototype);
    rt.isRuntimeLeader = true;
    rt.manualProtectiveStop = { active: false };
    rt.idleClaimUntil = 0;
    rt.lastP1FocusRefreshAt = Date.now();
    rt.p1ClaimCounter = 0;
    rt.lastClaimFilteredByExclusions = false;
    rt.refreshP1FocusGroupNow = vi.fn().mockResolvedValue(undefined);
    rt.refreshSourceFairness = vi.fn().mockResolvedValue(false);
    rt.claimGate = { runExclusive: async (fn: any) => fn() };
    rt.config = { QUEUE_LEASE_DURATION_SECONDS: 300 };
    rt.executor = { getSaturatedFairSources: () => ['saturated-src'], getHardSaturatedSources: () => [] };
    let p1ANow: string[] = ['work:blocked-gap-1'];
    rt.queue = {
      claim: vi.fn().mockImplementation(async (_w: string, _l: number, opts: any) => {
        // work:empty-1 is P1-B: the claim SQL never returns it under requireP1A=true.
        if (opts.requireP1A !== true && opts.focusWorkKeys?.includes('work:empty-1')) {
          return {
            id: 't-empty-1',
            taskType: 'IMPORT_CHAPTER',
            priority: 'P1',
            workId: 'e-1',
            workKey: 'work:empty-1',
            payload: { displayNumber: '1', source: 'mangaflix' },
          };
        }
        return null;
      }),
      getP1FocusWorkKeys: () => [...p1ANow, 'work:empty-1'],
      getP1TieredCategoryFocusWorkKeys: (tier: string, cat: string) => {
        if (tier === 'P1_A' && cat === 'NORMAL') return p1ANow;
        if (tier === 'P1_B' && cat === 'NORMAL') return ['work:empty-1'];
        return [];
      },
      recordP1TierClaim: vi.fn(),
    };

    const callOrder = () => rt.queue.claim.mock.calls.map((c: any[]) => c[2]);
    const blockedTask = await rt.claimNext('worker-2', false);
    expect(blockedTask?.id).toBe('t-empty-1');
    const calls = callOrder();
    expect(calls[0]).toMatchObject({ focusWorkKeys: ['work:blocked-gap-1'], requireP1A: true, preferredCategory: 'NORMAL' });
    const firstP1B = calls.findIndex((o: any) => o.requireP1A === false);
    expect(firstP1B).toBeGreaterThan(0);
    expect(calls.slice(0, firstP1B).every((o: any) => o.requireP1A === true)).toBe(true);
    expect(calls[firstP1B]).toMatchObject({ focusWorkKeys: ['work:empty-1'], requireP1A: false });

    // Once P1-A pool becomes empty, P1-B is still admitted from the P1-B focus keys.
    p1ANow = [];
    rt.emptyTierClaimMemo?.clear();
    rt.queue.claim.mockClear();
    const p1bTask = await rt.claimNext('worker-2', false);
    expect(p1bTask?.id).toBe('t-empty-1');
    expect(callOrder().at(-1)).toMatchObject({ focusWorkKeys: ['work:empty-1'], requireP1A: false });
  });

  it('runP0CycleTurn traverses multi-page cursors and only claims isFullCatalog=true when sweep finishes from cursor=null', async () => {
    const rt: any = Object.create(ImporterLiteRuntime.prototype);
    rt.stopped = false;
    rt.isRuntimeLeader = true;
    rt.manualProtectiveStop = { active: false };
    rt.shouldPauseLowPriorityMetadata = () => false;
    rt.p0CycleRunnerGate = { tryAcquire: () => true, release: vi.fn() };
    rt.sourceRateLimiter = { acquire: vi.fn().mockResolvedValue(undefined) };
    rt.config = { SOURCE_OPERATION_TIMEOUT_MS: 5_000 };
    rt.logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    rt.p0CycleSourceIndex = 0;

    const coordinator = new P0CycleCoordinator({
      persistence: new InMemoryP0CyclePersistence(),
      matcher: new SourceCatalogMatcher([{ id: 'w-solo', title: 'Solo Leveling', slug: 'solo-leveling' }]),
      expectedSources: ['fonte-a', 'fonte-y'],
    });
    const spyCatalog = vi.spyOn(coordinator, 'recordSourceCatalog');
    rt.initP0CycleCoordinator = vi.fn().mockResolvedValue(coordinator);

    // Source A has 2 pages -> exhausts completely from cursor=null (isFullCatalog=true)
    // Source Y has 4 pages (exceeds maxPages=3) -> stops at page 3 with cursor saved (isFullCatalog=false = honest!)
    const fetchA = vi.fn()
      .mockResolvedValueOnce({ works: [{ sourceWorkId: 'a1', title: 'Solo Leveling', slug: 'solo-leveling' }], nextCursor: 'p2' })
      .mockResolvedValueOnce({ works: [{ sourceWorkId: 'a2', title: 'Other', slug: 'other' }], nextCursor: null });
    const fetchY = vi.fn()
      .mockResolvedValueOnce({ works: [{ sourceWorkId: 'y1', title: 'Solo Leveling', slug: 'solo-leveling' }], nextCursor: 'c2' })
      .mockResolvedValueOnce({ works: [{ sourceWorkId: 'y2', title: 'Y2', slug: 'y2' }], nextCursor: 'c3' })
      .mockResolvedValueOnce({ works: [{ sourceWorkId: 'y3', title: 'Y3', slug: 'y3' }], nextCursor: 'c4' });

    rt.registry = {
      get: (id: string) => id === 'fonte-a'
        ? { id: 'fonte-a', baseUrl: 'https://a.example', fetchUpdatedWorks: fetchA }
        : { id: 'fonte-y', baseUrl: 'https://y.example', fetchUpdatedWorks: fetchY },
      getAll: () => [{ id: 'fonte-a' }, { id: 'fonte-y' }],
    };
    const enrolledCalls: any[] = [];
    const wokenCalls: any[] = [];
    rt.queue = {
      enabledSources: async () => ['fonte-a', 'fonte-y'],
      sourcePolicy: async () => ({ runnable: true, status: 'ACTIVE' }),
      enrollConfirmedP0Mappings: vi.fn().mockImplementation(async (wId, maps) => {
        enrolledCalls.push({ wId, maps });
        return maps.length;
      }),
      wakeP0MonitorsForSourceWorks: vi.fn().mockImplementation(async (src, pairs) => {
        wokenCalls.push({ src, pairs });
        return pairs.length;
      }),
    };
    rt.pool = null;

    await rt.runP0CycleTurn(); // processes fonte-a (2 pages -> full)
    await rt.runP0CycleTurn(); // processes fonte-y (3 pages, stops with nextCursor=c4 -> partial!)

    expect(fetchA).toHaveBeenCalledTimes(2);
    expect(fetchY).toHaveBeenCalledTimes(3);
    expect(spyCatalog.mock.calls[0][2]).toEqual({ isFullCatalog: true });
    expect(spyCatalog.mock.calls[1][2]).toEqual({ isFullCatalog: false });
    expect(rt.p0SourceCursors.get('fonte-y')).toBe('c4');
    expect(enrolledCalls.length).toBeGreaterThanOrEqual(2);
    expect(wokenCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('short-circuits canonical chapters already published in chapters without downloading pages or inflating onChapterPublished', async () => {
    const { LiteExecutor } = await import('../src/lite/executor.js');
    const publishedAt = new Date('2026-11-15T10:00:00Z');
    const queriedSqls: string[] = [];
    const mockDb = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        queriedSqls.push(sql);
        if (sql.includes('FROM importer_lite_chapter_sources s')) {
          return {
            rows: [{
              source: 'mangaflix',
              source_work_id: 'sw-1',
              source_chapter_id: 'sc-1',
              canonical_chapter_key: 'pt-br|default|chapter|15|-',
              work_id: '11111111-1111-4111-8111-111111111111',
              language: 'pt-br',
              edition: 'default',
              source_rank: 1,
              confirmed: true,
              has_chapter: true,
              created_at: new Date(),
              health: 'HEALTHY',
              cooldown_until: null,
              enabled: true,
              status: 'ACTIVE',
              source_cooldown: null,
              chapter_ingestion_enabled: true,
              legacy_chapter_id: '22222222-2222-4222-8222-222222222222',
              legacy_published_at: publishedAt,
              has_upload_receipts: false,
            }],
          };
        }
        return { rows: [] };
      }),
      connect: vi.fn().mockResolvedValue({
        query: vi.fn().mockImplementation(async (sql: string) => {
          if (sql.includes('INSERT INTO importer_lite_chapters')) {
            return { rows: [{ chapter_id: '22222222-2222-4222-8222-222222222222' }] };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      }),
    };
    const finishMock = vi.fn().mockResolvedValue(undefined);
    const mockQueue: any = {
      finish: finishMock,
    };
    const fetchChapterPagesMock = vi.fn();
    const mockRegistry: any = {
      get: () => ({ fetchChapterPages: fetchChapterPagesMock }),
    };
    const onPublishedMock = vi.fn();
    const exec = new LiteExecutor(
      mockDb as any,
      mockQueue,
      mockRegistry,
      {} as any,
      'importer-user-1',
      { capacity: 12 } as any,
    );
    exec.setOnChapterPublished(onPublishedMock);

    await exec.importChapter({
      id: 'task-dup-15',
      taskType: 'IMPORT_CHAPTER',
      priority: 'P1',
      basePriority: 'P1',
      state: 'RUNNING',
      idempotencyKey: 'lite:chapter:11111111-1111-4111-8111-111111111111:pt-br|default|chapter|15|-',
      workId: '11111111-1111-4111-8111-111111111111',
      workKey: 'work:11111111-1111-4111-8111-111111111111',
      chapterKey: 'pt-br|default|chapter|15|-',
      attempts: 1,
      maxAttempts: 8,
      nextRunAt: new Date(),
      leaseOwner: 'w-1',
      leaseUntil: new Date(Date.now() + 60_000),
      monitoring: false,
      payload: { displayNumber: '15', language: 'pt-br', edition: 'default' },
      checkpoint: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any, 'w-1', { inlinePublish: true });

    expect(queriedSqls[0]).toContain('LEFT JOIN LATERAL');
    expect(queriedSqls[0]).toContain('cc.published_at IS NOT NULL');
    expect(queriedSqls[0]).toContain('EXISTS (SELECT 1 FROM pages pg_chk WHERE pg_chk.chapter_id=cc.id)');
    expect(fetchChapterPagesMock).not.toHaveBeenCalled();
    expect(onPublishedMock).not.toHaveBeenCalled();
    expect(finishMock).toHaveBeenCalledWith(expect.anything(), 'w-1', expect.objectContaining({
      state: 'DONE',
      checkpoint: expect.objectContaining({
        chapterId: '22222222-2222-4222-8222-222222222222',
        legacyPublishedReuse: true,
      }),
    }));
  });

  it('enforces durable P2 -> P1 -> P0 lifecycle, rejects false completion on deferred/blocked sources, and never returns P0_ACTIVE works to P1', async () => {
    const lifecycleWrites: Array<{ sql: string; params: any[] }> = [];
    let currentProbeRow: any = {
      active_p1_cnt: 0,
      blocked_p1_cnt: 1,
      pub_cnt: 10,
      missing_pages_cnt: 0,
      max_disp: '10',
      enabled_sources_cnt: 43,
      mapped_sources: ['nexus'],
      cs_state: 'DONE',
      cs_checkpoint: { coverage: 'CROSS_SOURCE_PROBES_COMPLETE', checkedSources: ['nexus'], deferredSources: [] },
    };

    const repo = new LiteRepository({
      query: vi.fn().mockImplementation(async (sql: string, params: any[] = []) => {
        if (sql.includes('INSERT INTO public.importer_work_lifecycle') || sql.includes('UPDATE public.importer_work_lifecycle') || sql.includes('INSERT INTO importer_lite_tasks')) {
          lifecycleWrites.push({ sql, params });
        }
        if (sql.includes('SELECT p1_completed FROM public.importer_work_lifecycle')) {
          return { rows: [{ p1_completed: true }] };
        }
        if (sql.includes('active_p1_cnt') && sql.includes('blocked_p1_cnt')) {
          return { rows: [currentProbeRow] };
        }
        return { rows: [] };
      }),
    } as any);

    const wId = '33333333-3333-4333-8333-333333333333';
    await repo.markWorkP2Completed(wId, { source: 'nexus' });
    expect(lifecycleWrites.some((w) => w.sql.includes("'P1_ACTIVE'") && w.params[0] === wId)).toBe(true);
    expect(await repo.isWorkP1Completed(wId)).toBe(true);

    // 1. Blocked chapter tasks -> P1_BLOCKED (never P1_COMPLETED)
    expect(await repo.reconcileP1CohortWorkLifecycle(wId)).toBe('P1_BLOCKED');
    expect(lifecycleWrites.at(-1)?.sql).toContain("'P1_BLOCKED'");
    expect(lifecycleWrites.at(-1)?.params[1]).toBe('BLOCKED_CHAPTER_TASKS');

    // 2. Partial/deferred 43-source probe -> P1_BLOCKED (never false completion)
    currentProbeRow = {
      ...currentProbeRow,
      blocked_p1_cnt: 0,
      cs_checkpoint: { coverage: 'CROSS_SOURCE_PROBES_COMPLETE', checkedSources: Array(42).fill('s'), deferredSources: ['taimumangas'] },
    };
    expect(await repo.reconcileP1CohortWorkLifecycle(wId)).toBe('P1_BLOCKED');
    expect(lifecycleWrites.at(-1)?.params[1]).toBe('PARTIAL_43_SOURCE_COVERAGE_DEFERRED');

    // 3. Zero active/blocked tasks, zero missing pages, complete 43-source probes -> P1_COMPLETED + P0_ACTIVE
    currentProbeRow = {
      ...currentProbeRow,
      cs_checkpoint: { coverage: 'CROSS_SOURCE_PROBES_COMPLETE', checkedSources: Array(43).fill('s'), matchedSources: ['nexus'], deferredSources: [] },
    };
    expect(await repo.reconcileP1CohortWorkLifecycle(wId)).toBe('P1_COMPLETED');
    expect(lifecycleWrites.some((w) => w.sql.includes("'P0_ACTIVE'") && w.sql.includes('VERIFIED_COMPLETE_43_SOURCES_ZERO_GAPS'))).toBe(true);
    expect(lifecycleWrites.some((w) => w.sql.includes('nox-sql:p0-monitor-enroll'))).toBe(true);

    // 4. Audited manual reopen resets p1_completed=false with note
    await repo.reopenWorkP1WithAudit(wId, 'Verified late source gap', 'auditor');
    expect(lifecycleWrites.at(-1)?.sql).toContain('p1_completed = false');
    expect(lifecycleWrites.at(-1)?.params[1]).toBe('[auditor] Verified late source gap');

    // 5. Runtime catalog() on P0_ACTIVE (isWorkP1Completed=true) keeps ALL >3 frontier updates & late gaps in P0
    const rt: any = Object.create(ImporterLiteRuntime.prototype);
    const enqueuedBatches: any[][] = [];
    rt.config = { SOURCE_OPERATION_TIMEOUT_MS: 5_000, CATALOG_MONITOR_DELAY_MS: 60_000 };
    rt.logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    rt.p2SubordinationState = { subordinated: false };
    rt.activeP2PacedTurn = false;
    rt.sourcePerformance = { recordSuccess: vi.fn() };
    rt.sourceRateLimiter = { acquire: vi.fn().mockResolvedValue(undefined) };
    rt.mediocrePreferred = false;
    rt.monitorSqlQueue = () => rt.queue;
    rt.monitorFinishBatcher = { submit: vi.fn().mockResolvedValue(undefined) };
    rt.registry = {
      get: () => ({
        fetchWorkSnapshot: async () => ({
          details: { title: 'Completed Work', slug: 'completed-work', status: 'ONGOING', language: 'pt-BR', edition: 'default' },
          chapters: [
            { sourceChapterId: 'c50', number: 50, displayNumber: '50', title: 'Late Alt Source Gap' },
            { sourceChapterId: 'c101', number: 101, displayNumber: '101', title: '' },
            { sourceChapterId: 'c102', number: 102, displayNumber: '102', title: '' },
            { sourceChapterId: 'c103', number: 103, displayNumber: '103', title: '' },
            { sourceChapterId: 'c104', number: 104, displayNumber: '104', title: '' },
          ],
        }),
      }),
    };
    rt.dedupe = {
      resolveWork: async () => ({ workId: wId, status: 'EXISTING_WORK' }),
    };
    rt.queue = {
      sourcePolicy: vi.fn().mockResolvedValue({
        runnable: true,
        enabled: true,
        status: 'ACTIVE',
        health: 'HEALTHY',
        chapterIngestionEnabled: true,
        syncIntervalMs: 60_000,
      }),
      recordSourceMetadataEnrichment: vi.fn().mockResolvedValue(undefined),
      isWorkP1Completed: vi.fn().mockResolvedValue(true),
      markWorkP2Completed: vi.fn(),
      hasPendingWorkChapterBacklog: vi.fn().mockResolvedValue(false),
      workPresentationReady: vi.fn().mockResolvedValue(true),
      enqueueMany: vi.fn().mockImplementation(async (items: any[]) => {
        enqueuedBatches.push(items);
        return { insertedKeys: new Set(items.map((i) => i.idempotencyKey)) };
      }),
      wakeCatalogBlocked: vi.fn().mockResolvedValue(0),
      finish: vi.fn().mockResolvedValue(undefined),
      recordSourceSuccess: vi.fn().mockResolvedValue(undefined),
      recordSourceFailure: vi.fn().mockResolvedValue(undefined),
    };
    rt.getAvailablePool = () => ({
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('max(order_key)')) {
          return { rows: [{ order_key: chapterOrderKey({ displayNumber: '100' }) }] };
        }
        return { rows: [] };
      }),
    });
    rt.legacyPublishedChapterMap = async () => new Map();
    rt.legacyPublishedWholeNumberMap = async () => new Map();
    rt.upsertChapterSources = async () => {};
    rt.upsertLegacyChapterMappings = async () => {};
    rt.monitorIntervalMs = () => 60_000;
    rt.successfulMonitorCheckpoint = () => ({});

    await rt.catalog({
      id: 'cat-p0-active',
      taskType: 'CATALOG',
      priority: 'P0',
      basePriority: 'P0',
      state: 'RUNNING',
      idempotencyKey: `cat:${wId}`,
      workId: wId,
      workKey: `work:${wId}`,
      monitoring: true,
      attempts: 1,
      maxAttempts: 8,
      payload: { source: 'nexus', sourceWorkId: '44444444-4444-4444-8444-444444444444' },
      checkpoint: {},
    } as any, 'w-p0');

    expect(rt.queue.recordSourceFailure.mock.calls).toEqual([]);
    expect(enqueuedBatches).toHaveLength(1);
    expect(enqueuedBatches[0]).toHaveLength(5);
    expect(enqueuedBatches[0].every((item) => item.priority === 'P0')).toBe(true);
    expect(rt.queue.markWorkP2Completed).not.toHaveBeenCalled();
  });
});
