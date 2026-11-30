import { ZeistMangaAdapter } from '../common/zeistmanga-adapter.js';
import { decodeHtmlEntities } from '../common/html-utils.js';
/**
 * Traduções do Lipe (Blogger / ZeistManga).
 * Uses `Projeto` as series label, `Capítulo` for chapters, `catNameProject`
 * script label resolution, and `.chapter script` inline page array extraction.
 */
export class TraducoesDoLipeAdapter extends ZeistMangaAdapter {
    constructor(rateLimiter, transport) {
        super({
            id: 'traducoesdolipe',
            name: 'Traduções do Lipe',
            baseUrl: 'https://traducoesdolipe.blogspot.com',
            seriesCategory: 'Projeto',
            rateLimitRps: 2.0,
        }, rateLimiter, transport);
    }
    async fetchWorkSnapshot(sourceWorkId, signal) {
        const [workUrl, labelHint] = sourceWorkId.split('|');
        const targetUrl = workUrl.startsWith('http') ? workUrl : `${this.baseUrl}/${workUrl}.html`;
        const html = await this.fetchHtml(targetUrl);
        const catMatch = html.match(/catNameProject[\s\S]{0,120}=\s*\(\s*['"]([^'"]+)['"]/i);
        const resolvedHint = catMatch?.[1]?.trim() || labelHint;
        const enrichedId = resolvedHint ? `${workUrl}|${resolvedHint}` : workUrl;
        const snap = await super.fetchWorkSnapshot(enrichedId, signal);
        if (snap.chapters.length > 0)
            return snap;
        // Fallback: query chapter feed using `Capítulo` category + project title
        try {
            const label = resolvedHint || snap.details.title;
            const feedUrl = `${this.baseUrl}/feeds/posts/default/-/${encodeURIComponent('Capítulo')}?alt=json&q=${encodeURIComponent(label)}&max-results=500`;
            const data = await this.fetchJson(feedUrl);
            const entries = data?.feed?.entry || [];
            const chapters = entries
                .map((entry) => {
                const title = decodeHtmlEntities(entry.title?.['$t'] || '').trim();
                const altLink = (entry.link || []).find((l) => l.rel === 'alternate')?.href || '';
                if (!altLink || altLink === targetUrl)
                    return null;
                const m = title.match(/(\d+(?:[.,]\d+)?)/);
                const displayNumber = m ? m[1].replace(',', '.') : title;
                const number = m ? Number.parseFloat(displayNumber) : 0;
                return {
                    sourceChapterId: altLink,
                    displayNumber,
                    number: Number.isFinite(number) ? number : 0,
                    title,
                    createdAt: entry.published?.['$t'] || entry.updated?.['$t'],
                };
            })
                .filter((c) => Boolean(c))
                .sort((a, b) => a.number - b.number);
            return { details: snap.details, chapters };
        }
        catch {
            return snap;
        }
    }
    async fetchChapterPages(sourceChapterId) {
        const chapterUrl = sourceChapterId.startsWith('http')
            ? sourceChapterId
            : `${this.baseUrl}/${sourceChapterId}.html`;
        try {
            const html = await this.fetchHtml(chapterUrl);
            const chapterBlock = html.match(/class=["'][^"']*\bchapter\b[^"']*["'][\s\S]{0,4000}?<script[^>]*>([\s\S]*?)<\/script>/i)?.[1] || '';
            const arrMatch = chapterBlock.match(/=\s*(\[[^\]]+\])/);
            if (arrMatch?.[1]) {
                const parsed = JSON.parse(arrMatch[1]);
                if (Array.isArray(parsed)) {
                    const urls = parsed.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim())).map((u) => u.trim());
                    if (urls.length > 0)
                        return urls;
                }
            }
        }
        catch { }
        return super.fetchChapterPages(sourceChapterId);
    }
}
