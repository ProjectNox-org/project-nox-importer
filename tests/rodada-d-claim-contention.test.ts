import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';

function createBareRuntime() {
  const rt: any = Object.create(ImporterLiteRuntime.prototype);
  rt.isRuntimeLeader = true;
  rt.manualProtectiveStop = { active: false };
  rt.idleClaimUntil = 0;
  rt.lastP1FocusRefreshAt = Date.now();
  rt.p1ClaimCounter = 0;
  rt.fairDemandImportPriority = 2;
  rt.lastFreshP0ProbeAt = Date.now();
  rt.lastP2ChapterPacedAt = Date.now();
  rt.p2ChapterPacedInFlight = false;
  rt.inFlightClaimSourceByTaskId = new Map();
  rt.workerLiveness = new Map();
  rt.refreshP1FocusGroupNow = vi.fn().mockResolvedValue(undefined);
  rt.refreshSourceFairness = vi.fn().mockResolvedValue(false);
  rt.isDualCategoryBalancingEnabled = () => true;
  rt.getP2ChapterPacedIntervalMs = () => 0;
  rt.shouldPauseLowPriorityMetadata = () => false;
  rt.claimGate = { runExclusive: async (fn: any) => fn() };
  rt.chapterAdmissionGate = { available: 10 };
  rt.config = { QUEUE_LEASE_DURATION_SECONDS: 300 };
  return rt;
}

describe('Rodada D CLAIM contention & memoization regressions', () => {
  it('subset-aware emptyTierClaimMemo prevents redundant SQL calls when excludedSources grows, and invalidates when a source frees up', async () => {
    const rt = createBareRuntime();
    let saturated = ['src-a', 'src-b'];
    let hardSaturated = ['src-a'];
    rt.executor = {
      getSaturatedFairSources: () => saturated,
      getHardSaturatedSources: () => hardSaturated,
    };
    rt.getCategoryBalancer = () => ({
      choosePreferredCategory: () => 'ADULT_18',
      ratePerMin: () => 5,
    });

    const claimCalls: Array<{ cat?: string; requireP1A?: boolean; excluded?: string[] }> = [];
    let allowAdultP1AClaim = false;
    rt.queue = {
      claim: vi.fn().mockImplementation(async (_w: string, _l: number, opts: any) => {
        claimCalls.push({
          cat: opts.preferredCategory,
          requireP1A: opts.requireP1A,
          excluded: opts.excludedSources,
        });
        if (allowAdultP1AClaim && opts.preferredCategory === 'ADULT_18' && opts.requireP1A) {
          return {
            id: 't-adult-1',
            taskType: 'IMPORT_CHAPTER',
            priority: 'P1',
            workId: 'w-adult-1',
            workKey: 'work:adult-1',
            payload: { source: 'src-a' },
          };
        }
        return null;
      }),
      getP1FocusWorkKeys: () => ['work:adult-1', 'work:normal-1'],
      getP1CategoryFocusWorkKeys: (cat: string) => (cat === 'ADULT_18' ? ['work:adult-1'] : ['work:normal-1']),
      getP1TieredCategoryFocusWorkKeys: (_tier: string, cat: string) =>
        cat === 'ADULT_18' ? ['work:adult-1'] : ['work:normal-1'],
      recordP1TierClaim: vi.fn(),
    };

    // Call 1: excluded = ['src-a'], hard = [] -> all tiers empty, memoized
    const res1 = await rt.claimNext('w-1', true);
    expect(res1).toBeNull();
    const callsAfterFirst = claimCalls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // Call 2: excluded grows to ['src-a', 'src-b', 'src-c'] (superset) -> memo HIT, 0 new SQL calls!
    saturated = ['src-a', 'src-b', 'src-c'];
    rt.idleClaimUntil = 0;
    const res2 = await rt.claimNext('w-2', true);
    expect(res2).toBeNull();
    expect(claimCalls.length).toBe(callsAfterFirst);

    // Call 3: excluded shrinks to [] ('src-a' freed!) -> memo MISS, re-queries and claims!
    saturated = [];
    hardSaturated = [];
    allowAdultP1AClaim = true;
    rt.idleClaimUntil = 0;
    const res3 = await rt.claimNext('w-3', true);
    expect(res3?.id).toBe('t-adult-1');
    expect(claimCalls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('worker() reports IDLE while waiting on emptyClaimCooldownUntil or chapterAdmissionGate, and CLAIM only while actively claiming', async () => {
    const rt = createBareRuntime();
    rt.stopped = false;
    rt.metadataTurboMode = { enabled: false };
    rt.shouldPauseChapterAdmission = () => false;
    rt.emptyClaimCooldownUntil = Date.now() + 80;
    rt.chapterAdmissionGate = {
      available: 4,
      tryAcquire: () => true,
      release: vi.fn(),
    };
    const observedStages: string[] = [];
    let claimInvoked = false;
    rt.claimGate = {
      tryAcquire: () => true,
      release: vi.fn(),
    };
    rt.claimNext = vi.fn().mockImplementation(async () => {
      observedStages.push(rt.workerLiveness.get('w-test')?.stage);
      claimInvoked = true;
      rt.stopped = true;
      return null;
    });

    const origSetLiveness = ImporterLiteRuntime.prototype['setWorkerLiveness'];
    rt.setWorkerLiveness = function (workerId: string, stage: string, task?: any) {
      observedStages.push(stage);
      return origSetLiveness.call(this, workerId, stage, task);
    };

    await (rt as any).worker('w-test', 0);
    expect(claimInvoked).toBe(true);
    // First stage while waiting on emptyClaimCooldownUntil must be IDLE, then CLAIM only inside claimGate, then IDLE
    expect(observedStages[0]).toBe('IDLE');
    expect(observedStages).toContain('CLAIM');
    expect(observedStages[observedStages.length - 1]).toBe('IDLE');
  });

  it('migration 20261209040000 optimizes P0 urgent scan and adds P1 recovery partial index', () => {
    const sql = readFileSync(
      resolve(process.cwd(), 'migrations/20261209040000_v3_optimize_claim_focused_p0_and_recovery_idx.sql'),
      'utf8',
    );
    expect(sql).toContain('idx_importer_lite_tasks_p1_recovery_ready');
    expect(sql).toContain('v_p0_runnable_sources');
    expect(sql).toContain('LIMIT 96');
  });

  it('separates :S and :H keys in unfocusedClaimPassAt so soft exclusion failure never blocks hard-excluded v_pass=2', async () => {
    const rt = createBareRuntime();
    rt.executor = {
      getSaturatedFairSources: () => ['src-soft', 'src-hard'],
      getHardSaturatedSources: () => ['src-hard'],
    };
    rt.getCategoryBalancer = () => ({
      choosePreferredCategory: () => 'ADULT_18',
      ratePerMin: () => 1.5,
    });

    const calls: Array<{ strictFocus?: boolean; excluded?: string[]; cat?: string; requireP1A?: boolean }> = [];
    rt.queue = {
      claim: vi.fn().mockImplementation(async (_w: string, _l: number, opts: any) => {
        calls.push({
          strictFocus: opts.strictFocus,
          excluded: opts.excludedSources,
          cat: opts.preferredCategory,
          requireP1A: opts.requireP1A,
        });
        // Succeed only on hard-excluded unfocused (strictFocus: false) pass
        if (opts.preferredCategory === 'ADULT_18' && opts.strictFocus === false && !opts.excludedSources.includes('src-soft')) {
          return {
            id: 't-adult-unfocused',
            taskType: 'IMPORT_CHAPTER',
            priority: 'P1',
            workId: 'w-a1',
            workKey: 'work:a1',
            payload: { source: 'src-soft' },
          };
        }
        return null;
      }),
      getP1FocusWorkKeys: () => ['work:a-focus'],
      getP1CategoryFocusWorkKeys: (cat: string) => (cat === 'ADULT_18' ? ['work:a-focus'] : ['work:n-focus']),
      getP1TieredCategoryFocusWorkKeys: (_tier: string, cat: string) =>
        cat === 'ADULT_18' ? ['work:a-focus'] : ['work:n-focus'],
      recordP1TierClaim: vi.fn(),
    };

    const res = await rt.claimNext('w-adult-pass', true);
    expect(res?.id).toBe('t-adult-unfocused');
    // First call is ADULT_18 P1_A :S (strictFocus=false, excluded=[src-soft, src-hard]),
    // second call MUST be ADULT_18 P1_A :H (strictFocus=false, excluded=[src-hard]), NOT blocked by :S!
    expect(calls.length).toBe(2);
    expect(calls[0].strictFocus).toBe(false);
    expect(calls[1].strictFocus).toBe(false);
    expect(calls[1].excluded).toEqual(['src-hard']);
  });

  it('uses claimGate.acquire() queue and shared emptyClaimCooldownUntil on lastClaimFilteredByExclusions', async () => {
    const rt = createBareRuntime();
    rt.stopped = false;
    rt.metadataTurboMode = { enabled: false };
    rt.shouldPauseChapterAdmission = () => false;
    rt.emptyClaimCooldownUntil = 0;
    rt.chapterAdmissionGate = {
      available: 4,
      tryAcquire: () => true,
      release: vi.fn(),
    };
    const acquireSpy = vi.fn().mockResolvedValue(undefined);
    let tryCount = 0;
    rt.claimGate = {
      tryAcquire: () => {
        tryCount++;
        return tryCount > 1; // First worker uses acquire() queue path
      },
      acquire: acquireSpy,
      release: vi.fn(),
    };
    rt.claimNext = vi.fn().mockImplementation(async () => {
      rt.lastClaimFilteredByExclusions = true;
      rt.stopped = true;
      return null;
    });

    await (rt as any).worker('w-queued', 0);
    expect(acquireSpy).toHaveBeenCalledTimes(1);
    expect(rt.emptyClaimCooldownUntil).toBeGreaterThan(Date.now() - 500);
  });

  it('runs snapshot queries inside BEGIN/COMMIT transactions with SET LOCAL statement_timeout and tightens mangotoons limits', async () => {
    const { LiteRepository } = await import('../src/lite/repository.js');
    const { SOURCE_CONCURRENCY_LIMITS } = await import('../src/core/concurrency.js');
    const executedSql: string[] = [];
    const repo = new LiteRepository({
      connect: async () => ({
        query: async (sql: string) => {
          executedSql.push(sql.trim());
          return { rows: [], rowCount: 0 };
        },
        release: () => undefined,
      }),
    } as any);

    await repo.operationalSnapshot();
    await repo.progressSnapshot();
    await repo.blockedReasonSnapshot();

    expect(executedSql.filter((s) => s === 'BEGIN').length).toBe(3);
    expect(executedSql.filter((s) => s.startsWith("SET LOCAL statement_timeout = '2000ms'")).length).toBe(3);
    expect(executedSql.filter((s) => s === 'COMMIT').length).toBe(3);
    expect(SOURCE_CONCURRENCY_LIMITS.mangotoons).toEqual({
      maxChapters: 2,
      fairMaxChapters: 1,
      maxPagesPerChapter: 2,
    });
  });

  it('prevents MangaBallAliasSource from hitting fallbackApiBase when circuit breaker is open', async () => {
    const { MangaBallAliasSource } = await import('../src/alias-sources/mangaball-alias-source.js');
    let fetchCalls = 0;
    const mockFetch: typeof fetch = async () => {
      fetchCalls++;
      return new Response('<html>Just a moment... cf-chl</html>', { status: 403 });
    };

    const mb = new MangaBallAliasSource({
      fetchImpl: mockFetch,
      minIntervalMs: 0,
      maxRetries: 0,
      circuitBreakerCooldownMs: 60_000,
    });

    const r1 = await mb.searchWorks('Test Title');
    expect(r1.ok).toBe(false);
    expect(fetchCalls).toBe(1);

    // Circuit is now open (403 CF challenge): second call must NOT bypass circuit to fallbackApiBase
    const r2 = await mb.searchWorks('Another Title');
    expect(r2.ok).toBe(false);
    expect(fetchCalls).toBe(1);
  });

  it('refreshP1FocusGroup prioritizes non-degraded adult sources and filters runnable tasks in bounded pr.rn<=20 window, while readyImportSourceDemand stratifies across sources', async () => {
    const { LiteRepository } = await import('../src/lite/repository.js');
    const queries: string[] = [];
    const repo = new LiteRepository({
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        return { rows: [], rowCount: 0 };
      }),
    } as any);

    await repo.refreshP1FocusGroup({ targetSize: 20, maxPerSource: 4 });
    const focusSql = queries.find((q) => /WITH current_focus_works/i.test(q)) || '';
    const eligibleSection = focusSql.slice(
      focusSql.indexOf('eligible_source_diverse AS'),
      focusSql.indexOf('candidate_source_diverse_works AS'),
    );
    expect(focusSql).toContain('NOT rds_nd.is_degraded');
    expect(eligibleSection).toContain('pr.rn <= 20');
    expect(eligibleSection).toContain('importer_lite_chapter_sources rcs');

    queries.length = 0;
    await repo.readyImportSourceDemand(128);
    const demandSql = queries[0] || '';
    expect(demandSql).toContain('stratified_source_works');
    expect(demandSql).toContain('CROSS JOIN (VALUES (false),(true)) AS cat(is_adult)');
  });

  it('keeps 1448 MiB midLarge container at full 64 page buffers when cap=24 and avoids premature REDUCED pressure below 898 MiB', async () => {
    const { AsyncSemaphore } = await import('../src/core/concurrency.js');
    const { PageByteBudget } = await import('../src/lite/page-byte-budget.js');
    const { LiteMemoryPressureGuard } = await import('../src/lite/memory-pressure.js');

    const rt = createBareRuntime();
    (rt as any).containerRamMiB = 1448;
    (rt as any).configuredPageBufferCapacity = 64;
    (rt as any).config = { MEMORY_PAGE_BYTE_BUDGET_MIB: 128 };
    const profile24 = (rt as any).mediaProfileForChapterAdmissionCap(24);
    expect(profile24.pageBufferCapacity).toBe(64);
    expect(profile24.pageByteCapacity).toBe(128 * 1024 * 1024);

    const mib = 1024 * 1024;
    const buffers = new AsyncSemaphore(64, 'test-1448-buffers');
    const bytes = new PageByteBudget(128 * mib);
    const guard = new LiteMemoryPressureGuard(buffers, bytes, 64, 128 * mib, 1448);
    const at850 = guard.sample({
      rss: 850 * mib,
      heapUsed: 300 * mib,
      heapTotal: 420 * mib,
      external: 40 * mib,
      arrayBuffers: 30 * mib,
    });
    expect(at850.state).toBe('NORMAL');
    expect(buffers.capacity).toBe(64);
    expect(bytes.capacityBytes).toBe(128 * mib);

    const at920 = guard.sample({
      rss: 920 * mib,
      heapUsed: 320 * mib,
      heapTotal: 440 * mib,
      external: 50 * mib,
      arrayBuffers: 40 * mib,
    });
    expect(at920.state).toBe('REDUCED');
    expect(buffers.capacity).toBe(48);
    expect(bytes.capacityBytes).toBe(64 * mib);
  });
});
