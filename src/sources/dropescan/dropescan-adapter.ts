import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from '../common/html-utils.js';
import { fetchWithCurlFallback, curlAwareFetch } from '../common/html-source-base.js';
import { canonicalChapterKey, chapterKind } from '../../lite/chapter-identity.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PAGE_SIZE = 24;

export class DropeScanAdapter implements SourceAdapter {
  readonly id = 'dropescan';
  readonly name = 'Drope Scan';
  readonly baseUrl = 'https://beta.dropescan.com';
  private readonly apiBase = 'https://api.dropescan.com/v1';
  private readonly imageBase = 'https://bucket-1.dropescan.com/';

  constructor(
    private readonly rateLimiter: HostRateLimiter = new HostRateLimiter(3.0),
    private readonly transport: typeof fetch = fetch,
  ) {
    this.rateLimiter.setHostRate('api.dropescan.com', 3.0, 6, 6);
    this.rateLimiter.setHostRate('bucket-1.dropescan.com', 3.0, 6, 6);
  }

  get probeUrl(): string {
    return `${this.apiBase}/obras?limit=1&offset=0&sortBy=views`;
  }

  get admissionProbe(): NonNullable<SourceAdapter['admissionProbe']> {
    return {
      url: this.probeUrl,
      headers: this.headers(),
      expectedType: 'json',
      request: async () => (await curlAwareFetch(this.probeUrl, { headers: this.headers() }, this.transport, 10_000)).response,
    };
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
    const res = await fetchWithCurlFallback(url, { headers: this.headers() }, this.transport, 15_000);
    if (!res.ok) throw new Error(`DropeScan HTTP ${res.status} from ${url}`);
    this.rateLimiter.recordSuccess(host);
    return JSON.parse(res.body) as T;
  }

  private resolveCover(work: any): string | null {
    const banners: any[] = Array.isArray(work?.Banners) ? work.Banners : [];
    const src = banners.find((b) => b?.isPrimary)?.Source || banners[0]?.Source;
    if (!src) return null;
    return String(src).startsWith('http') ? String(src) : `${this.imageBase}${String(src).replace(/^\/+/, '')}`;
  }

  private mapWorkSummary(w: any): SourceWorkSummary {
    const title = String(w.Title || w.Name || w.ObraId).trim();
    return {
      sourceWorkId: String(w.ObraId),
      title,
      slug: slugify(title) || String(w.ObraId),
      coverUrl: this.resolveCover(w),
    };
  }

  async fetchUpdatedWorks(
    cursor?: string | null,
    options?: { mode?: 'bootstrap' | 'maintenance' },
  ): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }> {
    const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);

    if (options?.mode !== 'bootstrap') {
      try {
        const recent = await this.getJson<{ data?: { data?: any[]; meta?: { NextPageUrl?: string | null } } }>(
          `${this.apiBase}/chapters/recent?page=${page}`,
        );
        const list = recent?.data?.data;
        if (Array.isArray(list) && list.length > 0) {
          const seen = new Set<string>();
          const works: SourceWorkSummary[] = [];
          for (const item of list) {
            const id = String(item.ObraId || '');
            if (!id || seen.has(id)) continue;
            seen.add(id);
            works.push(this.mapWorkSummary(item));
          }
          return {
            works,
            nextCursor: recent?.data?.meta?.NextPageUrl ? String(page + 1) : null,
          };
        }
      } catch {
        // Fall back to popular catalog endpoint below
      }
    }

    const offset = (page - 1) * PAGE_SIZE;
    const res = await this.getJson<{ data?: any[] }>(
      `${this.apiBase}/obras?limit=${PAGE_SIZE}&offset=${offset}&sortBy=views`,
    );
    const items = Array.isArray(res?.data) ? res.data : [];
    return {
      works: items.map((w) => this.mapWorkSummary(w)),
      nextCursor: items.length === PAGE_SIZE ? String(page + 1) : null,
    };
  }

  async fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot> {
    const id = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^obras\//, '');
    const [workRes, chapsRes] = await Promise.all([
      this.getJson<{ data?: any }>(`${this.apiBase}/obra/${encodeURIComponent(id)}`),
      this.getJson<{ data?: { chapters?: any[] } }>(`${this.apiBase}/obras/${encodeURIComponent(id)}/chapters`),
    ]);
    const work = workRes?.data;
    if (!work || !work.ObraId) throw new Error(`Work not found on DropeScan: ${sourceWorkId}`);

    const genres = (Array.isArray(work.Genres) ? work.Genres : [])
      .map((g: any) => g?.GenreName)
      .filter((g: any): g is string => Boolean(g && String(g).trim()));
    const authors = (Array.isArray(work.Authors) ? work.Authors : []).map((a: any) => a?.AuthorName).filter(Boolean);
    const artists = (Array.isArray(work.Artists) ? work.Artists : []).map((a: any) => a?.ArtistName).filter(Boolean);

    const details: SourceWorkDetails = {
      sourceWorkId: String(work.ObraId),
      title: String(work.Title || work.ObraId).trim(),
      slug: slugify(String(work.Title || work.ObraId)),
      coverUrl: this.resolveCover(work),
      synopsis: work.Synopsis ? String(work.Synopsis).trim() : undefined,
      author: authors.length ? authors.join(', ') : undefined,
      artist: artists.length ? artists.join(', ') : undefined,
      status: normalizeWorkStatus(work.Status),
      language: 'pt-BR',
      genres: genres.length ? [...new Set<string>(genres)] : undefined,
      raw: work,
    };

    const byCanonKey = new Map<string, SourceChapterSummary>();
    for (const ch of chapsRes?.data?.chapters || []) {
      const { displayNumber, number } = parseChapterDisplayAndNumber(ch.ChapterNumber, ch.ChapterName);
      const parsedPages = ch.ChapterPages ? Number.parseInt(String(ch.ChapterPages), 10) : NaN;
      const summary: SourceChapterSummary = {
        sourceChapterId: `${work.ObraId}|${ch.ChapterId}`,
        displayNumber,
        number,
        title: ch.ChapterName ? String(ch.ChapterName).trim() : `Capítulo ${displayNumber}`,
        createdAt: parseFlexibleDate(ch.CreatedAt),
        ...(Number.isFinite(parsedPages) && parsedPages > 0 ? { pageCount: parsedPages } : {}),
      };
      const key = canonicalChapterKey({
        displayNumber: summary.displayNumber ?? summary.number,
        title: summary.title,
        kind: chapterKind({ displayNumber: summary.displayNumber ?? summary.number, title: summary.title }),
        language: 'pt-BR',
        edition: 'default',
      });
      const existing = byCanonKey.get(key);
      if (!existing || (summary.createdAt && (!existing.createdAt || summary.createdAt > existing.createdAt))) {
        byCanonKey.set(key, summary);
      }
    }
    const chapters = Array.from(byCanonKey.values());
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
    const workId = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^obras\//, '').trim();
    const chapWorkId = sourceChapterId.split('|')[0]?.trim();
    return Boolean(workId && chapWorkId && workId === chapWorkId);
  }

  async fetchChapterPages(sourceChapterId: string): Promise<string[]> {
    const chapId = sourceChapterId.includes('|') ? sourceChapterId.split('|')[1] : sourceChapterId;
    const res = await this.getJson<{ data?: { chapter?: { ChapterContent?: any[] } } }>(
      `${this.apiBase}/chapter/${encodeURIComponent(chapId)}`,
    );
    const pages = Array.isArray(res?.data?.chapter?.ChapterContent) ? res.data.chapter.ChapterContent : [];
    return [...pages]
      .sort((a, b) => (Number(a?.pageNumber) || 999999) - (Number(b?.pageNumber) || 999999))
      .map((p) => {
        const src = String(p?.source || '').trim();
        if (!src) return '';
        return src.startsWith('http') ? src : `${this.imageBase}${src.replace(/^\/+/, '')}`;
      })
      .filter(Boolean);
  }

  async searchWorks(query: string): Promise<SourceWorkSummary[]> {
    const res = await this.getJson<{ data?: any[] }>(
      `${this.apiBase}/obras?query=${encodeURIComponent(query.trim())}&limit=${PAGE_SIZE}&offset=0`,
    );
    return (res?.data || []).map((w) => this.mapWorkSummary(w));
  }

  getImageHeaders(): Record<string, string> {
    return { Referer: `${this.baseUrl}/`, 'User-Agent': DEFAULT_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
  }
}
