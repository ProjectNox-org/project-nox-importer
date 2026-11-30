import { HostRateLimiter } from '../../core/rate-limiter.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from '../common/html-utils.js';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PAGE_SIZE = 24;
export class SukiMangasAdapter {
    rateLimiter;
    transport;
    id = 'sukimangas';
    name = 'SukiMangas';
    baseUrl = 'https://www.sukimangas.com';
    constructor(rateLimiter = new HostRateLimiter(4.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.rateLimiter.setHostRate('www.sukimangas.com', 4.0, 8, 8);
    }
    get probeUrl() {
        return `${this.baseUrl}/api/mangas`;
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
            throw new Error(`SukiMangas HTTP ${res.status} from ${url}`);
        this.rateLimiter.recordSuccess(host);
        return (await res.json());
    }
    latestChapterTime(m) {
        const chaps = Array.isArray(m?.chapters) ? m.chapters : [];
        let best = '';
        for (const c of chaps) {
            const ts = String(c?.releaseDate || c?.createdAt || '');
            if (ts > best)
                best = ts;
        }
        return best;
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        const dto = await this.getJson(`${this.baseUrl}/api/mangas`);
        const filtered = (dto?.mangas || []).filter((m) => String(m?.type || '').toLowerCase() !== 'novel');
        const sorted = options?.mode === 'bootstrap'
            ? [...filtered].sort((a, b) => (b.viewsWeek ?? 0) - (a.viewsWeek ?? 0) || (b.views ?? 0) - (a.views ?? 0))
            : [...filtered]
                .filter((m) => Array.isArray(m.chapters) && m.chapters.length > 0)
                .sort((a, b) => this.latestChapterTime(b).localeCompare(this.latestChapterTime(a)));
        const start = (page - 1) * PAGE_SIZE;
        const slice = sorted.slice(start, start + PAGE_SIZE);
        const works = slice.map((m) => ({
            sourceWorkId: String(m.id),
            title: String(m.title || m.id).trim(),
            slug: slugify(String(m.title || m.id)),
            coverUrl: m.cover || m.coverUrl || null,
            updatedAt: parseFlexibleDate(this.latestChapterTime(m)),
        }));
        return {
            works,
            nextCursor: start + slice.length < sorted.length ? String(page + 1) : null,
        };
    }
    async fetchWorkSnapshot(sourceWorkId) {
        const id = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\?id=/, '');
        const res = await this.getJson(`${this.baseUrl}/api/mangas/${encodeURIComponent(id)}`);
        const m = res?.manga;
        if (!m || !m.id)
            throw new Error(`Work not found on SukiMangas: ${sourceWorkId}`);
        const genres = Array.isArray(m.genres) ? m.genres.filter((g) => Boolean(g)) : [];
        const details = {
            sourceWorkId: String(m.id),
            title: String(m.title || m.id).trim(),
            slug: slugify(String(m.title || m.id)),
            coverUrl: m.cover || m.coverUrl || null,
            synopsis: m.synopsis ? String(m.synopsis).trim() : undefined,
            author: m.author ? String(m.author).trim() : undefined,
            artist: m.artist ? String(m.artist).trim() : undefined,
            status: normalizeWorkStatus(m.status),
            year: typeof m.year === 'number' ? m.year : undefined,
            language: 'pt-BR',
            genres: genres.length ? genres : undefined,
            alternativeTitles: m.titleOriginal ? [String(m.titleOriginal).trim()] : undefined,
            raw: m,
        };
        const chapters = (Array.isArray(m.chapters) ? m.chapters : [])
            .filter((ch) => Array.isArray(ch.pages) && ch.pages.length > 0)
            .map((ch) => {
            const { displayNumber, number } = parseChapterDisplayAndNumber(ch.number, ch.title);
            return {
                sourceChapterId: `${m.id}|${ch.id}`,
                displayNumber,
                number,
                title: ch.title ? String(ch.title).trim() : `Capítulo ${displayNumber}`,
                createdAt: parseFlexibleDate(ch.releaseDate || ch.createdAt),
                pageCount: ch.pages.length,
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
        const workId = sourceWorkId.trim().toLowerCase();
        const chapWorkId = sourceChapterId.split('|')[0]?.trim().toLowerCase();
        return Boolean(workId && chapWorkId && workId === chapWorkId);
    }
    async fetchChapterPages(sourceChapterId) {
        const [mangaId, chapId] = sourceChapterId.split('|');
        const res = await this.getJson(`${this.baseUrl}/api/mangas/${encodeURIComponent(mangaId)}`);
        const ch = res?.manga?.chapters?.find((c) => String(c.id) === String(chapId));
        return (Array.isArray(ch?.pages) ? ch.pages : []).map((u) => String(u).trim()).filter(Boolean);
    }
    async searchWorks(query) {
        const q = query.trim().toLowerCase();
        const dto = await this.getJson(`${this.baseUrl}/api/mangas`);
        return (dto?.mangas || [])
            .filter((m) => String(m?.type || '').toLowerCase() !== 'novel')
            .filter((m) => `${m.title || ''} ${m.titleOriginal || ''} ${m.author || ''}`.toLowerCase().includes(q))
            .slice(0, 24)
            .map((m) => ({
            sourceWorkId: String(m.id),
            title: String(m.title || m.id).trim(),
            slug: slugify(String(m.title || m.id)),
            coverUrl: m.cover || m.coverUrl || null,
        }));
    }
    getImageHeaders() {
        return { Referer: `${this.baseUrl}/`, 'User-Agent': DEFAULT_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
    }
}
