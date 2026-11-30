import { HtmlSourceBase } from '../common/html-source-base.js';
import { decodeHtmlEntities, normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, stripHtml, } from '../common/html-utils.js';
export class LerMangaOnlineAdapter extends HtmlSourceBase {
    constructor(rateLimiter, transport) {
        super({ id: 'lermangaonline', name: 'Ler Mangá Online', baseUrl: 'https://lermangaonline.com.br', rateLimitRps: 4.0 }, rateLimiter, transport);
        this.rateLimiter.setHostRate('img.lermangaonline.com.br', 8.0, 16, 16);
    }
    get probeUrl() {
        return `${this.baseUrl}/manga/`;
    }
    get admissionProbe() {
        return { url: this.probeUrl, headers: this.headers, expectedType: 'html', usableHtmlMarker: /mlo-card|\/manga\//i };
    }
    parseCatalog(html) {
        const works = [];
        const seen = new Set();
        const cardRe = /<article\b[^>]*class=["'][^"']*mlo-card[^"']*["'][^>]*>([\s\S]*?)<\/article>/gi;
        for (const m of html.matchAll(cardRe)) {
            const card = m[1];
            const hrefMatch = card.match(/href=["'](https?:\/\/[^"']*\/manga\/([^"'/?#]+)\/?|\/manga\/([^"'/?#]+)\/?)["']/i);
            const slug = (hrefMatch?.[2] || hrefMatch?.[3] || '').trim();
            if (!slug || slug === 'feed' || seen.has(slug))
                continue;
            seen.add(slug);
            const title = stripHtml(card.match(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/i)?.[1] || '')
                || decodeHtmlEntities(card.match(/\balt=["']([^"']+)["']/i)?.[1] || '').trim()
                || slug;
            const img = card.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i)?.[1];
            works.push({
                sourceWorkId: slug,
                title,
                slug,
                coverUrl: img ? this.absUrl(decodeHtmlEntities(img)) : null,
            });
        }
        const hasNext = /class=["'][^"']*next[^"']*["']/i.test(html) || /Pr[oó]ximo/i.test(html);
        return { works, hasNext };
    }
    async fetchUpdatedWorks(cursor, _options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        const url = page === 1 ? `${this.baseUrl}/manga/` : `${this.baseUrl}/manga/page/${page}/`;
        const html = await this.fetchText(url);
        const { works, hasNext } = this.parseCatalog(html);
        return { works, nextCursor: hasNext && works.length > 0 ? String(page + 1) : null };
    }
    extractChaptersFromHtml(html, slug, seen, out) {
        const liRe = /<li\b[^>]*data-chapter-number=["']([^"']+)["'][^>]*>([\s\S]*?)<\/li>/gi;
        for (const m of html.matchAll(liRe)) {
            const rawNum = m[1];
            const body = m[2];
            const href = body.match(/href=["']([^"']+)["']/i)?.[1];
            if (!href)
                continue;
            const abs = this.absUrl(decodeHtmlEntities(href));
            if (!abs || seen.has(abs))
                continue;
            seen.add(abs);
            const rawTitle = stripHtml(body.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i)?.[1] || body);
            const dt = body.match(/datetime=["']([^"']+)["']/i)?.[1];
            const { displayNumber, number } = parseChapterDisplayAndNumber(rawNum, rawTitle);
            out.push({
                sourceChapterId: `${slug}|${abs}`,
                displayNumber,
                number,
                title: rawTitle || `Capítulo ${displayNumber}`,
                createdAt: parseFlexibleDate(dt),
            });
        }
    }
    async fetchWorkSnapshot(sourceWorkId) {
        const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '');
        const workUrl = `${this.baseUrl}/manga/${encodeURIComponent(slug)}/`;
        const html = await this.fetchText(workUrl);
        const title = stripHtml(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') || slug;
        const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
        const synopsis = stripHtml(html.match(/<div[^>]*class=["'][^"']*sinopse[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '')
            || decodeHtmlEntities(html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1] || '')
            || undefined;
        const author = stripHtml(html.match(/<dt[^>]*>[^<]*Autor[^<]*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] || '') || undefined;
        const artist = stripHtml(html.match(/<dt[^>]*>[^<]*Artista[^<]*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] || '') || undefined;
        const statusRaw = stripHtml(html.match(/<dt[^>]*>[^<]*Status[^<]*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] || '');
        const genres = [...new Set([...html.matchAll(/href=["'][^"']*\/genero\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/gi)]
                .map((m) => stripHtml(m[1]))
                .filter(Boolean))];
        const details = {
            sourceWorkId: slug,
            title,
            slug,
            coverUrl: ogImg ? this.absUrl(decodeHtmlEntities(ogImg)) : null,
            synopsis,
            author,
            artist,
            status: normalizeWorkStatus(statusRaw),
            language: 'pt-BR',
            genres: genres.length ? genres : undefined,
        };
        const chapters = [];
        const seen = new Set();
        this.extractChaptersFromHtml(html, slug, seen, chapters);
        const cfgMatch = html.match(/var\s+MLO_CHAPTER_LOAD_1138\s*=\s*(\{[\s\S]*?\});/);
        if (cfgMatch) {
            try {
                const cfg = JSON.parse(cfgMatch[1]);
                const ajaxUrl = cfg.ajaxUrl || cfg.ajax_url;
                const mangaId = cfg.mangaId || cfg.manga_id;
                const total = Number(cfg.total || 0);
                const perPage = Number(cfg.perPage || cfg.per_page || 25);
                if (ajaxUrl && mangaId && total > perPage) {
                    const totalPages = Math.ceil(total / perPage);
                    for (let p = 2; p <= totalPages; p++) {
                        try {
                            const batch = await this.fetchJson(`${ajaxUrl}?action=mlo_chapter_batch_1138&manga_id=${encodeURIComponent(String(mangaId))}&page=${p}`);
                            if (batch?.data?.html)
                                this.extractChaptersFromHtml(batch.data.html, slug, seen, chapters);
                        }
                        catch { }
                    }
                }
            }
            catch { }
        }
        chapters.sort((a, b) => a.number - b.number);
        return { details, chapters };
    }
    isChapterOwnedByWork(sourceWorkId, sourceChapterId) {
        const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '').toLowerCase();
        const chapSlug = sourceChapterId.split('|')[0]?.trim().toLowerCase();
        return Boolean(slug && chapSlug && slug === chapSlug);
    }
    async fetchChapterPages(sourceChapterId) {
        const chapUrl = sourceChapterId.includes('|') ? sourceChapterId.split('|')[1] : sourceChapterId;
        const html = await this.fetchText(this.absUrl(chapUrl));
        // 1. Prioritize `originals` from inline script JSON (avoids 403 proxy blocks)
        for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
            const txt = m[1];
            if (!txt.includes('"pages":'))
                continue;
            const firstBrace = txt.indexOf('{');
            const lastBrace = txt.lastIndexOf('}');
            if (firstBrace !== -1 && lastBrace > firstBrace) {
                try {
                    const dto = JSON.parse(txt.slice(firstBrace, lastBrace + 1));
                    const list = Array.isArray(dto?.originals) && dto.originals.length > 0
                        ? dto.originals
                        : (Array.isArray(dto?.pages) ? dto.pages : []);
                    const clean = list.map((u) => this.absUrl(u)).filter(Boolean);
                    if (clean.length > 0)
                        return clean;
                }
                catch { }
            }
        }
        // 2. Fallback to data-mlo-page-urls / img.lermangaonline.com.br
        const pages = [];
        for (const m of html.matchAll(/https:\/\/img\.lermangaonline\.com\.br\/i\/[^"'\s)]+/gi)) {
            if (!pages.includes(m[0]))
                pages.push(m[0]);
        }
        return pages;
    }
    async searchWorks(query) {
        const html = await this.fetchText(`${this.baseUrl}/?s=${encodeURIComponent(query.trim())}`);
        return this.parseCatalog(html).works;
    }
}
