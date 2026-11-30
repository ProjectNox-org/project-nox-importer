import { HostRateLimiter } from '../../core/rate-limiter.js';
import { parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from '../common/html-utils.js';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export class ZinnesAdapter {
    rateLimiter;
    transport;
    id = 'zinnes';
    name = 'Zinnes';
    baseUrl = 'https://www.zinnes.com.br';
    apiUrl = 'https://apizinnes.com.br';
    constructor(rateLimiter = new HostRateLimiter(2.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.rateLimiter.setHostRate('apizinnes.com.br', 2.0, 4, 4);
    }
    get probeUrl() {
        return `${this.apiUrl}/api/search/projects?project_category_id=1&page=1&per_page=1`;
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
            'X-Requested-With': 'XMLHttpRequest',
        };
    }
    async getJson(url) {
        const host = new URL(url).host;
        await this.rateLimiter.acquire(host);
        const res = await this.transport(url, { headers: this.apiHeaders(), signal: AbortSignal.timeout(15_000) });
        if (!res.ok)
            throw new Error(`Zinnes HTTP ${res.status} from ${url}`);
        this.rateLimiter.recordSuccess(host);
        return (await res.json());
    }
    mapProjectSummary(p) {
        return {
            sourceWorkId: String(p.id),
            title: String(p.name || p.id).trim(),
            slug: String(p.slug || slugify(String(p.name || p.id))),
            coverUrl: p.thumbnail || null,
            updatedAt: parseFlexibleDate(p.updated_at || p.created_at),
        };
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        if (options?.mode !== 'bootstrap' && page === 1) {
            const sec = await this.getJson(`${this.apiUrl}/api/home/section/latest_releases`);
            const items = sec?.data?.latest_releases || [];
            if (items.length > 0) {
                return { works: items.map((p) => this.mapProjectSummary(p)), nextCursor: null };
            }
        }
        const res = await this.getJson(`${this.apiUrl}/api/search/projects?project_category_id=1&page=${page}&per_page=15`);
        const items = res?.data?.data || [];
        const current = res?.data?.current_page ?? page;
        const last = res?.data?.last_page ?? page;
        return {
            works: items.map((p) => this.mapProjectSummary(p)),
            nextCursor: current < last ? String(current + 1) : null,
        };
    }
    async fetchWorkSnapshot(sourceWorkId) {
        const id = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^obra\//, '');
        const res = await this.getJson(`${this.apiUrl}/api/projects/chapters/${encodeURIComponent(id)}`);
        const project = res?.data?.project;
        if (!project || !project.id)
            throw new Error(`Work not found on Zinnes: ${sourceWorkId}`);
        const status = project.completed === 1
            ? 'COMPLETED'
            : project.project_status === 1
                ? 'CANCELLED'
                : 'ONGOING';
        const genres = [project.gender?.name, project.project_type?.name].filter((g) => Boolean(g && String(g).trim()));
        const ageVal = Number(project.ageRating?.age || 0);
        const ratingStr = String(project.ageRating?.rating || '').toLowerCase();
        const isAdult = ageVal >= 18 || /18\+|adult/.test(ratingStr);
        const details = {
            sourceWorkId: String(project.id),
            title: String(project.name || project.id).trim(),
            slug: String(project.slug || slugify(String(project.name || project.id))),
            coverUrl: project.thumbnail || null,
            synopsis: project.description ? String(project.description).trim() : undefined,
            author: project.author?.name ? String(project.author.name).trim() : undefined,
            status,
            language: 'pt-BR',
            contentRating: isAdult ? 'ADULT_18' : (ageVal > 0 ? 'GENERAL' : undefined),
            ageRating: ageVal > 0 ? ageVal : undefined,
            genres: genres.length ? [...new Set(genres)] : undefined,
            raw: project,
        };
        const chapters = (res?.data?.titles || []).map((t) => {
            const { displayNumber, number } = parseChapterDisplayAndNumber(undefined, t.name);
            return {
                sourceChapterId: `${project.id}|${t.id}`,
                displayNumber,
                number,
                title: String(t.name || `Capítulo ${displayNumber}`).trim(),
                createdAt: parseFlexibleDate(t.release_date),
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
        const workId = sourceWorkId.replace(/^\/+|\/+$/g, '').trim();
        const chapWorkId = sourceChapterId.split('|')[0]?.trim();
        return Boolean(workId && chapWorkId && workId === chapWorkId);
    }
    async fetchChapterPages(sourceChapterId) {
        const titleId = sourceChapterId.includes('|') ? sourceChapterId.split('|')[1] : sourceChapterId;
        const res = await this.getJson(`${this.apiUrl}/api/titles/${encodeURIComponent(titleId)}/view`);
        return [...(res?.data?.pages_data || [])]
            .filter((p) => p && p.active !== 0 && p.image)
            .sort((a, b) => (a.page ?? 0) - (b.page ?? 0))
            .map((p) => p.image.trim());
    }
    async searchWorks(query) {
        const res = await this.getJson(`${this.apiUrl}/api/search/projects?name=${encodeURIComponent(query.trim())}&project_category_id=1&page=1&per_page=15`);
        return (res?.data?.data || []).map((p) => this.mapProjectSummary(p));
    }
    getImageHeaders() {
        return { Referer: `${this.baseUrl}/`, 'User-Agent': DEFAULT_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
    }
}
