import { describe, expect, it, vi } from 'vitest';
import { ImperioDaBritanniaAdapter } from '../src/sources/imperiodabritannia/imperiodabritannia-adapter.js';
import { EgoToonsAdapter } from '../src/sources/egotoons/egotoons-adapter.js';
import { HipertoonAdapter } from '../src/sources/hipertoon/hipertoon-adapter.js';
import { DropeScanAdapter } from '../src/sources/dropescan/dropescan-adapter.js';
import { NeoToonsAdapter } from '../src/sources/neotoons/neotoons-adapter.js';
import { MangoToonsAdapter } from '../src/sources/mangotoons/mangotoons-adapter.js';
import { ManhastroAdapter } from '../src/sources/manhastro/manhastro-adapter.js';
import { LiteRepository } from '../src/lite/repository.js';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';
import { SOURCE_CONCURRENCY_LIMITS } from '../src/core/concurrency.js';
import { HostRateLimiter } from '../src/core/rate-limiter.js';
import type { Pool } from 'pg';

describe('Segment 01/24 Remediation Regressions', () => {
  it('normalizes fixed-2-decimal chapter display numbers from imperiodabritannia while preserving API chapter ids', async () => {
    const transport: typeof fetch = vi.fn(async () => new Response(JSON.stringify({
      id: 1471,
      titulo: 'Obra Teste',
      capitulos: [
        { id: 1, numero: '0.00', nome: 'Prólogo' },
        { id: 2, numero: '10.00', nome: 'Capítulo 10' },
        { id: 3, numero: '50.50', nome: 'Capítulo 50.5' },
        { id: 4, numero: '12.25', nome: 'Extra' },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const adapter = new ImperioDaBritanniaAdapter(new HostRateLimiter(10), transport);
    const snap = await adapter.fetchWorkSnapshot('1471');
    expect(snap.chapters.map((c) => [c.displayNumber, c.number, c.sourceChapterId])).toEqual([
      ['0', 0, '1471:0.00'],
      ['10', 10, '1471:10.00'],
      ['12.25', 12.25, '1471:12.25'],
      ['50.5', 50.5, '1471:50.50'],
    ]);
  });

  it('sends Origin and Referer on egotoons image fetches and keeps hipertoon/egotoons concurrency bounded', () => {
    const ego = new EgoToonsAdapter(new HostRateLimiter(10));
    expect(ego.getImageHeaders()).toMatchObject({
      Origin: 'https://egotoons.com',
      Referer: 'https://egotoons.com/',
    });
    expect(SOURCE_CONCURRENCY_LIMITS.egotoons.maxPagesPerChapter).toBeLessThanOrEqual(4);
    expect(SOURCE_CONCURRENCY_LIMITS.hipertoon.maxPagesPerChapter).toBeLessThanOrEqual(4);
  });

  it('retries 429 on hipertoon tRPC calls instead of failing immediately', async () => {
    let calls = 0;
    const transport: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url === 'https://hipertoon.com/') {
        return new Response('<html></html>', { status: 200, headers: { 'set-cookie': 'sid=abc; Path=/' } });
      }
      calls++;
      if (calls === 1) {
        return new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '0' } });
      }
      return new Response(JSON.stringify({ result: { data: { json: { items: [] } } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const adapter = new HipertoonAdapter(new HostRateLimiter(20), transport);
    const res = await adapter.fetchUpdatedWorks(null);
    expect(res.works).toEqual([]);
    expect(calls).toBe(2);
  });

  it('keeps custom mock transport active for dropescan without invoking shell fallback', async () => {
    const transport: typeof fetch = vi.fn(async () => new Response('Forbidden', { status: 403 }));
    const adapter = new DropeScanAdapter(new HostRateLimiter(10), transport);
    await expect(adapter.fetchUpdatedWorks(null)).rejects.toThrow(/HTTP 403/);
  });

  it('fills adult cohort deficit from healthy SLOW adult sources instead of leaving adult starved', async () => {
    const fastAdult = Array.from({ length: 2 }, (_, idx) => ({
      work_key: `work:00000000-0000-4000-8000-0000000080${idx}1`,
      work_id: `00000000-0000-4000-8000-0000000080${idx}1`,
      remaining_chapters: 20,
      oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
      content_rating: 'ADULT_18',
      age_rating: 18,
      pub_chapter_count: 5,
      runnable_sources: ['hanamiheaven'],
      has_recorded_routes: true,
    }));
    const slowAdult = ['mangaflix', 'mangotoons', 'hipercool', 'cerisescans', 'imperiodabritannia'].flatMap((src, sIdx) =>
      Array.from({ length: 2 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-0000000081${sIdx}${idx}`,
        work_id: `00000000-0000-4000-8000-0000000081${sIdx}${idx}`,
        remaining_chapters: 40,
        oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
        content_rating: 'ADULT_18',
        age_rating: 18,
        pub_chapter_count: 10,
        runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const fastNormal = ['manhastro', 'nexus', 'covenscan', 'animy', 'fenixproject', 'gomangas'].flatMap((src, sIdx) =>
      Array.from({ length: 3 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-0000000082${sIdx}${idx}`,
        work_id: `00000000-0000-4000-8000-0000000082${sIdx}${idx}`,
        remaining_chapters: 20,
        oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
        content_rating: 'GENERAL',
        age_rating: 12,
        pub_chapter_count: 5,
        runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const tiers = new Map<string, 'FAST' | 'NORMAL' | 'SLOW'>([
      ['hanamiheaven', 'FAST'],
      ['mangaflix', 'SLOW'],
      ['mangotoons', 'SLOW'],
      ['hipercool', 'SLOW'],
      ['cerisescans', 'SLOW'],
      ['imperiodabritannia', 'SLOW'],
    ]);
    const mockDb = {
      query: async (sql: string) => {
        if (sql.includes('WITH current_focus_works AS')) {
          return { rows: [...fastAdult, ...slowAdult, ...fastNormal] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 24,
      maxPerSource: 2,
      categoryCaps: { normal: 12, adult: 12 },
      sourceTiers: tiers,
    });
    expect(snap.focusWorkCount).toBe(24);
    expect(snap.focusContentRatings.ADULT_18).toBeGreaterThanOrEqual(10);
  });

  it('provides Origin/Referer/Sec-Fetch image headers on neotoons and bounds neotoons/mangotoons CDN rate limits', () => {
    const rl = new HostRateLimiter(12);
    const neo = new NeoToonsAdapter(rl);
    expect(neo.getImageHeaders()).toMatchObject({
      Origin: 'https://neotoons.com.br',
      Referer: 'https://neotoons.com.br/',
      'Sec-Fetch-Site': 'same-site',
    });
    expect(SOURCE_CONCURRENCY_LIMITS.neotoons.maxPagesPerChapter).toBeLessThanOrEqual(4);

    const mangoRl = new HostRateLimiter(12);
    new MangoToonsAdapter(mangoRl);
    expect(mangoRl.getHostRate('cdn.mangotoons.com')).toBeLessThanOrEqual(4);
    for (let i = 0; i < 60; i++) mangoRl.recordSuccess('cdn.mangotoons.com');
    expect(mangoRl.getHostRate('cdn.mangotoons.com')).toBeLessThanOrEqual(5.5);
  });

  it('prevents a single non-slow or slow source from monopolizing a 24-work cohort while keeping >=10 Adult works', async () => {
    const dominantManhastro = Array.from({ length: 14 }, (_, idx) => ({
      work_key: `work:00000000-0000-4000-8000-0000000090${String(idx).padStart(2, '0')}`,
      work_id: `00000000-0000-4000-8000-0000000090${String(idx).padStart(2, '0')}`,
      remaining_chapters: 30,
      oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
      content_rating: 'GENERAL',
      age_rating: 12,
      pub_chapter_count: 5,
      runnable_sources: ['manhastro'],
      has_recorded_routes: true,
    }));
    const otherNormal = ['nexus', 'covenscan', 'animy', 'fenixproject', 'gomangas', 'montetai'].flatMap((src, sIdx) =>
      Array.from({ length: 2 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-0000000091${sIdx}${idx}`,
        work_id: `00000000-0000-4000-8000-0000000091${sIdx}${idx}`,
        remaining_chapters: 20,
        oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
        content_rating: 'GENERAL',
        age_rating: 12,
        pub_chapter_count: 5,
        runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const adultPool = ['hanamiheaven', 'cerisescans', 'hipertoon', 'mundohentai', 'cafecomyaoi', 'mangotoons'].flatMap((src, sIdx) =>
      Array.from({ length: 2 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-0000000092${sIdx}${idx}`,
        work_id: `00000000-0000-4000-8000-0000000092${sIdx}${idx}`,
        remaining_chapters: 20,
        oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
        content_rating: 'ADULT_18',
        age_rating: 18,
        pub_chapter_count: 5,
        runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const mockDb = {
      query: async (sql: string) => {
        if (sql.includes('WITH current_focus_works AS')) {
          return { rows: [...dominantManhastro, ...otherNormal, ...adultPool] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 24,
      maxPerSource: 2,
      categoryCaps: { normal: 17, adult: 7 },
      sourceTiers: new Map([['mangotoons', 'SLOW'], ['hanamiheaven', 'FAST']]),
    });
    expect(snap.focusWorkCount).toBe(24);
    expect(snap.focusSources.manhastro || 0).toBeLessThanOrEqual(4);
    expect(snap.focusContentRatings.ADULT_18).toBeGreaterThanOrEqual(10);
  });

  it('evicts degraded retained focus works when healthy same-category P1-A alternatives exist and caps mangotoons/manhastro bursts', async () => {
    const healthyCandidates = Array.from({ length: 5 }, (_, idx) => ({
      work_key: `work:00000000-0000-4000-8000-00000000a00${idx + 2}`,
      work_id: `00000000-0000-4000-8000-00000000a00${idx + 2}`,
      remaining_chapters: 10,
      oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
      content_rating: 'ADULT_18',
      age_rating: 18,
      pub_chapter_count: 5,
      runnable_sources: [`hanamiheaven`, `cerisescans`, `hentaihome`, `hipercool`, `cafecomyaoi`].slice(idx, idx + 1),
      healthy_runnable_sources: [`hanamiheaven`, `cerisescans`, `hentaihome`, `hipercool`, `cafecomyaoi`].slice(idx, idx + 1),
      has_recorded_routes: true,
    }));
    const mockDb = {
      query: async (sql: string) => {
        if (sql.includes('pinned_focus_works')) {
          return {
            rows: [
              { work_key: 'work:00000000-0000-4000-8000-00000000a001' },
            ],
          };
        }
        if (sql.includes('WITH current_focus_works AS')) {
          return {
            rows: [
              {
                work_key: 'work:00000000-0000-4000-8000-00000000a001',
                work_id: '00000000-0000-4000-8000-00000000a001',
                remaining_chapters: 10,
                oldest_task_at: new Date(Date.now() - 3600_000).toISOString(),
                content_rating: 'ADULT_18',
                age_rating: 18,
                pub_chapter_count: 5,
                runnable_sources: ['mrtenzus'],
                healthy_runnable_sources: [],
                has_recorded_routes: true,
              },
              ...healthyCandidates,
            ],
          };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 5,
      maxPerSource: 2,
    });
    expect(snap.focusWorkKeys).not.toContain('work:00000000-0000-4000-8000-00000000a001');
    expect(snap.focusWorkKeys.length).toBe(5);

    const mangoLimiter = new HostRateLimiter(2.0);
    new MangoToonsAdapter(mangoLimiter);
    expect(mangoLimiter.getHostRate('cdn.mangotoons.com')).toBeLessThanOrEqual(1.8);
    for (let i = 0; i < 60; i++) mangoLimiter.recordSuccess('cdn.mangotoons.com');
    expect(mangoLimiter.getHostRate('cdn.mangotoons.com')).toBeLessThanOrEqual(2.0);
    expect(SOURCE_CONCURRENCY_LIMITS.mangotoons.fairMaxChapters).toBeLessThanOrEqual(4);
    expect(SOURCE_CONCURRENCY_LIMITS.mangotoons.maxPagesPerChapter).toBeLessThanOrEqual(4);

    const manhastroLimiter = new HostRateLimiter(2.0);
    new ManhastroAdapter(manhastroLimiter);
    expect(manhastroLimiter.getHostRate('api.manhastro.net')).toBeLessThanOrEqual(0.65);
    for (let i = 0; i < 60; i++) manhastroLimiter.recordSuccess('api.manhastro.net');
    expect(manhastroLimiter.getHostRate('api.manhastro.net')).toBeLessThanOrEqual(0.8);

    let manhCalls = 0;
    const manhTransport: typeof fetch = vi.fn(async () => {
      manhCalls++;
      if (manhCalls === 1) {
        return new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '0' } });
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const manhAdapter = new ManhastroAdapter(new HostRateLimiter(10), manhTransport);
    const manhPage = await manhAdapter.fetchUpdatedWorks('1', { mode: 'bootstrap' });
    expect(manhPage.works).toEqual([]);
    expect(manhCalls).toBe(2);
  });

  it('never admits P1-B adult works into focus ahead of available P1-A slow adult works', async () => {
    // B-097: hanamiheaven replaces mangotoons, which is capped at 2 seats since f87f0868 (#1112) and would no longer be "available P1-A".
    const p1aSlowAdult = ['hanamiheaven', 'mangaflix', 'hipercool'].flatMap((src, sIdx) =>
      Array.from({ length: 4 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-00000000b${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-00000000b${sIdx}${idx}0`,
        remaining_chapters: 30,
        oldest_task_at: new Date(Date.now() - 600_000).toISOString(),
        content_rating: 'ADULT_18',
        age_rating: 18,
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const p1bAdult = Array.from({ length: 6 }, (_, idx) => ({
      work_key: `work:00000000-0000-4000-8000-00000000c00${idx}`,
      work_id: `00000000-0000-4000-8000-00000000c00${idx}`,
      remaining_chapters: 1,
      oldest_task_at: new Date(Date.now() - 86_400_000).toISOString(),
      content_rating: 'ADULT_18',
      age_rating: 18,
      pub_chapter_count: 0,
      runnable_sources: ['nhentaibr'],
      healthy_runnable_sources: ['nhentaibr'],
      has_recorded_routes: true,
    }));
    const p1aNormal = ['covenscan', 'nexus', 'imperiodabritannia', 'manhastro'].flatMap((src, sIdx) =>
      Array.from({ length: 3 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-00000000d${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-00000000d${sIdx}${idx}0`,
        remaining_chapters: 20,
        oldest_task_at: new Date(Date.now() - 600_000).toISOString(),
        content_rating: 'GENERAL',
        age_rating: 12,
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const mockDb = {
      query: async (sql: string) => {
        if (sql.includes('WITH current_focus_works AS')) {
          return { rows: [...p1aSlowAdult, ...p1bAdult, ...p1aNormal] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 24,
      maxPerSource: 2,
      categoryCaps: { normal: 12, adult: 12 },
      sourceTiers: new Map([['hanamiheaven', 'SLOW'], ['mangaflix', 'SLOW'], ['hipercool', 'SLOW']]),
    });
    expect(snap.focusSources.nhentaibr || 0).toBe(0);
    expect(snap.focusContentRatings.ADULT_18).toBe(12);
  });

  it('prefers under-capped healthy P1-A slow adult sources over over-concentrating a single normal source beyond maxPerSource', async () => {
    const manhastroAdult = Array.from({ length: 12 }, (_, idx) => ({
      work_key: `work:00000000-0000-4000-8000-00000000e00${idx}`,
      work_id: `00000000-0000-4000-8000-00000000e00${idx}`,
      remaining_chapters: 30,
      oldest_task_at: new Date(Date.now() - 800_000).toISOString(),
      content_rating: 'ADULT_18',
      age_rating: 18,
      pub_chapter_count: 5,
      runnable_sources: ['manhastro'],
      healthy_runnable_sources: ['manhastro'],
      has_recorded_routes: true,
    }));
    const diverseSlowAdult = ['mangotoons', 'mangaflix', 'hipercool'].flatMap((src, sIdx) =>
      Array.from({ length: 3 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-00000000f${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-00000000f${sIdx}${idx}0`,
        remaining_chapters: 30,
        oldest_task_at: new Date(Date.now() - 600_000).toISOString(),
        content_rating: 'ADULT_18',
        age_rating: 18,
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const p1aNormal = ['covenscan', 'nexus', 'imperiodabritannia', 'taimumangas'].flatMap((src, sIdx) =>
      Array.from({ length: 3 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-00000000a${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-00000000a${sIdx}${idx}0`,
        remaining_chapters: 20,
        oldest_task_at: new Date(Date.now() - 600_000).toISOString(),
        content_rating: 'GENERAL',
        age_rating: 12,
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const mockDb = {
      query: async (sql: string) => {
        if (sql.includes('WITH current_focus_works AS')) {
          return { rows: [...manhastroAdult, ...diverseSlowAdult, ...p1aNormal] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 24,
      maxPerSource: 2,
      categoryCaps: { normal: 12, adult: 12 },
      sourceTiers: new Map([['mangotoons', 'SLOW'], ['mangaflix', 'SLOW'], ['hipercool', 'SLOW']]),
    });
    expect(snap.focusContentRatings.ADULT_18).toBe(12);
    expect(snap.focusSources.mangotoons || 0).toBeGreaterThanOrEqual(2);
    expect(snap.focusSources.mangaflix || 0).toBeGreaterThanOrEqual(2);
    expect(snap.focusSources.hipercool || 0).toBeGreaterThanOrEqual(2);
    expect(snap.focusSources.manhastro || 0).toBeLessThanOrEqual(6);
  });

  it('excludes degraded adult sources in Pass 3 and never overflows normal above cap while healthy adult works remain', async () => {
    // B-097: hipercool replaces mangotoons (capped at 2 seats since f87f0868 #1112) so 12 healthy adult works stay selectable.
    const healthyAdult = ['hipercool', 'mangaflix', 'pizzariascan', 'imperiodabritannia'].flatMap((src, sIdx) =>
      Array.from({ length: 3 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-000000001${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-000000001${sIdx}${idx}0`,
        remaining_chapters: 30,
        oldest_task_at: new Date(Date.now() - 400_000).toISOString(),
        content_rating: 'ADULT_18',
        age_rating: 18,
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const degradedAdult = ['littletyrant', 'nocturnesummer'].flatMap((src, sIdx) =>
      Array.from({ length: 3 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-000000002${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-000000002${sIdx}${idx}0`,
        remaining_chapters: 30,
        oldest_task_at: new Date(Date.now() - 900_000).toISOString(),
        content_rating: 'ADULT_18',
        age_rating: 18,
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [],
        has_recorded_routes: true,
      })),
    );
    const healthyNormal = ['covenscan', 'nexus', 'animy', 'taimumangas', 'sukimangas'].flatMap((src, sIdx) =>
      Array.from({ length: 4 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-000000003${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-000000003${sIdx}${idx}0`,
        remaining_chapters: 20,
        oldest_task_at: new Date(Date.now() - 600_000).toISOString(),
        content_rating: 'GENERAL',
        age_rating: 12,
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const mockDb = {
      query: async (sql: string) => {
        if (sql.includes('WITH current_focus_works AS')) {
          return { rows: [...healthyAdult, ...degradedAdult, ...healthyNormal] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const repo = new LiteRepository(mockDb, mockDb);
    const snap = await repo.refreshP1FocusGroup({
      targetSize: 24,
      maxPerSource: 2,
      categoryCaps: { normal: 12, adult: 12 },
      sourceTiers: new Map([['hipercool', 'SLOW'], ['mangaflix', 'SLOW']]),
    });
    expect(snap.focusSources.littletyrant || 0).toBe(0);
    expect(snap.focusSources.nocturnesummer || 0).toBe(0);
    expect(snap.focusContentRatings.ADULT_18).toBe(12);
    expect(snap.focusContentRatings.GENERAL).toBe(12);
  });

  it('attaches checkpoint.selectedSource in claim() when payload.source is null and caps manhastro in Pass 4', async () => {
    const mockClaimDb = {
      query: async (sql: string) => {
        if (sql.includes('importer_lite_claim_task_focused')) {
          return {
            rows: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                task_type: 'IMPORT_CHAPTER',
                work_key: 'work:22222222-2222-4222-8222-222222222222',
                work_id: '22222222-2222-4222-8222-222222222222',
                chapter_key: 'pt-br|default|chapter|10|-',
                priority: 2,
                state: 'RUNNING',
                payload: { source: null },
                checkpoint: {},
                attempts: 0,
                max_attempts: 5,
                next_run_at: new Date().toISOString(),
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          };
        }
        if (sql.includes('FROM public.importer_lite_chapter_sources cs')) {
          return { rows: [{ source: 'manhastro' }] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const claimRepo = new LiteRepository(mockClaimDb, mockClaimDb);
    const claimed = await claimRepo.claim('worker-1', 120, { preferredCategory: 'ADULT_18', preferFocus: true });
    expect(claimed?.checkpoint?.selectedSource).toBe('manhastro');

    const manhastroAdult = Array.from({ length: 12 }, (_, idx) => ({
      work_key: `work:00000000-0000-4000-8000-0000000040${idx.toString().padStart(2, '0')}`,
      work_id: `00000000-0000-4000-8000-0000000040${idx.toString().padStart(2, '0')}`,
      remaining_chapters: 50,
      oldest_task_at: new Date(Date.now() - 900_000).toISOString(),
      content_rating: 'ADULT_18',
      age_rating: 18,
      pub_chapter_count: 10,
      runnable_sources: ['manhastro'],
      healthy_runnable_sources: ['manhastro'],
      has_recorded_routes: true,
    }));
    const diverseAdult = ['mangotoons', 'mangaflix', 'pizzariascan', 'imperiodabritannia'].flatMap((src, sIdx) =>
      Array.from({ length: 3 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-000000005${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-000000005${sIdx}${idx}0`,
        remaining_chapters: 20,
        oldest_task_at: new Date(Date.now() - 300_000).toISOString(),
        content_rating: 'ADULT_18',
        age_rating: 18,
        pub_chapter_count: 10,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const normalWorks = ['covenscan', 'nexus', 'animy', 'taimumangas'].flatMap((src, sIdx) =>
      Array.from({ length: 3 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-8000-000000006${sIdx}${idx}0`,
        work_id: `00000000-0000-4000-8000-000000006${sIdx}${idx}0`,
        remaining_chapters: 20,
        oldest_task_at: new Date(Date.now() - 300_000).toISOString(),
        content_rating: 'GENERAL',
        age_rating: 12,
        pub_chapter_count: 10,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const mockFocusDb = {
      query: async (sql: string) => {
        if (sql.includes('WITH current_focus_works AS')) {
          return { rows: [...manhastroAdult, ...diverseAdult, ...normalWorks] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const focusRepo = new LiteRepository(mockFocusDb, mockFocusDb);
    const snap = await focusRepo.refreshP1FocusGroup({
      targetSize: 24,
      maxPerSource: 2,
      categoryCaps: { normal: 12, adult: 12 },
    });
    expect(snap.focusSources.manhastro || 0).toBeLessThanOrEqual(3);
    expect(snap.focusContentRatings.ADULT_18).toBe(12);
    expect(snap.focusContentRatings.GENERAL).toBe(12);
  });

  it('prevents bang-bang worker starvation in DualCategoryThroughputBalancer and skips recordSourceFailure on content defects', async () => {
    const { DualCategoryThroughputBalancer } = await import('../src/lite/category-balancer.js');
    const balancer = new DualCategoryThroughputBalancer({ targetPerCategoryPerMin: 10 });
    const now = 5_000_000;
    for (let i = 0; i < 16; i++) balancer.recordPublished('NORMAL', now - i * 3_500);
    for (let i = 0; i < 12; i++) balancer.recordPublished('ADULT_18', now - i * 4_500);
    // Suppose 16 workers are currently on ADULT_18 and only 8 on NORMAL (aShare=0.67, nShare=0.33):
    // balancer must defend NORMAL floor instead of starving NORMAL below 36% active share.
    for (let i = 0; i < 16; i++) balancer.acquireActive('ADULT_18');
    for (let i = 0; i < 8; i++) balancer.acquireActive('NORMAL');
    expect(balancer.choosePreferredCategory({ normal: true, adult: true }, now)).toBe('NORMAL');

    // Also verify LiteExecutor does not call recordSourceFailure on single-chapter content defects
    const { LiteExecutor } = await import('../src/lite/executor.js');
    const recordSourceFailure = vi.fn().mockResolvedValue(undefined);
    const finish = vi.fn().mockResolvedValue(undefined);
    const fakeDb: any = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('FROM importer_lite_chapter_sources s')) {
          return {
            rows: [
              {
                source: 'mangotoons',
                source_work_id: 'w1',
                source_chapter_id: '1',
                canonical_chapter_key: 'pt-br|default|chapter|1|-',
                work_id: 'w-404',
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
                legacy_chapter_id: null,
                legacy_published_at: null,
                has_upload_receipts: false,
              },
            ],
          };
        }
        return { rows: [] };
      }),
    };
    const fakeQueue: any = {
      recordSourceFailure,
      finish,
      uploadReceipts: vi.fn().mockResolvedValue(new Map()),
      renewLease: vi.fn().mockResolvedValue(true),
    };
    const fakeRegistry: any = {
      get: () => ({
        getChapterPages: vi.fn().mockRejectedValue(new Error('PAGE_HTTP_404')),
      }),
    };
    const fakeRateLimiter: any = {
      acquire: vi.fn().mockResolvedValue(undefined),
      recordSuccess: vi.fn(),
      handle429: vi.fn(),
    };
    const exec = new LiteExecutor(
      fakeDb,
      fakeQueue,
      fakeRegistry,
      fakeRateLimiter,
      'importer',
      { acquire: async () => () => {} } as any,
      undefined,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any,
    );
    await expect(
      exec.importChapter(
        {
          id: 'task-404',
          taskType: 'IMPORT_CHAPTER',
          priority: 'P1',
          workId: 'w-404',
          workKey: 'work:w-404',
          chapterKey: 'pt-br|default|chapter|1|-',
          payload: { source: 'mangotoons', displayNumber: '1' },
          checkpoint: {},
          attempts: 0,
          maxAttempts: 5,
        } as any,
        'worker-1',
        false,
      ),
    ).resolves.toBeUndefined();
    expect(recordSourceFailure).not.toHaveBeenCalled();

    // Verify queued waiters on single-lane sources like hentaitokyo / mundohentai count toward saturation
    const satExec = new LiteExecutor(
      fakeDb,
      fakeQueue,
      fakeRegistry,
      fakeRateLimiter,
      'importer',
      { acquire: async () => () => {} } as any,
      undefined,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any,
    );
    (satExec as any).sourceSlots.set('mundohentai', { active: 4, queued: 0, setCapacity: vi.fn() });
    expect(satExec.getHardSaturatedSources()).toContain('mundohentai');
    (satExec as any).sourceSlots.set('mangaflix', { active: 2, queued: 10, setCapacity: vi.fn() });
    expect(satExec.getHardSaturatedSources()).toContain('mangaflix');

    // Verify LiteRepository.claim() reuses cached p1FocusMeta.source without issuing an extra DB hint query
    const hintlessDb = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('importer_lite_claim_task_focused')) {
          return {
            rows: [
              {
                id: '33333333-3333-4333-8333-333333333333',
                task_type: 'IMPORT_CHAPTER',
                work_key: 'work:44444444-4444-4444-8444-444444444444',
                work_id: '44444444-4444-4444-8444-444444444444',
                chapter_key: 'pt-br|default|chapter|11|-',
                priority: 2,
                state: 'RUNNING',
                payload: { source: null },
                checkpoint: {},
                attempts: 0,
                max_attempts: 5,
                next_run_at: new Date().toISOString(),
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          };
        }
        return { rows: [] };
      }),
    } as unknown as Pool;
    const fastRepo = new LiteRepository(hintlessDb, hintlessDb);
    (fastRepo as any).p1FocusMeta.set('work:44444444-4444-4444-8444-444444444444', {
      workKey: 'work:44444444-4444-4444-8444-444444444444',
      workId: '44444444-4444-4444-8444-444444444444',
      source: 'hipercool',
      remainingChapters: 12,
      enteredAt: Date.now(),
    });
    const fastTask = await fastRepo.claim('worker-fast', 120, { preferredCategory: 'ADULT_18', preferFocus: true });
    expect(fastTask?.checkpoint?.selectedSource).toBe('hipercool');
    expect((hintlessDb.query as any)).toHaveBeenCalledTimes(1);

    // Verify refreshP1FocusGroup accepts targetSize=36 without clamping down to 24
    const wideSources = [
      'covenscan', 'nexus', 'taimumangas', 'montetai', 'maidscan', 'cerisescans',
      'hipercool', 'hanamiheaven', 'pizzariascan', 'imperiodabritannia', 'mangotoons', 'mangaflix',
    ];
    const wideRows = wideSources.flatMap((src, sIdx) =>
      Array.from({ length: 4 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-9000-${String(sIdx * 10 + idx).padStart(12, '0')}`,
        work_id: `00000000-0000-4000-9000-${String(sIdx * 10 + idx).padStart(12, '0')}`,
        remaining_chapters: 15,
        oldest_task_at: new Date(Date.now() - 300_000).toISOString(),
        content_rating: sIdx >= 6 ? 'ADULT_18' : 'GENERAL',
        age_rating: sIdx >= 6 ? 18 : 12,
        pub_chapter_count: 5,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
      })),
    );
    const wideDb = {
      query: async (sql: string) =>
        sql.includes('WITH current_focus_works AS') ? { rows: wideRows } : { rows: [] },
    } as unknown as Pool;
    const wideRepo = new LiteRepository(wideDb, wideDb);
    const wideSnap = await wideRepo.refreshP1FocusGroup({
      targetSize: 36,
      maxPerSource: 2,
      categoryCaps: { normal: 18, adult: 18 },
    });
    expect(wideSnap.focusWorkCount).toBe(36);
    expect(wideSnap.focusContentRatings.GENERAL).toBe(18);
    expect(wideSnap.focusContentRatings.ADULT_18).toBe(18);

    // Even when manhastro dominates emergency supply alongside only a handful of mangaflix/mangotoons/hipercool works,
    // cold boot must never treat mangaflix/mangotoons/hipercool as slower than manhastro or let manhastro exceed 3 slots.
    const coldFloodRows = [
      ...Array.from({ length: 20 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-a000-${String(idx).padStart(12, '0')}`,
        work_id: `00000000-0000-4000-a000-${String(idx).padStart(12, '0')}`,
        remaining_chapters: 40,
        oldest_task_at: new Date(Date.now() - 800_000).toISOString(),
        content_rating: 'GENERAL',
        age_rating: 12,
        pub_chapter_count: 10,
        runnable_sources: ['manhastro'],
        healthy_runnable_sources: ['manhastro'],
        has_recorded_routes: true,
      })),
      ...['mangaflix', 'mangotoons', 'hipercool', 'hanamiheaven'].flatMap((src, sIdx) =>
        Array.from({ length: 5 }, (_, idx) => ({
          work_key: `work:00000000-0000-4000-b000-${String(sIdx * 10 + idx).padStart(12, '0')}`,
          work_id: `00000000-0000-4000-b000-${String(sIdx * 10 + idx).padStart(12, '0')}`,
          remaining_chapters: 20,
          oldest_task_at: new Date(Date.now() - 200_000).toISOString(),
          content_rating: 'ADULT_18',
          age_rating: 18,
          pub_chapter_count: 8,
          runnable_sources: [src],
          healthy_runnable_sources: [src],
          has_recorded_routes: true,
        })),
      ),
    ];
    const coldFloodDb = {
      query: async (sql: string) =>
        sql.includes('WITH current_focus_works AS') ? { rows: coldFloodRows } : { rows: [] },
    } as unknown as Pool;
    const coldRepo = new LiteRepository(coldFloodDb, coldFloodDb);
    const coldSnap = await coldRepo.refreshP1FocusGroup({
      targetSize: 36,
      maxPerSource: 2,
      categoryCaps: { normal: 18, adult: 18 },
    });
    expect(coldSnap.focusSources.manhastro || 0).toBeLessThanOrEqual(3);
    expect(coldSnap.focusSources.mangaflix || 0).toBeGreaterThanOrEqual(4);
    // B-097: rate-limited mangotoons is capped at 2 focus seats (f87f0868 #1112).
    expect(coldSnap.focusSources.mangotoons || 0).toBe(2);

    // Reproduce exact production bug: 20 manhastro ADULT + 30 NORMAL works when ADULT supply < 18 after manhastro<=3 cap.
    // Pass 4 must NOT freeze focusWorkCount at 21 due to phantom capped manhastro in oppHasHealthyNow!
    const phantomRows = [
      ...Array.from({ length: 20 }, (_, idx) => ({
        work_key: `work:00000000-0000-4000-c000-${String(idx).padStart(12, '0')}`,
        work_id: `00000000-0000-4000-c000-${String(idx).padStart(12, '0')}`,
        remaining_chapters: 30,
        oldest_task_at: new Date(Date.now() - 800_000).toISOString(),
        content_rating: 'ADULT_18',
        age_rating: 18,
        pub_chapter_count: 10,
        runnable_sources: ['manhastro'],
        healthy_runnable_sources: ['manhastro'],
        has_recorded_routes: true,
      })),
      // B-097: taimumangas replaces mangotoons (2-seat rate-limit cap since f87f0868 #1112) so admissible supply still reaches 36.
      ...['covenscan', 'taimumangas', 'mangaflix', 'imperiodabritannia', 'nexus'].flatMap((src, sIdx) =>
        Array.from({ length: 7 }, (_, idx) => ({
          work_key: `work:00000000-0000-4000-d000-${String(sIdx * 10 + idx).padStart(12, '0')}`,
          work_id: `00000000-0000-4000-d000-${String(sIdx * 10 + idx).padStart(12, '0')}`,
          remaining_chapters: 15,
          oldest_task_at: new Date(Date.now() - 300_000).toISOString(),
          content_rating: 'GENERAL',
          age_rating: 12,
          pub_chapter_count: 5,
          runnable_sources: [src],
          healthy_runnable_sources: [src],
          has_recorded_routes: true,
        })),
      ),
    ];
    const phantomDb = {
      query: async (sql: string) =>
        sql.includes('WITH current_focus_works AS') ? { rows: phantomRows } : { rows: [] },
    } as unknown as Pool;
    const phantomRepo = new LiteRepository(phantomDb, phantomDb);
    const phantomSnap = await phantomRepo.refreshP1FocusGroup({
      targetSize: 36,
      maxPerSource: 2,
      categoryCaps: { normal: 18, adult: 18 },
    });
    // B-097: healthy ADULT_18 manhastro ceiling is max(6, ceil(36*0.22)) = 8 since f87f0868 (#1112, adult P1 catalog priority).
    expect(phantomSnap.focusSources.manhastro || 0).toBeLessThanOrEqual(8);
    expect(phantomSnap.focusWorkCount).toBe(36);
  });

  it('claims ADULT_18 P1-B ahead of cross-category NORMAL P1-A when ADULT_18 P1-A is exhausted/saturated', async () => {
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
      getSaturatedFairSources: () => ['manhastro'],
      getHardSaturatedSources: () => ['manhastro'],
    };
    rt.getCategoryBalancer = () => ({
      choosePreferredCategory: () => 'ADULT_18',
    });

    const claimCalls: any[] = [];
    rt.queue = {
      claim: vi.fn().mockImplementation(async (_w: string, _l: number, opts: any) => {
        claimCalls.push(opts);
        // Simulate ADULT_18 P1-A saturated (returns null), ADULT_18 P1-B healthy (hanamiheaven)
        if (opts.preferredCategory === 'ADULT_18' && opts.requireP1A !== true
          && opts.focusWorkKeys?.includes('work:adult-p1b-hanami')) {
          return {
            id: 't-adult-p1b',
            taskType: 'IMPORT_CHAPTER',
            priority: 2,
            workId: '00000000-0000-4000-e000-000000000001',
            workKey: 'work:adult-p1b-hanami',
            payload: { displayNumber: '1', source: 'hanamiheaven' },
          };
        }
        return null;
      }),
      getP1FocusWorkKeys: () => ['work:adult-p1a-1', 'work:adult-p1b-hanami', 'work:normal-p1a-1'],
      getP1CategoryFocusWorkKeys: (cat: string) =>
        cat === 'ADULT_18' ? ['work:adult-p1a-1', 'work:adult-p1b-hanami'] : ['work:normal-p1a-1'],
      getP1TieredCategoryFocusWorkKeys: (tier: string, cat: string) => {
        if (tier === 'P1_A' && cat === 'ADULT_18') return ['work:adult-p1a-1'];
        if (tier === 'P1_B' && cat === 'ADULT_18') return ['work:adult-p1b-hanami'];
        if (tier === 'P1_A' && cat === 'NORMAL') return ['work:normal-p1a-1'];
        return [];
      },
      recordP1TierClaim: vi.fn(),
    };

    const claimed = await rt.claimNext('worker-adult-pref', false);
    expect(claimed?.id).toBe('t-adult-p1b');
    // Must try ADULT_18 P1-A (focus + unfocused in one SQL roundtrip) first, then ADULT_18 P1-B, NEVER spilling into NORMAL first!
    expect(claimCalls.every((c) => c.preferredCategory === 'ADULT_18')).toBe(true);
    expect(claimCalls[0]).toMatchObject({ preferredCategory: 'ADULT_18', strictFocus: false, requireP1A: true, focusWorkKeys: ['work:adult-p1a-1'] });
    expect(claimCalls[1]).toMatchObject({ preferredCategory: 'ADULT_18', strictFocus: false, requireP1A: false, focusWorkKeys: ['work:adult-p1b-hanami'] });

    // Second worker immediately afterward must skip the memoized empty ADULT_18 P1-A tier without re-querying PG.
    claimCalls.length = 0;
    const claimed2 = await rt.claimNext('worker-adult-pref-2', false);
    expect(claimed2?.id).toBe('t-adult-p1b');
    expect(claimCalls).toHaveLength(1);
    expect(claimCalls[0]).toMatchObject({ preferredCategory: 'ADULT_18', strictFocus: false, requireP1A: false, focusWorkKeys: ['work:adult-p1b-hanami'] });
  });

  it('refreshP1FocusGroup does not deadlock ADULT_18 P1_B behind unpickable slow/degraded ADULT_18 P1_A works', async () => {
    const rows: any[] = [];
    // 10 healthy NORMAL P1_A works (mangaflix/covenscan)
    for (let i = 0; i < 6; i++) {
      rows.push({
        work_key: `work:00000000-0000-4000-8000-0000000000${10 + i}`,
        work_id: `00000000-0000-4000-8000-0000000000${10 + i}`,
        remaining_chapters: 10,
        oldest_task_at: '2026-11-30T10:00:00Z',
        pub_chapter_count: 5,
        runnable_sources: ['mangaflix'],
        healthy_runnable_sources: ['mangaflix'],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'GENERAL',
        age_rating: 0,
        genres: ['acao'],
        views_total: 50,
      });
    }
    for (let i = 0; i < 4; i++) {
      rows.push({
        work_key: `work:00000000-0000-4000-8000-0000000000${20 + i}`,
        work_id: `00000000-0000-4000-8000-0000000000${20 + i}`,
        remaining_chapters: 10,
        oldest_task_at: '2026-11-30T10:00:00Z',
        pub_chapter_count: 5,
        runnable_sources: ['covenscan'],
        healthy_runnable_sources: ['covenscan'],
        has_recorded_routes: true,
        work_kind: 'MANGA',
        content_rating: 'GENERAL',
        age_rating: 0,
        genres: ['drama'],
        views_total: 50,
      });
    }
    // 2 ADULT_18 P1_A works that are SLOW/degraded/capped + 8 healthy ADULT_18 P1_B works (hanamiheaven, nhentaibr, hentaihome)
    for (let i = 0; i < 3; i++) {
      rows.push({
        work_key: `work:00000000-0000-4000-9000-0000000000${30 + i}`,
        work_id: `00000000-0000-4000-9000-0000000000${30 + i}`,
        remaining_chapters: 10,
        oldest_task_at: '2026-11-30T10:00:00Z',
        pub_chapter_count: 2,
        runnable_sources: ['littletyrant'],
        healthy_runnable_sources: [],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'ADULT_18',
        age_rating: 18,
        genres: ['hentai'],
        views_total: 50,
      });
    }
    for (const [src, idxBase] of [['hanamiheaven', 40], ['nhentaibr', 50], ['hentaihome', 60]] as const) {
      for (let i = 0; i < 3; i++) {
        rows.push({
          work_key: `work:00000000-0000-4000-9000-0000000000${idxBase + i}`,
          work_id: `00000000-0000-4000-9000-0000000000${idxBase + i}`,
          remaining_chapters: 15,
          oldest_task_at: '2026-11-30T10:00:00Z',
          pub_chapter_count: 0,
          runnable_sources: [src],
          healthy_runnable_sources: [src],
          has_recorded_routes: true,
          work_kind: 'MANHWA',
          content_rating: 'ADULT_18',
          age_rating: 18,
          genres: ['hentai', 'pornhwa'],
          views_total: 50,
        });
      }
    }

    const dbMock = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('WITH current_focus_works AS')) return { rows };
        return { rows: [] };
      }),
    };
    const repo = new LiteRepository(dbMock as any, dbMock as any);

    const snap = await repo.refreshP1FocusGroup({
      targetSize: 16,
      maxPerSource: 2,
      categoryCaps: { normal: 8, adult: 8 },
    });
    expect(snap.focusWorkCount).toBe(16);
    expect(snap.deficitSlots).toBe(0);
    // Healthy ADULT_18 P1_B works (hanamiheaven, nhentaibr, hentaihome) must be admitted despite remaining degraded littletyrant P1_A!
    expect((snap.focusSources.hanamiheaven || 0) + (snap.focusSources.nhentaibr || 0) + (snap.focusSources.hentaihome || 0)).toBeGreaterThanOrEqual(6);
  });

  it('caps emergency focus ceiling and ignores unattributed P1_A so healthy ADULT_18 P1_B fills 36/36 focus without deficit', async () => {
    const rows: any[] = [];
    for (let i = 0; i < 18; i++) {
      const id = `00000000-0000-4000-7000-${String(100 + i).padStart(12, '0')}`;
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 30,
        oldest_task_at: '2026-11-30T10:00:00Z',
        pub_chapter_count: 5,
        runnable_sources: ['mangaflix'],
        healthy_runnable_sources: ['mangaflix'],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'GENERAL',
        age_rating: 0,
        genres: ['action'],
        views_total: 100,
      });
    }
    for (let i = 0; i < 2; i++) {
      const id = `00000000-0000-4000-7100-${String(200 + i).padStart(12, '0')}`;
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 10,
        oldest_task_at: '2026-11-30T10:00:00Z',
        pub_chapter_count: 1,
        runnable_sources: [],
        healthy_runnable_sources: [],
        has_recorded_routes: false,
        work_kind: 'MANGA',
        content_rating: 'GENERAL',
        age_rating: 0,
        genres: ['drama'],
        views_total: 50,
      });
    }
    const normalSources = ['mangotoons', 'nexus', 'covenscan', 'animy', 'manhastro'];
    for (let i = 0; i < 10; i++) {
      const id = `00000000-0000-4000-7200-${String(300 + i).padStart(12, '0')}`;
      const src = normalSources[i % normalSources.length];
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 40,
        oldest_task_at: '2026-11-30T10:00:00Z',
        pub_chapter_count: 0,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'GENERAL',
        age_rating: 0,
        genres: ['fantasy'],
        views_total: 80,
      });
    }
    const adultSources = ['hanamiheaven', 'hentaihome', 'brasilhentai', 'hipercool', 'imperiodabritannia', 'neotoons'];
    for (let i = 0; i < 18; i++) {
      const id = `00000000-0000-4000-7300-${String(400 + i).padStart(12, '0')}`;
      const src = adultSources[i % adultSources.length];
      rows.push({
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: 30,
        oldest_task_at: '2026-11-30T10:00:00Z',
        pub_chapter_count: 0,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
        work_kind: 'MANHWA',
        content_rating: 'ADULT_18',
        age_rating: 18,
        genres: ['hentai', 'pornhwa'],
        views_total: 60,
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
      maxPerSource: 4,
      categoryCaps: { normal: 18, adult: 18 },
    });
    expect(snap.focusWorkCount).toBe(36);
    expect(snap.deficitSlots).toBe(0);
    expect((snap.focusSources.mangaflix || 0)).toBeLessThanOrEqual(8);
    expect(
      (snap.focusSources.hanamiheaven || 0)
      + (snap.focusSources.hentaihome || 0)
      + (snap.focusSources.brasilhentai || 0)
      + (snap.focusSources.hipercool || 0)
      + (snap.focusSources.imperiodabritannia || 0)
      + (snap.focusSources.neotoons || 0),
    ).toBeGreaterThanOrEqual(16);
  });

  it('probes and recovers ACTIVE sources with expired cooldown and consecutive_failures >= 4', async () => {
    const queries: string[] = [];
    const poolMock = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM importer_sources s') && sql.includes('LIMIT 1')) {
          return {
            rows: [{ id: 'hanamiheaven', name: 'Hanami Heaven', status: 'ACTIVE', base_url: 'https://hanamiheaven.org' }],
          };
        }
        if (sql.includes("UPDATE importer_sources") && sql.includes("SET status='PROBING'")) {
          return { rowCount: 1, rows: [{ id: 'hanamiheaven' }] };
        }
        return { rowCount: 1, rows: [] };
      }),
    };
    const rt: any = Object.create(ImporterLiteRuntime.prototype);
    rt.isRuntimeLeader = true;
    rt.lastSourceRecoveryProbeAt = 0;
    rt.pool = poolMock;
    rt.registry = new Map([['hanamiheaven', { key: 'hanamiheaven' }]]);
    rt.sourceAdmissionGate = {
      executeProdProbe: vi.fn().mockResolvedValue({
        overallStatus: 'PASS',
        stages: [{ stage: 'CATALOG', status: 'PASS', httpStatus: 200, durationMs: 42 }],
      }),
    };
    rt.queue = {
      invalidateSourcePolicyCache: vi.fn(),
      recordSourceSuccess: vi.fn().mockResolvedValue(undefined),
    };
    rt.logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    await rt.probeDueSourceRecovery();

    expect(queries[0]).toContain('COALESCE(health.consecutive_failures,0) >= 4');
    expect(rt.queue.recordSourceSuccess).toHaveBeenCalledWith('hanamiheaven');
  });

  it('caps single-chapter doujin sources (nhentaibr, hentaitokyo) at <=2 slots in a 36-work focus cohort', async () => {
    const rows: any[] = [];
    const makeRow = (idx: number, src: string, adult: boolean) => {
      const id = `00000000-0000-4000-8800-${String(idx).padStart(12, '0')}`;
      return {
        work_key: `work:${id}`,
        work_id: id,
        remaining_chapters: adult && (src === 'nhentaibr' || src === 'hentaitokyo') ? 1 : 30,
        oldest_task_at: '2026-11-30T10:00:00Z',
        pub_chapter_count: 2,
        runnable_sources: [src],
        healthy_runnable_sources: [src],
        has_recorded_routes: true,
        work_kind: adult ? 'DOUJINSHI' : 'MANHWA',
        content_rating: adult ? 'ADULT_18' : 'GENERAL',
        age_rating: adult ? 18 : 0,
        genres: adult ? ['hentai'] : ['action'],
        views_total: 50,
      };
    };
    const normalSrcs = ['nexus', 'cerisescans', 'covenscan', 'taimumangas', 'animy', 'montetai'];
    for (let i = 0; i < 18; i++) rows.push(makeRow(i, normalSrcs[i % normalSrcs.length], false));
    for (let i = 0; i < 10; i++) rows.push(makeRow(100 + i, 'nhentaibr', true));
    for (let i = 0; i < 10; i++) rows.push(makeRow(200 + i, 'hentaitokyo', true));
    const multiAdultSrcs = ['hanamiheaven', 'imperiodabritannia', 'mangaflix', 'brasilhentai', 'hipercool', 'manhastro'];
    for (let i = 0; i < 14; i++) rows.push(makeRow(300 + i, multiAdultSrcs[i % multiAdultSrcs.length], true));

    const dbMock = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('WITH current_focus_works AS')) return { rows };
        return { rows: [] };
      }),
    };
    const repo = new LiteRepository(dbMock as any, dbMock as any);
    const snap = await repo.refreshP1FocusGroup({ targetSize: 36, maxPerSource: 4, categoryCaps: { normal: 18, adult: 18 } });

    expect(snap.focusWorkCount).toBe(36);
    expect(snap.focusSources.nhentaibr || 0).toBeLessThanOrEqual(2);
    expect(snap.focusSources.hentaitokyo || 0).toBeLessThanOrEqual(2);
  });
});
