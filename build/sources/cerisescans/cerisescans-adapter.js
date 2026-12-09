import { HostRateLimiter } from '../../core/rate-limiter.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from '../common/html-utils.js';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_PAGES = 400;
export class CeriseScansAdapter {
    rateLimiter;
    transport;
    id = 'cerisescans';
    name = 'Cerise Scan (LoversToon)';
    baseUrl = 'https://loverstoon.net';
    constructor(rateLimiter = new HostRateLimiter(8.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.rateLimiter.setHostRate('loverstoon.net', 8.0, 16, 16);
    }
    get probeUrl() {
        return `${this.baseUrl}/api/comics?page=1&limit=1&sort=recent`;
    }
    get admissionProbe() {
        return { url: this.probeUrl, headers: this.headers(), expectedType: 'json' };
    }
    headers() {
        return {
            'User-Agent': DEFAULT_UA,
            Accept: 'application/json',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            Referer: `${this.baseUrl}/`,
        };
    }
    async getJson(url) {
        const host = new URL(url).host;
        await this.rateLimiter.acquire(host);
        const res = await this.transport(url, { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
        if (!res.ok)
            throw new Error(`CeriseScans HTTP ${res.status} from ${url}`);
        this.rateLimiter.recordSuccess(host);
        return (await res.json());
    }
    resolveCover(coverImage) {
        if (!coverImage)
            return null;
        try {
            return new URL(coverImage, `${this.baseUrl}/`).toString();
        }
        catch {
            return null;
        }
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        const sort = options?.mode === 'bootstrap' ? 'views' : 'recent';
        const dto = await this.getJson(`${this.baseUrl}/api/comics?page=${page}&limit=50&sort=${sort}`);
        const items = Array.isArray(dto?.data) ? dto.data : [];
        const works = items.map((c) => ({
            sourceWorkId: String(c.slug),
            title: String(c.title || c.slug).trim(),
            slug: String(c.slug || slugify(String(c.title || ''))),
            coverUrl: this.resolveCover(c.coverImage),
        }));
        const hasNext = typeof dto?.totalPages === 'number' ? page < dto.totalPages : items.length === 50;
        return { works, nextCursor: hasNext ? String(page + 1) : null };
    }
    async fetchWorkSnapshot(sourceWorkId) {
        const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '');
        const comic = await this.getJson(`${this.baseUrl}/api/comics/${encodeURIComponent(slug)}`);
        if (!comic || !comic.slug)
            throw new Error(`Work not found on CeriseScans: ${sourceWorkId}`);
        const genres = Array.isArray(comic.genres) ? comic.genres.filter((g) => Boolean(g)) : [];
        const details = {
            sourceWorkId: comic.slug,
            title: String(comic.title || comic.slug).trim(),
            slug: comic.slug,
            coverUrl: this.resolveCover(comic.coverImage),
            synopsis: comic.description ? String(comic.description).trim() : undefined,
            author: comic.author ? String(comic.author).trim() : undefined,
            artist: comic.artist ? String(comic.artist).trim() : undefined,
            status: normalizeWorkStatus(comic.status),
            language: 'pt-BR',
            genres: genres.length ? genres : undefined,
            raw: comic,
        };
        const rawChapters = Array.isArray(comic.lastChapters)
            ? comic.lastChapters
            : (Array.isArray(comic.chapters) ? comic.chapters : []);
        const chapters = rawChapters.map((ch) => {
            const { displayNumber, number } = parseChapterDisplayAndNumber(ch.number, ch.title);
            return {
                sourceChapterId: `${comic.slug}|${ch.id}`,
                displayNumber,
                number,
                title: ch.title ? String(ch.title).trim() : `Capítulo ${displayNumber}`,
                createdAt: parseFlexibleDate(ch.createdAt),
            };
        });
        chapters.sort((a, b) => a.number - b.number);
        return { details, chapters };
    }
    async fetchWorkDetails(sourceWorkId) {
        return (await this.fetchWorkSnapshot(sourceWorkId)).details;
    }
    async fetchChapters(sourceWorkId) {
        return (await this.fetchWorkSnapshot(sourceWorkId)).chapters;
    }
    isChapterOwnedByWork(sourceWorkId, sourceChapterId) {
        const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '').toLowerCase();
        const chapSlug = sourceChapterId.split('|')[0]?.trim().toLowerCase();
        return Boolean(slug && chapSlug && slug === chapSlug);
    }
    imageUrl(chapterId, index) {
        return `${this.baseUrl}/api/read-image/${encodeURIComponent(chapterId)}/${index}`;
    }
    async pageExists(chapterId, index) {
        const url = this.imageUrl(chapterId, index);
        const host = new URL(url).host;
        for (let attempt = 1; attempt <= 3; attempt++) {
            await this.rateLimiter.acquire(host);
            const res = await this.transport(url, {
                method: 'HEAD',
                headers: this.headers(),
                signal: AbortSignal.timeout(10_000),
            });
            if (res.ok)
                return true;
            if (res.status === 404)
                return false;
            if (res.status !== 429 && res.status < 500) {
                throw new Error(`CeriseScans HEAD ${res.status} for ${url}`);
            }
            await new Promise((r) => setTimeout(r, 400 * attempt));
        }
        throw new Error(`CeriseScans HEAD unstable for chapter ${chapterId}`);
    }
    async fetchChapterPages(sourceChapterId) {
        const chapterId = sourceChapterId.includes('|') ? sourceChapterId.split('|')[1] : sourceChapterId;
        if (!(await this.pageExists(chapterId, 0)))
            return [];
        // Probe small chapters cleanly in one 4-way wave ([1,2,4,8]) so typical
        // short chapters resolve in <=8 HEAD requests, expanding to [16..256] only
        // when index 8 exists.
        const smallWave = [1, 2, 4, 8];
        const smallResults = await Promise.all(smallWave.map(async (idx) => ({ idx, ok: await this.pageExists(chapterId, idx) })));
        let lastGood = 0;
        let firstMissing = MAX_PAGES;
        let smallExhausted = false;
        for (const r of smallResults) {
            if (r.ok) {
                lastGood = r.idx;
            }
            else {
                firstMissing = r.idx;
                smallExhausted = true;
                break;
            }
        }
        if (!smallExhausted) {
            const largeWave = [16, 32, 64, 128, 256];
            const largeResults = await Promise.all(largeWave.map(async (idx) => ({ idx, ok: await this.pageExists(chapterId, idx) })));
            for (const r of largeResults) {
                if (r.ok) {
                    lastGood = r.idx;
                }
                else {
                    firstMissing = r.idx;
                    break;
                }
            }
        }
        let low = lastGood + 1;
        let high = Math.min(firstMissing, MAX_PAGES);
        while (high - low > 1) {
            const step = Math.max(1, Math.floor((high - low) / 4));
            const probes = [];
            for (let p = low; p < high; p += step) {
                probes.push(p);
            }
            const res = await Promise.all(probes.map(async (idx) => ({ idx, ok: await this.pageExists(chapterId, idx) })));
            let nextLow = low;
            let nextHigh = high;
            for (const item of res) {
                if (item.ok)
                    nextLow = item.idx + 1;
                else {
                    nextHigh = item.idx;
                    break;
                }
            }
            low = nextLow;
            high = nextHigh;
        }
        if (low < high && (await this.pageExists(chapterId, low))) {
            low += 1;
        }
        return Array.from({ length: low }, (_, idx) => this.imageUrl(chapterId, idx));
    }
    async searchWorks(query) {
        const dto = await this.getJson(`${this.baseUrl}/api/comics?page=1&limit=24&search=${encodeURIComponent(query.trim())}`);
        return (dto?.data || []).map((c) => ({
            sourceWorkId: String(c.slug),
            title: String(c.title || c.slug).trim(),
            slug: String(c.slug),
            coverUrl: this.resolveCover(c.coverImage),
        }));
    }
    getImageHeaders() {
        return { Referer: `${this.baseUrl}/`, 'User-Agent': DEFAULT_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
    }
}
