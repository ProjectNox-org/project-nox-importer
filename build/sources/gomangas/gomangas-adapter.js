import { HtmlSourceBase } from '../common/html-source-base.js';
import { decodeHtmlEntities, parseChapterDisplayAndNumber, parseFlexibleDate, stripHtml, } from '../common/html-utils.js';
export class GoMangasAdapter extends HtmlSourceBase {
    constructor(rateLimiter, transport) {
        super({ id: 'gomangas', name: 'GoMangas', baseUrl: 'https://gomangas.com', rateLimitRps: 3.0 }, rateLimiter, transport);
    }
    get probeUrl() {
        return `${this.baseUrl}/mangas?order=recentes&page=1`;
    }
    get admissionProbe() {
        return { url: this.probeUrl, headers: this.headers, expectedType: 'html', usableHtmlMarker: /\/manga\//i };
    }
    cleanCover(raw) {
        if (!raw)
            return null;
        let cleaned = decodeHtmlEntities(raw).replace(/\\/g, '').trim();
        if (cleaned.includes('url=')) {
            const encoded = cleaned.split('url=')[1]?.split('&')[0];
            if (encoded) {
                try {
                    cleaned = decodeURIComponent(encoded);
                }
                catch { }
            }
        }
        if (/opengraph|\/cards\/|manifest/i.test(cleaned))
            return null;
        return this.absUrl(cleaned) || null;
    }
    parseCatalog(html, page) {
        const works = [];
        const seen = new Set();
        const re = /<a\b[^>]*href=["'](\/manga\/([^"'/?#]+))["'][^>]*>([\s\S]*?)<\/a>/gi;
        for (const m of html.matchAll(re)) {
            const slug = m[2].trim();
            if (!slug || seen.has(slug))
                continue;
            seen.add(slug);
            const inner = m[3];
            const title = stripHtml(inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)?.[1] || '')
                || decodeHtmlEntities(inner.match(/\balt=["']([^"']+)["']/i)?.[1] || '').replace(/^Capa de\s+/i, '').trim()
                || slug;
            const imgSrc = inner.match(/<img[^>]+src=["']([^"']+)["']/i)?.[1];
            works.push({
                sourceWorkId: slug,
                title,
                slug,
                coverUrl: this.cleanCover(imgSrc),
            });
        }
        const hasNext = works.length >= 28 && (html.includes(`page=${page + 1}`) || page < 25);
        return { works, hasNext };
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        const order = options?.mode === 'bootstrap' ? 'popular' : 'recentes';
        const html = await this.fetchText(`${this.baseUrl}/mangas?order=${order}&page=${page}`);
        const { works, hasNext } = this.parseCatalog(html, page);
        return { works, nextCursor: hasNext ? String(page + 1) : null };
    }
    async fetchWorkSnapshot(sourceWorkId) {
        const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '');
        const html = await this.fetchText(`${this.baseUrl}/manga/${encodeURIComponent(slug)}`);
        const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
        const h1Title = stripHtml(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
        const title = decodeHtmlEntities(ogTitle || h1Title || slug).replace(/\s*[|–-]\s*GoMangas.*$/i, '').trim();
        const desc = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1]
            || html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1];
        let author;
        let genres = [];
        const schemaMatch = html.match(/(\{"@context":"https?:\/\/schema\.org","@type":"Book"[^<>]+\})/);
        if (schemaMatch) {
            try {
                const schema = JSON.parse(decodeHtmlEntities(schemaMatch[1]).replace(/\\"/g, '"'));
                if (schema?.author?.name)
                    author = String(schema.author.name).trim();
                if (Array.isArray(schema?.genre))
                    genres = schema.genre.map((g) => String(g).trim()).filter(Boolean);
            }
            catch { }
        }
        if (genres.length === 0) {
            genres = [...new Set([...html.matchAll(/href=["'][^"']*genre=[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => stripHtml(m[1])).filter(Boolean))];
        }
        const coverMatch = html.match(/https:\/\/imagens\.gomangas\.com\/covers\/[^"'\s\\]+/i)?.[0]
            || html.match(/<aside[\s\S]*?<img[^>]+src=["']([^"']+)["']/i)?.[1];
        const status = html.includes('Completo')
            ? 'COMPLETED'
            : html.includes('Hiato')
                ? 'HIATUS'
                : html.includes('Cancelado')
                    ? 'CANCELLED'
                    : html.includes('Em andamento')
                        ? 'ONGOING'
                        : 'UNKNOWN';
        const details = {
            sourceWorkId: slug,
            title,
            slug,
            coverUrl: this.cleanCover(coverMatch),
            synopsis: desc ? decodeHtmlEntities(desc).trim() : undefined,
            author,
            artist: author,
            status,
            language: 'pt-BR',
            genres: genres.length ? genres : undefined,
        };
        const chapters = [];
        const seen = new Set();
        // Primary: Next.js RSC embedded chapters JSON
        const chapJsonMatch = html.match(/\\?"chapters\\?":\s*(\[\s*\{\\?"id\\?":.+?\}\])/);
        if (chapJsonMatch) {
            try {
                const raw = chapJsonMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
                const list = JSON.parse(raw);
                if (Array.isArray(list)) {
                    for (const ch of list) {
                        const href = ch.slug ? `/ler/${ch.slug}` : `/ler/${slug}-capitulo-${ch.number ?? ch.numero}`;
                        if (seen.has(href))
                            continue;
                        seen.add(href);
                        const { displayNumber, number } = parseChapterDisplayAndNumber(ch.number ?? ch.numero, ch.title);
                        chapters.push({
                            sourceChapterId: `${slug}|${href}`,
                            displayNumber,
                            number,
                            title: ch.title ? String(ch.title).trim() : `Capítulo ${displayNumber}`,
                            createdAt: parseFlexibleDate(ch.createdAt || ch.releasedAt),
                        });
                    }
                }
            }
            catch { }
        }
        // Fallback: HTML anchors /ler/...
        if (chapters.length === 0) {
            for (const m of html.matchAll(/<a\b[^>]*href=["'](\/ler\/[^"'?#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
                const href = m[1].trim();
                if (seen.has(href))
                    continue;
                const text = stripHtml(m[2]);
                if (/Iniciar leitura|Último cap\./i.test(text))
                    continue;
                seen.add(href);
                const tnum = stripHtml(m[2].match(/class=["'][^"']*tnum[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
                const cleanText = text.replace(/^Cap\.?\s*/i, '').trim();
                const { displayNumber, number } = parseChapterDisplayAndNumber(tnum.replace(/^Cap\.?\s*/i, ''), cleanText || text || undefined);
                chapters.push({
                    sourceChapterId: `${slug}|${href}`,
                    displayNumber,
                    number,
                    title: text || `Capítulo ${displayNumber}`,
                });
            }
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
        const href = sourceChapterId.includes('|') ? sourceChapterId.split('|')[1] : sourceChapterId;
        const html = await this.fetchText(this.absUrl(href));
        const pagesJsonMatch = html.match(/\\?"pages\\?":\s*(\[\s*\{\\?"imageUrl\\?":.+?\}\])/);
        if (pagesJsonMatch) {
            try {
                const raw = pagesJsonMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
                const list = JSON.parse(raw);
                if (Array.isArray(list)) {
                    const urls = list
                        .map((p) => String(p?.imageUrl || '').trim())
                        .filter((u) => u && !u.includes('/covers/'));
                    if (urls.length > 0)
                        return urls;
                }
            }
            catch { }
        }
        const found = [];
        for (const m of html.matchAll(/https:\/\/imagens\.gomangas\.com\/[^"'\s\\]+\.(?:webp|jpe?g|png|avif)(?:\?[^"'\s\\]*)?/gi)) {
            const u = m[0].replace(/\\"/g, '').replace(/\\/g, '').trim();
            if (!/\/covers\/|opengraph|logo|avatar|icon/i.test(u) && !found.includes(u))
                found.push(u);
        }
        return found;
    }
    async searchWorks(query) {
        const html = await this.fetchText(`${this.baseUrl}/busca?q=${encodeURIComponent(query.trim())}&page=1`);
        return this.parseCatalog(html, 1).works;
    }
}
