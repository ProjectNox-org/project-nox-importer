import { HtmlSourceBase } from '../common/html-source-base.js';
import { decodeHtmlEntities, parseChapterDisplayAndNumber, parseFlexibleDate, slugify, stripHtml, } from '../common/html-utils.js';
export class HoraHentaiAdapter extends HtmlSourceBase {
    constructor(rateLimiter, transport) {
        super({ id: 'horahentai', name: 'Hora Hentai', baseUrl: 'https://horahentai.com', rateLimitRps: 3.0 }, rateLimiter, transport);
    }
    get probeUrl() {
        return `${this.baseUrl}/`;
    }
    get admissionProbe() {
        return { url: this.probeUrl, headers: this.headers, expectedType: 'html', usableHtmlMarker: /novo-card-item/i };
    }
    parseListing(html) {
        const works = [];
        const seen = new Set();
        const re = /<a\b[^>]*class=["'][^"']*novo-card-link-img[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>|<a\b[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*novo-card-link-img[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
        for (const m of html.matchAll(re)) {
            const rawHref = m[1] || m[3] || '';
            const inner = m[2] || m[4] || '';
            const abs = this.absUrl(decodeHtmlEntities(rawHref));
            let slug = '';
            try {
                slug = new URL(abs).pathname.replace(/^\/+|\/+$/g, '');
            }
            catch { }
            if (!slug || seen.has(slug))
                continue;
            seen.add(slug);
            const fullTag = m[0];
            const title = decodeHtmlEntities(fullTag.match(/\btitle=["']([^"']+)["']/i)?.[1] || '').trim()
                || decodeHtmlEntities(inner.match(/\balt=["']([^"']+)["']/i)?.[1] || '').trim()
                || slug;
            const img = inner.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i)?.[1];
            works.push({
                sourceWorkId: slug,
                title,
                slug: slugify(title) || slug,
                coverUrl: img ? this.absUrl(decodeHtmlEntities(img)) : null,
            });
        }
        const hasNext = /class=["'][^"']*paginacao[^"']*["'][\s\S]*?class=["'][^"']*\bnext\b/i.test(html);
        return { works, hasNext };
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        const prefix = options?.mode === 'bootstrap' ? '/popular/' : '/';
        const url = page === 1 ? `${this.baseUrl}${prefix}` : `${this.baseUrl}${prefix}page/${page}/`;
        const html = await this.fetchText(url);
        const { works, hasNext } = this.parseListing(html);
        return { works, nextCursor: hasNext && works.length > 0 ? String(page + 1) : null };
    }
    async fetchWorkSnapshot(sourceWorkId) {
        const slug = sourceWorkId.replace(/^\/+|\/+$/g, '');
        const html = await this.fetchText(`${this.baseUrl}/${encodeURIComponent(slug)}/`);
        const title = stripHtml(html.match(/<h1[^>]*class=["'][^"']*post-titulo[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') || slug;
        const cover = html.match(/class=["'][^"']*post-capa[^"']*["'][\s\S]{0,400}?<img[^>]+(?:data-src|src)=["']([^"']+)["']/i)?.[1];
        const published = html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i)?.[1];
        const createdAt = parseFlexibleDate(published);
        const genres = [...new Set([...html.matchAll(/class=["'][^"']*postTagNome[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/gi)]
                .map((m) => stripHtml(m[1]))
                .filter(Boolean))];
        const details = {
            sourceWorkId: slug,
            title,
            slug: slugify(title) || slug,
            coverUrl: cover ? this.absUrl(decodeHtmlEntities(cover)) : null,
            status: 'COMPLETED',
            ageRating: 18,
            contentRating: 'ADULT_18',
            language: 'pt-BR',
            genres: genres.length ? genres : undefined,
            raw: { adult_only: true },
        };
        const chapters = [];
        const galRe = /class=["'][^"']*galeriaTabItem[^"']*["'][\s\S]*?id=["'](galeria-\d+)["']/gi;
        const tabMatches = [...html.matchAll(galRe)];
        if (tabMatches.length > 0) {
            for (const m of tabMatches) {
                const galId = m[1];
                const block = m[0];
                const label = stripHtml(block.match(/class=["'][^"']*galeriaTabCapitulo[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] || '');
                const chTitle = stripHtml(block.match(/class=["'][^"']*galeriaTabTitulo[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] || '');
                const { displayNumber, number } = parseChapterDisplayAndNumber(undefined, label || galId);
                const name = label && chTitle ? `${label}: ${chTitle}` : (label || chTitle || `Capítulo ${displayNumber}`);
                chapters.push({
                    sourceChapterId: `${slug}#${galId}`,
                    displayNumber,
                    number,
                    title: name,
                    createdAt,
                });
            }
            chapters.sort((a, b) => a.number - b.number);
        }
        else {
            chapters.push({
                sourceChapterId: slug,
                displayNumber: '1',
                number: 1,
                title: 'Capítulo Único',
                createdAt,
            });
        }
        return { details, chapters };
    }
    isChapterOwnedByWork(sourceWorkId, sourceChapterId) {
        const cleanWork = sourceWorkId.replace(/^\/+|\/+$/g, '').toLowerCase();
        const chapWork = sourceChapterId.split('#')[0]?.replace(/^\/+|\/+$/g, '').toLowerCase();
        return Boolean(cleanWork && chapWork && cleanWork === chapWork);
    }
    async fetchChapterPages(sourceChapterId) {
        const [rawSlug, galleryId] = sourceChapterId.split('#');
        const slug = rawSlug.replace(/^\/+|\/+$/g, '');
        const html = await this.fetchText(`${this.baseUrl}/${encodeURIComponent(slug)}/`);
        let targetHtml = '';
        if (galleryId) {
            const start = html.indexOf(`id="${galleryId}"`);
            const altStart = start !== -1 ? start : html.indexOf(`id='${galleryId}'`);
            if (altStart !== -1) {
                const nextGal = html.indexOf('galeriaConteudo', altStart + 20);
                targetHtml = html.slice(altStart, nextGal !== -1 ? nextGal : altStart + 40_000);
            }
        }
        else {
            targetHtml = html.match(/<ul\b[^>]*class=["'][^"']*post-fotos[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i)?.[1] || '';
        }
        const pages = [];
        for (const m of targetHtml.matchAll(/<img\b[^>]+(?:data-src|src)=["']([^"']+)["']/gi)) {
            const abs = this.absUrl(decodeHtmlEntities(m[1]));
            if (abs && !/logo|avatar|icon/i.test(abs) && !pages.includes(abs))
                pages.push(abs);
        }
        return pages;
    }
    async searchWorks(query) {
        const html = await this.fetchText(`${this.baseUrl}/?s=${encodeURIComponent(query.trim())}`);
        return this.parseListing(html).works;
    }
}
