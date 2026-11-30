import { HostRateLimiter } from '../../core/rate-limiter.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from '../common/html-utils.js';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export class ToonBrAdapter {
    rateLimiter;
    transport;
    id = 'toonbr';
    name = 'ToonBr';
    baseUrl = 'https://beta.toonbr.com';
    apiUrl = 'https://api.toonbr.com';
    cdnUrl = 'https://cdn2.toonbr.com';
    constructor(rateLimiter = new HostRateLimiter(2.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.rateLimiter.setHostRate('api.toonbr.com', 2.0, 4, 4);
        this.rateLimiter.setHostRate('cdn2.toonbr.com', 8.0, 16, 16);
    }
    get probeUrl() {
        return `${this.apiUrl}/api/manga/latest?limit=1`;
    }
    get admissionProbe() {
        return { url: this.probeUrl, headers: this.headers(), expectedType: 'json' };
    }
    headers() {
        return {
            'User-Agent': DEFAULT_UA,
            Accept: 'application/json',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            Origin: this.baseUrl,
            Referer: `${this.baseUrl}/`,
        };
    }
    async getJson(url) {
        const host = new URL(url).host;
        await this.rateLimiter.acquire(host);
        const res = await this.transport(url, { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
        if (!res.ok)
            throw new Error(`ToonBr HTTP ${res.status} from ${url}`);
        this.rateLimiter.recordSuccess(host);
        return (await res.json());
    }
    resolveCdn(pathOrUrl) {
        if (!pathOrUrl)
            return null;
        const s = String(pathOrUrl).trim();
        if (!s)
            return null;
        return s.startsWith('http') ? s : `${this.cdnUrl}${s.startsWith('/') ? '' : '/'}${s}`;
    }
    mapSummary(m) {
        return {
            sourceWorkId: String(m.slug),
            title: String(m.title || m.slug).trim(),
            slug: String(m.slug || slugify(String(m.title || ''))),
            coverUrl: this.resolveCdn(m.coverImage),
            updatedAt: parseFlexibleDate(m.updatedAt || m.createdAt),
        };
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        if (options?.mode !== 'bootstrap' && page === 1) {
            const latest = await this.getJson(`${this.apiUrl}/api/manga/latest?limit=50`);
            return {
                works: (Array.isArray(latest) ? latest : []).map((m) => this.mapSummary(m)),
                nextCursor: null,
            };
        }
        const limit = 24;
        const res = await this.getJson(`${this.apiUrl}/api/manga?page=${page}&limit=${limit}`);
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
    async fetchWorkSnapshot(sourceWorkId) {
        const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '');
        const dto = await this.getJson(`${this.apiUrl}/api/manga/${encodeURIComponent(slug)}`);
        if (!dto || !dto.slug)
            throw new Error(`Work not found on ToonBr: ${sourceWorkId}`);
        const genres = Array.isArray(dto.categories)
            ? dto.categories.map((c) => c?.name || c?.category?.name).filter((g) => Boolean(g))
            : [];
        const details = {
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
        const chapters = (Array.isArray(dto.chapters) ? dto.chapters : []).map((ch) => {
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
    async fetchChapterPages(sourceChapterId) {
        const chapterId = sourceChapterId.includes('|') ? sourceChapterId.split('|')[1] : sourceChapterId;
        const dto = await this.getJson(`${this.apiUrl}/api/chapter/${encodeURIComponent(chapterId)}`);
        return [...(dto?.pages || [])]
            .sort((a, b) => (a.pageNumber ?? 0) - (b.pageNumber ?? 0))
            .map((p) => this.resolveCdn(p.imageUrl))
            .filter((u) => Boolean(u));
    }
    async searchWorks(query) {
        const res = await this.getJson(`${this.apiUrl}/api/manga?page=1&limit=24&search=${encodeURIComponent(query.trim())}`);
        return (res?.data || []).map((m) => this.mapSummary(m));
    }
    getImageHeaders() {
        return { Referer: `${this.baseUrl}/`, 'User-Agent': DEFAULT_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
    }
}
