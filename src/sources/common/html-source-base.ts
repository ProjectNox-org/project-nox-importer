import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter, abortableDelay } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';

export const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface HtmlSourceOptions {
  id: string;
  name: string;
  baseUrl: string;
  rateLimitRps?: number;
}

/**
 * Lightweight shared HTTP base for SSR/HTML source adapters.
 * Centralizes HostRateLimiter pacing, timeout/429 handling, and browser headers.
 */
export abstract class HtmlSourceBase implements SourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  protected readonly logger: Logger;

  constructor(
    options: HtmlSourceOptions,
    protected readonly rateLimiter: HostRateLimiter = new HostRateLimiter(2.0),
    protected readonly transport: typeof fetch = fetch,
  ) {
    this.id = options.id;
    this.name = options.name;
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.logger = new Logger(`HtmlAdapter:${this.id}`);
    const host = new URL(this.baseUrl).host;
    const rps = options.rateLimitRps || 2.0;
    this.rateLimiter.setHostRate(host, rps, Math.ceil(rps * 2), rps * 2);
  }

  protected get headers(): Record<string, string> {
    return {
      'User-Agent': DEFAULT_BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      Referer: `${this.baseUrl}/`,
    };
  }

  protected async fetchText(url: string, init: RequestInit = {}): Promise<string> {
    const host = new URL(url).host;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await this.rateLimiter.acquire(host);
      const res = await this.transport(url, {
        ...init,
        headers: { ...this.headers, ...(init.headers || {}) },
        signal: init.signal ?? AbortSignal.timeout(15_000),
      });
      if (res.status === 429) {
        this.rateLimiter.handle429(host, res.headers.get('Retry-After'), attempt);
        if (attempt < 3) {
          await abortableDelay(800 * attempt);
          continue;
        }
      }
      if (!res.ok) throw new Error(`${this.name} HTTP ${res.status} from ${url}`);
      this.rateLimiter.recordSuccess(host);
      return await res.text();
    }
    throw new Error(`${this.name} failed to fetch ${url}`);
  }

  protected async fetchJson<T = any>(url: string, init: RequestInit = {}): Promise<T> {
    const raw = await this.fetchText(url, {
      ...init,
      headers: { Accept: 'application/json, text/plain, */*', 'X-Requested-With': 'XMLHttpRequest', ...(init.headers || {}) },
    });
    return JSON.parse(raw) as T;
  }

  protected absUrl(raw: string | null | undefined): string {
    if (!raw) return '';
    try {
      return new URL(raw.trim(), `${this.baseUrl}/`).toString();
    } catch {
      return '';
    }
  }

  abstract fetchUpdatedWorks(cursor?: string | null, options?: { mode?: 'bootstrap' | 'maintenance' }): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }>;
  abstract fetchWorkSnapshot(sourceWorkId: string, signal?: AbortSignal): Promise<SourceWorkSnapshot>;
  abstract fetchChapterPages(sourceChapterId: string, chapterNumber?: number): Promise<string[]>;
  abstract searchWorks(query: string): Promise<SourceWorkSummary[]>;

  async fetchWorkDetails(sourceWorkId: string): Promise<SourceWorkDetails> {
    return (await this.fetchWorkSnapshot(sourceWorkId)).details;
  }

  async fetchChapters(sourceWorkId: string): Promise<SourceChapterSummary[]> {
    return (await this.fetchWorkSnapshot(sourceWorkId)).chapters;
  }

  getImageHeaders(): Record<string, string> {
    return {
      Referer: `${this.baseUrl}/`,
      'User-Agent': DEFAULT_BROWSER_UA,
      Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
    };
  }
}
