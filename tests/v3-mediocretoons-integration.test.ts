import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { HostRateLimiter } from '../src/core/rate-limiter.js';
import {
  MediocreToonsAdapter,
  parseMediocreAltTitles,
  redactMediocreToken,
  resolveMediocreCoverUrl,
  resolveMediocrePageUrl,
} from '../src/sources/mediocretoons/mediocretoons-adapter.js';
import {
  isMediocrePreferredEnv,
  resolveMediocrePreferred,
  sanitizeDiagnosticPayload,
} from '../src/sources/mediocretoons/mediocretoons-diagnostic.js';
import { inspectImage } from '../src/storage/media.js';
import { optimizePageToWebp } from '../src/storage/webp-optimizer.js';
import { selectableChapterSources } from '../src/lite/source-selector.js';
import { MultiSourceChapterPlanner } from '../src/lite/multi-source-chapter-planner.js';
import { BRAZILIAN_TRUSTED_SOURCES } from '../src/lite/p2-metadata-consolidator.js';
import { resolveRankForSource } from '../src/lite/runtime.js';

const ORIGINAL_TOKEN = process.env.TOKEN_MEDIOCRE;
const ORIGINAL_PREF = process.env.MEDIOCRE_PREFERRED;

afterEach(() => {
  if (ORIGINAL_TOKEN === undefined) delete process.env.TOKEN_MEDIOCRE;
  else process.env.TOKEN_MEDIOCRE = ORIGINAL_TOKEN;
  if (ORIGINAL_PREF === undefined) delete process.env.MEDIOCRE_PREFERRED;
  else process.env.MEDIOCRE_PREFERRED = ORIGINAL_PREF;
});

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('Mediocre Toons Authenticated Integration (V3)', () => {
  it('1. reads TOKEN_MEDIOCRE strictly from env, fails closed when absent, and redacts any token leakage', async () => {
    delete process.env.TOKEN_MEDIOCRE;
    const limiter = new HostRateLimiter(10);
    const adapterMissing = new MediocreToonsAdapter(limiter, async () => jsonResponse({}));
    expect(adapterMissing.hasTokenConfigured()).toBe(false);
    await expect(adapterMissing.searchWorks('solo')).rejects.toThrow(/TOKEN_MEDIOCRE/);

    const probeMissing = await adapterMissing.admissionProbe!.request!();
    expect(probeMissing.status).toBe(401);

    const secret = 'test_secret_token_never_expose_987654';
    process.env.TOKEN_MEDIOCRE = secret;
    const adapterWithToken = new MediocreToonsAdapter(limiter, async () =>
      new Response(`Upstream error while sending Bearer ${secret}`, { status: 500 }),
    );
    expect(adapterWithToken.hasTokenConfigured()).toBe(true);

    let thrownMessage = '';
    try {
      await adapterWithToken.searchWorks('teste');
    } catch (err: any) {
      thrownMessage = String(err?.message || '');
    }
    expect(thrownMessage).not.toContain(secret);
    expect(redactMediocreToken(`Authorization: Bearer ${secret}`)).not.toContain(secret);

    const sanitized = sanitizeDiagnosticPayload({
      nested: { authorization: `Bearer ${secret}`, note: `using ${secret}` },
      tokenPresent: true,
    });
    expect(JSON.stringify(sanitized)).not.toContain(secret);
    expect(sanitized.tokenPresent).toBe(true);
  });

  it('2. supports Bearer auth, falls back cleanly to x-app-key on 401, and exposes no token on CDN/third-party image headers', async () => {
    const secret = 'jwt_dummy_header.jwt_dummy_payload.sig';
    process.env.TOKEN_MEDIOCRE = secret;
    const seenHeaders: Array<{ url: string; auth: string | null; xAppKey: string | null }> = [];
    const transport: typeof fetch = async (input, init) => {
      const url = String(input);
      const h = new Headers(init?.headers);
      seenHeaders.push({ url, auth: h.get('authorization'), xAppKey: h.get('x-app-key') });
      if (h.get('authorization') === `Bearer ${secret}`) {
        return jsonResponse({ message: 'Invalid scheme' }, 401);
      }
      if (h.get('x-app-key') === secret) {
        return jsonResponse({
          data: [{ obr_id: 42, obr_nome: 'Obra Secreta PT-BR', obr_imagem: 'capa.webp' }],
          pagination: { hasNextPage: false, total: 1 },
        });
      }
      return jsonResponse({ message: 'Unauthorized' }, 401);
    };

    const adapter = new MediocreToonsAdapter(new HostRateLimiter(50), transport);
    const works = await adapter.searchWorks('secreta');
    expect(works).toHaveLength(1);
    expect(works[0].sourceWorkId).toBe('42');
    expect(works[0].coverUrl).toBe('https://cdn.laranjatoons.com/obras/42/capa.webp');
    expect(adapter.getActiveAuthMode()).toBe('x-app-key');
    expect(seenHeaders[0].auth).toBe(`Bearer ${secret}`);
    expect(seenHeaders[1].xAppKey).toBe(secret);

    const cdnHeaders = adapter.getImageHeaders('https://cdn.laranjatoons.com/obras/42/capitulos/1/p1.webp');
    expect(cdnHeaders.Authorization).toBeUndefined();
    expect(cdnHeaders['x-app-key']).toBeUndefined();
    expect(cdnHeaders.Referer).toBe('https://laranjatoons.com/');
  });

  it('3. parses catalog, search, details, double-encoded alt titles, chapters, and ordered CDN WebP pages', async () => {
    process.env.TOKEN_MEDIOCRE = 'mediocre_live_test_token';
    const transport: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/obras/buscar')) {
        return jsonResponse({
          data: [{ id: 101, nome: 'Cavaleiro das Sombras', imagem: 'cover.webp' }],
          pagination: { hasNextPage: true, total: 250, totalPages: 11 },
        });
      }
      if (url.includes('/obras/atualizadas-recentes')) {
        return jsonResponse({
          data: [{ obr_id: 101, obr_nome: 'Cavaleiro das Sombras', obr_imagem: 'cover.webp', atualizado_em: '2026-11-28T20:00:00Z' }],
          pagination: { hasNextPage: false },
        });
      }
      if (url.endsWith('/obras/101')) {
        return jsonResponse({
          obr_id: 101,
          obr_nome: 'Cavaleiro das Sombras',
          obr_imagem: 'capa.webp',
          obr_descricao: 'Sinopse &amp; detalhes em PT-BR.',
          obr_status: 'em_lancamento',
          obr_titulos_alternativos: JSON.stringify(['Shadow Knight', JSON.stringify(['Kage no Kishi', 'null'])]),
          autor: 'Autor Teste',
          artista: 'Artista Teste',
          formato: { nome: 'Manhwa' },
          tags: [{ tag_nome: 'Ação' }, { tag_nome: 'Fantasia' }],
          capitulos: [
            { cap_id: 902, cap_nome: 'Capítulo 2', cap_num: 2.0, cap_lancado_em: '2026-11-28T20:10:00Z' },
            { cap_id: 901, cap_nome: 'Capítulo 1', cap_num: 1.0, cap_criado_em: '2026-11-28T19:00:00Z' },
          ],
        });
      }
      if (url.endsWith('/capitulos/902')) {
        return jsonResponse({ cap_uuid: 'uuid-902', cap_num: 2.0, obr_id: 101 });
      }
      if (url.endsWith('/obras/101/capitulos/2/uuid-902.json')) {
        return jsonResponse([
          { ordem: 2, url: 'obras/101/capitulos/2/p2.webp' },
          { ordem: 1, url: 'obras/101/capitulos/2/p1.webp' },
        ]);
      }
      return jsonResponse({ message: 'Not found' }, 404);
    };

    const adapter = new MediocreToonsAdapter(new HostRateLimiter(50), transport);
    const bootstrap = await adapter.fetchUpdatedWorks('1', { mode: 'bootstrap' });
    expect(bootstrap.nextCursor).toBe('2');
    expect(bootstrap.works[0].title).toBe('Cavaleiro das Sombras');

    const latest = await adapter.fetchUpdatedWorks('0', { mode: 'maintenance' });
    expect(latest.works[0].sourceWorkId).toBe('101');

    const snapshot = await adapter.fetchWorkSnapshot('101');
    expect(snapshot.details.language).toBe('pt-BR');
    expect(snapshot.details.synopsis).toBe('Sinopse & detalhes em PT-BR.');
    expect(snapshot.details.alternativeTitles).toEqual(['Shadow Knight', 'Kage no Kishi']);
    expect(snapshot.details.genres).toEqual(['Ação', 'Fantasia']);
    expect(snapshot.details.status).toBe('ONGOING');
    expect(snapshot.chapters.map((c) => c.sourceChapterId)).toEqual(['901', '902']);

    const pages = await adapter.fetchChapterPages('902');
    expect(pages).toEqual([
      'https://cdn.laranjatoons.com/obras/101/capitulos/2/p1.webp',
      'https://cdn.laranjatoons.com/obras/101/capitulos/2/p2.webp',
    ]);
    expect(parseMediocreAltTitles('["null", "Alt PT"]')).toEqual(['Alt PT']);
    expect(resolveMediocreCoverUrl('https://cdn.laranjatoons.com', 5, 'obras/5/x.webp')).toBe('https://cdn.laranjatoons.com/obras/5/x.webp');
    expect(resolveMediocrePageUrl('https://cdn.laranjatoons.com', '/p/1.webp')).toBe('https://cdn.laranjatoons.com/p/1.webp');
  });

  it('4. skips redundant WebP re-encoding for genuine valid WebP files while rejecting corrupt .webp bytes', async () => {
    const validWebp = new Uint8Array(
      await sharp({ create: { width: 320, height: 480, channels: 3, background: { r: 32, g: 64, b: 128 } } })
        .webp({ quality: 80 })
        .toBuffer(),
    );
    const info = await inspectImage(validWebp);
    expect(info.mime).toBe('image/webp');
    expect(info.width).toBe(320);

    const optimized = await optimizePageToWebp(validWebp);
    expect(optimized.reencoded).toBe(false);
    expect(optimized.skippedReason).toBe('ALREADY_WEBP_WITHIN_BUDGET');
    expect(optimized.mime).toBe('image/webp');

    const fakeWebp = Buffer.from('RIFF0000WEBPVP8_CORRUPT_FAKE_WEBP_BYTES_32PLUS');
    expect(() => inspectImage(fakeWebp)).toThrow();
    await expect(optimizePageToWebp(fakeWebp)).rejects.toThrow();
  });

  it('5. prioritizes mediocretoons dynamically when preferred and automatically falls back when unavailable or degraded', async () => {
    process.env.MEDIOCRE_PREFERRED = 'true';
    expect(isMediocrePreferredEnv()).toBe(true);
    expect(BRAZILIAN_TRUSTED_SOURCES.has('mediocretoons')).toBe(true);
    expect(resolveRankForSource('mediocretoons', true)).toBe(5);
    expect(resolveRankForSource('mediocretoons', false)).toBe(100);

    expect(await resolveMediocrePreferred({
      query: async () => ({ rows: [{ value: 'true' }] }),
    } as any)).toBe(true);

    const planner = new MultiSourceChapterPlanner();
    const candidates = [
      { source: 'mediocretoons', sourceChapterId: 'm-1', pageCount: 28, language: 'pt-BR', sourceHealth: 'HEALTHY' as const },
      { source: 'mangaflix', sourceChapterId: 'mf-1', pageCount: 28, language: 'pt-BR', sourceHealth: 'HEALTHY' as const },
      { source: 'manhastro', sourceChapterId: 'mh-1', pageCount: 28, language: 'pt-BR', sourceHealth: 'HEALTHY' as const },
    ];
    const preferredDecision = planner.selectBestSourceForChapter('pt-br|default|chapter|1|-', candidates, {
      preferredSources: ['mediocretoons'],
    });
    expect(preferredDecision.selected?.source).toBe('mediocretoons');
    expect(preferredDecision.fallbackOrder.map((c) => c.source)).toContain('mangaflix');
    expect(preferredDecision.fallbackOrder.map((c) => c.source)).toContain('manhastro');

    const degradedDecision = planner.selectBestSourceForChapter('pt-br|default|chapter|1|-', [
      { ...candidates[0], sourceHealth: 'RATE_LIMITED' },
      candidates[1],
      candidates[2],
    ], { preferredSources: ['mediocretoons'] });
    expect(degradedDecision.selected?.source).not.toBe('mediocretoons');
    expect(['mangaflix', 'manhastro']).toContain(degradedDecision.selected?.source);

    const selectorOk = selectableChapterSources([
      { source: 'manhastro', sourceWorkId: 'w', sourceChapterId: 'c1', canonicalChapterKey: 'k', workId: 'w', language: 'pt-BR', edition: 'default', sourceRank: 20, confirmed: true, hasChapter: true, health: 'HEALTHY', cooldownUntil: null },
      { source: 'mediocretoons', sourceWorkId: 'w', sourceChapterId: 'c2', canonicalChapterKey: 'k', workId: 'w', language: 'pt-BR', edition: 'default', sourceRank: 5, confirmed: true, hasChapter: true, health: 'HEALTHY', cooldownUntil: null },
    ], { language: 'pt-BR', edition: 'default' });
    expect(selectorOk.routes.map((r) => r.source)).toEqual(['mediocretoons', 'manhastro']);
  });
});
