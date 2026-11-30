import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter, abortableDelay } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CF_CHALLENGE_RE = /cf-chl|Just a moment|Attention Required|Enable JavaScript and cookies to continue/i;

function normalizeHeadersRecord(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((v, k) => { out[k] = v; });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) out[k] = v;
    return out;
  }
  return { ...(headers as Record<string, string>) };
}

/**
 * Drop-in `fetch` wrapper that falls back to system `curl` (OpenSSL TLS fingerprint)
 * when live Node `fetch` hits a Cloudflare JA3/bot challenge (`403`/`503` + challenge markup).
 * No-ops when a custom mock `transport` is injected (preserving unit tests).
 */
export async function curlAwareFetch(
  url: string,
  init: RequestInit = {},
  transport: typeof fetch = fetch,
  timeoutMs = 12_000,
): Promise<{ status: number; ok: boolean; headers: Headers; body: string; response: Response }> {
  const res = await transport(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
  const body = await res.text();
  const makeResp = (status: number, headers: Headers, text: string): Response =>
    new Response(text, { status, headers });
  const isCfChallenge = (res.status === 403 || res.status === 503)
    && (res.headers.get('cf-mitigated') === 'challenge' || CF_CHALLENGE_RE.test(body));
  if (!isCfChallenge || transport !== fetch) {
    return { status: res.status, ok: res.ok, headers: res.headers, body, response: makeResp(res.status, res.headers, body) };
  }

  const headerPairs = normalizeHeadersRecord(init.headers);
  const args = [
    '-sS', '-L', '--max-time', String(Math.max(4, Math.ceil(timeoutMs / 1000))),
    '-w', '\n__NOX_HTTP_CODE__:%{http_code}',
  ];
  for (const [k, v] of Object.entries(headerPairs)) {
    if (v) args.push('-H', `${k}: ${v}`);
  }
  args.push(url);

  try {
    const { stdout } = await execFileAsync('curl', args, { maxBuffer: 8 * 1024 * 1024 });
    const markerIdx = stdout.lastIndexOf('\n__NOX_HTTP_CODE__:');
    if (markerIdx !== -1) {
      const code = Number.parseInt(stdout.slice(markerIdx + '\n__NOX_HTTP_CODE__:'.length).trim(), 10);
      const cleanBody = stdout.slice(0, markerIdx);
      if (Number.isFinite(code) && code > 0) {
        const hdrs = new Headers();
        return {
          status: code,
          ok: code >= 200 && code < 400,
          headers: hdrs,
          body: cleanBody,
          response: makeResp(code, hdrs, cleanBody),
        };
      }
    }
  } catch {
    // Keep original response status if curl binary is unavailable or fails
  }
  return { status: res.status, ok: res.ok, headers: res.headers, body, response: makeResp(res.status, res.headers, body) };
}

export async function fetchWithCurlFallback(
  url: string,
  init: RequestInit = {},
  transport: typeof fetch = fetch,
  timeoutMs = 12_000,
): Promise<{ status: number; ok: boolean; headers: Headers; body: string }> {
  const { status, ok, headers, body } = await curlAwareFetch(url, init, transport, timeoutMs);
  return { status, ok, headers, body };
}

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
      const res = await fetchWithCurlFallback(
        url,
        {
          ...init,
          headers: { ...this.headers, ...(init.headers || {}) },
        },
        this.transport,
        10_000,
      );
      if (res.status === 429) {
        this.rateLimiter.handle429(host, res.headers.get('Retry-After'), attempt);
        if (attempt < 3) {
          await abortableDelay(800 * attempt);
          continue;
        }
      }
      if (!res.ok) throw new Error(`${this.name} HTTP ${res.status} from ${url}`);
      this.rateLimiter.recordSuccess(host);
      return res.body;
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
