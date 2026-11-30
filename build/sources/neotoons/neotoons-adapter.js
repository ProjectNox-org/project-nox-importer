import { HostRateLimiter } from '../../core/rate-limiter.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from '../common/html-utils.js';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const RAW_NOVEL_DUMP_REGEX = /^\d+(?:\.\d+)?[km]?novel[a-z0-9].*/i;
export class NeoToonsAdapter {
    rateLimiter;
    transport;
    id = 'neotoons';
    name = 'NeoToons';
    baseUrl = 'https://neotoons.com.br';
    apiUrl = 'https://api.neotoons.com.br';
    constructor(rateLimiter = new HostRateLimiter(3.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.rateLimiter.setHostRate('api.neotoons.com.br', 3.0, 6, 6);
        this.rateLimiter.setHostRate('cdn.neotoons.com.br', 4.0, 8, 6.0, 1.5);
    }
    get probeUrl() {
        return `${this.apiUrl}/mangas?page=1&limit=1&sortBy=newest`;
    }
    get admissionProbe() {
        return { url: this.probeUrl, headers: this.apiHeaders(), expectedType: 'json' };
    }
    apiHeaders() {
        return {
            'User-Agent': DEFAULT_UA,
            Accept: 'application/json, text/plain, */*',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            Origin: this.baseUrl,
            Referer: `${this.baseUrl}/`,
        };
    }
    async getJson(url) {
        const host = new URL(url).host;
        await this.rateLimiter.acquire(host);
        const res = await this.transport(url, { headers: this.apiHeaders(), signal: AbortSignal.timeout(15_000) });
        if (!res.ok)
            throw new Error(`NeoToons HTTP ${res.status} from ${url}`);
        this.rateLimiter.recordSuccess(host);
        return (await res.json());
    }
    isTextNovel(item) {
        const chapterCount = item?._count?.chapters ?? (Array.isArray(item?.chapters) ? item.chapters.length : 0);
        return chapterCount === 0 && RAW_NOVEL_DUMP_REGEX.test(String(item?.title || ''));
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        const sortBy = options?.mode === 'bootstrap' ? 'views' : 'newest';
        const data = await this.getJson(`${this.apiUrl}/mangas?page=${page}&limit=24&sortBy=${sortBy}`);
        const items = Array.isArray(data?.items) ? data.items : [];
        const works = items
            .filter((item) => !this.isTextNovel(item))
            .map((item) => ({
            sourceWorkId: String(item.slug),
            title: String(item.title || item.slug).trim(),
            slug: String(item.slug || slugify(String(item.title || ''))),
            coverUrl: item.coverUrl || null,
            updatedAt: parseFlexibleDate(item.updatedAt || item.createdAt),
        }));
        const hasNext = typeof data?.totalPages === 'number' ? page < data.totalPages : items.length === 24;
        return { works, nextCursor: hasNext ? String(page + 1) : null };
    }
    async fetchWorkSnapshot(sourceWorkId) {
        const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^obras\//, '');
        const dto = await this.getJson(`${this.apiUrl}/mangas/${encodeURIComponent(slug)}`);
        if (!dto || !dto.slug)
            throw new Error(`Work not found on NeoToons: ${sourceWorkId}`);
        const genres = (Array.isArray(dto.genres) ? dto.genres : [])
            .map((g) => g?.genre?.name || g?.name)
            .filter((g) => Boolean(g && String(g).trim()));
        const altTitles = (Array.isArray(dto.alternativeTitles) ? dto.alternativeTitles : [])
            .map((t) => String(t || '').trim())
            .filter((t) => Boolean(t) && t !== '[]');
        const details = {
            sourceWorkId: dto.slug,
            title: String(dto.title || dto.slug).trim(),
            slug: dto.slug,
            coverUrl: dto.coverUrl || null,
            synopsis: dto.synopsis ? String(dto.synopsis).trim() : undefined,
            author: dto.author ? String(dto.author).trim() : undefined,
            artist: dto.artist ? String(dto.artist).trim() : (dto.author ? String(dto.author).trim() : undefined),
            status: normalizeWorkStatus(dto.status),
            year: typeof dto.releaseYear === 'number' ? dto.releaseYear : undefined,
            language: 'pt-BR',
            genres: genres.length ? [...new Set(genres)] : undefined,
            alternativeTitles: altTitles.length ? [...new Set(altTitles)] : undefined,
            raw: dto,
        };
        const seenChaps = new Set();
        const chapters = [];
        for (const ch of Array.isArray(dto.chapters) ? dto.chapters : []) {
            const { displayNumber, number } = parseChapterDisplayAndNumber(ch.chapterNumber, ch.title);
            const chapId = `${dto.slug}|${displayNumber}`;
            if (seenChaps.has(chapId))
                continue;
            seenChaps.add(chapId);
            const cleanTitle = ch.title ? String(ch.title).trim() : '';
            chapters.push({
                sourceChapterId: chapId,
                displayNumber,
                number,
                title: cleanTitle ? (cleanTitle.includes(displayNumber) ? cleanTitle : `Capítulo ${displayNumber} - ${cleanTitle}`) : `Capítulo ${displayNumber}`,
                createdAt: parseFlexibleDate(ch.releasedAt || ch.createdAt),
            });
        }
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
        const workSlug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^obras\//, '').toLowerCase();
        const chapSlug = sourceChapterId.split('|')[0]?.trim().toLowerCase();
        return Boolean(workSlug && chapSlug && workSlug === chapSlug);
    }
    async fetchChapterPages(sourceChapterId, chapterNumber) {
        const [slug, numStr] = sourceChapterId.split('|');
        const num = numStr ?? String(chapterNumber ?? '0');
        const dto = await this.getJson(`${this.apiUrl}/chapters/read/${encodeURIComponent(slug)}/${encodeURIComponent(num)}`);
        return [...(dto?.pages || [])]
            .filter((p) => p?.imageUrl && !p.imageUrl.includes('/banners/'))
            .sort((a, b) => (a.pageNumber ?? 0) - (b.pageNumber ?? 0))
            .map((p) => p.imageUrl.trim());
    }
    async searchWorks(query) {
        const data = await this.getJson(`${this.apiUrl}/mangas?page=1&limit=24&search=${encodeURIComponent(query.trim())}&sortBy=newest`);
        return (data?.items || [])
            .filter((item) => !this.isTextNovel(item))
            .map((item) => ({
            sourceWorkId: String(item.slug),
            title: String(item.title || item.slug).trim(),
            slug: String(item.slug),
            coverUrl: item.coverUrl || null,
        }));
    }
    getImageHeaders() {
        return {
            Origin: this.baseUrl,
            Referer: `${this.baseUrl}/`,
            'User-Agent': DEFAULT_UA,
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            'Sec-Fetch-Site': 'same-site',
            'Sec-Fetch-Mode': 'no-cors',
            'Sec-Fetch-Dest': 'image',
        };
    }
}
