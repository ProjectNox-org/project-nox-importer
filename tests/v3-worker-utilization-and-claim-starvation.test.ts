import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { AsyncSemaphore, SOURCE_CONCURRENCY_LIMITS } from '../src/core/concurrency.js';
import { LiteExecutor } from '../src/lite/executor.js';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';
import type { LiteRepository } from '../src/lite/repository.js';
import type { SourceRegistry } from '../src/sources/registry.js';
import type { StorageProvider } from '../src/storage/provider.js';
import { SourcePerformanceTracker } from '../src/lite/source-performance.js';

function makeExecutor(cap = 14) {
  const queue = {
    recordUploadReceipts: vi.fn().mockResolvedValue(undefined),
    recordUploadReservations: vi.fn().mockResolvedValue(undefined),
    yieldForSourceFairness: vi.fn().mockResolvedValue(true),
  } as unknown as LiteRepository;

  const downloads = new AsyncSemaphore(48, 'test_downloads');
  const executor = new LiteExecutor(
    {} as Pool,
    queue,
    {} as SourceRegistry,
    {} as StorageProvider,
    '00000000-0000-0000-0000-000000000000',
    downloads,
    10,
    new AsyncSemaphore(64, 'test_buffers'),
    undefined,
    cap,
  );
  return { executor, queue };
}

describe('V3 work-conserving worker utilization and claim starvation guard', () => {
  it('expands fast/normal source permits up to fairMaxChapters when workers are idle and contracts under load', () => {
    const { executor } = makeExecutor(14);
    const tracker = new SourcePerformanceTracker();
    for (let i = 0; i < 20; i++) {
      tracker.recordPageDownload('manhastro', 400, 400_000);
      tracker.recordPageDownload('mangaflix', 400, 400_000);
    }
    for (let i = 0; i < 3; i++) {
      tracker.recordChapterOutcome('manhastro', { succeeded: true, durationMs: 3000, pageCount: 20 });
      tracker.recordChapterOutcome('mangaflix', { succeeded: true, durationMs: 3000, pageCount: 20 });
    }
    expect(tracker.getTier('mangaflix')).not.toBe('SLOW');
    executor.setPerformanceTracker(tracker);

    const demand = new Map<string, number>([
      ['mangaflix', 50],
      ['manhastro', 50],
      ['nexus', 20],
      ['brscans', 20],
      ['hipercool', 15],
      ['hanamiheaven', 10],
      ['taimumangas', 10],
      ['pizzariascan', 8],
      ['imperiodabritannia', 5],
      ['pinkrosa', 5],
    ]);
    executor.setFairSourceDemandCounts(demand);

    // All 14 workers idle -> primary fast sources borrow up to +3 idle slots (capped at fairMaxChapters / maxChapters)
    const idleMangaflixCap = (executor as any).sourceCapacity('mangaflix');
    expect(idleMangaflixCap).toBeGreaterThan(1);
    expect(idleMangaflixCap).toBeLessThanOrEqual(SOURCE_CONCURRENCY_LIMITS.mangaflix.fairMaxChapters!);
    expect(idleMangaflixCap).toBeLessThanOrEqual(SOURCE_CONCURRENCY_LIMITS.mangaflix.maxChapters);

    // Saturate all 14 worker seats across distinct sources -> idleWorkers = 0 -> contracts to base fair share
    const mangaflixSlot = (executor as any).sourceSlot('mangaflix');
    mangaflixSlot.tryAcquire();
    for (const src of ['manhastro', 'nexus', 'brscans', 'hipercool', 'hanamiheaven', 'taimumangas', 'pizzariascan', 'imperiodabritannia', 'pinkrosa']) {
      (executor as any).sourceSlot(src).tryAcquire();
    }
    // 10 active -> idleWorkers = 4 (still borrows +3 up to 4)
    expect((executor as any).sourceCapacity('mangaflix')).toBeGreaterThanOrEqual(3);

    // Occupy 3 more permits on mangaflix (totalActive = 13 -> idleWorkers = 1 < 2 -> falls back to base fair share)
    mangaflixSlot.tryAcquire();
    mangaflixSlot.tryAcquire();
    mangaflixSlot.tryAcquire();
    expect((executor as any).getHardSaturatedSources()).toEqual([]);

    // Fill to maxChapters (8) -> appears in getHardSaturatedSources()
    while (mangaflixSlot.active < SOURCE_CONCURRENCY_LIMITS.mangaflix.maxChapters) {
      mangaflixSlot.setCapacity(SOURCE_CONCURRENCY_LIMITS.mangaflix.maxChapters);
      mangaflixSlot.tryAcquire();
    }
    expect((executor as any).getHardSaturatedSources()).toContain('mangaflix');
  });

  it('retries with preferFocus=false then hard-saturated exclusions without triggering global empty cooldown', async () => {
    const mockPool = { query: vi.fn(), connect: vi.fn(), totalCount: 1, idleCount: 1, waitingCount: 0 } as unknown as Pool;
    const runtime = new ImporterLiteRuntime(
      mockPool,
      null,
      {} as SourceRegistry,
      {} as StorageProvider,
      {
        IMPORTER_USER_ID: '00000000-0000-0000-0000-000000000000',
        WORKER_ID: 'test-worker',
        DOWNLOAD_INFLIGHT_CONCURRENCY: 48,
        BUFFERED_PAGE_CONCURRENCY: 64,
        LITE_CHAPTER_WORKERS: 14,
        MAX_CONCURRENT_CHAPTERS: 14,
        TESTED_CONCURRENCY_CEILING: 24,
        QUEUE_LEASE_DURATION_SECONDS: 90,
        SOURCE_OPERATION_TIMEOUT_MS: 5000,
        BATCH_PAGE_DOWNLOAD_CONCURRENCY: 10,
      } as any,
    );

    const claimMock = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'task-manhastro', taskType: 'IMPORT_CHAPTER', priority: 'P1', workId: 'w1', payload: { source: 'manhastro' } });

    (runtime as any).isRuntimeLeader = true;
    (runtime as any).queue = {
      claim: claimMock,
      getP1FocusWorkKeys: () => ['work:focus-1'],
      recordSourceSuccess: vi.fn(),
    };
    (runtime as any).executor = {
      getSaturatedFairSources: () => ['mangaflix', 'manhastro'],
      getHardSaturatedSources: () => ['mangaflix'],
      getEffectiveChapterAdmissionCap: () => 14,
      refreshFairness: vi.fn(),
    };
    (runtime as any).refreshSourceFairness = vi.fn().mockResolvedValue(false);

    const claimed = await (runtime as any).claimNext('worker-1');
    expect(claimed?.id).toBe('task-manhastro');
    expect(claimMock).toHaveBeenCalledTimes(3);
    expect(claimMock.mock.calls[0]?.[2]).toMatchObject({ preferFocus: true, excludedSources: ['mangaflix', 'manhastro'] });
    expect(claimMock.mock.calls[1]?.[2]).toMatchObject({ preferFocus: false, excludedSources: ['mangaflix', 'manhastro'] });
    expect(claimMock.mock.calls[2]?.[2]).toMatchObject({ preferFocus: false, excludedSources: ['mangaflix'] });
    expect((runtime as any).lastClaimFilteredByExclusions).toBe(false);

    // When all passes return null under active hard exclusion, mark filtered-empty and avoid idleClaimUntil freeze
    claimMock.mockReset().mockResolvedValue(null);
    const missed = await (runtime as any).claimNext('worker-2');
    expect(missed).toBeNull();
    expect((runtime as any).lastClaimFilteredByExclusions).toBe(true);
    expect((runtime as any).idleClaimUntil).toBe(0);
  });
});
