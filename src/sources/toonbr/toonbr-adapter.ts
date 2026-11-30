import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from '../common/html-utils.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class ToonBrAdapter implements SourceAdapter {
  readonly id = 'toonbr';
  readonly name = 'ToonBr';
  readonly baseUrl = 'https://beta.toonbr.com';
  private readonly apiUrl = 'https://api.toonbr.com';
  private readonly cdnUrl = 'https://cdn2.toonbr.com';

  constructor(
    private readonly rateLimiter: HostRateLimiter = new HostRateLimiter(2.0),
    private readonly transport: typeof fetch = fetch,
  ) {
    this.rateLimiter.setHostRate('api.toonbr.com', 2.0, 4, 4);
    this.rateLimiter.setHostRate('cdn2.toonbr.com', 8.0, 16, 16);
  }

  get probeUrl(): string {
    return `${this.apiUrl}/api/manga/latest?limit=1`;
  }

  get admissionProbe(): NonNullable<SourceAdapter['admissionProbe']> {
    return { url: this.probeUrl, headers: this.headers(), expectedType: 'json' };
  }

  private headers(): Record<string, string> {
    return {
      'User-Agent': DEFAULT_UA,
      Accept: 'application/json',
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      Origin: this.baseUrl,
      Referer: `${this.baseUrl}/`,
    };
  }

  private async getJson<T = any>(url: string): Promise<T> {
    const host = new URL(url).host;
    await this.rateLimiter.acquire(host);
    const res = await this.transport(url, { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`ToonBr HTTP ${res.status} from ${url}`);
    this.rateLimiter.recordSuccess(host);
    return (await res.json()) as T;
  }

  private resolveCdn(pathOrUrl: string | null | undefined): string | null {
    if (!pathOrUrl) return null;
    const s = String(pathOrUrl).trim();
    if (!s) return null;
    return s.startsWith('http') ? s : `${this.cdnUrl}${s.startsWith('/') ? '' : '/'}${s}`;
  }

  private mapSummary(m: any): SourceWorkSummary {
    return {
      sourceWorkId: String(m.slug),
      title: String(m.title || m.slug).trim(),
      slug: String(m.slug || slugify(String(m.title || ''))),
      coverUrl: this.resolveCdn(m.coverImage),
      updatedAt: parseFlexibleDate(m.updatedAt || m.createdAt),
    };
  }

  async fetchUpdatedWorks(
    cursor?: string | null,
    options?: { mode?: 'bootstrap' | 'maintenance' },
  ): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }> {
    const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
    if (options?.mode !== 'bootstrap' && page === 1) {
      const latest = await this.getJson<any[]>(`${this.apiUrl}/api/manga/latest?limit=50`);
      return {
        works: (Array.isArray(latest) ? latest : []).map((m) => this.mapSummary(m)),
        nextCursor: null,
      };
    }

    const limit = 24;
    const res = await this.getJson<{ data?: any[]; meta?: { total?: number; lastPage?: number; totalPages?: number } }>(
      `${this.apiUrl}/api/manga?page=${page}&limit=${limit}`,
    );
    const list = Array.isArray(res?.data) ? res.data : [];
    const total = res?.meta?.total;
    const totalPages = res?.meta?.totalPages ?? res?.meta?.lastPage;
    const hasMore = typeof totalPages === 'number'
      ? page < totalPages
      : typeof total === 'number'
        ? page * limit < total
        : list.length === limit;

    return {
      works: list.map((m) => this.mapSummary(m)),
      nextCursor: hasMore && list.length > 0 ? String(page + 1) : null,
    };
  }

  async fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot> {
    const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '');
    const dto = await this.getJson<any>(`${this.apiUrl}/api/manga/${encodeURIComponent(slug)}`);
    if (!dto || !dto.slug) throw new Error(`Work not found on ToonBr: ${sourceWorkId}`);

    const genres: string[] = Array.isArray(dto.categories)
      ? dto.categories.map((c: any) => c?.name || c?.category?.name).filter((g: any): g is string => Boolean(g))
      : [];

    const details: SourceWorkDetails = {
      sourceWorkId: dto.slug,
      title: String(dto.title || dto.slug).trim(),
      slug: dto.slug,
      coverUrl: this.resolveCdn(dto.coverImage),
      synopsis: dto.description ? String(dto.description).trim() : undefined,
      status: normalizeWorkStatus(dto.status),
      language: 'pt-BR',
      genres: genres.length ? [...new Set(genres)] : undefined,
      raw: dto,
    };

    const chapters: SourceChapterSummary[] = (Array.isArray(dto.chapters) ? dto.chapters : []).map((ch: any) => {
      const { displayNumber, number } = parseChapterDisplayAndNumber(ch.chapterNumber, ch.title);
      return {
        sourceChapterId: `${dto.slug}|${ch.id}`,
        displayNumber,
        number,
        title: ch.title ? String(ch.title).trim() : `Capítulo ${displayNumber}`,
        createdAt: parseFlexibleDate(ch.createdAt),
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
    const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '').toLowerCase();
    const chapSlug = sourceChapterId.split('|')[0]?.trim().toLowerCase();
    return Boolean(slug && chapSlug && slug === chapSlug);
  }

  async fetchChapterPages(sourceChapterId: string): Promise<string[]> {
    const chapterId = sourceChapterId.includes('|') ? sourceChapterId.split('|')[1] : sourceChapterId;
    const dto = await this.getJson<{ pages?: Array<{ pageNumber?: number; imageUrl?: string }> }>(
      `${this.apiUrl}/api/chapter/${encodeURIComponent(chapterId)}`,
    );
    return [...(dto?.pages || [])]
      .sort((a, b) => (a.pageNumber ?? 0) - (b.pageNumber ?? 0))
      .map((p) => this.resolveCdn(p.imageUrl))
      .filter((u): u is string => Boolean(u));
  }

  async searchWorks(query: string): Promise<SourceWorkSummary[]> {
    const res = await this.getJson<{ data?: any[] }>(
      `${this.apiUrl}/api/manga?page=1&limit=24&search=${encodeURIComponent(query.trim())}`,
    );
    return (res?.data || []).map((m) => this.mapSummary(m));
  }

  getImageHeaders(): Record<string, string> {
    return { Referer: `${this.baseUrl}/`, 'User-Agent': DEFAULT_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
  }
}
