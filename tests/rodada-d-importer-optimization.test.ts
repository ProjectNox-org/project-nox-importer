import { describe, expect, it, vi } from 'vitest';
import { HostRateLimiter } from '../src/core/rate-limiter.js';
import { SOURCE_CONCURRENCY_LIMITS, AsyncSemaphore } from '../src/core/concurrency.js';
import { InstaHentaiAdapter } from '../src/sources/instahentai/instahentai-adapter.js';
import { FleurBlancheAdapter } from '../src/sources/fleurblanche/fleurblanche-adapter.js';
import { CeriseScansAdapter } from '../src/sources/cerisescans/cerisescans-adapter.js';
import { WpGalleryAdapter } from '../src/sources/common/wpgallery-adapter.js';
import { ZeistMangaAdapter } from '../src/sources/common/zeistmanga-adapter.js';
import {
  KNOWN_PLACEHOLDER_HASHES,
  LiteExecutor,
  isLowPageCountTinyChapter,
  isTinyNonComicPageDimension,
} from '../src/lite/executor.js';
import { HentaiHomeAdapter } from '../src/sources/hentaihome/hentaihome-adapter.js';
import { UniversoHentaiAdapter } from '../src/sources/universohentai/universohentai-adapter.js';
import { FenixProjectAdapter } from '../src/sources/fenixproject/fenixproject-adapter.js';
import { detectContainerRamMiB, LiteMemoryPressureGuard } from '../src/lite/memory-pressure.js';
import { PageByteBudget } from '../src/lite/page-byte-budget.js';
import { normalizePageImageBeforeInspect, optimizePageToWebp } from '../src/storage/webp-optimizer.js';
import sharp from 'sharp';
import {
  P0CycleCoordinator,
  SettingsP0CyclePersistence,
  SourceCatalogMatcher,
  SqlP0CyclePersistence,
} from '../src/lite/p0-cycle-coordinator.js';
import { SourcePerformanceTracker } from '../src/lite/source-performance.js';
import { computeAdaptiveFailurePatch, computeSuccessTransition } from '../src/lite/adaptive-health.js';
import { LiteRepository } from '../src/lite/repository.js';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';
import { NON_RECOVERABLE_REASONS, runDeterministicAutoRecoveryCycle } from '../src/lite/error-recovery.js';
import { DeduplicationEngine } from '../src/core/deduplication.js';
import type { Pool } from 'pg';
import type { LiteTask } from '../src/lite/repository.js';
import type { SourceRegistry } from '../src/sources/registry.js';
import type { StorageProvider } from '../src/storage/provider.js';

describe('Rodada D Importer Optimization Regressions', () => {
  it('InstaHentaiAdapter rotates reader ?token= and extracts strictly #Imagens CDN pages while rejecting protetor.webp', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (!url.includes('token=')) {
        return new Response(
          `<html><body>
            <img id="thumbHis" src="https://cdn.instahentai.com/wp-content/uploads/2025/01/thumb.jpg" />
            <a href="https://instahentai.com/go/?a=https%3A%2F%2Finstahentai.com%2Fler%2Fcap-01%2F%3Ftoken%3D987654321&u=1">
              <img src="https://instahentai.com/protetor.webp" />
            </a>
          </body></html>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      return new Response(
        `<html><body>
          <img id="thumbHis" src="https://cdn.instahentai.com/wp-content/uploads/2025/01/thumb.jpg" />
          <div id="Imagens">
            <img data-src="https://cdn.instahentai.com/static/abc/01.webp" />
            <img data-src="https://cdn.instahentai.com/static/abc/02.webp" />
            <img src="https://instahentai.com/protetor.webp" />
          </div>
        </body></html>`,
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }) as typeof fetch;

    const adapter = new InstaHentaiAdapter(new HostRateLimiter(100), mockFetch);
    const pages1 = await adapter.fetchChapterPages('cap-01');
    expect(pages1).toEqual([
      'https://cdn.instahentai.com/static/abc/01.webp',
      'https://cdn.instahentai.com/static/abc/02.webp',
    ]);
    expect(requestedUrls).toEqual([
      'https://instahentai.com/ler/cap-01/',
      'https://instahentai.com/ler/cap-01/?token=987654321',
    ]);

    // Subsequent call reuses cached token in a single HTTP roundtrip
    const pages2 = await adapter.fetchChapterPages('cap-02');
    expect(pages2).toHaveLength(2);
    expect(requestedUrls[2]).toBe('https://instahentai.com/ler/cap-02/?token=987654321');
  });

  it('WpGalleryAdapter isolates gallery container and skips reaction/theme/related assets', async () => {
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/wp-json/wp/v2/posts/101')) {
        return new Response(JSON.stringify({ id: 101, link: 'https://nhentaibr.com/post-101/', content: { rendered: '' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('.jpg') && !url.includes('-300x400')) {
        return new Response(null, { status: 200 });
      }
      return new Response(
        `<html><body>
          <div class="galeria-foto">
            <img data-src="https://cdn.example.com/galleries/101/01-300x400.jpg" />
            <img data-src="https://cdn.example.com/galleries/101/02.webp" />
          </div>
          <div class="post-reacoes">
            <img src="https://nhentaibr.com/wp-content/themes/mytheme/reactions/angry-512x512.png" />
          </div>
          <div class="related">
            <img src="https://nhentaibr.com/wp-content/uploads/related-thumb.jpg" />
          </div>
        </body></html>`,
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }) as typeof fetch;

    const adapter = new WpGalleryAdapter(
      { id: 'nhentaibr', name: 'NHentaiBR', baseUrl: 'https://nhentaibr.com', rateLimitRps: 10 },
      new HostRateLimiter(100),
      mockFetch,
    );
    const pages = await adapter.fetchChapterPages('101|https://nhentaibr.com/post-101/');
    expect(pages).toEqual([
      'https://cdn.example.com/galleries/101/01.jpg',
      'https://cdn.example.com/galleries/101/02.webp',
    ]);
  });

  it('CeriseScansAdapter resolves exact page count via parallel probe waves', async () => {
    const probedIndexes: number[] = [];
    const totalPages = 19; // indexes 0..18 exist
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      const m = url.match(/\/api\/read-image\/cap-1\/(\d+)$/);
      const idx = m ? Number(m[1]) : -1;
      probedIndexes.push(idx);
      return new Response(null, { status: idx >= 0 && idx < totalPages ? 200 : 404 });
    }) as typeof fetch;

    const adapter = new CeriseScansAdapter(new HostRateLimiter(100), mockFetch);
    const pages = await adapter.fetchChapterPages('my-work|cap-1');
    expect(pages).toHaveLength(totalPages);
    expect(pages[0]).toContain('/api/read-image/cap-1/0');
    expect(pages[totalPages - 1]).toContain('/api/read-image/cap-1/18');
    expect(probedIndexes).toContain(16);
  });

  it('FleurBlancheAdapter points to active squadxfbs.com domain', () => {
    const adapter = new FleurBlancheAdapter(new HostRateLimiter(100));
    expect(adapter.baseUrl).toBe('https://squadxfbs.com');
  });

  it('HostRateLimiter.isHostPressured tracks cooldowns without delaying idle callers', async () => {
    const limiter = new HostRateLimiter(10);
    expect(limiter.isHostPressured('cdn.test.local')).toBe(false);
    limiter.handle429('cdn.test.local', '5', 1);
    expect(limiter.isHostPressured('cdn.test.local')).toBe(true);
  });

  it('executor blocks InstaHentai/Galax redirect hashes, never returns [] on hard-saturated sources, and bypasses legacy reuse when forceReimportBrokenMedia=true', async () => {
    expect(KNOWN_PLACEHOLDER_HASHES.has('630fe574d7755d943742a737532b4e03b1cf9e66ea9aa34bab8281f39d450818')).toBe(true);
    expect(KNOWN_PLACEHOLDER_HASHES.has('54a145674e74176d3e48cbb42669bbbcd0927ae9e2f1c48a030580957e494448')).toBe(true);

    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: true });
    const createOrLoadSpy: string[] = [];
    const repo = {
      routeWorkSnapshot: async () => ({
        title: 'Test',
        slug: 'test',
        coverId: '00000000-0000-4000-8000-000000000099',
        coverReady: true,
        coverBytes: 5000,
        legacy: { chapterId: 'ch-old', publishedAt: new Date('2026-01-01T00:00:00Z'), source: 'instahentai', sourceChapterId: 'cap-1' },
        sources: [],
      }),
      finish: async () => true,
      upsertChapterRecord: async () => {
        createOrLoadSpy.push('called');
        return 'ch-reimport';
      },
    } as unknown as LiteRepository;

    const executor = new LiteExecutor(
      { query: async () => ({ rows: [] }) } as unknown as Pool,
      repo,
      { get: () => undefined } as unknown as SourceRegistry,
      {} as StorageProvider,
      '00000000-0000-4000-8000-000000000009',
      new AsyncSemaphore(24, 'test-dl'),
      8,
      new AsyncSemaphore(80, 'test-buf'),
      new HostRateLimiter(10),
      12,
    );
    executor.setPerformanceTracker(tracker);
    executor.setFairSourceDemandCounts(new Map([['mundohentai', 10], ['hanamiheaven', 10]]));

    // Both fair demand sources are hard saturated -> must NOT return [] (spin storm guard)
    const saturated = executor.getSaturatedFairSources(new Map([['mundohentai', 10], ['hanamiheaven', 10]]));
    expect(saturated).toContain('mundohentai');
    expect(saturated).toContain('hanamiheaven');

    // Forced reimport must bypass legacyPublishedReuse and reach source resolution instead of marking DONE early
    const task: LiteTask = {
      id: 't-reimport-1',
      taskType: 'IMPORT_CHAPTER',
      workId: '00000000-0000-4000-8000-000000000001',
      workKey: 'work:00000000-0000-4000-8000-000000000001',
      chapterKey: 'pt-br|default|chapter|1|-',
      priority: 'P0',
      basePriority: 'P0',
      state: 'RUNNING',
      idempotencyKey: 'reimport-1',
      attempts: 1,
      maxAttempts: 8,
      monitoring: false,
      payload: { source: 'instahentai', sourceChapterId: 'cap-1' },
      checkpoint: { forceReimportBrokenMedia: true },
      nextRunAt: new Date(),
    };
    await executor.importChapter(task, 'worker-test');
    expect(createOrLoadSpy).toHaveLength(0);
  });

  it('WpGalleryAdapter rejects offsite ad/affiliate links and adult sources avoid SLOW starvation while keeping anti-OOM headroom', async () => {
    const adapter = new WpGalleryAdapter(
      { id: 'hentaihome', name: 'Hentai Home', baseUrl: 'https://hentaihome.net', rateLimitRps: 4 },
      new HostRateLimiter(100),
      (async () => new Response(JSON.stringify({ id: 202274, link: 'https://www.pontogay.com/?utm_source=hentaih', content: { rendered: '' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
    );
    await expect(adapter.fetchChapterPages('202274|https://www.pontogay.com/?utm_source=hentaih'))
      .rejects.toThrow('CHAPTER_CONTENT_INVALID_PLACEHOLDER');

    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: true });
    expect(tracker.getTier('fleurblanche')).toBe('NORMAL');
    expect(tracker.getTier('nhentaibr')).toBe('NORMAL');
    expect(tracker.getTier('mundohentai')).toBe('NORMAL');
    expect(tracker.getTier('instahentai')).toBe('NORMAL');
  });

  it('recovers throttled STEADY sources, avoids self-inflicted rate-limit wait poisoning, and raises HostRateLimiter ceilings on recovery', () => {
    const t0 = Date.now() - 15 * 60_000;
    const steadyRamp = computeSuccessTransition({
      baseRps: 6.0,
      baseConcurrency: 5,
      current: {
        health: 'HEALTHY',
        recoveryStage: 'STEADY',
        recoverySuccessStreak: 9,
        adaptiveRps: 0.25,
        adaptiveConcurrency: 1,
        learnedSafeRps: 0.25,
        learnedSafeConcurrency: 1,
        minIntervalMs: 5000,
        lastDegradedAt: new Date(t0),
      },
      nowMs: t0 + 15 * 60_000,
    });
    expect(steadyRamp.adaptiveRps).toBeGreaterThan(0.25);
    expect(steadyRamp.adaptiveConcurrency).toBe(2);
    expect(steadyRamp.minIntervalMs).toBeLessThanOrEqual(250);

    const localWaitPatch = computeAdaptiveFailurePatch({
      source: 'fleurblanche',
      baseRps: 6.0,
      baseConcurrency: 5,
      current: { health: 'HEALTHY', recoveryStage: 'STEADY', adaptiveRps: 6.0, adaptiveConcurrency: 5, minIntervalMs: 0 },
      message: 'Host rate-limit wait exceeded 10000ms for squadxfbs.com',
      retryAfterSeconds: 0,
    });
    expect(localWaitPatch.isContentDefect).toBe(true);
    expect(localWaitPatch.adaptiveRps).toBe(6.0);
    expect(localWaitPatch.minIntervalMs).toBe(0);

    const limiter = new HostRateLimiter(2.0);
    limiter.applyAdaptiveCeiling('squadxfbs.com', 0.25, 5000);
    expect(limiter.getHostRate('squadxfbs.com')).toBe(0.25);
    limiter.applyAdaptiveCeiling('squadxfbs.com', 6.0, 0);
    expect(limiter.getHostRate('squadxfbs.com')).toBe(6.0);
  });

  it('fast-fails HostRateLimiter.acquire when host has >15s rate-limit block instead of hanging 60s', async () => {
    const limiter = new HostRateLimiter(2.0);
    limiter.handle429('cdn.mangotoons.com', '300');
    await expect(limiter.acquire('cdn.mangotoons.com', undefined, 60_000)).rejects.toThrow(/SOURCE_RATE_LIMITED/);
  });

  it('excludes related-post thumbnails and wp-post-image from WpGalleryAdapter page extraction', async () => {
    const html = `
      <div class="post-box listaImagens">
        <img src="https://nhentai.net.br/wp-content/uploads/2026/04/01.webp" />
        <img src="https://nhentai.net.br/wp-content/uploads/2026/04/02.webp" />
        <div class="thumb-conteudo">
          <img width="241" height="334" src="https://nhentai.net.br/wp-content/uploads/2023/12/Rel-241x334.jpg" class="attachment-post-thumbnail size-post-thumbnail wp-post-image" />
        </div>
      </div>
    `;
    const fakeFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/wp-json/wp/v2/posts/1')) {
        return new Response(JSON.stringify({ id: 1, link: 'https://nhentai.net.br/ch1/', content: { rendered: '' } }), { status: 200 });
      }
      return new Response(html, { status: 200 });
    };
    const adapter = new WpGalleryAdapter(
      { id: 'nhentaibr', name: 'NH', baseUrl: 'https://nhentai.net.br', rateLimitRps: 10 },
      new HostRateLimiter(20),
      fakeFetch as typeof fetch,
    );
    const pages = await adapter.fetchChapterPages('1|https://nhentai.net.br/ch1/');
    expect(pages).toEqual([
      'https://nhentai.net.br/wp-content/uploads/2026/04/01.webp',
      'https://nhentai.net.br/wp-content/uploads/2026/04/02.webp',
    ]);
  });

  it('normalizes legacy fbsquadx.com chapter URLs to squadxfbs.com for ownership checks and fetches', async () => {
    const requested: string[] = [];
    const fakeFetch = async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return new Response(
        '<div class="reading-content"><img class="wp-manga-chapter-img" src="https://squadxfbs.com/wp-content/uploads/2026/01/01.webp" /></div>',
        { status: 200 },
      );
    };
    const adapter = new FleurBlancheAdapter(new HostRateLimiter(20), fakeFetch as typeof fetch);
    expect(
      adapter.isChapterOwnedByWork('under-the-moonlight', 'https://fbsquadx.com/manga/under-the-moonlight/capitulo-5/'),
    ).toBe(true);
    const pages = await adapter.fetchChapterPages('https://fbsquadx.com/manga/under-the-moonlight/capitulo-5/');
    expect(requested[0]).toBe('https://squadxfbs.com/manga/under-the-moonlight/capitulo-5/');
    expect(pages).toEqual(['https://squadxfbs.com/wp-content/uploads/2026/01/01.webp']);
  });

  it('prevents MangaFlix HTTP 404 - defects from poisoning source health, accelerates STEADY ramp, and raises manhastro/fleurblanche wave efficiency', () => {
    const patch = computeAdaptiveFailurePatch({
      source: 'mangaflix',
      baseRps: 6.0,
      baseConcurrency: 6,
      current: { health: 'HEALTHY', recoveryStage: 'STEADY', adaptiveRps: 6.0, adaptiveConcurrency: 6, minIntervalMs: 0 },
      message: 'MangaFlix request failed: HTTP 404 - {"error":"Chapter not found"}',
      retryAfterSeconds: 0,
    });
    expect(patch.isContentDefect).toBe(true);
    expect(patch.health).toBe('HEALTHY');
    expect(patch.adaptiveRps).toBe(6.0);
    expect(patch.adaptiveConcurrency).toBe(6);

    const t0 = Date.now() - 3 * 60_000;
    const fastNudge = computeSuccessTransition({
      baseRps: 6.0,
      baseConcurrency: 6,
      current: {
        health: 'HEALTHY',
        recoveryStage: 'STEADY',
        recoverySuccessStreak: 3,
        adaptiveRps: 0.25,
        adaptiveConcurrency: 1,
        learnedSafeRps: 0.25,
        learnedSafeConcurrency: 1,
        minIntervalMs: 0,
        lastDegradedAt: new Date(t0),
      },
      nowMs: t0 + 3 * 60_000,
    });
    expect(fastNudge.adaptiveConcurrency).toBe(2);
    expect(fastNudge.adaptiveRps).toBeGreaterThanOrEqual(0.65);

    expect(SOURCE_CONCURRENCY_LIMITS.manhastro).toEqual({
      maxChapters: 4,
      fairMaxChapters: 4,
      maxPagesPerChapter: 6,
    });
    expect(SOURCE_CONCURRENCY_LIMITS.fleurblanche).toEqual({
      maxChapters: 5,
      fairMaxChapters: 5,
      maxPagesPerChapter: 6,
    });
  });

  it('compacts SettingsP0CyclePersistence coverage/history and avoids retaining huge state.coverage objects in P0CycleCoordinator', async () => {
    const savedValues: string[] = [];
    const fakeDb = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('INSERT INTO public.settings')) {
          savedValues.push(String(params[1] || ''));
        }
        return { rows: [], rowCount: 1 };
      },
    };
    const fakePrimary = new SqlP0CyclePersistence(fakeDb);
    const settingsPersistence = new SettingsP0CyclePersistence(fakeDb, fakePrimary);
    const manyWorks = Array.from({ length: 1250 }, (_, idx) => ({
      id: `work-${idx}`,
      title: `Obra ${idx}`,
      aliases: [],
    }));
    const coordinator = new P0CycleCoordinator({
      matcher: new SourceCatalogMatcher(manyWorks),
      persistence: settingsPersistence,
    });
    await coordinator.startCycle();
    await coordinator.recordSourceCatalog('manhastro', [{ sourceWorkId: 'm-1', title: 'Obra 0' }]);
    const persistedJson = JSON.parse(savedValues[savedValues.length - 1]);
    expect(Object.keys(persistedJson.coverage)).toHaveLength(1000);
    expect(persistedJson.metadata.coverageSummary.totalEntries).toBe(1250);
    expect(persistedJson.metadata.coverageSummary.truncated).toBe(true);
    expect((coordinator as any).state.coverage).toBeUndefined();
  });

  it('prevents NORMAL focus starvation on mixed sources, caps unattributed slots, and prioritizes hard-cap P1-A before P1-B', async () => {
    const rows: any[] = [];
    const mixedSources = ['mangaflix', 'manhastro', 'cerisescans', 'imperiodabritannia', 'neotoons', 'animy', 'nexus', 'covenscan', 'egotoons', 'gomangas'];
    for (let i = 0; i < 40; i++) {
      const id = `00000000-0000-4000-9500-${String(i).padStart(12, '0')}`;
      const src = mixedSources[i % mixedSources.length];
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 25,
        oldest_task_at: '2026-12-09T01:00:00Z',
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'GENERAL',
        age_rating: 0,
        genres: ['action'],
        views_total: 200,
      });
    }
    for (let i = 0; i < 6; i++) {
      const id = `00000000-0000-4000-9600-${String(i).padStart(12, '0')}`;
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 10,
        oldest_task_at: '2026-12-09T01:00:00Z',
        pub_chapter_count: 5,
        runnable_sources: [],
        healthy_runnable_sources: [],
        has_recorded_routes: false,
        work_kind: 'MANHWA',
        content_rating: 'GENERAL',
        age_rating: 0,
        genres: ['action'],
        views_total: 50,
      });
    }
    for (let i = 0; i < 24; i++) {
      const id = `00000000-0000-4000-9700-${String(i).padStart(12, '0')}`;
      const src = mixedSources[i % 6];
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 25,
        oldest_task_at: '2026-12-09T01:00:00Z',
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'ADULT_18',
        age_rating: 18,
        genres: ['hentai'],
        views_total: 200,
      });
    }

    const dbMock = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('WITH current_focus_works AS')) return { rows };
        return { rows: [] };
      }),
    };
    const repo = new LiteRepository(dbMock as any, dbMock as any);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 36,
      maxPerSource: 3,
      categoryCaps: { normal: 18, adult: 18 },
    });
    expect(snap.focusWorkCount).toBe(36);
    expect(repo.getP1CategoryFocusWorkKeys('NORMAL').length).toBeGreaterThanOrEqual(18);
    expect(snap.focusSources.unattributed || 0).toBe(0);

    // Runtime claimNext must relax fairMax->maxChapters for preferredCat P1-A before admitting P1-B even when 1m >= 15
    const rt: any = Object.create(ImporterLiteRuntime.prototype);
    rt.isRuntimeLeader = true;
    rt.manualProtectiveStop = { active: false };
    rt.idleClaimUntil = 0;
    rt.lastP1FocusRefreshAt = Date.now();
    rt.p1ClaimCounter = 0;
    rt.fairDemandImportPriority = 2;
    rt.refreshP1FocusGroupNow = vi.fn().mockResolvedValue(undefined);
    rt.refreshSourceFairness = vi.fn().mockResolvedValue(false);
    rt.isDualCategoryBalancingEnabled = () => true;
    rt.claimGate = { runExclusive: async (fn: any) => fn() };
    rt.config = { QUEUE_LEASE_DURATION_SECONDS: 300 };
    rt.executor = {
      getSaturatedFairSources: () => ['fair-sat-src'],
      getHardSaturatedSources: () => [],
    };
    rt.getCategoryBalancer = () => ({
      choosePreferredCategory: () => 'NORMAL',
      countInWindow: () => 20, // >= 15 (not prefUrgentLag)
      ratePerMin: () => 12,
    });
    const calls: any[] = [];
    rt.queue = {
      claim: vi.fn().mockImplementation(async (_w: string, _l: number, opts: any) => {
        calls.push(opts);
        if (opts.requireP1A === true && Array.isArray(opts.excludedSources) && opts.excludedSources.length === 0) {
          return {
            id: 't-p1a-hard',
            taskType: 'IMPORT_CHAPTER',
            priority: 'P1',
            workId: 'w-1',
            workKey: 'work:normal-p1a',
            payload: { displayNumber: '1', source: 'fair-sat-src' },
          };
        }
        return null;
      }),
      getP1FocusWorkKeys: () => ['work:normal-p1a', 'work:normal-p1b'],
      getP1CategoryFocusWorkKeys: () => ['work:normal-p1a', 'work:normal-p1b'],
      getP1TieredCategoryFocusWorkKeys: (tier: string, cat: string) => {
        if (cat !== 'NORMAL') return [];
        return tier === 'P1_A' ? ['work:normal-p1a'] : ['work:normal-p1b'];
      },
      recordP1TierClaim: vi.fn(),
    };

    const claimed = await rt.claimNext('worker-p1a-first', false);
    expect(claimed?.id).toBe('t-p1a-hard');
    expect(calls.every((c) => c.requireP1A === true)).toBe(true);
  });

  it('does not drop NEW_WORK missing synopsis/aliases at chapterAdmissionGate.active >= 6 and runs bounded async fallback at full load', async () => {
    const rt: any = Object.create(ImporterLiteRuntime.prototype);
    const enrichMock = vi.fn().mockResolvedValue({
      busy: false,
      incomplete: false,
      attemptedSources: ['source-b'],
      deferredSources: [],
      attached: [{ source: 'source-b', sourceWorkId: 'sw-b', aliasesAdded: 2, tagsAdded: 1 }],
      sourceProbes: {},
      discoveredAliases: ['Alt Title'],
      matchedCovers: [],
    });
    const recordV7Mock = vi.fn().mockResolvedValue(undefined);
    const enrollMock = vi.fn().mockResolvedValue(undefined);
    const enqueueManyMock = vi.fn().mockResolvedValue({ insertedKeys: new Set<string>() });
    const wakeMock = vi.fn().mockResolvedValue(undefined);
    const queueMock = {
      sourcePolicy: vi.fn().mockResolvedValue({ runnable: true, catalogDiscoveryEnabled: true, chapterIngestionEnabled: true, syncIntervalMs: 300_000, status: 'ACTIVE' }),
      recordSourceMetadataEnrichment: vi.fn().mockResolvedValue(undefined),
      recordOnboardingCrossSourceDiscovery: recordV7Mock,
      enrollConfirmedP0Mappings: enrollMock,
      enqueueMany: enqueueManyMock,
      wakeCatalogBlocked: wakeMock,
      isWorkP1Completed: vi.fn().mockResolvedValue(false),
      recordSourceSuccess: vi.fn().mockResolvedValue(undefined),
      recordSourceFailure: vi.fn().mockResolvedValue(undefined),
      finish: vi.fn().mockResolvedValue(undefined),
    };

    Object.assign(rt, {
      stopped: false,
      isRuntimeLeader: true,
      manualProtectiveStop: { active: false },
      sitePausedUntil: 0,
      lastSiteProbe: { state: 'HEALTHY' },
      p2SubordinationState: { subordinated: false, reason: null, checkedAt: null },
      activeP2PacedTurn: false,
      chapterWorkerCapacity: 24,
      chapterAdmissionGate: { active: 8, capacity: 24 },
      shouldPauseLowPriorityMetadata: () => false,
      pool: { waitingCount: 0, query: vi.fn().mockResolvedValue({ rows: [] }) },
      sourceMetadataPool: { waitingCount: 0, query: vi.fn().mockResolvedValue({ rows: [] }) },
      getAvailablePool: () => ({ query: vi.fn().mockResolvedValue({ rows: [] }) }),
      sourceRateLimiter: { acquire: vi.fn().mockResolvedValue(undefined), isHostPressured: () => false },
      config: { SOURCE_OPERATION_TIMEOUT_MS: 5_000 },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      registry: {
        get: () => ({
          id: 'source-a',
          baseUrl: 'https://source-a.example',
          fetchWorkSnapshot: async () => ({
            details: {
              sourceWorkId: 'sw-1',
              title: 'Obra Sem Sinopse',
              slug: 'obra-sem-sinopse',
              alternativeTitles: [],
              genres: ['Ação'],
              status: 'ONGOING',
              synopsis: '',
            },
            chapters: [],
          }),
        }),
      },
      dedupe: {
        resolveWork: async () => ({ workId: '00000000-0000-4000-8000-000000000999', status: 'NEW_WORK', metadataDelta: { aliasesAdded: 0, tagsAdded: 1 } }),
      },
      queue: queueMock,
      monitorSqlQueue: () => queueMock,
      coverVisionQueue: { enqueueTask: vi.fn().mockResolvedValue(undefined) },
      legacyPublishedChapterMap: vi.fn().mockResolvedValue(new Map()),
      legacyPublishedWholeNumberMap: vi.fn().mockResolvedValue(new Map()),
      upsertChapterSources: vi.fn().mockResolvedValue(undefined),
      upsertLegacyChapterMappings: vi.fn().mockResolvedValue(undefined),
      monitorIntervalMs: () => 60_000,
      successfulMonitorCheckpoint: () => ({}),
      triggerAsyncAliasOnlyEnrichment: vi.fn(),
      triggerAsyncCoverVision: vi.fn(),
      enrichNewWorkFromComplementarySources: enrichMock,
      enableAsyncOnboardingComplementaryInTest: true,
    });

    const task: any = {
      id: 'task-new-work-missing-core',
      taskType: 'CATALOG',
      priority: 'P2',
      attempts: 0,
      maxAttempts: 5,
      monitoring: false,
      payload: { source: 'source-a', sourceWorkId: 'sw-1' },
      checkpoint: {},
    };

    // active=8 with capacity=24 (< 19): missing core metadata runs inline immediately instead of skipping at active >= 6
    await rt.catalog(task, 'w-catalog-1');
    expect(enrichMock).toHaveBeenCalledTimes(1);
    expect(recordV7Mock).toHaveBeenCalledWith(expect.objectContaining({
      workId: '00000000-0000-4000-8000-000000000999',
      busy: false,
    }));

    // active=24 (full chapter load): defers inline but schedules bounded non-blocking async enrichment
    enrichMock.mockClear();
    recordV7Mock.mockClear();
    rt.chapterAdmissionGate.active = 24;
    await rt.catalog(task, 'w-catalog-2');
    await new Promise((r) => setTimeout(r, 25));
    expect(enrichMock).toHaveBeenCalledTimes(1);
    expect(recordV7Mock).toHaveBeenLastCalledWith(expect.objectContaining({
      workId: '00000000-0000-4000-8000-000000000999',
      busy: false,
    }));
  });

  it('fast-fails >5s host rate-limit blocks, steps down floor to 0.5 req/s, and suppresses duplicate AIMD logs', async () => {
    const limiter = new HostRateLimiter(5.0);
    limiter.handle429('i.imgur.com', '8');
    expect(limiter.getBlockedRemainingMs('i.imgur.com')).toBeGreaterThan(5_000);
    await expect(limiter.acquire('i.imgur.com', undefined, 30_000)).rejects.toThrow(/SOURCE_RATE_LIMITED/);
    for (let i = 0; i < 8; i++) limiter.handle429('i.imgur.com', '2');
    expect(limiter.getHostRate('i.imgur.com')).toBeLessThan(2.5);
    expect(limiter.getHostRate('i.imgur.com')).toBeGreaterThanOrEqual(0.5);
  });

  it('ZeistMangaAdapter rejects 404/410 as CHAPTER_CONTENT_INVALID_PLACEHOLDER and propagates 429', async () => {
    const limiter = new HostRateLimiter(50);
    const adapter404 = new ZeistMangaAdapter(
      { id: 'galaxscanlator', name: 'Galax', baseUrl: 'https://galaxscanlator.blogspot.com', rateLimitRps: 50 },
      limiter,
      (async () => new Response('Not found', { status: 404 })) as typeof fetch,
    );
    await expect(adapter404.fetchChapterPages('https://galaxscanlator.blogspot.com/2025/01/missing.html'))
      .rejects.toThrow(/CHAPTER_CONTENT_INVALID_PLACEHOLDER/);

    const adapter429 = new ZeistMangaAdapter(
      { id: 'galaxscanlator', name: 'Galax', baseUrl: 'https://galaxscanlator.blogspot.com', rateLimitRps: 50 },
      limiter,
      (async () => new Response('Too many', { status: 429, headers: { 'retry-after': '12' } })) as typeof fetch,
    );
    await expect(adapter429.fetchChapterPages('https://galaxscanlator.blogspot.com/2025/01/rate.html'))
      .rejects.toThrow(/SOURCE_RATE_LIMITED|HTTP 429/);
    expect(limiter.getBlockedRemainingMs('galaxscanlator.blogspot.com')).toBeGreaterThan(5_000);
  });

  it('caps fleurblanche anti-monopoly in 36-work focus cohorts and keeps P1-A before P1-B with paced P0/P2', async () => {
    const rows: any[] = [];
    const mixedSources = ['fleurblanche', 'manhastro', 'mangaflix', 'animy', 'nhentaibr', 'nexus', 'covenscan', 'egotoons', 'gomangas', 'hipercool'];
    for (let i = 0; i < 12; i++) {
      const id = `00000000-0000-4000-9510-${String(i).padStart(12, '0')}`;
      rows.push({
        work_key: `work:${id}`, work_id: id, remaining_chapters: 25,
        oldest_task_at: '2026-12-09T01:00:00Z', pub_chapter_count: 5,
        runnable_sources: ['fleurblanche'], healthy_runnable_sources: ['fleurblanche'],
        has_recorded_routes: true, work_kind: 'MANHWA', content_rating: i < 6 ? 'GENERAL' : 'ADULT_18',
        age_rating: i < 6 ? 0 : 18, genres: i < 6 ? ['action'] : ['hentai'], views_total: 400,
      });
    }
    for (let i = 0; i < 60; i++) {
      const id = `00000000-0000-4000-9520-${String(i).padStart(12, '0')}`;
      const src = mixedSources[1 + (i % (mixedSources.length - 1))];
      const isAdult = i % 2 === 1;
      rows.push({
        work_key: `work:${id}`, work_id: id, remaining_chapters: 20,
        oldest_task_at: '2026-12-09T01:00:00Z', pub_chapter_count: 4,
        runnable_sources: [src], healthy_runnable_sources: [src],
        has_recorded_routes: true, work_kind: 'MANHWA', content_rating: isAdult ? 'ADULT_18' : 'GENERAL',
        age_rating: isAdult ? 18 : 0, genres: isAdult ? ['hentai'] : ['action'], views_total: 200,
      });
    }
    const fakePool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM importer_lite_ready_works')) return { rows };
        return { rows: [] };
      }),
    } as any;
    const repo = new LiteRepository(fakePool, fakePool);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 36,
      maxPerSource: 2,
      categoryCaps: { normal: 18, adult: 18 },
    });
    expect(snap.focusWorkCount).toBe(36);
    expect(snap.focusSources.fleurblanche ?? 0).toBeLessThanOrEqual(3);
    expect(snap.normalFocusPoolSize).toBeGreaterThanOrEqual(15);
    expect(snap.adultFocusPoolSize).toBeGreaterThanOrEqual(15);

    const runtime = Object.create(ImporterLiteRuntime.prototype) as any;
    runtime.isRuntimeLeader = true;
    runtime.manualProtectiveStop = { active: false };
    runtime.idleClaimUntil = 0;
    runtime.lastFreshP0ProbeAt = Date.now();
    runtime.lastP2ChapterPacedAt = 0;
    runtime.p2ChapterPacedInFlight = false;
    runtime.chapterAdmissionGate = { available: 10, capacity: 24 };
    runtime.shouldPauseLowPriorityMetadata = () => false;
    runtime.refreshP1FocusGroupNow = vi.fn(async () => {});
    runtime.isDualCategoryBalancingEnabled = () => true;
    runtime.getCategoryBalancer = () => ({ choosePreferredCategory: () => 'NORMAL', ratePerMin: () => 9 });
    runtime.refreshSourceFairness = vi.fn(async () => false);
    runtime.inFlightClaimSourceByTaskId = new Map();
    runtime.workerLiveness = new Map();
    runtime.executor = { getSaturatedFairSources: () => [], getHardSaturatedSources: () => [] };
    runtime.config = { QUEUE_LEASE_DURATION_SECONDS: 300 };
    const claimP2PacedChapter = vi.fn(async () => ({
      id: 'p2-task-1', taskType: 'IMPORT_CHAPTER', workKey: 'work:p2', priority: 'P2', payload: {}, checkpoint: {},
    }));
    runtime.queue = {
      getP1FocusWorkKeys: () => ['work:a1'],
      getP1CategoryFocusWorkKeys: () => ['work:a1'],
      getP1TieredCategoryFocusWorkKeys: (tier: string) => (tier === 'P1_A' ? ['work:a1'] : ['work:b1']),
      claim: vi.fn(async () => null),
      claimFreshP0Chapter: vi.fn(async () => null),
      claimP2PacedChapter,
      recordP1TierClaim: vi.fn(),
    };
    process.env.V3_P2_CHAPTER_PACED_INTERVAL_MS = '1000';
    try {
      const p2Task = await runtime.claimNext('w1', true);
      expect(p2Task?.id).toBe('p2-task-1');
      expect(claimP2PacedChapter).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.V3_P2_CHAPTER_PACED_INTERVAL_MS;
    }
  });

  it('recovers productive SLOW sources (>=75% success, <=65s/ch), excludes failingSources from focus & slow-pool starvation, and caps hipercool at 4', async () => {
    const tracker = new SourcePerformanceTracker({ useWarmStartPriors: false });
    // Simulate a fast-turnaround source with occasional 404/retries (~80% success) recovering out of SLOW
    for (let i = 0; i < 4; i++) tracker.recordChapterOutcome('fleurblanche', { succeeded: false, durationMs: 25_000 });
    expect(tracker.getTier('fleurblanche')).toBe('SLOW');
    for (let i = 0; i < 12; i++) tracker.recordPageDownload('fleurblanche', 1_400, 350_000);
    for (let i = 0; i < 6; i++) tracker.recordChapterOutcome('fleurblanche', { succeeded: true, durationMs: 42_000, pageCount: 16 });
    expect(tracker.getTier('fleurblanche')).not.toBe('SLOW');

    // Simulate a 0%-success source like gomangas/littletyrant
    for (let i = 0; i < 6; i++) tracker.recordChapterOutcome('gomangas', { succeeded: false, durationMs: 120_000 });
    expect(tracker.isSeverelyFailing('gomangas')).toBe(true);
    expect(tracker.getFailingSources()).toContain('gomangas');

    // Executor must NOT blacklist SLOW sources in getHardSaturatedSources when the only primary source is saturated or failing
    const executor = new LiteExecutor(
      {} as Pool,
      {} as LiteRepository,
      {} as SourceRegistry,
      {} as StorageProvider,
      '00000000-0000-4000-8000-000000000099',
      new AsyncSemaphore(24, 'test-downloads-seg05'),
      8,
      new AsyncSemaphore(64, 'test-buffers-seg05'),
      new HostRateLimiter(5),
      24,
    );
    executor.setPerformanceTracker(tracker);
    for (let i = 0; i < 5; i++) tracker.recordChapterOutcome('nhentaibr', { succeeded: false, durationMs: 120_000 });
    executor.setFairSourceDemandCounts(new Map([
      ['animy', 4],
      ['gomangas', 10],
      ['nhentaibr', 20],
    ]));
    // Drain slowBackgroundGate to 0 available
    const slowGate = (executor as any).slowBackgroundGate as AsyncSemaphore;
    while (slowGate.tryAcquire()) { /* drain */ }
    // Saturate the only healthy primary source ('animy')
    const inFlight = new Map<string, number>([['animy', SOURCE_CONCURRENCY_LIMITS.animy.maxChapters]]);
    const hardSaturated = executor.getHardSaturatedSources(inFlight);
    expect(hardSaturated).toContain('animy');
    expect(hardSaturated).not.toContain('nhentaibr');

    // Focus cohort must evict failingSources behind healthy sources and cap hipercool <= 4 in 36-work cohorts
    const rows: any[] = [];
    for (let i = 0; i < 10; i++) {
      const id = `00000000-0000-4000-9610-${String(i).padStart(12, '0')}`;
      rows.push({
        work_key: `work:${id}`, work_id: id, remaining_chapters: 30,
        oldest_task_at: '2026-12-09T01:00:00Z', pub_chapter_count: 5,
        runnable_sources: ['gomangas'], healthy_runnable_sources: ['gomangas'],
        has_recorded_routes: true, work_kind: 'MANHWA', content_rating: 'GENERAL', age_rating: 0, genres: ['acao'],
      });
    }
    for (let i = 0; i < 10; i++) {
      const id = `00000000-0000-4000-9620-${String(i).padStart(12, '0')}`;
      rows.push({
        work_key: `work:${id}`, work_id: id, remaining_chapters: 30,
        oldest_task_at: '2026-12-09T01:00:00Z', pub_chapter_count: 5,
        runnable_sources: ['hipercool'], healthy_runnable_sources: ['hipercool'],
        has_recorded_routes: true, work_kind: 'MANHWA', content_rating: 'ADULT_18', age_rating: 18, genres: ['hentai'],
      });
    }
    const healthyPool = ['animy', 'pizzariascan', 'neotoons', 'fleurblanche', 'nhentaibr', 'hanamiheaven', 'manhastro', 'mangaflix'];
    for (let i = 0; i < 40; i++) {
      const id = `00000000-0000-4000-9630-${String(i).padStart(12, '0')}`;
      const src = healthyPool[i % healthyPool.length];
      const isAdult = i % 2 === 1;
      rows.push({
        work_key: `work:${id}`, work_id: id, remaining_chapters: 20,
        oldest_task_at: '2026-12-09T01:00:00Z', pub_chapter_count: 4,
        runnable_sources: [src], healthy_runnable_sources: [src],
        has_recorded_routes: true, work_kind: 'MANHWA',
        content_rating: isAdult ? 'ADULT_18' : 'GENERAL', age_rating: isAdult ? 18 : 0,
        genres: isAdult ? ['hentai'] : ['acao'],
      });
    }
    const fakePool = {
      query: vi.fn(async (sql: string) => (sql.includes('FROM importer_lite_ready_works') ? { rows } : { rows: [] })),
    } as any;
    const repo = new LiteRepository(fakePool, fakePool);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 36,
      maxPerSource: 2,
      sourceTiers: tracker.getTierMap([...healthyPool, 'gomangas', 'hipercool']),
      failingSources: new Set(tracker.getFailingSources()),
      categoryCaps: { normal: 18, adult: 18 },
    });
    expect(snap.focusWorkCount).toBe(36);
    expect(snap.focusSources.gomangas ?? 0).toBe(0);
    expect(snap.focusSources.hipercool ?? 0).toBeLessThanOrEqual(4);
  });

  it('bypasses sharp for >8MB valid images under RSS pressure while keeping magic-byte validation intact', async () => {
    const basePng = await sharp({
      create: { width: 400, height: 600, channels: 3, background: { r: 210, g: 210, b: 210 } },
    })
      .png()
      .toBuffer();
    // Append a valid ancillary PNG tEXt chunk > 8.5 MB before IEND so inspectImage validates full PNG structure
    const iendOffset = basePng.byteLength - 12;
    const textPayload = Buffer.concat([Buffer.from('Comment\0'), Buffer.alloc(8_600_000, 0x41)]);
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(textPayload.byteLength, 0);
    const typeBuf = Buffer.from('tEXt');
    const crcBuf = Buffer.alloc(4, 0);
    const largeValidPng = Buffer.concat([
      basePng.subarray(0, iendOffset),
      lenBuf,
      typeBuf,
      textPayload,
      crcBuf,
      basePng.subarray(iendOffset),
    ]);
    expect(largeValidPng.byteLength).toBeGreaterThan(8_500_000);

    const origMem = process.memoryUsage;
    vi.spyOn(process, 'memoryUsage').mockImplementation((() => ({
      rss: 470 * 1024 * 1024,
      heapUsed: 80 * 1024 * 1024,
      heapTotal: 110 * 1024 * 1024,
      external: 12 * 1024 * 1024,
      arrayBuffers: 8 * 1024 * 1024,
    })) as typeof origMem);

    try {
      const opt = await optimizePageToWebp(largeValidPng, { pageCount: 15 });
      expect(opt.reencoded).toBe(false);
      expect(opt.skippedReason).toBe('RSS_PRESSURE_BYPASS');
      expect(opt.encodeMs).toBe(0);
      expect(opt.mime).toBe('image/png');
      expect(opt.bytesOut).toBe(largeValidPng.byteLength);

      // Magic-byte / HTML rejection must still reject invalid payloads under RSS pressure
      await expect(optimizePageToWebp(Buffer.from('<!doctype html><html>error</html>'))).rejects.toThrow();
      await expect(normalizePageImageBeforeInspect(Buffer.from('<!doctype html><html>error</html>'))).rejects.toThrow(
        'PAGE_NON_IMAGE_RESPONSE',
      );

      // Oversized >19MB un-inspectable image under RSS pressure fails fast without touching sharp
      const oversizedFakePng = Buffer.concat([largeValidPng, Buffer.alloc(12_000_000, 0)]);
      await expect(normalizePageImageBeforeInspect(oversizedFakePng)).rejects.toThrow('RSS_PRESSURE_NORMALIZE_SKIPPED');
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('tightens 1448 MiB native OOM thresholds (<1050 MiB) and reacts in <=2s via refreshMemoryPressure', async () => {
    const MIB = 1024 * 1024;
    const buffers = new AsyncSemaphore(64, 'test-1448-buffers');
    const bytes = new PageByteBudget(80 * MIB);
    const guard = new LiteMemoryPressureGuard(buffers, bytes, 32, 80 * MIB, 1448);

    const normal = guard.sample({
      rss: 700 * MIB, heapUsed: 180 * MIB, heapTotal: 250 * MIB, external: 24 * MIB, arrayBuffers: 12 * MIB,
    });
    expect(normal.state).toBe('NORMAL');
    expect(normal.normalRssMiB).toBe(811);
    expect(normal.criticalRssMiB).toBe(956);
    expect(normal.criticalRssMiB!).toBeLessThan(1050);

    const reduced = guard.sample({
      rss: 830 * MIB, heapUsed: 180 * MIB, heapTotal: 250 * MIB, external: 24 * MIB, arrayBuffers: 12 * MIB,
    });
    expect(reduced.state).toBe('REDUCED');
    expect(buffers.capacity).toBeLessThanOrEqual(24);
    expect(bytes.capacityBytes).toBeLessThanOrEqual(48 * MIB);

    const critical = guard.sample({
      rss: 965 * MIB, heapUsed: 180 * MIB, heapTotal: 250 * MIB, external: 24 * MIB, arrayBuffers: 12 * MIB,
    });
    expect(critical.state).toBe('CRITICAL');
    expect(buffers.capacity).toBe(1);
    expect(bytes.capacityBytes).toBe(20 * MIB);

    // Verify refreshMemoryPressure() triggers fast 2s admission step-down all the way down to memHardFloor (2)
    const runtime = Object.create(ImporterLiteRuntime.prototype) as any;
    runtime.memoryPressureEnabled = true;
    runtime.memoryPressureGuard = guard;
    runtime.sourceMetadataLaneGate = new AsyncSemaphore(6, 'test-meta-lane');
    runtime.metadataTurboMode = { enabled: false };
    runtime.logger = { info: vi.fn(), warn: vi.fn() };
    runtime.manualProtectiveStop = { active: false };
    runtime.operatorChapterAdmissionCap = 24;
    runtime.chapterWorkerCapacity = 24;
    runtime.adaptiveChapterAdmissionCap = 24;
    runtime.adaptiveHealthyStreak = 0;
    runtime.adaptiveAdmissionReason = 'operator-ceiling';
    runtime.lastMemoryAdaptiveCheckAt = 0;
    runtime.lastSiteProbe = { state: 'HEALTHY', checkedAt: new Date().toISOString(), latencyMs: 120 };
    runtime.chapterAdmissionGate = new AsyncSemaphore(24, 'test-ch-adm');
    runtime.executor = {
      getEffectiveChapterAdmissionCap: () => runtime.chapterAdmissionGate.capacity,
      setEffectiveChapterAdmissionCap: vi.fn(),
    };
    runtime.configuredPageBufferCapacity = 48;
    runtime.containerRamMiB = 1448;
    runtime.config = {};

    const memSpy = vi.spyOn(process, 'memoryUsage').mockReturnValue({
      rss: 980 * MIB, heapUsed: 200 * MIB, heapTotal: 280 * MIB, external: 24 * MIB, arrayBuffers: 12 * MIB,
    } as NodeJS.MemoryUsage);
    const nowSpy = vi.spyOn(Date, 'now');
    try {
      nowSpy.mockReturnValue(10_000);
      runtime.refreshMemoryPressure(); // 24 -> 12
      expect(runtime.chapterAdmissionGate.capacity).toBe(12);
      nowSpy.mockReturnValue(12_000);
      runtime.refreshMemoryPressure(); // 12 -> 6 (not clamped back to siteFloor 12!)
      expect(runtime.chapterAdmissionGate.capacity).toBe(6);
      nowSpy.mockReturnValue(14_000);
      runtime.refreshMemoryPressure(); // 6 -> 3
      expect(runtime.chapterAdmissionGate.capacity).toBe(3);
      nowSpy.mockReturnValue(16_000);
      runtime.refreshMemoryPressure(); // 3 -> 2 (memHardFloor)
      expect(runtime.chapterAdmissionGate.capacity).toBe(2);

      // Recovery must not lock out when reason transitioned to adaptive-step-up,
      // and REDUCED WARN logs must be throttled to 30s.
      memSpy.mockReturnValue({
        rss: 820 * MIB, heapUsed: 200 * MIB, heapTotal: 280 * MIB, external: 24 * MIB, arrayBuffers: 12 * MIB,
      } as NodeJS.MemoryUsage);
      nowSpy.mockReturnValue(20_000);
      runtime.refreshMemoryPressure(); // CRITICAL -> REDUCED (first REDUCED warn)
      expect(runtime.logger.warn).toHaveBeenCalledTimes(1);

      memSpy.mockReturnValue({
        rss: 640 * MIB, heapUsed: 200 * MIB, heapTotal: 280 * MIB, external: 24 * MIB, arrayBuffers: 12 * MIB,
      } as NodeJS.MemoryUsage);
      runtime.adaptiveChapterAdmissionCap = 6;
      runtime.adaptiveAdmissionReason = 'adaptive-step-up';
      runtime.applyEffectiveChapterAdmissionCap(6, 'adaptive-step-up', 2);

      nowSpy.mockReturnValue(22_000);
      runtime.refreshMemoryPressure(); // REDUCED -> NORMAL, 6 -> 8 (+2 at rss <= normalRssMiB - 40)
      expect(runtime.chapterAdmissionGate.capacity).toBe(8);
      expect(runtime.adaptiveAdmissionReason).toBe('adaptive-memory-recover');

      // Second REDUCED transition within 30s must NOT emit another WARN
      memSpy.mockReturnValue({
        rss: 820 * MIB, heapUsed: 200 * MIB, heapTotal: 280 * MIB, external: 24 * MIB, arrayBuffers: 12 * MIB,
      } as NodeJS.MemoryUsage);
      nowSpy.mockReturnValue(25_000);
      runtime.refreshMemoryPressure();
      expect(runtime.logger.warn).toHaveBeenCalledTimes(1);
    } finally {
      memSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it('HentaiHomeAdapter rejects video-only iframe posts and avoids <header> 300x58 logo fallback while preserving .fotos galleries', async () => {
    const adapter = new HentaiHomeAdapter(new HostRateLimiter(100), (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/wp-json/wp/v2/posts/27291')) {
        return new Response(
          JSON.stringify({
            id: 27291,
            link: 'https://www.hentaihome.net/video-post/',
            content: { rendered: '<p><iframe src="https://www.videoputaria.com/incorporar/abc" allowfullscreen></iframe></p>' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/wp-json/wp/v2/posts/27455')) {
        return new Response(
          JSON.stringify({
            id: 27455,
            link: 'https://www.hentaihome.net/video-thumb-post/',
            content: {
              rendered:
                '<p><a href="https://www.hentaihome.net/video-thumb-post"><img src="https://www.hentaihome.net/wp-content/uploads/2014/03/de-quatro-300x168.png" /></a></p>' +
                '<p><iframe src="https://www.videoputaria.com/incorporar/xyz" allowfullscreen></iframe></p>',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/wp-json/wp/v2/posts/99901')) {
        return new Response(
          JSON.stringify({ id: 99901, link: 'https://www.hentaihome.net/no-gallery-container/', content: { rendered: '' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/no-gallery-container/')) {
        return new Response(
          '<html><body><header><img src="https://www.hentaihome.net/wp-content/uploads/2026/03/hentaihome.webp" /></header><div>Sem galeria</div></body></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (url.includes('/wp-json/wp/v2/posts/219595')) {
        return new Response(
          JSON.stringify({ id: 219595, link: 'https://www.hentaihome.net/doce-mika/', content: { rendered: '' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        `<html><body>
          <header><img src="https://www.hentaihome.net/wp-content/uploads/2026/03/hentaihome.webp" /></header>
          <div class="post-conteudo">
            <div class="fotos">
              <a href="https://www.pontogay.com/?utm_source=hh"><img src="https://www.hentaihome.net/wp-content/uploads/2026/03/cta-150x40.png" /></a>
              <img src="https://img.hentaihome.net/wp-content/uploads/2026/12/mika-01.webp" />
              <img src="https://img.hentaihome.net/wp-content/uploads/2026/12/mika-02.webp" />
            </div>
          </div>
        </body></html>`,
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }) as typeof fetch);

    await expect(adapter.fetchChapterPages('27291|https://www.hentaihome.net/video-post/'))
      .rejects.toThrow('CHAPTER_CONTENT_INVALID_PLACEHOLDER');
    await expect(adapter.fetchChapterPages('27455|https://www.hentaihome.net/video-thumb-post/'))
      .rejects.toThrow('CHAPTER_CONTENT_INVALID_PLACEHOLDER');
    await expect(adapter.fetchChapterPages('99901|https://www.hentaihome.net/no-gallery-container/'))
      .resolves.toEqual([]);
    await expect(adapter.fetchChapterPages('219595|https://www.hentaihome.net/doce-mika/'))
      .resolves.toEqual([
        'https://img.hentaihome.net/wp-content/uploads/2026/12/mika-01.webp',
        'https://img.hentaihome.net/wp-content/uploads/2026/12/mika-02.webp',
      ]);
  });

  it('FenixProjectAdapter isolates #reader-pages and skips 142/160 derived thumbnails', async () => {
    const fenix = new FenixProjectAdapter(new HostRateLimiter(100), (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/capitulo-37')) {
        return new Response(
          `<main>
            <img src="https://fenixproject.website/storage/derivadas/abc/142.webp" class="rounded-full" />
            <img src="https://fenixproject.website/storage/derivadas/def/160.webp" />
            <div>Capítulo indisponível</div>
          </main>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      return new Response(
        `<main>
          <img src="https://fenixproject.website/storage/derivadas/abc/142.webp" />
          <div id="reader-pages">
            <img src="https://fenixproject.website/storage/manhwas/175/capitulos/5546/01.webp" />
            <img src="https://fenixproject.website/storage/manhwas/175/capitulos/5546/02.webp" />
          </div>
        </main>`,
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }) as typeof fetch);

    expect(await fenix.fetchChapterPages('/manga/duque/capitulo-37')).toEqual([]);
    expect(await fenix.fetchChapterPages('/manga/duque/capitulo-1')).toEqual([
      'https://fenixproject.website/storage/manhwas/175/capitulos/5546/01.webp',
      'https://fenixproject.website/storage/manhwas/175/capitulos/5546/02.webp',
    ]);
  });

  it('universal validator rejects tiny icons/banners (300x58, 300x168, 80x88, 142x195, 355x415+380x420) pre-upload while preserving webtoon strips (760x15003, 800x34, 654x872)', async () => {
    expect(KNOWN_PLACEHOLDER_HASHES.has('5e72f17844358eef908414ba258cf01cb81a51eed414d62beac7054b8543f1a9')).toBe(true);
    expect(KNOWN_PLACEHOLDER_HASHES.has('630fe574d7755d943742a737532b4e03b1cf9e66ea9aa34bab8281f39d450818')).toBe(true);

    // Individual page rules
    expect(isTinyNonComicPageDimension(80, 88)).toBe(true);
    expect(isTinyNonComicPageDimension(142, 195)).toBe(true);
    expect(isTinyNonComicPageDimension(300, 58)).toBe(true);
    expect(isTinyNonComicPageDimension(300, 168)).toBe(true);
    expect(isTinyNonComicPageDimension(800, 34)).toBe(false); // webtoon horizontal slice
    expect(isTinyNonComicPageDimension(760, 15003)).toBe(false); // tall webtoon strip
    expect(isTinyNonComicPageDimension(654, 872)).toBe(false); // standard comic page

    // Low page-count (1-2 pages) rules
    expect(isLowPageCountTinyChapter([{ width: 355, height: 415 }, { width: 380, height: 420 }])).toBe(true);
    expect(isLowPageCountTinyChapter([{ width: 209, height: 300 }])).toBe(true);
    expect(isLowPageCountTinyChapter([{ width: 760, height: 15003 }])).toBe(false);
    expect(isLowPageCountTinyChapter([{ width: 654, height: 872 }, { width: 654, height: 872 }])).toBe(false);

    // End-to-end LiteExecutor check: 80x88 icon & 355x415+380x420 2-page chapter must fail BEFORE storage.upload
    const makePng = (width: number, height: number) =>
      sharp({ create: { width, height, channels: 3, background: { r: 120, g: 120, b: 120 } } }).png().toBuffer();

    const tiny80x88 = await makePng(80, 88);
    const thumb355 = await makePng(355, 415);
    const thumb380 = await makePng(380, 420);
    const strip760 = await makePng(760, 15003);
    const page654 = await makePng(654, 872);

    const uploadSpy = vi.fn().mockResolvedValue('tg:ok');
    const finishSpy = vi.fn().mockResolvedValue(true);
    const completeSpy = vi.fn().mockResolvedValue(true);
    const workId = '00000000-0000-4000-8000-000000000001';
    const buildExec = (urls: string[]) => {
      const dbQuery = async (sql: string) => {
        if (sql.includes('FROM importer_lite_chapter_sources s')) {
          return {
            rows: [{
              source: 'neotoons',
              source_work_id: 'w1',
              source_chapter_id: 'c1',
              canonical_chapter_key: 'pt-br|default|chapter|1|-',
              work_id: workId,
              language: 'pt-BR',
              edition: 'default',
              source_rank: 1,
              confirmed: true,
              has_chapter: true,
              created_at: new Date('2026-11-29T00:00:00Z'),
              health: 'HEALTHY',
              cooldown_until: null,
              enabled: true,
              status: 'ACTIVE',
              source_cooldown: null,
              chapter_ingestion_enabled: true,
              legacy_chapter_id: null,
              legacy_published_at: null,
              has_upload_receipts: false,
            }],
          };
        }
        if (sql.includes('INSERT INTO importer_lite_chapters') || sql.includes('INSERT INTO chapters')) {
          return { rows: [{ chapter_id: 'ch-1', id: 'ch-1' }] };
        }
        return { rows: [] };
      };
      return new LiteExecutor(
        {
          query: dbQuery,
          connect: async () => ({ query: dbQuery, release: () => {} }),
        } as unknown as Pool,
      {
        routeWorkSnapshot: async () => ({
          title: 'Test', slug: 'test', coverId: 'c1', coverReady: true, coverBytes: 1000,
          legacy: null,
          sources: [{
            source: 'neotoons', sourceWorkId: 'w1', sourceChapterId: 'c1',
            canonicalChapterKey: 'pt-br|default|chapter|1|-', workId,
            language: 'pt-BR', edition: 'default', sourceRank: 1, confirmed: true,
            hasChapter: true, health: 'HEALTHY', cooldownUntil: null,
          }],
        }),
        uploadReceipts: async () => new Map(),
        checkpoint: async () => true,
        reserveUploads: async (items: any[]) => items.map((it) => ({ taskId: it.taskId, pagePosition: it.pagePosition, state: 'INTENT', mediaId: `m-${it.pagePosition}` })),
        recordUploadReceipts: async () => undefined,
        markUploadPersisted: async () => undefined,
        markUploadUnknown: async () => undefined,
        markUploadRetryable: async () => undefined,
        upsertChapterRecord: async () => 'ch-1',
        completeImportAndEnqueuePublish: completeSpy,
        completeImportAndPublish: completeSpy,
        finish: finishSpy,
        recordSourceFailure: vi.fn().mockResolvedValue(undefined),
      } as unknown as LiteRepository,
      { get: () => ({ fetchChapterPages: async () => urls }) } as unknown as SourceRegistry,
      {
        upload: uploadSpy,
        getLastBotReference: () => null,
        getLastShardId: () => null,
        getLastChannelId: () => null,
        getLastMessageId: () => null,
      } as unknown as StorageProvider,
      '00000000-0000-4000-8000-000000000009',
      new AsyncSemaphore(8, 'dl'),
      8,
      new AsyncSemaphore(16, 'buf'),
      new HostRateLimiter(50),
      12,
    );
    };

    const origFetch = globalThis.fetch;
    try {
      const baseTask: LiteTask = {
        id: 'task-dim-1', taskType: 'IMPORT_CHAPTER',
        workId: '00000000-0000-4000-8000-000000000001',
        workKey: 'work:00000000-0000-4000-8000-000000000001',
        chapterKey: 'pt-br|default|chapter|1|-',
        priority: 'P1', basePriority: 2, state: 'RUNNING', idempotencyKey: 'dim-1',
        attempts: 0, maxAttempts: 8, monitoring: false,
        payload: { displayNumber: '1', language: 'pt-BR', edition: 'default', orderKey: '1' },
        checkpoint: {}, nextRunAt: new Date(),
      };

      // Case 1: NeoToons 80x88 icon
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(tiny80x88, { status: 200 })) as any;
      await buildExec(['https://cdn.neotoons.com.br/icon.png']).importChapter({ ...baseTask }, 'w1');
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(finishSpy).toHaveBeenLastCalledWith(expect.anything(), 'w1', expect.objectContaining({
        state: 'BLOCKED',
        reason: expect.stringContaining('CHAPTER_CONTENT_INVALID_PLACEHOLDER:TINY_PAGE_80x88'),
      }));

      // Case 2: 2-page thumbnail chapter (355x415 + 380x420)
      let idx = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => new Response(idx++ === 0 ? thumb355 : thumb380, { status: 200 })) as any;
      await buildExec(['https://cdn.example/t1.png', 'https://cdn.example/t2.png']).importChapter({ ...baseTask, id: 'task-dim-2' }, 'w1');
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(finishSpy).toHaveBeenLastCalledWith(expect.anything(), 'w1', expect.objectContaining({
        state: 'BLOCKED',
        reason: expect.stringContaining('CHAPTER_CONTENT_INVALID_PLACEHOLDER:LOW_PAGE_TINY'),
      }));

      // Case 3: Real webtoon strip 760x15003 + 654x872 passes cleanly
      let wIdx = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => new Response(wIdx++ === 0 ? strip760 : page654, { status: 200 })) as any;
      await buildExec(['https://cdn.example/strip.png', 'https://cdn.example/p2.png']).importChapter({ ...baseTask, id: 'task-dim-3' }, 'w1');
      expect(uploadSpy).toHaveBeenCalledTimes(2);
      expect(completeSpy).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('compactHeartbeatLogPayload keeps oversized deferred heartbeats under 14 KiB while preserving runtimeFingerprint', () => {
    const mockPool = { query: vi.fn().mockResolvedValue({ rows: [] }), connect: vi.fn() } as unknown as Pool;
    const rt = new ImporterLiteRuntime(
      mockPool,
      {} as any,
      {} as SourceRegistry,
      {} as StorageProvider,
      {
        IMPORTER_USER_ID: '00000000-0000-4000-8000-000000000009',
        WORKER_ID: 'test-worker',
        DOWNLOAD_INFLIGHT_CONCURRENCY: 16,
        BUFFERED_PAGE_CONCURRENCY: 32,
        LITE_CHAPTER_WORKERS: 24,
        MAX_CONCURRENT_CHAPTERS: 24,
        TESTED_CONCURRENCY_CEILING: 24,
        BATCH_PAGE_DOWNLOAD_CONCURRENCY: 10,
        SOURCE_OPERATION_TIMEOUT_MS: 30_000,
        TELEGRAM_MEDIA_CONCURRENCY: 10,
        UPLOAD_RATE_LIMIT_BYTES_PER_SEC: 10_000_000,
        QUEUE_LEASE_DURATION_SECONDS: 180,
      } as any,
    );
    const hugeSources = Object.fromEntries(
      Array.from({ length: 70 }, (_, i) => [`source_${i}`, { state: 'HEALTHY', rps: 4, samples: Array(20).fill(123) }]),
    );
    const oversized = {
      runtime: 'lite',
      runtimeInstanceId: 'w@1',
      runtimeFingerprint: { gitSha: 'fcdf8c1c', buildId: 'b1' },
      leader: true,
      snapshotDeferred: 'CHAPTER_BUSY',
      p1FocusGroup: {
        targetSize: 20,
        focusWorkCount: 20,
        focusWorkKeys: Array.from({ length: 50 }, (_, i) => `work:${i}`),
        focusGenres: hugeSources,
        focusSources: hugeSources,
      },
      sourceFairness: {
        effectiveChapterAdmissionCap: 24,
        readySources: Array.from({ length: 70 }, (_, i) => `src_${i}`),
        burst: hugeSources,
        sourcePerformance: hugeSources,
      },
      sourceRate: hugeSources,
      liveness: {
        rssMb: 619,
        heapUsedMb: 90,
        workers: Array.from({ length: 24 }, (_, i) => ({ workerId: `w-${i}`, stage: 'DOWNLOAD', detail: 'x'.repeat(200) })),
      },
      observedAt: new Date().toISOString(),
    };
    expect(Buffer.byteLength(JSON.stringify(oversized), 'utf8')).toBeGreaterThan(30_000);
    const compacted = rt.compactHeartbeatLogPayload(oversized);
    expect(Buffer.byteLength(JSON.stringify(compacted), 'utf8')).toBeLessThanOrEqual(14_000);
    expect(compacted.compactedForLog).toBe(true);
    expect(compacted.runtimeFingerprint).toEqual({ gitSha: 'fcdf8c1c', buildId: 'b1' });
  });

  it('claimNext allows paced P2 chapter admission when claimGateHeld uses the last chapter permit and retries softly on null', async () => {
    const claimP2PacedChapter = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'p2-task-1', taskType: 'IMPORT_CHAPTER', priority: 'P2', payload: {} });
    const mockPool = { query: vi.fn().mockResolvedValue({ rows: [] }), connect: vi.fn() } as unknown as Pool;
    const rt = new ImporterLiteRuntime(
      mockPool,
      {} as any,
      {} as SourceRegistry,
      {} as StorageProvider,
      {
        IMPORTER_USER_ID: '00000000-0000-4000-8000-000000000009',
        WORKER_ID: 'test-worker',
        DOWNLOAD_INFLIGHT_CONCURRENCY: 8,
        BUFFERED_PAGE_CONCURRENCY: 16,
        LITE_CHAPTER_WORKERS: 2,
        MAX_CONCURRENT_CHAPTERS: 2,
        TESTED_CONCURRENCY_CEILING: 2,
        BATCH_PAGE_DOWNLOAD_CONCURRENCY: 4,
        SOURCE_OPERATION_TIMEOUT_MS: 30_000,
        TELEGRAM_MEDIA_CONCURRENCY: 4,
        UPLOAD_RATE_LIMIT_BYTES_PER_SEC: 10_000_000,
        QUEUE_LEASE_DURATION_SECONDS: 180,
      } as any,
    );
    vi.stubEnv('V3_P2_CHAPTER_PACED_INTERVAL_MS', '25000');
    try {
      (rt as any).isRuntimeLeader = true;
      (rt as any).manualProtectiveStop = { active: false, reason: null, checkedAt: new Date().toISOString() };
      (rt as any).queue = {
        claimFreshP0Chapter: vi.fn().mockResolvedValue(null),
        claimP2PacedChapter,
        claim: vi.fn().mockResolvedValue(null),
        getP1FocusWorkKeys: () => [],
      };
      // Simulate all 2 permits held by active workers (available === 0, active === capacity)
      await (rt as any).chapterAdmissionGate.acquire();
      await (rt as any).chapterAdmissionGate.acquire();
      expect((rt as any).chapterAdmissionGate.available).toBe(0);

      const first = await (rt as any).claimNext('w-1', true);
      expect(first).toBeNull();
      expect(claimP2PacedChapter).toHaveBeenCalledTimes(1);
      // Should schedule a short 3s retry backoff rather than consuming the full 25s interval
      const elapsedAfterNull = Date.now() - (rt as any).lastP2ChapterPacedAt;
      expect(elapsedAfterNull).toBeGreaterThanOrEqual(21_000);

      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_500);
      const second = await (rt as any).claimNext('w-1', true);
      expect(second?.id).toBe('p2-task-1');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('WpGalleryAdapter logs transient timeouts as WARN, extracts fallback synopsis/aliases, and UniversoHentaiAdapter blocks offsite anchors', async () => {
    const uh = new UniversoHentaiAdapter();
    expect((uh as any).preferLargestSrcset).toBe(true);
    expect((uh as any).filterOffsiteAnchorImages).toBe(true);

    const warnSpy = vi.spyOn((uh as any).logger, 'warn');
    const errorSpy = vi.spyOn((uh as any).logger, 'error');
    const timeoutErr = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    (uh as any).transport = vi.fn().mockRejectedValue(timeoutErr);
    await expect(uh.fetchWorkSnapshot('999')).rejects.toThrow(/timeout/i);
    expect(warnSpy).toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    const hh = new HentaiHomeAdapter(undefined, (async () => new Response(JSON.stringify({
      id: 42,
      slug: 'visita-inesperada-da-prima',
      link: 'https://www.hentaihome.net/visita-inesperada-da-prima/',
      title: { rendered: 'Visita Inesperada da Prima [PT-BR]' },
      excerpt: { rendered: '' },
      content: { rendered: '<img src="https://cdn.hentaihome.net/p1.jpg" />' },
      _embedded: {
        'wp:term': [[{ name: 'Incesto' }, { name: 'Colorido' }]],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as any);
    const snap = await hh.fetchWorkSnapshot('42');
    expect(snap.details.synopsis).toContain('Visita Inesperada da Prima');
    expect(snap.details.synopsis).toContain('Incesto');
    expect((snap.details.alternativeTitles || []).length).toBeGreaterThanOrEqual(1);
  });

  it('LiteMemoryPressureGuard respects explicit 1448 MiB budget and keeps 619 MiB in NORMAL state', () => {
    vi.stubEnv('DISCLOUD_RAM_MB', '1448');
    try {
      const containerRam = detectContainerRamMiB();
      expect(containerRam).toBe(1448);
      const guard = new LiteMemoryPressureGuard(
        new AsyncSemaphore(24, 'mem_1448_pages'),
        new PageByteBudget(128 * 1024 * 1024),
        24,
        128 * 1024 * 1024,
        containerRam,
      );
      const snap = guard.sample({
        rss: 619 * 1024 * 1024,
        heapUsed: 90 * 1024 * 1024,
        heapTotal: 140 * 1024 * 1024,
        external: 12 * 1024 * 1024,
        arrayBuffers: 8 * 1024 * 1024,
      });
      expect(snap.state).toBe('NORMAL');
      expect(snap.pauseLowPriorityMetadata).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('isolates local Sharp/RSS backpressure from source health cooldowns and schedules clean RETRY_WAIT', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const repo = new LiteRepository({ query } as unknown as Pool, { query } as unknown as Pool);
    await repo.recordSourceFailure('manhastro', new Error('WEBP_HEAVY_SLOT_QUEUE_SATURATED'));
    await repo.recordSourceFailure('manhastro', new Error('RSS_PRESSURE_NORMALIZE_SKIPPED'));
    await repo.recordSourceFailure('covenscan', new Error('IMAGE_NORMALIZE_TIMEOUT'));
    expect(query).not.toHaveBeenCalled();

    const finish = vi.fn(async () => {});
    const recordSourceFailure = vi.fn(async () => {});
    const fakeQueue = {
      loadChapterRoutesAndState: vi.fn(async () => ({
        routes: [
          {
            source: 'manhastro',
            sourceChapterId: 'ch-1',
            sourceRank: 1,
            confirmed: true,
            hasChapter: true,
            sourceEnabled: true,
            sourceChapterIngestionEnabled: true,
            language: 'und',
            edition: 'default',
          },
          {
            source: 'animy',
            sourceChapterId: 'ch-2',
            sourceRank: 2,
            confirmed: true,
            hasChapter: true,
            sourceEnabled: true,
            sourceChapterIngestionEnabled: true,
            language: 'und',
            edition: 'default',
          },
        ],
        legacy: null,
        hasUploadReceipts: false,
      })),
      uploadReceipts: vi.fn(async () => new Map()),
      renewLease: vi.fn(async () => true),
      checkpoint: vi.fn(async () => true),
      recordSourceFailure,
      finish,
    } as unknown as LiteRepository;
    const fakeRegistry = {
      get: vi.fn(() => ({
        fetchChapterPages: vi.fn(async () => ['https://cdn.example.com/1.png']),
      })),
    } as unknown as SourceRegistry;
    const executor = new LiteExecutor(
      {
        query: vi.fn(async (sql: string) => {
          if (sql.includes('FROM importer_lite_chapter_sources')) {
            return {
              rows: [
                {
                  source: 'manhastro',
                  source_work_id: 'w-1',
                  source_chapter_id: 'ch-1',
                  canonical_chapter_key: 'pt-br|default|chapter|1|-',
                  work_id: 'work-bp-1',
                  language: 'und',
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
                  legacy_chapter_id: null,
                  legacy_published_at: null,
                  has_upload_receipts: false,
                },
                {
                  source: 'animy',
                  source_work_id: 'w-2',
                  source_chapter_id: 'ch-2',
                  canonical_chapter_key: 'pt-br|default|chapter|1|-',
                  work_id: 'work-bp-1',
                  language: 'und',
                  edition: 'default',
                  source_rank: 2,
                  confirmed: true,
                  has_chapter: true,
                  created_at: new Date(),
                  health: 'HEALTHY',
                  cooldown_until: null,
                  enabled: true,
                  status: 'ACTIVE',
                  source_cooldown: null,
                  chapter_ingestion_enabled: true,
                  legacy_chapter_id: null,
                  legacy_published_at: null,
                  has_upload_receipts: false,
                },
              ],
            };
          }
          return { rows: [] };
        }),
      } as unknown as Pool,
      fakeQueue,
      fakeRegistry,
      {} as StorageProvider,
      '00000000-0000-4000-8000-000000000099',
      new AsyncSemaphore(8, 'test-dl-bp'),
      4,
      new AsyncSemaphore(16, 'test-buf-bp'),
      new HostRateLimiter(5),
      8,
    );

    const origMem = process.memoryUsage;
    const basePng = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 200, g: 200, b: 200 } },
    })
      .png()
      .toBuffer();
    const oversizedUninspectable = Buffer.concat([basePng, Buffer.alloc(19_500_000, 0)]);

    vi.spyOn(process, 'memoryUsage').mockImplementation((() => ({
      rss: 950 * 1024 * 1024,
      heapUsed: 150 * 1024 * 1024,
      heapTotal: 220 * 1024 * 1024,
      external: 12 * 1024 * 1024,
      arrayBuffers: 8 * 1024 * 1024,
    })) as typeof origMem);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(oversizedUninspectable, { status: 200 })));

    try {
      const task: LiteTask = {
        id: 'task-bp-1',
        taskType: 'IMPORT_CHAPTER',
        workId: 'work-bp-1',
        workKey: 'work:work-bp-1',
        chapterKey: 'pt-br|default|chapter|1|-',
        priority: 'P1',
        state: 'RUNNING',
        attempts: 3,
        maxAttempts: 3,
        payload: { displayNumber: '1' },
        checkpoint: {},
      };
      await executor.importChapter(task, 'worker-bp-1');
      expect(recordSourceFailure).not.toHaveBeenCalled();
      expect(finish).toHaveBeenCalledTimes(1);
      const finishArgs = (finish.mock.calls[0] as unknown as [unknown, unknown, { state: string; reason: string; checkpoint?: Record<string, unknown> }])[2];
      expect(finishArgs.reason).toContain('RSS_PRESSURE_NORMALIZE_SKIPPED');
      expect(finishArgs.state).toBe('RETRY_WAIT');
      expect(finishArgs.checkpoint?.lastFailedSource).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it('DeduplicationEngine avoids cross-connection pg_advisory_lock/unlock on pooled clients', async () => {
    const sqlCalls: string[] = [];
    const mockClient = {
      sql: vi.fn(async (q: string) => {
        sqlCalls.push(q);
        return { rows: [] };
      }),
      from: (table: string) => {
        const chain: any = {
          select: () => chain,
          insert: () => Promise.resolve({ error: null }),
          upsert: () => chain,
          eq: () => chain,
          not: () => chain,
          or: () => chain,
          limit: () => chain,
          overlaps: () => chain,
          in: () => chain,
          then: (resolve: (val: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
          maybeSingle: () => Promise.resolve({ data: null, error: null }),
          single: () => Promise.resolve({ data: table === 'importer_work_mappings' ? { id: 'map-1' } : null, error: null }),
        };
        return chain;
      },
    };
    const engine = new DeduplicationEngine(mockClient as any);
    const res = await engine.resolveWork(
      {
        sourceWorkId: 'src-w-1',
        title: 'Unique Advisory Lock Test Work',
        slug: 'unique-advisory-lock-test-work',
      },
      'manhastro',
    );
    expect(res.status).toBe('NEW_WORK');
    expect(sqlCalls.some((q) => q.includes('pg_advisory_lock') || q.includes('pg_advisory_unlock'))).toBe(false);
  });

  it('excludes placeholder, anti-scrape, and animated media blocks from orphan_drafts reopening loop', async () => {
    expect(NON_RECOVERABLE_REASONS).toEqual(expect.arrayContaining([
      'CHAPTER_OWNED_BY_OTHER_ORIGIN%',
      'WORK_PROSE_NOVEL%',
      'CHAPTER_CONTENT_INVALID_PLACEHOLDER%',
      'CLIENT_SIDE_ANTI_SCRAPE_BLOCKED%',
      'UNSUPPORTED_ANIMATED_MEDIA%',
      '%LICENSED%',
    ]));

    const queries: Array<{ sql: string; params?: any[] }> = [];
    const clientMock = {
      query: vi.fn().mockImplementation(async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        if (sql.includes('importer_lite_tasks') && sql.includes("state = 'READY'") && sql.includes('count(*)::int AS cnt')) {
          return { rows: [{ cnt: 0 }], rowCount: 1 };
        }
        if (sql.includes('remaining_eligible')) {
          return { rows: [{ remaining_eligible: 0, external_waiting: 0, review_waiting: 0, next_eval: null }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    };
    const poolMock = {
      connect: vi.fn().mockResolvedValue(clientMock),
      query: clientMock.query,
    };

    const res = await runDeterministicAutoRecoveryCycle(poolMock as any, async () => {}, {
      batchLimit: 50,
      crossSourceLimit: 10,
      runDeepMaintenance: true,
    });

    expect(res.requeuedOrphanDrafts).toBe(0);
    const orphanQuery = queries.find((q) => q.sql.includes('WITH orphan_drafts AS'));
    expect(orphanQuery).toBeDefined();
    expect(orphanQuery!.sql).toContain('NOT LIKE ALL($3::text[])');
    expect(orphanQuery!.sql).toContain("bt.state = 'BLOCKED'");
    expect(orphanQuery!.sql).toContain('LIKE ANY($3::text[])');
    expect(orphanQuery!.params?.[2]).toEqual([...NON_RECOVERABLE_REASONS]);
  });

  it('filters runnable frontier tasks before LIMIT in raw_adult_works and scales healthy nhentaibr during adult deficit', async () => {
    const capturedSql: string[] = [];
    const rows: any[] = [];
    const normalSources = ['nexus', 'cerisescans', 'covenscan', 'taimumangas', 'animy', 'montetai'];
    for (let i = 0; i < 18; i++) {
      const id = `00000000-0000-4000-9100-${String(i).padStart(12, '0')}`;
      const src = normalSources[i % normalSources.length];
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 20,
        oldest_task_at: '2026-12-09T10:00:00Z',
        pub_chapter_count: 3,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'GENERAL',
        age_rating: 0,
        genres: ['action'],
        views_total: 100,
      });
    }
    for (let i = 0; i < 4; i++) {
      const id = `00000000-0000-4000-9200-${String(i).padStart(12, '0')}`;
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 10,
        oldest_task_at: '2026-12-09T10:00:00Z',
        pub_chapter_count: 2,
        runnable_sources: ['manhastro'],
        healthy_runnable_sources: [],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'ADULT_18',
        age_rating: 18,
        genres: ['hentai'],
        views_total: 40,
      });
    }
    for (let i = 0; i < 10; i++) {
      const id = `00000000-0000-4000-9300-${String(i).padStart(12, '0')}`;
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 1,
        oldest_task_at: '2026-12-09T10:00:00Z',
        pub_chapter_count: 0,
        runnable_sources: ['nhentaibr'],
        healthy_runnable_sources: ['nhentaibr'],
        has_recorded_routes: true,
        work_kind: 'DOUJINSHI',
        content_rating: 'ADULT_18',
        age_rating: 18,
        genres: ['hentai'],
        views_total: 80,
      });
    }

    const dbMock = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        capturedSql.push(sql);
        if (sql.includes('WITH current_focus_works AS')) return { rows };
        return { rows: [] };
      }),
    };
    const repo = new LiteRepository(dbMock as any, dbMock as any);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 36,
      maxPerSource: 4,
      categoryCaps: { normal: 18, adult: 18 },
      sourceTiers: new Map([['nhentaibr', 'FAST']]),
    });

    const focusSql = capturedSql.find((s) => s.includes('raw_adult_works AS'));
    expect(focusSql).toBeDefined();
    const rawAdultSlice = focusSql!.slice(
      focusSql!.indexOf('raw_adult_works AS'),
      focusSql!.indexOf('candidate_adult_works AS'),
    );
    expect(rawAdultSlice).toContain('CROSS JOIN runnable_source_arr rsa');
    expect(rawAdultSlice).toContain('rcs.source = ANY(rsa.arr)');

    expect(snap.focusSources.nhentaibr || 0).toBeGreaterThanOrEqual(6);
    expect(snap.focusSources.manhastro || 0).toBe(0);
  });
});
