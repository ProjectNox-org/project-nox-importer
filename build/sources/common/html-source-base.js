import { HostRateLimiter, abortableDelay } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';
export const DEFAULT_BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/**
 * Lightweight shared HTTP base for SSR/HTML source adapters.
 * Centralizes HostRateLimiter pacing, timeout/429 handling, and browser headers.
 */
export class HtmlSourceBase {
    rateLimiter;
    transport;
    id;
    name;
    baseUrl;
    logger;
    constructor(options, rateLimiter = new HostRateLimiter(2.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.id = options.id;
        this.name = options.name;
        this.baseUrl = options.baseUrl.replace(/\/$/, '');
        this.logger = new Logger(`HtmlAdapter:${this.id}`);
        const host = new URL(this.baseUrl).host;
        const rps = options.rateLimitRps || 2.0;
        this.rateLimiter.setHostRate(host, rps, Math.ceil(rps * 2), rps * 2);
    }
    get headers() {
        return {
            'User-Agent': DEFAULT_BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            Referer: `${this.baseUrl}/`,
        };
    }
    async fetchText(url, init = {}) {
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
            if (!res.ok)
                throw new Error(`${this.name} HTTP ${res.status} from ${url}`);
            this.rateLimiter.recordSuccess(host);
            return await res.text();
        }
        throw new Error(`${this.name} failed to fetch ${url}`);
    }
    async fetchJson(url, init = {}) {
        const raw = await this.fetchText(url, {
            ...init,
            headers: { Accept: 'application/json, text/plain, */*', 'X-Requested-With': 'XMLHttpRequest', ...(init.headers || {}) },
        });
        return JSON.parse(raw);
    }
    absUrl(raw) {
        if (!raw)
            return '';
        try {
            return new URL(raw.trim(), `${this.baseUrl}/`).toString();
        }
        catch {
            return '';
        }
    }
    async fetchWorkDetails(sourceWorkId) {
        return (await this.fetchWorkSnapshot(sourceWorkId)).details;
    }
    async fetchChapters(sourceWorkId) {
        return (await this.fetchWorkSnapshot(sourceWorkId)).chapters;
    }
    getImageHeaders() {
        return {
            Referer: `${this.baseUrl}/`,
            'User-Agent': DEFAULT_BROWSER_UA,
            Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
        };
    }
}
