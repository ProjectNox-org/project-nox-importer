import { describe, expect, it } from 'vitest';
import { HostRateLimiter } from '../../src/core/rate-limiter.js';
import { SOURCE_CONCURRENCY_LIMITS } from '../../src/core/concurrency.js';
import { ADULT_ONLY_SOURCES, classifyWorkContentRating } from '../../src/core/content-rating.js';
import { canonicalChapterKey, chapterKind } from '../../src/lite/chapter-identity.js';
import { SourceRegistry } from '../../src/sources/registry.js';
import { AnimyAdapter } from '../../src/sources/animy/animy-adapter.js';
import { NeoToonsAdapter } from '../../src/sources/neotoons/neotoons-adapter.js';
import { HipertoonAdapter } from '../../src/sources/hipertoon/hipertoon-adapter.js';
import { EgoToonsAdapter } from '../../src/sources/egotoons/egotoons-adapter.js';
import { ZinnesAdapter } from '../../src/sources/zinnes/zinnes-adapter.js';
import { CeriseScansAdapter } from '../../src/sources/cerisescans/cerisescans-adapter.js';
import { DropeScanAdapter } from '../../src/sources/dropescan/dropescan-adapter.js';
import { ToonBrAdapter } from '../../src/sources/toonbr/toonbr-adapter.js';
import { SukiMangasAdapter } from '../../src/sources/sukimangas/sukimangas-adapter.js';
import { HQNowAdapter } from '../../src/sources/hqnow/hqnow-adapter.js';
import { ReinoMangaAdapter } from '../../src/sources/reinomanga/reinomanga-adapter.js';
import { GoMangasAdapter } from '../../src/sources/gomangas/gomangas-adapter.js';
import { LerMangaOnlineAdapter } from '../../src/sources/lermangaonline/lermangaonline-adapter.js';
import { FenixProjectAdapter } from '../../src/sources/fenixproject/fenixproject-adapter.js';
import { JonDominguesAdapter } from '../../src/sources/jondomingues/jondomingues-adapter.js';
import { TraducoesDoLipeAdapter } from '../../src/sources/traducoesdolipe/traducoesdolipe-adapter.js';
import { QuadrinhosDeSexoAdapter } from '../../src/sources/quadrinhosdesexo/quadrinhosdesexo-adapter.js';
import { LapkzoneAdapter } from '../../src/sources/lapkzone/lapkzone-adapter.js';
import { HentaiDaTiaAdapter } from '../../src/sources/hentaidatia/hentaidatia-adapter.js';
import { HqDeSexoAdapter } from '../../src/sources/hqdesexo/hqdesexo-adapter.js';
import { HoraHentaiAdapter } from '../../src/sources/horahentai/horahentai-adapter.js';

const NEW_SOURCE_IDS = [
  'animy',
  'neotoons',
  'hipertoon',
  'egotoons',
  'zinnes',
  'cerisescans',
  'dropescan',
  'toonbr',
  'sukimangas',
  'hqnow',
  'reinomanga',
  'gomangas',
  'lermangaonline',
  'fenixproject',
  'jondomingues',
  'traducoesdolipe',
  'quadrinhosdesexo',
  'lapkzone',
  'hentaidatia',
  'hqdesexo',
  'horahentai',
] as const;

const STRICT_ADULT_NEW_IDS = [
  'quadrinhosdesexo',
  'lapkzone',
  'hentaidatia',
  'hqdesexo',
  'horahentai',
] as const;

function jsonResp(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function htmlResp(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function assertUniqueCanonicalKeys(
  chapters: Array<{ displayNumber?: string; number: number; title?: string }>,
  language = 'pt-BR',
): string[] {
  const keys = chapters.map((ch) =>
    canonicalChapterKey({
      displayNumber: ch.displayNumber ?? ch.number,
      title: ch.title,
      kind: chapterKind({ displayNumber: ch.displayNumber ?? ch.number, title: ch.title }),
      language,
      edition: 'default',
    }),
  );
  expect(new Set(keys).size).toBe(keys.length);
  return keys;
}

describe('New PT-BR Sources (Registry, Concurrency, Content Rating & Adapter Contracts)', () => {
  it('registers all 21 new PT-BR sources + loverstoon alias and keeps Aurora protected sources absent', () => {
    const registry = new SourceRegistry(new HostRateLimiter(4));
    expect(registry.getAll()).toHaveLength(65);

    for (const id of NEW_SOURCE_IDS) {
      const adapter = registry.get(id);
      expect(adapter).toBeDefined();
      expect(adapter?.id).toBe(id);
      expect(adapter?.baseUrl).toMatch(/^https:\/\//);
      expect(SOURCE_CONCURRENCY_LIMITS[id]).toBeDefined();
      expect(SOURCE_CONCURRENCY_LIMITS[id].maxChapters).toBeGreaterThanOrEqual(1);
    }

    expect(registry.get('loverstoon')?.id).toBe('cerisescans');

    // Protected Aurora extensions must NEVER be registered here
    for (const auroraId of ['leitordemangas', 'manganyx', 'mangasbrasuka', 'mugiwarasoficial']) {
      expect(registry.get(auroraId)).toBeUndefined();
    }
  });

  it('classifies only strictly adult-only new sources in ADULT_ONLY_SOURCES and keeps mixed/general separate', () => {
    for (const id of STRICT_ADULT_NEW_IDS) {
      expect(ADULT_ONLY_SOURCES.has(id)).toBe(true);
      expect(classifyWorkContentRating({ source: id }).contentRating).toBe('ADULT_18');
    }
    for (const id of ['animy', 'neotoons', 'hipertoon', 'egotoons', 'zinnes', 'cerisescans', 'hqnow', 'jondomingues', 'traducoesdolipe']) {
      expect(ADULT_ONLY_SOURCES.has(id)).toBe(false);
      expect(classifyWorkContentRating({ source: id, genres: ['Ação', 'Fantasia'] }).contentRating).toBe('GENERAL');
    }
  });

  it('AnimyAdapter handles P0 recent, P2 bootstrap filtering novels, chapter decimals (12.1 vs 12.10), and pages', async () => {
    const transport = (async (url: string) => {
      const u = String(url);
      if (u.includes('/chapters/recent')) {
        return jsonResp([
          { mangaId: 10, mangaTitle: 'Obra A', number: 12.1, date: '2026-11-29T10:00:00Z' },
          { mangaId: 99, mangaTitle: 'Obra Novel (Novel)', number: 1 },
        ]);
      }
      if (u.includes('/api/v1/mangas?sort=popular')) {
        return jsonResp({
          total: 2,
          items: [
            { id: 10, t: 'Obra A', type: 'manhwa', g: ['Ação'] },
            { id: 99, t: 'Light Novel X', type: 'novel', g: ['Novel'] },
          ],
        });
      }
      if (u.endsWith('/api/v1/mangas/10')) {
        return jsonResp({
          id: 10,
          t: 'Obra A',
          status: 'Em andamento',
          g: ['Ação'],
          chapters: [
            { id: 1, number: 12.1, title: 'Capítulo 12.1' },
            { id: 2, number: 12.1, title: 'Capítulo 12.10', date: '2026-11-29T12:00:00Z' },
            { id: 3, number: 13, title: 'Extra' },
          ],
        });
      }
      if (u.includes('/api/v1/mangas/10/chapters/')) {
        return jsonResp({ pages: [{ number: 2, imageUrl: 'https://animy.net/2.avif' }, { number: 1, imageUrl: 'https://animy.net/1.avif' }] });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const adapter = new AnimyAdapter(new HostRateLimiter(100), transport);
    const p0 = await adapter.fetchUpdatedWorks(null, { mode: 'maintenance' });
    expect(p0.works.map((w) => w.sourceWorkId)).toEqual(['10']);

    const p2 = await adapter.fetchUpdatedWorks('1', { mode: 'bootstrap' });
    expect(p2.works.map((w) => w.sourceWorkId)).toEqual(['10']);

    const snap = await adapter.fetchWorkSnapshot('10');
    expect(snap.details.status).toBe('ONGOING');
    expect(snap.chapters).toHaveLength(3);
    assertUniqueCanonicalKeys([
      { displayNumber: '12.1', number: 12.1, title: 'Cap 12.1' },
      { displayNumber: '12.10', number: 12.1, title: 'Cap 12.10' },
      { displayNumber: '13', number: 13, title: 'Extra' },
    ]);
    expect(adapter.isChapterOwnedByWork('10', '10|12.1')).toBe(true);
    expect(adapter.isChapterOwnedByWork('11', '10|12.1')).toBe(false);

    const pages = await adapter.fetchChapterPages('10|12.1');
    expect(pages).toEqual(['https://animy.net/1.avif', 'https://animy.net/2.avif']);
  });

  it('NeoToonsAdapter filters raw novel dumps and preserves exact chapter displayNumber', async () => {
    const transport = (async (url: string) => {
      const u = String(url);
      if (u.includes('/mangas?')) {
        return jsonResp({
          totalPages: 2,
          items: [
            { slug: 'obra-neo', title: 'Obra Neo', _count: { chapters: 5 } },
            { slug: '14k-novel', title: '14.4kNovelDump', _count: { chapters: 0 } },
          ],
        });
      }
      if (u.endsWith('/mangas/obra-neo')) {
        return jsonResp({
          slug: 'obra-neo',
          title: 'Obra Neo',
          status: 'ONGOING',
          chapters: [
            { chapterNumber: '12.1', title: '' },
            { chapterNumber: '12.10', title: '' },
          ],
        });
      }
      if (u.includes('/chapters/read/obra-neo/12.10')) {
        return jsonResp({
          pages: [
            { pageNumber: 1, imageUrl: 'https://cdn.neotoons.com.br/banners/ad.webp' },
            { pageNumber: 2, imageUrl: 'https://cdn.neotoons.com.br/p1.webp' },
          ],
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const adapter = new NeoToonsAdapter(new HostRateLimiter(100), transport);
    const p0 = await adapter.fetchUpdatedWorks(null, { mode: 'maintenance' });
    expect(p0.works.map((w) => w.sourceWorkId)).toEqual(['obra-neo']);
    expect(p0.nextCursor).toBe('2');

    const snap = await adapter.fetchWorkSnapshot('obra-neo');
    expect(snap.chapters.map((c) => c.displayNumber)).toEqual(['12.1', '12.10']);
    assertUniqueCanonicalKeys(snap.chapters);
    expect(await adapter.fetchChapterPages('obra-neo|12.10')).toEqual(['https://cdn.neotoons.com.br/p1.webp']);
  });

  it('HipertoonAdapter refreshes __st cookie on 401 and resolves tRPC series/chapters/pages', async () => {
    let cookieIssued = false;
    const transport = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const headers = init?.headers as Record<string, string> | undefined;
      if (u === 'https://hipertoon.com/') {
        cookieIssued = true;
        return new Response('<html></html>', { status: 200, headers: { 'set-cookie': '__st=abc123; Path=/' } });
      }
      if (!headers?.Cookie?.includes('__st=abc123')) {
        return new Response('Unauthorized', { status: 401 });
      }
      if (u.includes('search.query')) {
        return jsonResp({ result: { data: { json: { totalHits: 1, hits: [{ id: 1, slug: 'dandadan', title: 'Dandadan' }] } } } });
      }
      if (u.includes('series.bySlugWithGenres')) {
        return jsonResp({ result: { data: { json: { id: 1, slug: 'dandadan', title: 'Dandadan', status: 'ongoing', contentRating: 'suggestive', genres: ['Ação'] } } } });
      }
      if (u.includes('series.chapters')) {
        return jsonResp({ result: { data: { json: [{ id: 55, number: 1, title: null, createdAt: '2026-11-29T00:00:00Z' }] } } });
      }
      if (u.includes('reader.chapterPages')) {
        return jsonResp({ result: { data: { json: [{ pageOrder: 2, webpUrl: 'https://cdn.hipertoon.com/2.webp' }, { pageOrder: 1, webpUrl: 'https://cdn.hipertoon.com/1.webp', avifUrl: 'https://cdn.hipertoon.com/1.avif' }] } } });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const adapter = new HipertoonAdapter(new HostRateLimiter(100), transport);
    const p0 = await adapter.fetchUpdatedWorks(null, { mode: 'maintenance' });
    expect(cookieIssued).toBe(true);
    expect(p0.works[0]?.sourceWorkId).toBe('dandadan');

    const snap = await adapter.fetchWorkSnapshot('dandadan');
    expect(snap.details.contentRating).toBe('GENERAL');
    expect(snap.chapters).toHaveLength(1);
    assertUniqueCanonicalKeys(snap.chapters);
    expect(await adapter.fetchChapterPages(snap.chapters[0].sourceChapterId)).toEqual([
      'https://cdn.hipertoon.com/1.avif',
      'https://cdn.hipertoon.com/2.webp',
    ]);
  });

  it('EgoToonsAdapter, ZinnesAdapter, DropeScanAdapter, ToonBrAdapter, SukiMangasAdapter, and HQNowAdapter execute full P0/P1/P2/pages flows', async () => {
    // EgoToons
    const ego = new EgoToonsAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.includes('/api/obras.js')) return jsonResp({ obras: [{ id: 7, nome: 'Ego Work', imagem: '/capa.webp' }], pagination: { hasNextPage: false } });
      if (u.endsWith('/api/obras/7')) return jsonResp({ obra: { id: 7, nome: 'Ego Work', status_nome: 'Ativo', tags: [{ nome: 'Ação' }] } });
      if (u.includes('/capitulos.js')) return jsonResp({ capitulos: [{ id: 77, obra_id: 7, numero: '1.00', numero_key: '1', criado_em: '2026-11-29T00:00:00Z' }], pagination: { totalPaginas: 1 } });
      if (u.includes('/manifest')) return jsonResp({ pages: [{ index: 0, url: '/cdn/p0.webp' }], nextOffset: null });
      return new Response('', { status: 404 });
    }) as typeof fetch);
    const egoSnap = await ego.fetchWorkSnapshot('7');
    assertUniqueCanonicalKeys(egoSnap.chapters);
    expect(await ego.fetchChapterPages(egoSnap.chapters[0].sourceChapterId)).toEqual(['https://api.egotoons.com/cdn/p0.webp']);

    // Zinnes
    const zinnes = new ZinnesAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.includes('/latest_releases')) return jsonResp({ data: { latest_releases: [{ id: 10, name: 'Som', slug: 'som' }] } });
      if (u.includes('/projects/chapters/10')) return jsonResp({ data: { project: { id: 10, name: 'Som', slug: 'som', completed: 1 }, titles: [{ id: 99, name: 'Cap. 1' }] } });
      if (u.includes('/titles/99/view')) return jsonResp({ data: { pages_data: [{ page: 1, image: 'https://apizinnes.com.br/1.png', active: 1 }, { page: 2, image: 'https://apizinnes.com.br/skip.png', active: 0 }] } });
      return new Response('', { status: 404 });
    }) as typeof fetch);
    const zP0 = await zinnes.fetchUpdatedWorks(null, { mode: 'maintenance' });
    expect(zP0.works[0]?.sourceWorkId).toBe('10');
    const zSnap = await zinnes.fetchWorkSnapshot('10');
    expect(zSnap.details.status).toBe('COMPLETED');
    expect(await zinnes.fetchChapterPages(zSnap.chapters[0].sourceChapterId)).toEqual(['https://apizinnes.com.br/1.png']);

    // DropeScan
    const drope = new DropeScanAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.includes('/chapters/recent')) return jsonResp({ data: { data: [{ ObraId: 'w1', Title: 'Drope Work', Banners: [{ Source: 'c.webp', isPrimary: true }] }], meta: { NextPageUrl: null } } });
      if (u.endsWith('/obra/w1')) return jsonResp({ data: { ObraId: 'w1', Title: 'Drope Work', Status: 'Ongoing' } });
      if (u.endsWith('/obras/w1/chapters')) {
        return jsonResp({
          data: {
            chapters: [
              { ChapterId: 'c1-old', ChapterNumber: '1', ChapterName: 'Cap 1', CreatedAt: '2026-11-28T00:00:00Z' },
              { ChapterId: 'c1', ChapterNumber: '1', ChapterName: 'Cap 1', CreatedAt: '2026-11-29T00:00:00Z', ChapterPages: '1' },
            ],
          },
        });
      }
      if (u.endsWith('/chapter/c1')) return jsonResp({ data: { chapter: { ChapterContent: [{ pageNumber: 1, source: 'p/001.webp' }] } } });
      return new Response('', { status: 404 });
    }) as typeof fetch);
    const dSnap = await drope.fetchWorkSnapshot('w1');
    expect(dSnap.chapters).toHaveLength(1);
    assertUniqueCanonicalKeys(dSnap.chapters);
    expect(await drope.fetchChapterPages(dSnap.chapters[0].sourceChapterId)).toEqual(['https://bucket-1.dropescan.com/p/001.webp']);

    // ToonBr
    const toon = new ToonBrAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.includes('/manga/latest')) return jsonResp([{ slug: 't1', title: 'Toon Work', coverImage: '/c.jpg' }]);
      if (u.endsWith('/manga/t1')) return jsonResp({ slug: 't1', title: 'Toon Work', status: 'ONGOING', chapters: [{ id: 'ch1', chapterNumber: 1, title: '1' }] });
      if (u.endsWith('/chapter/ch1')) return jsonResp({ pages: [{ pageNumber: 1, imageUrl: '/p1.jpeg' }] });
      return new Response('', { status: 404 });
    }) as typeof fetch);
    const tSnap = await toon.fetchWorkSnapshot('t1');
    expect(await toon.fetchChapterPages(tSnap.chapters[0].sourceChapterId)).toEqual(['https://cdn2.toonbr.com/p1.jpeg']);

    // SukiMangas
    const suki = new SukiMangasAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.endsWith('/api/mangas')) return jsonResp({ mangas: [{ id: 's1', title: 'Suki Work', type: 'manga', viewsWeek: 100, chapters: [{ id: 'c1', number: 1, pages: ['https://r2.dev/1.webp'] }] }] });
      if (u.endsWith('/api/mangas/s1')) return jsonResp({ manga: { id: 's1', title: 'Suki Work', status: 'Em andamento', chapters: [{ id: 'c1', number: 1, pages: ['https://r2.dev/1.webp'] }] } });
      return new Response('', { status: 404 });
    }) as typeof fetch);
    const sSnap = await suki.fetchWorkSnapshot('s1');
    expect(await suki.fetchChapterPages(sSnap.chapters[0].sourceChapterId)).toEqual(['https://r2.dev/1.webp']);

    // HQNow
    const hq = new HQNowAdapter(new HostRateLimiter(100), (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      if (body.operationName === 'getRecentlyUpdatedHqs') return jsonResp({ data: { getRecentlyUpdatedHqs: [{ id: 5, name: 'HQ Test' }] } });
      if (body.operationName === 'getHqsById') return jsonResp({ data: { getHqsById: [{ id: 5, name: 'HQ Test', status: 'Em andamento', capitulos: [{ id: 50, name: 'Inicio', number: '1' }] }] } });
      if (body.operationName === 'getChapterById') return jsonResp({ data: { getChapterById: { pictures: [{ pictureUrl: 'http://static.hq-now.com/1.jpg' }] } } });
      return new Response('', { status: 404 });
    }) as typeof fetch);
    const hqSnap = await hq.fetchWorkSnapshot('5');
    expect(await hq.fetchChapterPages(hqSnap.chapters[0].sourceChapterId)).toEqual(['http://static.hq-now.com/1.jpg']);
  });

  it('CeriseScansAdapter binary-searches HEAD /api/read-image/{id}/{index} accurately', async () => {
    const totalPages = 5;
    const headCalls: number[] = [];
    const transport = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/api/comics?')) return jsonResp({ totalPages: 1, data: [{ slug: 'casamento', title: 'Casamento' }] });
      if (u.endsWith('/api/comics/casamento')) return jsonResp({ slug: 'casamento', title: 'Casamento', status: 'ongoing', lastChapters: [{ id: '1_ch_1', number: '1', title: 'Cap 1' }] });
      if (init?.method === 'HEAD' && u.includes('/api/read-image/1_ch_1/')) {
        const idx = Number(u.split('/').pop());
        headCalls.push(idx);
        return new Response(null, { status: idx < totalPages ? 200 : 404 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const adapter = new CeriseScansAdapter(new HostRateLimiter(100), transport);
    const pages = await adapter.fetchChapterPages('casamento|1_ch_1');
    expect(pages).toHaveLength(5);
    expect(pages[0]).toBe('https://loverstoon.net/api/read-image/1_ch_1/0');
    expect(pages[4]).toBe('https://loverstoon.net/api/read-image/1_ch_1/4');
    expect(headCalls.length).toBeLessThanOrEqual(10);
  });

  it('HTML adapters (ReinoManga, GoMangas, LerMangaOnline, FenixProject, HentaiDaTia, HqDeSexo, HoraHentai) parse catalogs, chapters, and pages', async () => {
    // ReinoManga
    const reino = new ReinoMangaAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.includes('/catalogo/')) return htmlResp('<div data-catalogo-grade><a href="/manga/reino-1/"><h3>Reino 1</h3><img src="/c.webp"></a></div>');
      if (u.endsWith('/manga/reino-1/')) return htmlResp('<h1>Reino 1</h1><section id="painel-capitulos"><ul><li><a href="/manga/reino-1/cap-1/"><span class="truncate">Cap 1</span></a></li></ul></section>');
      return htmlResp('<main><img src="/chapters/reino-1/001/01.webp"></main>');
    }) as typeof fetch);
    const rSnap = await reino.fetchWorkSnapshot('reino-1');
    expect(await reino.fetchChapterPages(rSnap.chapters[0].sourceChapterId)).toEqual(['https://reinomanga.com.br/chapters/reino-1/001/01.webp']);

    // GoMangas
    const go = new GoMangasAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.includes('/mangas?')) return htmlResp('<a href="/manga/go-1"><h3>Go 1</h3></a>');
      if (u.endsWith('/manga/go-1')) return htmlResp('<h1>Go 1</h1><a href="/ler/go-1-capitulo-1"><span class="tnum">Cap. 1</span></a>');
      return htmlResp('<div>"pages":[{"imageUrl":"https://imagens.gomangas.com/m750/x/1/001.webp"}]</div>');
    }) as typeof fetch);
    const gSnap = await go.fetchWorkSnapshot('go-1');
    expect(await go.fetchChapterPages(gSnap.chapters[0].sourceChapterId)).toEqual(['https://imagens.gomangas.com/m750/x/1/001.webp']);

    // LerMangaOnline prioritizes originals over proxy pages
    const lmo = new LerMangaOnlineAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.endsWith('/manga/')) return htmlResp('<article class="mlo-card"><a href="https://lermangaonline.com.br/manga/lmo-1/"><h3>LMO 1</h3></a></article>');
      if (u.endsWith('/manga/lmo-1/')) return htmlResp('<h1>LMO 1</h1><li data-chapter-number="1"><a href="https://lermangaonline.com.br/capitulo/lmo-1-cap-1/"><strong>Cap 1</strong></a></li>');
      return htmlResp('<script>const DATA={"pages":["https://img.lermangaonline.com.br/proxy/1.webp"],"originals":["https://cdn.example/orig-1.webp"]};</script>');
    }) as typeof fetch);
    const lSnap = await lmo.fetchWorkSnapshot('lmo-1');
    expect(await lmo.fetchChapterPages(lSnap.chapters[0].sourceChapterId)).toEqual(['https://cdn.example/orig-1.webp']);

    // FenixProject
    const fenix = new FenixProjectAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.includes('/manhwas')) return htmlResp('<div id="works-grid"><div><a href="/manga/roxana"><h3>Roxana</h3></a></div></div>');
      if (u.endsWith('/manga/roxana')) return htmlResp('<main><h1>Roxana</h1></main><a href="/manga/roxana/capitulo-1">Cap 1</a>');
      return htmlResp('<main><img src="/storage/derivadas/1/1440.webp"></main>');
    }) as typeof fetch);
    const fSnap = await fenix.fetchWorkSnapshot('roxana');
    expect(await fenix.fetchChapterPages(fSnap.chapters[0].sourceChapterId)).toEqual(['https://fenixproject.website/storage/derivadas/1/1440.webp']);

    // HentaiDaTia widest srcset
    const tia = new HentaiDaTiaAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u === 'https://hentaidatia.com/') return htmlResp('<div class="lista"><div class="thumb-conteudo"><a href="https://hentaidatia.com/tia-1/"><span class="thumb-titulo">Tia 1</span></a></div></div>');
      return htmlResp('<h1 class="post-titulo">Tia 1</h1><ul class="post-fotos"><li><img src="/small-300x400.webp" srcset="/small-300x400.webp 300w, /orig.webp 1200w"></li></ul>');
    }) as typeof fetch);
    const tiaSnap = await tia.fetchWorkSnapshot('tia-1');
    expect(tiaSnap.details.contentRating).toBe('ADULT_18');
    expect(await tia.fetchChapterPages('tia-1')).toEqual(['https://hentaidatia.com/orig.webp']);

    // HqDeSexo
    const hqd = new HqDeSexoAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u === 'https://www.hqdesexo.com/') return htmlResp('<div class="listamaster"><div class="thumb"><h3 class="titulo"><a href="https://www.hqdesexo.com/obra-1.html">Obra 1</a></h3></div></div>');
      return htmlResp('<div class="descpost"><h2>Obra 1</h2></div><article class="post"><img class="full" src="https://static.hqdesexo.com/1.jpg"></article>');
    }) as typeof fetch);
    expect(await hqd.fetchChapterPages('obra-1.html')).toEqual(['https://static.hqdesexo.com/1.jpg']);

    // HoraHentai multi-gallery chapter isolation
    const hora = new HoraHentaiAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u === 'https://horahentai.com/') return htmlResp('<ul class="lista"><li class="novo-card-item"><a class="novo-card-link-img" href="https://horahentai.com/hora-1/" title="Hora 1"></a></li></ul>');
      return htmlResp(`
        <h1 class="post-titulo">Hora 1</h1>
        <div class="galeriaTabItem"><span class="galeriaTabCapitulo">Cap 1</span><div class="galeriaConteudo" id="galeria-1"><img data-src="https://horahentai.com/g1.jpg"></div></div>
        <div class="galeriaTabItem"><span class="galeriaTabCapitulo">Cap 2</span><div class="galeriaConteudo" id="galeria-2"><img data-src="https://horahentai.com/g2.jpg"></div></div>
      `);
    }) as typeof fetch);
    const horaSnap = await hora.fetchWorkSnapshot('hora-1');
    expect(horaSnap.chapters).toHaveLength(2);
    expect(await hora.fetchChapterPages('hora-1#galeria-2')).toEqual(['https://horahentai.com/g2.jpg']);
  });

  it('WP/Zeist adapters (QuadrinhosDeSexo, Lapkzone, JonDomingues, TraducoesDoLipe) filter promos/offsite banners and pick full-res images', async () => {
    // QuadrinhosDeSexo excludes hidden categories + picks widest srcset
    const qds = new QuadrinhosDeSexoAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      expect(u.includes('wp-json/wp/v2/posts') ? u : 'ok').toBeTruthy();
      if (u.includes('/wp-json/wp/v2/posts?')) {
        expect(u).toContain('categories_exclude=1107');
        return jsonResp([{ id: 1, slug: 'hq-1', link: 'https://www.quadrinhosdesexo.com/hq-1/', title: { rendered: 'HQ 1' } }]);
      }
      return jsonResp({
        id: 1,
        slug: 'hq-1',
        link: 'https://www.quadrinhosdesexo.com/hq-1/',
        title: { rendered: 'HQ 1' },
        content: { rendered: '<img src="https://assets.quadrinhosdesexo.com/thumb.webp" srcset="https://assets.quadrinhosdesexo.com/thumb.webp 300w, https://assets.quadrinhosdesexo.com/full.webp 1200w">' },
      });
    }) as typeof fetch);
    const qdsWorks = await qds.fetchUpdatedWorks();
    expect(qdsWorks.works).toHaveLength(1);
    expect(await qds.fetchChapterPages('1|https://www.quadrinhosdesexo.com/hq-1/')).toEqual(['https://assets.quadrinhosdesexo.com/full.webp']);

    // Lapkzone skips sticky & off-site tufos store links
    const lapk = new LapkzoneAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.includes('/wp-json/wp/v2/posts?')) {
        expect(u).toContain('sticky=false');
        return jsonResp([{ id: 2, slug: 'lk-1', link: 'https://lapkzone.com/lk-1/', title: { rendered: 'LK 1 (Traduzido PT-BR)' } }]);
      }
      return jsonResp({
        id: 2,
        slug: 'lk-1',
        content: {
          rendered: '<a href="https://tufos.com.br/comprar"><img src="https://lapkzone.com/banner.webp"></a><img src="https://lapkzone.com/page1.webp">',
        },
      });
    }) as typeof fetch);
    const lkWorks = await lapk.fetchUpdatedWorks();
    expect(lkWorks.works[0]?.title).toBe('LK 1');
    expect(await lapk.fetchChapterPages('2|https://lapkzone.com/lk-1/')).toEqual(['https://lapkzone.com/page1.webp']);

    // JonDomingues follows "Ler Online" link when main post only links to reader
    const jon = new JonDominguesAdapter(new HostRateLimiter(100), (async (url: string) => {
      const u = String(url);
      if (u.includes('/wp-json/wp/v2/posts/3')) {
        return jsonResp({ id: 3, slug: 'hellblazer-4', link: 'https://jondomingues.com/hellblazer-4/', content: { rendered: '<p>Sinopse</p>' } });
      }
      if (u === 'https://jondomingues.com/hellblazer-4/') {
        return htmlResp('<a href="https://jondomingues.com/ler-hellblazer-4/">Ler Online</a>');
      }
      return htmlResp('<img data-src="https://jondomingues.com/wp-content/uploads/2026/11/01.webp">');
    }) as typeof fetch);
    expect(await jon.fetchChapterPages('3|https://jondomingues.com/hellblazer-4/')).toEqual([
      'https://jondomingues.com/wp-content/uploads/2026/11/01.webp',
    ]);

    // TraducoesDoLipe extracts inline .chapter script page array
    const lipe = new TraducoesDoLipeAdapter(new HostRateLimiter(100), (async () => {
      return htmlResp('<div class="chapter"><script>var pages=["https://blogger.googleusercontent.com/s1600/1.jpg","https://blogger.googleusercontent.com/s1600/2.jpg"];</script></div>');
    }) as typeof fetch);
    expect(await lipe.fetchChapterPages('https://traducoesdolipe.blogspot.com/2026/10/yamisu.html')).toEqual([
      'https://blogger.googleusercontent.com/s1600/1.jpg',
      'https://blogger.googleusercontent.com/s1600/2.jpg',
    ]);
  });
});
