import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';
export declare const DEFAULT_BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/**
 * Drop-in `fetch` wrapper that falls back to system `curl` (OpenSSL TLS fingerprint)
 * when live Node `fetch` hits a Cloudflare JA3/bot challenge (`403`/`503` + challenge markup).
 * No-ops when a custom mock `transport` is injected (preserving unit tests).
 */
export declare function curlAwareFetch(url: string, init?: RequestInit, transport?: typeof fetch, timeoutMs?: number): Promise<{
    status: number;
    ok: boolean;
    headers: Headers;
    body: string;
    response: Response;
}>;
export declare function fetchWithCurlFallback(url: string, init?: RequestInit, transport?: typeof fetch, timeoutMs?: number): Promise<{
    status: number;
    ok: boolean;
    headers: Headers;
    body: string;
}>;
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
export declare abstract class HtmlSourceBase implements SourceAdapter {
    protected readonly rateLimiter: HostRateLimiter;
    protected readonly transport: typeof fetch;
    readonly id: string;
    readonly name: string;
    readonly baseUrl: string;
    protected readonly logger: Logger;
    constructor(options: HtmlSourceOptions, rateLimiter?: HostRateLimiter, transport?: typeof fetch);
    protected get headers(): Record<string, string>;
    protected fetchText(url: string, init?: RequestInit): Promise<string>;
    protected fetchJson<T = any>(url: string, init?: RequestInit): Promise<T>;
    protected absUrl(raw: string | null | undefined): string;
    abstract fetchUpdatedWorks(cursor?: string | null, options?: {
        mode?: 'bootstrap' | 'maintenance';
    }): Promise<{
        works: SourceWorkSummary[];
        nextCursor: string | null;
    }>;
    abstract fetchWorkSnapshot(sourceWorkId: string, signal?: AbortSignal): Promise<SourceWorkSnapshot>;
    abstract fetchChapterPages(sourceChapterId: string, chapterNumber?: number): Promise<string[]>;
    abstract searchWorks(query: string): Promise<SourceWorkSummary[]>;
    fetchWorkDetails(sourceWorkId: string): Promise<SourceWorkDetails>;
    fetchChapters(sourceWorkId: string): Promise<SourceChapterSummary[]>;
    getImageHeaders(): Record<string, string>;
}
