import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { AsyncSemaphore } from '../src/core/concurrency.js';
import { HostRateLimiter } from '../src/core/rate-limiter.js';
import { LiteExecutor } from '../src/lite/executor.js';
import type { LiteRepository } from '../src/lite/repository.js';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';
import { SourcePerformanceTracker } from '../src/lite/source-performance.js';
import type { SourceRegistry } from '../src/sources/registry.js';
import type { StorageProvider } from '../src/storage/provider.js';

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

describe('Rodada D IDLE starvation regressions', () => {
  it('does not poison emptyTierClaimMemo when hardExcludedSources is empty, and falls back to category-neutral claim', async () => {
    const rt = createBareRuntime();
    rt.executor = {
      getSaturatedFairSources: () => ['src-soft'],
      getHardSaturatedSources: () => [],
    };
    rt.getCategoryBalancer = () => ({
      choosePreferredCategory: () => 'ADULT_18',
      ratePerMin: (cat: string) => (cat === 'ADULT_18' ? 5 : 10),
    });

    let allowFallback = false;
    const seenCategories: Array<string | undefined> = [];
    rt.queue = {
      claim: vi.fn().mockImplementation(async (_w: string, _l: number, opts: any) => {
        seenCategories.push(opts.preferredCategory);
        if (allowFallback && opts.preferredCategory === undefined) {
          return {
            id: 't-fallback-1',
            taskType: 'IMPORT_CHAPTER',
            priority: 'P0',
            workId: 'w-fallback-1',
            workKey: 'work:fallback-1',
            payload: { source: 'nhentaibr' },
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

    const first = await rt.claimNext('w-1', true);
    expect(first).toBeNull();
    expect(seenCategories).toContain(undefined);

    // Even immediately after an empty pass with hardExcluded=[], emptyTierClaimMemo must not
    // lock out subsequent claims when work becomes available.
    allowFallback = true;
    rt.idleClaimUntil = 0;
    const second = await rt.claimNext('w-2', true);
    expect(second?.id).toBe('t-fallback-1');
  });

  it('expands non-failing SLOW sources when workers are idle while keeping them bounded when busy', () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: true });
    expect(tracker.getTier('mangaflix')).toBe('SLOW');

    const executor = new LiteExecutor(
      {} as Pool,
      {} as LiteRepository,
      {} as SourceRegistry,
      {} as StorageProvider,
      '00000000-0000-4000-8000-000000000010',
      new AsyncSemaphore(24, 'test-downloads'),
      8,
      new AsyncSemaphore(80, 'test-buffers'),
      new HostRateLimiter(5),
      8,
    );
    executor.setPerformanceTracker(tracker);
    executor.setFairSourceDemandCounts(
      new Map([
        ['nexus', 20],
        ['manhastro', 20],
        ['animy', 20],
        ['neotoons', 20],
        ['nhentaibr', 20],
        ['mangaflix', 20],
        ['mangotoons', 20],
      ]),
    );

    // With 0 active slots (8 idle workers), healthy SLOW sources with fairMaxChapters >= 2 expand from 1 -> 2.
    const capIdle = (executor as any).sourceCapacity('mangaflix');
    expect(capIdle).toBe(2);

    // When 7 workers are active (< 2 idle), SLOW sources stay at baseCap (1).
    const busySem = new AsyncSemaphore(8, 'test-busy');
    for (let i = 0; i < 7; i++) busySem.tryAcquire();
    (executor as any).sourceSlots.set('__busy_slot__', busySem);
    const capBusy = (executor as any).sourceCapacity('mangaflix');
    expect(capBusy).toBe(1);
  });
});
