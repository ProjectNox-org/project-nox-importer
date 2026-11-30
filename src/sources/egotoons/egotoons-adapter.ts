import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter, abortableDelay } from '../../core/rate-limiter.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify, stripHtml } from '../common/html-utils.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class EgoToonsAdapter implements SourceAdapter {
  readonly id = 'egotoons';
  readonly name = 'Ego Toons';
  readonly baseUrl = 'https://egotoons.com';
  private readonly apiUrl = 'https://api.egotoons.com';

  constructor(
    private readonly rateLimiter: HostRateLimiter = new HostRateLimiter(2.0),
    private readonly transport: typeof fetch = fetch,
  ) {
    this.rateLimiter.setHostRate('egotoons.com', 1.5, 3, 3);
    this.rateLimiter.setHostRate('api.egotoons.com', 1.2, 2, 2.5, 0.5);
  }

  get probeUrl(): string {
    return `${this.baseUrl}/api/obras.js?pagina=1&limite=1&ordenarPor=recentes`;
  }

  get admissionProbe(): NonNullable<SourceAdapter['admissionProbe']> {
    return { url: this.probeUrl, headers: this.headers(), expectedType: 'json' };
  }

  private headers(referer = `${this.baseUrl}/`): Record<string, string> {
    return {
      'User-Agent': DEFAULT_UA,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      Origin: this.baseUrl,
      Referer: referer,
    };
  }

  private async getJson<T = any>(url: string, referer?: string): Promise<T> {
    const host = new URL(url).host;
    for (let attempt = 1; attempt <= 2; attempt++) {
      await this.rateLimiter.acquire(host);
      const res = await this.transport(url, { headers: this.headers(referer), signal: AbortSignal.timeout(15_000) });
      if (res.status === 429 && attempt === 1) {
        this.rateLimiter.handle429(host, res.headers.get('Retry-After'), attempt);
        try { await res.body?.cancel(); } catch {}
        await abortableDelay(900);
        continue;
      }
      if (!res.ok) throw new Error(`EgoToons HTTP ${res.status} from ${url}`);
      this.rateLimiter.recordSuccess(host);
      return (await res.json()) as T;
    }
    throw new Error(`EgoToons failed from ${url}`);
  }

  private resolveUrl(pathOrUrl: string | null | undefined, base = this.baseUrl): string | null {
    if (!pathOrUrl) return null;
    try {
      return new URL(pathOrUrl, `${base}/`).toString();
    } catch {
      return null;
    }
  }

  async fetchUpdatedWorks(
    cursor?: string | null,
    options?: { mode?: 'bootstrap' | 'maintenance' },
  ): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }> {
    const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
    const sort = options?.mode === 'bootstrap' ? 'populares' : 'recentes';
    const data = await this.getJson<{ obras?: any[]; pagination?: { hasNextPage?: boolean } }>(
      `${this.baseUrl}/api/obras.js?pagina=${page}&limite=24&ordenarPor=${sort}`,
    );
    const obras = Array.isArray(data?.obras) ? data.obras : [];
    const works: SourceWorkSummary[] = obras.map((o) => ({
      sourceWorkId: String(o.id),
      title: String(o.nome || `Obra ${o.id}`).trim(),
      slug: slugify(String(o.nome || o.slug || o.id)),
      coverUrl: this.resolveUrl(o.imagem, this.baseUrl),
    }));
    return { works, nextCursor: data?.pagination?.hasNextPage ? String(page + 1) : null };
  }

  async fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot> {
    const id = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^obra\//, '');
    const detailsRes = await this.getJson<{ obra?: any }>(`${this.baseUrl}/api/obras/${encodeURIComponent(id)}`);
    const obra = detailsRes?.obra;
    if (!obra || !obra.id) throw new Error(`Work not found on EgoToons: ${sourceWorkId}`);

    const genres = [
      obra.formato_nome,
      ...(Array.isArray(obra.tags) ? obra.tags.map((t: any) => t?.nome) : []),
    ].filter((g): g is string => Boolean(g && String(g).trim()));

    const details: SourceWorkDetails = {
      sourceWorkId: String(obra.id),
      title: String(obra.nome || obra.id).trim(),
      slug: slugify(String(obra.nome || obra.id)),
      coverUrl: this.resolveUrl(obra.imagem, this.baseUrl),
      synopsis: obra.descricao ? stripHtml(String(obra.descricao)) : undefined,
      status: normalizeWorkStatus(obra.status_nome),
      language: 'pt-BR',
      genres: genres.length ? [...new Set(genres)] : undefined,
      raw: obra,
    };

    const first = await this.getJson<{ capitulos?: any[]; pagination?: { totalPaginas?: number } }>(
      `${this.baseUrl}/api/obras/${encodeURIComponent(id)}/capitulos.js?pagina=1&limite=80&ordenar=desc&fields=list`,
    );
    const allChapters = [...(first?.capitulos || [])];
    const totalPages = first?.pagination?.totalPaginas ?? 1;
    for (let p = 2; p <= totalPages; p++) {
      const next = await this.getJson<{ capitulos?: any[] }>(
        `${this.baseUrl}/api/obras/${encodeURIComponent(id)}/capitulos.js?pagina=${p}&limite=80&ordenar=desc&fields=list`,
      );
      if (Array.isArray(next?.capitulos)) allChapters.push(...next.capitulos);
    }

    const chapters: SourceChapterSummary[] = allChapters.map((ch) => {
      const slug = ch.numero_key ? String(ch.numero_key).trim() : String(ch.numero ?? '').replace(/\.0+$/, '');
      const { displayNumber, number } = parseChapterDisplayAndNumber(slug || ch.numero, ch.titulo || ch.nome);
      const rawTitle = ch.titulo?.trim() || ch.nome?.trim() || '';
      return {
        sourceChapterId: `${obra.id}|${slug}|${ch.id}`,
        displayNumber,
        number,
        title: rawTitle || `Capítulo ${displayNumber}`,
        createdAt: parseFlexibleDate(ch.criado_em),
      };
    });
    chapters.sort((a, b) => a.number - b.number);
    return { details, chapters };
  }

  async fetchWorkDetails(sourceWorkId: string): Promise<SourceWorkDetails> {
    return (await this.fetchWorkSnapshot(sourceWorkId)).details;
  }

  async fetchChapters(sourceWorkId: string): Promise<SourceChapterSummary[]> {
    return (await this.fetchWorkSnapshot(sourceWorkId)).chapters;
  }

  isChapterOwnedByWork(sourceWorkId: string, sourceChapterId: string): boolean {
    const workId = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^obra\//, '').trim();
    const chapWorkId = sourceChapterId.split('|')[0]?.trim();
    return Boolean(workId && chapWorkId && workId === chapWorkId);
  }

  async fetchChapterPages(sourceChapterId: string): Promise<string[]> {
    const [mangaId, chapSlug, knownChapterId] = sourceChapterId.split('|');
    let chapterId = knownChapterId;
    if (!chapterId) {
      const detail = await this.getJson<{ capitulo?: { id?: number } }>(
        `${this.baseUrl}/api/obras/${encodeURIComponent(mangaId)}/capitulos/${encodeURIComponent(chapSlug)}/index.js`,
      );
      chapterId = detail?.capitulo?.id ? String(detail.capitulo.id) : '';
    }
    if (!chapterId) return [];

    const readerUrl = `${this.baseUrl}/obra/${mangaId}/capitulo/${chapSlug}`;
    const pages: Array<{ index: number; url: string }> = [];
    let offset = 0;
    while (true) {
      const manifest = await this.getJson<{ pages?: Array<{ index?: number; url?: string }>; nextOffset?: number | null }>(
        `${this.apiUrl}/api/leitor/capitulos/${encodeURIComponent(chapterId)}/manifest?offset=${offset}&limit=24`,
        readerUrl,
      );
      for (const p of manifest?.pages || []) {
        const resolved = this.resolveUrl(p.url, this.apiUrl);
        if (resolved) pages.push({ index: p.index ?? pages.length, url: resolved });
      }
      if (manifest?.nextOffset == null) break;
      offset = manifest.nextOffset;
    }
    return pages.sort((a, b) => a.index - b.index).map((p) => p.url);
  }

  async searchWorks(query: string): Promise<SourceWorkSummary[]> {
    const data = await this.getJson<{ obras?: any[] }>(
      `${this.baseUrl}/api/obras.js?pagina=1&limite=24&ordenarPor=recentes&busca=${encodeURIComponent(query.trim())}`,
    );
    return (data?.obras || []).map((o) => ({
      sourceWorkId: String(o.id),
      title: String(o.nome || o.id).trim(),
      slug: slugify(String(o.nome || o.id)),
      coverUrl: this.resolveUrl(o.imagem, this.baseUrl),
    }));
  }

  getImageHeaders(): Record<string, string> {
    return {
      Origin: this.baseUrl,
      Referer: `${this.baseUrl}/`,
      'User-Agent': DEFAULT_UA,
      Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
      'Sec-Fetch-Site': 'same-site',
      'Sec-Fetch-Mode': 'no-cors',
      'Sec-Fetch-Dest': 'image',
    };
  }
}
