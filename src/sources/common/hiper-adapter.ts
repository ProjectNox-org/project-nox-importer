import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter, abortableDelay } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from './html-utils.js';

export interface HiperOptions {
  id: string;
  name: string;
  baseUrl: string;
  mangaPath?: string;
  rateLimitRps?: number;
  maxRating?: 'safe' | 'suggestive' | 'erotica' | 'pornographic';
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Shared adapter for sites built on the `Hiper` tRPC multisrc theme.
 * Refreshes the site session cookie (`__st`) automatically via a plain
 * public homepage fetch if tRPC returns HTTP 401.
 */
export class HiperAdapter implements SourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly mangaPath: string;
  readonly maxRating: 'safe' | 'suggestive' | 'erotica' | 'pornographic';

  protected logger: Logger;
  private cookieHeader = '';

  constructor(
    options: HiperOptions,
    protected rateLimiter: HostRateLimiter = new HostRateLimiter(3.0),
    protected transport: typeof fetch = fetch,
  ) {
    this.id = options.id;
    this.name = options.name;
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.mangaPath = options.mangaPath || 'manga';
    this.maxRating = options.maxRating || 'pornographic';
    this.logger = new Logger(`HiperAdapter:${this.id}`);

    const host = new URL(this.baseUrl).host;
    const rps = options.rateLimitRps || 3.0;
    this.rateLimiter.setHostRate(host, rps, Math.ceil(rps * 2), rps * 2);
  }

  get probeUrl(): string {
    const input = encodeURIComponent(
      JSON.stringify({ json: { q: '', sort: 'recent', filters: {}, limit: 1, offset: 0, maxRating: this.maxRating } }),
    );
    return `${this.baseUrl}/api/trpc/search.query?input=${input}`;
  }

  get admissionProbe(): NonNullable<SourceAdapter['admissionProbe']> {
    return {
      url: this.probeUrl,
      expectedType: 'json',
      request: async () => {
        await this.ensureSessionCookie();
        return this.transport(this.probeUrl, {
          headers: this.apiHeaders(),
          signal: AbortSignal.timeout(12_000),
        });
      },
    };
  }

  protected apiHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: 'application/json',
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      Referer: `${this.baseUrl}/`,
    };
    if (this.cookieHeader) headers.Cookie = this.cookieHeader;
    return headers;
  }

  private async ensureSessionCookie(force = false): Promise<void> {
    if (!force && this.cookieHeader) return;
    const host = new URL(this.baseUrl).host;
    await this.rateLimiter.acquire(host);
    const res = await this.transport(`${this.baseUrl}/`, {
      headers: {
        'User-Agent': DEFAULT_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      },
      signal: AbortSignal.timeout(12_000),
    });
    const setCookies = typeof (res.headers as any).getSetCookie === 'function'
      ? ((res.headers as any).getSetCookie() as string[])
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')!] : []);
    const pairs = setCookies.map((c) => c.split(';')[0]?.trim()).filter(Boolean);
    if (pairs.length > 0) this.cookieHeader = pairs.join('; ');
    try { await res.text(); } catch {}
  }

  private async trpc<T = any>(procedure: string, input?: Record<string, any>): Promise<T> {
    await this.ensureSessionCookie();
    const url = new URL(`${this.baseUrl}/api/trpc/${procedure}`);
    if (input !== undefined) {
      url.searchParams.set('input', JSON.stringify({ json: input }));
    }

    const host = url.host;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await this.rateLimiter.acquire(host);
      const res = await this.transport(url.toString(), {
        headers: this.apiHeaders(),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 401 && attempt < 3) {
        try { await res.text(); } catch {}
        await this.ensureSessionCookie(true);
        continue;
      }
      if (res.status === 429 && attempt < 3) {
        this.rateLimiter.handle429(host, res.headers.get('Retry-After'), attempt);
        try { await res.body?.cancel(); } catch {}
        await abortableDelay(900 * attempt);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${procedure}`);
      }
      this.rateLimiter.recordSuccess(host);
      const payload = (await res.json()) as any;
      return payload?.result?.data?.json as T;
    }
    throw new Error(`tRPC ${procedure} failed after session refresh`);
  }

  private mapContentRating(rawRating?: string | null): {
    contentRating?: SourceWorkDetails['contentRating'];
    ageRating?: number;
  } {
    const low = String(rawRating || '').toLowerCase();
    if (low === 'erotica' || low === 'pornographic' || low === 'adult' || low === '18+') {
      return { contentRating: 'ADULT_18', ageRating: 18 };
    }
    if (low === 'safe' || low === 'suggestive') {
      return { contentRating: 'GENERAL', ageRating: low === 'suggestive' ? 14 : 12 };
    }
    return {};
  }

  private mapWorkSummary(hit: any): SourceWorkSummary {
    const slug = String(hit.slug || slugify(String(hit.title || '')));
    return {
      sourceWorkId: slug,
      title: String(hit.title || slug).trim(),
      slug,
      coverUrl: hit.coverUrl || null,
      updatedAt: parseFlexibleDate(hit.updatedAt),
    };
  }

  async fetchUpdatedWorks(
    cursor?: string | null,
    options?: { mode?: 'bootstrap' | 'maintenance' },
  ): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }> {
    const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
    const limit = 30;
    const offset = (page - 1) * limit;
    const sort = options?.mode === 'bootstrap' ? 'popular' : 'recent';

    const data = await this.trpc<{ hits?: any[]; totalHits?: number }>('search.query', {
      q: '',
      sort,
      filters: {},
      limit,
      offset,
      maxRating: this.maxRating,
    });

    const hits = Array.isArray(data?.hits) ? data.hits : [];
    const works = hits.map((h) => this.mapWorkSummary(h));
    const hasMore = typeof data?.totalHits === 'number'
      ? offset + hits.length < data.totalHits
      : hits.length === limit;

    return {
      works,
      nextCursor: hasMore && works.length > 0 ? String(page + 1) : null,
    };
  }

  async fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot> {
    const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(new RegExp(`^${this.mangaPath}/`), '');
    const manga = await this.trpc<any>('series.bySlugWithGenres', { slug });
    if (!manga || !manga.id) {
      throw new Error(`Work not found on ${this.name}: ${sourceWorkId}`);
    }

    const chaptersRaw = (await this.trpc<any[]>('series.chapters', { seriesId: Number(manga.id) })) || [];
    const genres = [
      ...(Array.isArray(manga.genres) ? manga.genres.map((g: any) => (typeof g === 'string' ? g : g?.name)) : []),
      manga.type,
    ].filter((g): g is string => Boolean(g && String(g).trim()));

    const ratingMeta = this.mapContentRating(manga.contentRating);
    const details: SourceWorkDetails = {
      sourceWorkId: slug,
      title: String(manga.title || slug).trim(),
      slug,
      coverUrl: manga.coverUrl || null,
      synopsis: manga.synopsis ? String(manga.synopsis).trim() : undefined,
      author: Array.isArray(manga.authors) && manga.authors.length ? manga.authors.join(', ') : undefined,
      artist: Array.isArray(manga.artists) && manga.artists.length ? manga.artists.join(', ') : undefined,
      status: normalizeWorkStatus(manga.status),
      language: 'pt-BR',
      genres: genres.length ? [...new Set(genres)] : undefined,
      ...ratingMeta,
      raw: manga,
    };

    const chapters: SourceChapterSummary[] = chaptersRaw.map((ch: any) => {
      const { displayNumber, number } = parseChapterDisplayAndNumber(ch.number, ch.title);
      return {
        sourceChapterId: `${slug}|${displayNumber}|${ch.id}`,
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
    const cleanWork = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(new RegExp(`^${this.mangaPath}/`), '').toLowerCase();
    const chapSlug = sourceChapterId.split('|')[0]?.trim().toLowerCase();
    return Boolean(cleanWork && chapSlug && cleanWork === chapSlug);
  }

  async fetchChapterPages(sourceChapterId: string, chapterNumber?: number): Promise<string[]> {
    const parts = sourceChapterId.split('|');
    const seriesSlug = parts[0];
    const chapNum = Number.parseFloat(parts[1] ?? String(chapterNumber ?? '0'));
    const chapterId = parts[2] ? Number.parseInt(parts[2], 10) : undefined;

    const pages = await this.trpc<Array<{ pageOrder?: number; webpUrl?: string; avifUrl?: string }>>('reader.chapterPages', {
      seriesSlug,
      chapterNumber: chapNum,
      ...(Number.isFinite(chapterId) ? { chapterId } : {}),
    });

    return [...(pages || [])]
      .sort((a, b) => (a.pageOrder ?? 0) - (b.pageOrder ?? 0))
      .map((p) => p.avifUrl || p.webpUrl || '')
      .filter((u) => Boolean(u && /^https?:\/\//i.test(u)));
  }

  async searchWorks(query: string): Promise<SourceWorkSummary[]> {
    const data = await this.trpc<{ hits?: any[] }>('search.query', {
      q: query.trim(),
      sort: 'popular',
      filters: {},
      limit: 24,
      offset: 0,
      maxRating: this.maxRating,
    });
    return (data?.hits || []).map((h) => this.mapWorkSummary(h));
  }

  getImageHeaders(): Record<string, string> {
    return {
      Referer: `${this.baseUrl}/`,
      'User-Agent': DEFAULT_UA,
      Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
    };
  }
}
