import { HostRateLimiter } from '../../core/rate-limiter.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify } from '../common/html-utils.js';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export class HQNowAdapter {
    rateLimiter;
    transport;
    id = 'hqnow';
    name = 'HQ Now!';
    baseUrl = 'https://www.hq-now.com';
    graphqlUrl = 'https://admin.hq-now.com/graphql';
    constructor(rateLimiter = new HostRateLimiter(1.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.rateLimiter.setHostRate('admin.hq-now.com', 1.0, 2, 2);
    }
    get probeUrl() {
        return this.graphqlUrl;
    }
    get admissionProbe() {
        return {
            url: this.graphqlUrl,
            expectedType: 'json',
            request: async () => {
                await this.rateLimiter.acquire('admin.hq-now.com');
                return this.transport(this.graphqlUrl, {
                    method: 'POST',
                    headers: this.headers(),
                    body: JSON.stringify({
                        operationName: 'getRecentlyUpdatedHqs',
                        query: 'query getRecentlyUpdatedHqs { getRecentlyUpdatedHqs { id name hqCover updatedAt } }',
                    }),
                    signal: AbortSignal.timeout(12_000),
                });
            },
        };
    }
    headers() {
        return {
            'User-Agent': DEFAULT_UA,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Origin: this.baseUrl,
            Referer: `${this.baseUrl}/`,
        };
    }
    async gql(operationName, query, variables) {
        await this.rateLimiter.acquire('admin.hq-now.com');
        const res = await this.transport(this.graphqlUrl, {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify({ operationName, query, ...(variables ? { variables } : {}) }),
            signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok)
            throw new Error(`HQNow GraphQL HTTP ${res.status} (${operationName})`);
        this.rateLimiter.recordSuccess('admin.hq-now.com');
        const json = (await res.json());
        if (!json.data)
            throw new Error(`HQNow GraphQL error: ${json.errors?.[0]?.message || 'empty data'}`);
        return json.data;
    }
    mapSummary(hq) {
        return {
            sourceWorkId: String(hq.id),
            title: String(hq.name || hq.id).trim(),
            slug: slugify(String(hq.name || hq.id)),
            coverUrl: hq.hqCover || null,
            updatedAt: parseFlexibleDate(hq.updatedAt),
        };
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        if (page > 1)
            return { works: [], nextCursor: null };
        if (options?.mode === 'bootstrap') {
            const data = await this.gql('getHqsByFilters', `query getHqsByFilters($orderByViews: Boolean, $limit: Int, $loadCovers: Boolean) {
          getHqsByFilters(orderByViews: $orderByViews, limit: $limit, loadCovers: $loadCovers) {
            id name hqCover updatedAt
          }
        }`, { orderByViews: true, limit: 300, loadCovers: true });
            return { works: (data.getHqsByFilters || []).map((hq) => this.mapSummary(hq)), nextCursor: null };
        }
        const data = await this.gql('getRecentlyUpdatedHqs', 'query getRecentlyUpdatedHqs { getRecentlyUpdatedHqs { id name hqCover updatedAt } }');
        return { works: (data.getRecentlyUpdatedHqs || []).map((hq) => this.mapSummary(hq)), nextCursor: null };
    }
    async fetchWorkSnapshot(sourceWorkId) {
        const idNum = Number.parseInt(sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^hq\//, '').split('/')[0], 10);
        if (!Number.isFinite(idNum))
            throw new Error(`Invalid HQNow id: ${sourceWorkId}`);
        const data = await this.gql('getHqsById', `query getHqsById($id: Int!) {
        getHqsById(id: $id) {
          id name synopsis status publisherName hqCover
          capitulos { id name number }
        }
      }`, { id: idNum });
        const hq = data.getHqsById?.[0];
        if (!hq)
            throw new Error(`Work not found on HQNow: ${sourceWorkId}`);
        const details = {
            sourceWorkId: String(hq.id),
            title: String(hq.name || hq.id).trim(),
            slug: slugify(String(hq.name || hq.id)),
            coverUrl: hq.hqCover || null,
            synopsis: hq.synopsis ? String(hq.synopsis).trim() : undefined,
            author: hq.publisherName ? String(hq.publisherName).trim() : undefined,
            status: normalizeWorkStatus(hq.status),
            language: 'pt-BR',
            raw: hq,
        };
        const chapters = (Array.isArray(hq.capitulos) ? hq.capitulos : []).map((ch) => {
            const { displayNumber, number } = parseChapterDisplayAndNumber(ch.number, ch.name);
            const rawTitle = ch.name ? String(ch.name).trim() : '';
            return {
                sourceChapterId: `${hq.id}|${ch.id}`,
                displayNumber,
                number,
                title: rawTitle ? `#${displayNumber} - ${rawTitle}` : `#${displayNumber}`,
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
        const workId = sourceWorkId.replace(/^\/+|\/+$/g, '').split('/')[0]?.trim();
        const chapWorkId = sourceChapterId.split('|')[0]?.trim();
        return Boolean(workId && chapWorkId && workId === chapWorkId);
    }
    async fetchChapterPages(sourceChapterId) {
        const chapIdStr = sourceChapterId.includes('|') ? sourceChapterId.split('|')[1] : sourceChapterId;
        const chapterId = Number.parseInt(chapIdStr, 10);
        if (!Number.isFinite(chapterId))
            return [];
        const data = await this.gql('getChapterById', `query getChapterById($chapterId: Int!) {
        getChapterById(chapterId: $chapterId) {
          pictures { pictureUrl }
        }
      }`, { chapterId });
        return (data.getChapterById?.pictures || [])
            .map((p) => String(p?.pictureUrl || '').trim())
            .filter(Boolean);
    }
    async searchWorks(query) {
        const data = await this.gql('getHqsByName', `query getHqsByName($name: String!) {
        getHqsByName(name: $name) { id name hqCover }
      }`, { name: query.trim() });
        return (data.getHqsByName || []).map((hq) => this.mapSummary(hq));
    }
    getImageHeaders() {
        return { Referer: `${this.baseUrl}/`, 'User-Agent': DEFAULT_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
    }
}
