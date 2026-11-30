import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from '../common/html-utils.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PAGE_LIMIT = 24;

function isAnimyNovel(item: { type?: string | null; t?: string | null; mangaTitle?: string | null; g?: string[] }): boolean {
  const tLower = String(item.type || '').toLowerCase();
  const title = String(item.t || item.mangaTitle || '').trim();
  const titleLower = title.toLowerCase();
  if (tLower === 'novel') return true;
  if (titleLower.endsWith(' novel') || titleLower.endsWith('(novel)') || titleLower.endsWith('[novel]')) return true;
  if (Array.isArray(item.g) && item.g.some((g) => String(g).toLowerCase() === 'novel')) return true;
  if (item.mangaTitle && /\bnovel\b/i.test(item.mangaTitle)) return true;
  return false;
}

export class AnimyAdapter implements SourceAdapter {
  readonly id = 'animy';
  readonly name = 'Animy';
  readonly baseUrl = 'https://animy.net';
  private readonly logger = new Logger('AnimyAdapter');

  constructor(
    private readonly rateLimiter: HostRateLimiter = new HostRateLimiter(2.0),
    private readonly transport: typeof fetch = fetch,
  ) {
    this.rateLimiter.setHostRate('animy.net', 2.0, 4, 4);
  }

  get probeUrl(): string {
    return `${this.baseUrl}/api/v1/mangas?sort=popular&limit=1&offset=0`;
  }

  get admissionProbe(): NonNullable<SourceAdapter['admissionProbe']> {
    return { url: this.probeUrl, headers: this.headers(), expectedType: 'json' };
  }

  private headers(): Record<string, string> {
    return {
      'User-Agent': DEFAULT_UA,
      Accept: 'application/json',
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      Referer: `${this.baseUrl}/`,
    };
  }

  private async getJson<T = any>(url: string): Promise<T> {
    const host = new URL(url).host;
    await this.rateLimiter.acquire(host);
    const res = await this.transport(url, {
      headers: this.headers(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Animy HTTP ${res.status} from ${url}`);
    this.rateLimiter.recordSuccess(host);
    return (await res.json()) as T;
  }

  async fetchUpdatedWorks(
    cursor?: string | null,
    options?: { mode?: 'bootstrap' | 'maintenance' },
  ): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }> {
    const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);

    if (options?.mode !== 'bootstrap' && page === 1) {
      const recent = await this.getJson<any[]>(`${this.baseUrl}/api/v1/chapters/recent?limit=200`);
      const seen = new Set<string>();
      const works: SourceWorkSummary[] = [];
      for (const item of Array.isArray(recent) ? recent : []) {
        if (!item?.mangaId || isAnimyNovel(item)) continue;
        const idStr = String(item.mangaId);
        if (seen.has(idStr)) continue;
        seen.add(idStr);
        works.push({
          sourceWorkId: idStr,
          title: String(item.mangaTitle || `Obra ${idStr}`).trim(),
          slug: slugify(String(item.mangaTitle || idStr)),
          coverUrl: item.mangaCover || null,
          updatedAt: parseFlexibleDate(item.date),
        });
      }
      return { works: works.slice(0, 60), nextCursor: null };
    }

    const offset = (page - 1) * PAGE_LIMIT;
    const data = await this.getJson<{ items?: any[]; total?: number }>(
      `${this.baseUrl}/api/v1/mangas?sort=popular&limit=${PAGE_LIMIT}&offset=${offset}`,
    );
    const items = Array.isArray(data?.items) ? data.items : [];
    const works: SourceWorkSummary[] = items
      .filter((item) => !isAnimyNovel(item))
      .map((item) => ({
        sourceWorkId: String(item.id),
        title: String(item.t || `Obra ${item.id}`).trim(),
        slug: slugify(String(item.t || item.id)),
        coverUrl: item.cover || null,
      }));
    const hasMore = typeof data?.total === 'number' ? offset + items.length < data.total : items.length === PAGE_LIMIT;
    return { works, nextCursor: hasMore && items.length > 0 ? String(page + 1) : null };
  }

  async fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot> {
    const cleanId = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '');
    const apiUrl = /^\d+$/.test(cleanId)
      ? `${this.baseUrl}/api/v1/mangas/${cleanId}`
      : `${this.baseUrl}/api/v1/mangas/slug/${encodeURIComponent(cleanId)}`;
    const detail = await this.getJson<any>(apiUrl);
    if (!detail || !detail.id) throw new Error(`Work not found on Animy: ${sourceWorkId}`);

    const genres = [
      ...(Array.isArray(detail.g) ? detail.g : []),
      detail.type,
      detail.demographic,
    ].filter((g): g is string => Boolean(g && String(g).trim()));

    const ratingLow = String(detail.contentRating || '').toLowerCase();
    const isAdult = /18|adult|erotica|porn/.test(ratingLow);
    const details: SourceWorkDetails = {
      sourceWorkId: String(detail.id),
      title: String(detail.t || detail.id).trim(),
      slug: slugify(String(detail.t || detail.id)),
      coverUrl: detail.cover || null,
      synopsis: detail.desc ? String(detail.desc).trim() : undefined,
      author: detail.au ? String(detail.au).trim() : undefined,
      artist: detail.au ? String(detail.au).trim() : undefined,
      status: normalizeWorkStatus(detail.status),
      year: typeof detail.y === 'number' ? detail.y : undefined,
      language: 'pt-BR',
      contentRating: isAdult ? 'ADULT_18' : ratingLow ? 'GENERAL' : undefined,
      ageRating: isAdult ? 18 : undefined,
      genres: genres.length ? [...new Set(genres)] : undefined,
      raw: detail,
    };

    const rawChapters: any[] = isAnimyNovel(detail) ? [] : (Array.isArray(detail.chapters) ? detail.chapters : []);
    const chapters: SourceChapterSummary[] = rawChapters.map((ch) => {
      const { displayNumber, number } = parseChapterDisplayAndNumber(ch.number, ch.title);
      return {
        sourceChapterId: `${detail.id}|${displayNumber}`,
        displayNumber,
        number,
        title: ch.title ? String(ch.title).trim() : `Capítulo ${displayNumber}`,
        createdAt: parseFlexibleDate(ch.date),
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
    const workPart = sourceWorkId.replace(/^\/+|\/+$/g, '').trim();
    const chapPart = sourceChapterId.split('|')[0]?.trim();
    return Boolean(workPart && chapPart && workPart === chapPart);
  }

  async fetchChapterPages(sourceChapterId: string, chapterNumber?: number): Promise<string[]> {
    const [mangaId, rawNum] = sourceChapterId.split('|');
    const num = rawNum ?? String(chapterNumber ?? '0');
    const dto = await this.getJson<{ pages?: Array<{ number?: number; imageUrl?: string }> }>(
      `${this.baseUrl}/api/v1/mangas/${encodeURIComponent(mangaId)}/chapters/${encodeURIComponent(num)}`,
    );
    return [...(dto?.pages || [])]
      .sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
      .map((p) => (p.imageUrl ? (p.imageUrl.startsWith('http') ? p.imageUrl : `${this.baseUrl}${p.imageUrl}`) : ''))
      .filter(Boolean);
  }

  async searchWorks(query: string): Promise<SourceWorkSummary[]> {
    const data = await this.getJson<{ items?: any[] }>(
      `${this.baseUrl}/api/v1/mangas?limit=24&offset=0&search=${encodeURIComponent(query.trim())}&sort=popular`,
    );
    return (data?.items || [])
      .filter((item) => !isAnimyNovel(item))
      .map((item) => ({
        sourceWorkId: String(item.id),
        title: String(item.t || item.id).trim(),
        slug: slugify(String(item.t || item.id)),
        coverUrl: item.cover || null,
      }));
  }

  getImageHeaders(): Record<string, string> {
    return { Referer: `${this.baseUrl}/`, 'User-Agent': DEFAULT_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
  }
}
