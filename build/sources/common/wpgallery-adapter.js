import { HostRateLimiter } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';
import { ADULT_ONLY_SOURCES } from '../../core/content-rating.js';
import { slugify, decodeHtmlEntities, stripHtml, extractLargestSrcsetUrl } from './html-utils.js';
const cleanMetadataValue = (value) => {
    if (typeof value !== 'string')
        return null;
    const cleaned = decodeHtmlEntities(stripHtml(value)).normalize('NFKC').replace(/\s+/g, ' ').trim();
    return cleaned.length >= 1 && cleaned.length <= 250 ? cleaned : null;
};
const metadataValues = (value) => {
    const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\n;|]+/) : [];
    return raw.map(cleanMetadataValue).filter((item) => Boolean(item));
};
const stripOffsiteAnchorImages = (html, baseHost) => html.replace(/<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>[\s\S]*?<\/a>/gi, (whole, href) => {
    try {
        return new URL(href).host.replace(/^www\./, '') !== baseHost ? '' : whole;
    }
    catch {
        return whole;
    }
});
const hasVideoEmbedIframe = (html) => {
    for (const match of html.matchAll(/<iframe\b[^>]*>/gi)) {
        const tag = match[0];
        if (/(?:webstats1|delivery\/afr\.php|zoneid=)/i.test(tag))
            continue;
        if (/\ballowfullscreen\b/i.test(tag) ||
            /\bsrc=["'][^"']*(?:videoputaria|incorporar|embed|player|youtube|youtu\.be|vimeo|dailymotion|streamtape|dood|mixdrop|ok\.ru|xvideos|pornhub|xnxx)[^"']*["']/i.test(tag)) {
            return true;
        }
    }
    return false;
};
const extractFirstWpContentImage = (contentHtml) => {
    if (typeof contentHtml !== 'string' || !contentHtml)
        return null;
    for (const match of contentHtml.matchAll(/<img[^>]+(?:src|data-src)=["']([^"']+)["'][^>]*>/gi)) {
        const url = decodeHtmlEntities(match[1] || '').trim();
        if (!url || !/^https?:\/\//i.test(url))
            continue;
        if (/(?:logo-site|logo|banner|icon|avatar|discord|telegram|gravatar|emoji|smilies)/i.test(url))
            continue;
        return url;
    }
    return null;
};
/**
 * WordPress exposes post categories/tags through the embedded `wp:term`
 * relation.  These are provider-declared taxonomy values, not terms guessed
 * from a title or synopsis.  Some themes surface the same explicit taxonomy
 * through Yoast's articleSection; merge both defensively.
 */
export function extractWpGenres(post) {
    const values = [];
    const embedded = post?._embedded?.['wp:term'];
    if (Array.isArray(embedded)) {
        for (const group of embedded) {
            if (!Array.isArray(group))
                continue;
            for (const term of group) {
                const value = cleanMetadataValue(term?.name);
                if (value && !/^uncategorized$/i.test(value))
                    values.push(value);
            }
        }
    }
    values.push(...metadataValues(post?.yoast_head_json?.articleSection));
    return [...new Map(values.map((value) => [value.toLocaleLowerCase(), value])).values()];
}
/**
 * Only consume fields whose provider schema explicitly labels them as an
 * alternative/original/native title.  Keeping this narrow avoids turning
 * navigation, prose, or machine translations into false aliases.
 */
const isTransientNetworkError = (err) => {
    const name = String(err?.name || '');
    if (name === 'TimeoutError' || name === 'AbortError')
        return true;
    const msg = String(err?.message || '');
    return /timeout|timed out|aborted|abort|etimedout|econnreset|econnrefused|enotfound|eai_again|ehostunreach|fetch failed|socket hang up|HTTP (?:429|5\d\d)\b/i.test(msg);
};
const extractWpInlineField = (html, labels) => {
    if (typeof html !== 'string' || !html)
        return null;
    const text = decodeHtmlEntities(html.replace(/<\/?(?:p|br|li|div|tr)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, ' '));
    for (const rawLine of text.split('\n')) {
        const line = rawLine.replace(/\s+/g, ' ').trim();
        const m = line.match(labels);
        if (m?.[1]) {
            const val = m[1].trim();
            if (val.length >= 2)
                return val;
        }
    }
    return null;
};
const NOISE_ALT_PAREN_REGEX = /^(?:18\+|r-?18|nsfw|pt-?br|en|eng|jp|raw|censurad[oa]|sem\s+censura|descensurad[oa]|uncensored|decensored|colorid[oa]|full\s*color|complet[oa]|doujinshi|hentai|hq|mang[aá]|cap[ií]tulo\s*\d*|cap\.?\s*\d+)$/i;
const extractTitleFallbackAliases = (rawTitle, title, post, siteName) => {
    const candidates = [];
    const add = (val) => {
        if (typeof val !== 'string')
            return;
        const cleaned = decodeHtmlEntities(stripHtml(val)).normalize('NFKC').replace(/\s+/g, ' ').trim();
        if (cleaned.length >= 2 && cleaned.length <= 250)
            candidates.push(cleaned);
    };
    add(rawTitle);
    const lowerSite = siteName.toLocaleLowerCase();
    const stripSiteSuffix = (v) => {
        const trimmed = v.trim();
        const low = trimmed.toLocaleLowerCase();
        for (const sep of [' - ', ' | ', ' – ', ' — ', ': ']) {
            const suffix = `${sep}${lowerSite}`;
            if (low.endsWith(suffix)) {
                return trimmed.slice(0, trimmed.length - suffix.length).trim();
            }
        }
        return trimmed;
    };
    if (typeof post?.yoast_head_json?.og_title === 'string') {
        add(stripSiteSuffix(post.yoast_head_json.og_title));
    }
    if (typeof post?.yoast_head_json?.title === 'string') {
        add(stripSiteSuffix(post.yoast_head_json.title));
    }
    const inlineAlt = extractWpInlineField(post?.content?.rendered || post?.excerpt?.rendered, /^(?:t[ií]tulo\s*(?:original|alternativo)|nomes?\s*alternativos?|outros?\s*nomes?|sin[oô]nimos?|original\s*title|alternative\s*titles?|also\s*known\s*as)\s*:\s*(.+)$/i);
    if (inlineAlt) {
        for (const part of inlineAlt.split(/\s*[;|/]\s*/))
            add(part);
    }
    for (const paren of rawTitle.matchAll(/[(\[]([^()\[\]]{3,120})[)\]]/g)) {
        const inner = paren[1].trim();
        if (!NOISE_ALT_PAREN_REGEX.test(inner))
            add(inner);
    }
    if (/\s(?:\||\/\/|–)\s/.test(title)) {
        for (const part of title.split(/\s(?:\||\/\/|–)\s/)) {
            if (part.trim().length >= 3)
                add(part);
        }
    }
    const asciiFolded = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    if (asciiFolded && asciiFolded !== title)
        add(asciiFolded);
    if (typeof post?.slug === 'string' && post.slug.trim()) {
        let decodedSlug = post.slug;
        try {
            decodedSlug = decodeURIComponent(post.slug);
        }
        catch { /* keep raw slug */ }
        const fromSlug = decodedSlug.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (fromSlug.length >= 3) {
            add(fromSlug.replace(/\b\w/g, (ch) => ch.toUpperCase()));
        }
    }
    const primaryLower = title.normalize('NFKC').toLocaleLowerCase();
    const deduped = new Map();
    for (const cand of candidates) {
        const key = cand.normalize('NFKC').toLocaleLowerCase();
        if (key !== primaryLower && !deduped.has(key)) {
            deduped.set(key, cand);
        }
    }
    return [...deduped.values()];
};
const extractWpSynopsis = (post, title, genres, siteName) => {
    const cleanText = (raw) => {
        if (typeof raw !== 'string' || !raw.trim())
            return null;
        const text = decodeHtmlEntities(stripHtml(raw)).replace(/\s+/g, ' ').trim();
        if (text.length < 12)
            return null;
        if (/^(?:leia mais|veja mais|clique aqui|acesse|baixe)/i.test(text) && text.length < 40)
            return null;
        return text;
    };
    const fromExcerpt = cleanText(post?.excerpt?.rendered);
    if (fromExcerpt)
        return fromExcerpt;
    const fromYoast = cleanText(post?.yoast_head_json?.og_description) || cleanText(post?.yoast_head_json?.description);
    if (fromYoast)
        return fromYoast;
    const fromInlineLabel = extractWpInlineField(post?.content?.rendered, /^(?:sinopse|descri[çc][aã]o|hist[oó]ria|synopsis|summary)\s*:\s*(.+)$/i);
    if (fromInlineLabel && fromInlineLabel.length >= 12)
        return fromInlineLabel;
    if (typeof post?.content?.rendered === 'string') {
        for (const pMatch of post.content.rendered.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
            const candidate = cleanText(pMatch[1]);
            if (candidate && candidate.length >= 20 && !/^https?:\/\//i.test(candidate)) {
                return candidate;
            }
        }
    }
    if (title) {
        const genreTail = genres.length ? ` — ${genres.slice(0, 5).join(', ')}` : '';
        const fallback = `${title}${genreTail} (${siteName}).`;
        if (fallback.length >= 12)
            return fallback;
    }
    return undefined;
};
export function extractWpAlternativeTitles(post) {
    const fields = [
        post?.alternative_titles, post?.alternativeTitles, post?.aliases,
        post?.original_title, post?.originalTitle, post?.native_title, post?.nativeTitle,
        post?.meta?.alternative_titles, post?.meta?.alternativeTitles, post?.meta?.aliases,
        post?.meta?.original_title, post?.meta?.originalTitle, post?.meta?.native_title, post?.meta?.nativeTitle,
        post?.yoast_head_json?.alternateName,
    ];
    const values = fields.flatMap(metadataValues);
    return [...new Map(values.map((value) => [value.normalize('NFKC').toLocaleLowerCase(), value])).values()];
}
export class WpGalleryAdapter {
    rateLimiter;
    transport;
    id;
    name;
    baseUrl;
    excludeCategories;
    excludeSticky;
    preferLargestSrcset;
    filterOffsiteAnchorImages;
    titleCleaner;
    ignoreImageUrlRegex;
    logger;
    constructor(options, rateLimiter = new HostRateLimiter(2.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.id = options.id;
        this.name = options.name;
        this.baseUrl = options.baseUrl.replace(/\/$/, '');
        this.excludeCategories = options.excludeCategories;
        this.excludeSticky = options.excludeSticky;
        this.preferLargestSrcset = options.preferLargestSrcset;
        this.filterOffsiteAnchorImages = options.filterOffsiteAnchorImages;
        this.titleCleaner = options.titleCleaner;
        this.ignoreImageUrlRegex = options.ignoreImageUrlRegex;
        this.logger = new Logger(`WpGalleryAdapter:${this.id}`);
        const host = new URL(this.baseUrl).host;
        const rps = options.rateLimitRps || 4.0;
        this.rateLimiter.setHostRate(host, rps, Math.ceil(rps * 2), rps * 2);
    }
    get headers() {
        return {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            Accept: 'application/json, text/html, */*',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            Referer: `${this.baseUrl}/`,
        };
    }
    async fetchJson(url) {
        const host = new URL(url).host;
        await this.rateLimiter.acquire(host);
        let attempts = 0;
        const maxAttempts = 3;
        while (attempts < maxAttempts) {
            attempts++;
            try {
                const res = await this.transport(url, {
                    headers: this.headers,
                    signal: AbortSignal.timeout(10000),
                });
                if (res.status === 429 || res.status >= 500) {
                    if (attempts < maxAttempts) {
                        await new Promise((resolve) => setTimeout(resolve, 1000 * attempts));
                        continue;
                    }
                }
                if (!res.ok) {
                    const err = new Error(`HTTP ${res.status} from ${url}`);
                    err.status = res.status;
                    throw err;
                }
                return (await res.json());
            }
            catch (err) {
                if ((err?.status && err.status >= 400 && err.status < 500 && err.status !== 429) || err?.name === 'SyntaxError') {
                    throw err;
                }
                if (attempts >= maxAttempts)
                    throw err;
                await new Promise((resolve) => setTimeout(resolve, 600 * attempts));
            }
        }
        throw new Error(`Failed to fetch JSON from ${url}`);
    }
    async fetchHtml(url) {
        const host = new URL(url).host;
        await this.rateLimiter.acquire(host);
        const res = await this.transport(url, {
            headers: this.headers,
            signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} from ${url}`);
        }
        return await res.text();
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = cursor ? parseInt(cursor, 10) : 1;
        const perPage = 10;
        const urlObj = new URL(`${this.baseUrl}/wp-json/wp/v2/posts`);
        urlObj.searchParams.set('page', String(page));
        urlObj.searchParams.set('per_page', String(perPage));
        urlObj.searchParams.set('_embed', 'wp:featuredmedia');
        if (this.excludeCategories?.length) {
            urlObj.searchParams.set('categories_exclude', this.excludeCategories.join(','));
        }
        if (this.excludeSticky) {
            urlObj.searchParams.set('sticky', 'false');
        }
        const url = urlObj.toString();
        try {
            const posts = await this.fetchJson(url);
            const works = [];
            const baseHost = new URL(this.baseUrl).host.replace(/^www\./, '');
            for (const p of posts) {
                const rawSlug = String(p.slug || '');
                if (/^https?-/i.test(rawSlug))
                    continue;
                const link = String(p.link || '');
                if (link.startsWith('http')) {
                    try {
                        if (new URL(link).host.replace(/^www\./, '') !== baseHost)
                            continue;
                    }
                    catch { }
                }
                const rawTitle = decodeHtmlEntities(stripHtml(p.title?.rendered || '')).trim();
                const title = this.titleCleaner ? this.titleCleaner(rawTitle) : rawTitle;
                const id = String(p.id);
                const coverUrl = p._embedded?.['wp:featuredmedia']?.[0]?.source_url ||
                    extractFirstWpContentImage(p.content?.rendered) ||
                    p.yoast_head_json?.og_image?.[0]?.url ||
                    null;
                works.push({
                    sourceWorkId: id,
                    title,
                    slug: p.slug || slugify(title),
                    coverUrl,
                    updatedAt: p.modified || p.date || new Date().toISOString(),
                });
            }
            const hasNext = posts.length === perPage;
            return {
                works,
                nextCursor: hasNext ? String(page + 1) : null,
            };
        }
        catch (err) {
            if (isTransientNetworkError(err)) {
                this.logger.warn(`fetchUpdatedWorks transient error: ${err.message}`);
            }
            else {
                this.logger.error(`fetchUpdatedWorks failed: ${err.message}`);
            }
            return { works: [], nextCursor: null };
        }
    }
    async fetchWorkSnapshot(sourceWorkId, _signal) {
        const url = `${this.baseUrl}/wp-json/wp/v2/posts/${sourceWorkId}?_embed=wp:featuredmedia,wp:term`;
        try {
            const p = await this.fetchJson(url);
            if (/^https?-/i.test(String(p.slug || ''))) {
                throw new Error(`PROMO_LINK_POST_NOT_A_WORK:${sourceWorkId}`);
            }
            const rawTitle = decodeHtmlEntities(stripHtml(p.title?.rendered || '')).trim();
            const title = this.titleCleaner ? this.titleCleaner(rawTitle) : rawTitle;
            const featuredCoverUrl = p._embedded?.['wp:featuredmedia']?.[0]?.source_url || null;
            const contentCoverUrl = extractFirstWpContentImage(p.content?.rendered);
            const yoastCoverUrl = p.yoast_head_json?.og_image?.[0]?.url || null;
            const coverUrl = featuredCoverUrl || contentCoverUrl || yoastCoverUrl || null;
            const fallbackCoverUrl = [contentCoverUrl, yoastCoverUrl].find((u) => u && u !== coverUrl) || undefined;
            const genres = extractWpGenres(p);
            const synopsis = extractWpSynopsis(p, title, genres, this.name);
            const explicitAliases = extractWpAlternativeTitles(p);
            const fallbackAliases = extractTitleFallbackAliases(rawTitle, title, p, this.name);
            const alternativeTitles = [...new Map([...explicitAliases, ...fallbackAliases].map((v) => [v.normalize('NFKC').toLocaleLowerCase(), v])).values()];
            const isAdultSource = ADULT_ONLY_SOURCES.has(this.id);
            const rawPayload = {
                ...(fallbackCoverUrl ? { fallbackCoverUrl } : {}),
                ...(isAdultSource ? { contentRating: 'ADULT_18', adulto: true } : {}),
            };
            const details = {
                sourceWorkId,
                title,
                slug: p.slug || slugify(title),
                coverUrl,
                synopsis,
                status: 'UNKNOWN',
                ageRating: isAdultSource ? 18 : undefined,
                contentRating: isAdultSource ? 'ADULT_18' : undefined,
                genres: genres.length ? genres : undefined,
                alternativeTitles: alternativeTitles.length ? alternativeTitles : undefined,
                raw: Object.keys(rawPayload).length ? rawPayload : undefined,
            };
            const chapters = [
                {
                    sourceChapterId: `${sourceWorkId}|${p.link || ''}`,
                    number: 1,
                    title: 'Capítulo Único',
                    createdAt: p.date,
                },
            ];
            return { details, chapters };
        }
        catch (err) {
            if (isTransientNetworkError(err)) {
                this.logger.warn(`fetchWorkSnapshot transient error for ${sourceWorkId}: ${err.message}`);
            }
            else {
                this.logger.error(`fetchWorkSnapshot failed for ${sourceWorkId}: ${err.message}`);
            }
            throw err;
        }
    }
    async fetchWorkDetails(sourceWorkId) {
        return (await this.fetchWorkSnapshot(sourceWorkId)).details;
    }
    async fetchChapters(sourceWorkId) {
        try {
            return (await this.fetchWorkSnapshot(sourceWorkId)).chapters;
        }
        catch (err) {
            if (isTransientNetworkError(err)) {
                this.logger.warn(`fetchChapters transient error for ${sourceWorkId}: ${err.message}`);
            }
            else {
                this.logger.error(`fetchChapters failed for ${sourceWorkId}: ${err.message}`);
            }
            return [];
        }
    }
    async fetchChapterPages(sourceChapterId) {
        const [postId, link] = sourceChapterId.split('|');
        try {
            // Fetch post content from REST API or direct link
            const postUrl = `${this.baseUrl}/wp-json/wp/v2/posts/${postId}`;
            const p = await this.fetchJson(postUrl);
            const contentHtml = p.content?.rendered || '';
            const pages = [];
            const baseHost = new URL(this.baseUrl).host.replace(/^www\./, '');
            const filteredHtml = this.filterOffsiteAnchorImages
                ? stripOffsiteAnchorImages(contentHtml, baseHost)
                : contentHtml;
            const contentHasVideoEmbed = hasVideoEmbedIframe(filteredHtml);
            // Extract images from rendered content
            const imgTagRegex = /<img\b[^>]*>/gi;
            for (const m of filteredHtml.matchAll(imgTagRegex)) {
                const tag = m[0];
                let src = '';
                if (this.preferLargestSrcset) {
                    const srcsetMatch = tag.match(/\b(?:data-srcset|srcset)=["']([^"']+)["']/i);
                    if (srcsetMatch) {
                        src = extractLargestSrcsetUrl(srcsetMatch[1], this.baseUrl) || '';
                    }
                }
                if (!src) {
                    const srcMatch = tag.match(/\b(?:data-lazy-src|data-src|src)=["']([^"']+)["']/i);
                    src = srcMatch?.[1] ? decodeHtmlEntities(srcMatch[1]).trim() : '';
                }
                if (!src)
                    continue;
                if (this.ignoreImageUrlRegex && this.ignoreImageUrlRegex.test(src))
                    continue;
                if (!src.includes('avatar') &&
                    !src.includes('logo') &&
                    !src.includes('banner') &&
                    (src.includes('wp-content/uploads') || src.match(/\.(jpe?g|png|webp|avif)/i))) {
                    if (!pages.includes(src)) {
                        pages.push(src);
                    }
                }
            }
            if (contentHasVideoEmbed && pages.length <= 2) {
                throw new Error(`CHAPTER_CONTENT_INVALID_PLACEHOLDER: Video/embed post without comic pages for ${sourceChapterId}`);
            }
            // If no images in content, try scraping the link (reject offsite ad/affiliate redirects immediately)
            if (pages.length === 0 && link) {
                let targetLink = link;
                try {
                    const targetHost = new URL(targetLink, this.baseUrl).hostname.replace(/^www\./, '').toLowerCase();
                    if (targetHost !== baseHost) {
                        throw new Error(`CHAPTER_CONTENT_INVALID_PLACEHOLDER: Offsite affiliate/redirect link ${targetLink}`);
                    }
                }
                catch (hostErr) {
                    if (String(hostErr?.message || '').includes('CHAPTER_CONTENT_INVALID_PLACEHOLDER'))
                        throw hostErr;
                }
                let html = await this.fetchHtml(targetLink);
                // Check for dedicated gallery link (e.g. Universo Hentai: a[title="Abrir galeria"] or .btn-ver-galeria)
                const gallerySubMatch = html.match(/href=["']([^"']+)["'][^>]*title=["']Abrir galeria["']/i) ||
                    html.match(/class=["'][^"']*btn-ver-galeria[^"']*["'][^>]*href=["']([^"']+)["']/i);
                if (gallerySubMatch) {
                    targetLink = gallerySubMatch[1];
                    html = await this.fetchHtml(targetLink);
                }
                const fancyboxMatches = html.matchAll(/class=["'][^"']*fancybox[^"']*["'][^>]+href=["']([^"']+)["']/gi);
                for (const m of fancyboxMatches) {
                    const href = m[1];
                    if (!pages.includes(href))
                        pages.push(href);
                }
                if (pages.length === 0) {
                    // Extract only from the gallery/content container, stopping before reaction widgets,
                    // related-posts carousels, or comments so theme icons (e.g. angry-512x512.png) and
                    // site header/nav logos are never mistaken for chapter pages.
                    const startMatch = html.match(/<div\b[^>]*class=["'][^"']*\b(?:galeria-foto|post-fotos|galeriaConteudo|listaImagens|fotos)\b[^"']*["'][^>]*>/i) ||
                        html.match(/<div\b[^>]*class=["'][^"']*\b(?:entry-content|post-conteudo|post-texto)\b[^"']*["'][^>]*>/i);
                    let scopedHtml = '';
                    if (startMatch && startMatch.index !== undefined) {
                        scopedHtml = html.slice(startMatch.index);
                    }
                    else {
                        const strippedChrome = html
                            .replace(/<(header|nav|aside|footer)\b[\s\S]*?<\/\1>/gi, '');
                        const semanticMatch = strippedChrome.match(/<(article|main)\b[^>]*>[\s\S]*?<\/\1>/i);
                        scopedHtml = semanticMatch ? semanticMatch[0] : '';
                    }
                    const stopIdx = scopedHtml.search(/<div\b[^>]*class=["'][^"']*\b(?:thumb-conteudo|post-reacoes|reacoes|related|relacionad|comments-area|wp-post-navigation)\b|<section\b[^>]*id=["']comments["']|Você também pode gostar|Veja também/i);
                    if (stopIdx > 0) {
                        scopedHtml = scopedHtml.slice(0, stopIdx);
                    }
                    // Strip reaction/footer icon blocks inside listaImagens when present
                    scopedHtml = scopedHtml.replace(/<ul\b[^>]*class=["'][^"']*(?:reacoes|reactions)[^"']*["'][\s\S]*?<\/ul>/gi, '');
                    if (this.filterOffsiteAnchorImages && scopedHtml) {
                        scopedHtml = stripOffsiteAnchorImages(scopedHtml, baseHost);
                    }
                    const galleryImgs = scopedHtml.matchAll(/<img\b[^>]+>/gi);
                    const candidatePairs = [];
                    for (const gm of galleryImgs) {
                        const tag = gm[0];
                        if (/\b(?:wp-post-image|attachment-post-thumbnail|size-post-thumbnail)\b/i.test(tag)) {
                            continue;
                        }
                        const srcMatch = tag.match(/\b(?:data-lazy-src|data-src|src)=["']([^"']+)["']/i);
                        if (!srcMatch?.[1])
                            continue;
                        const rawSrc = decodeHtmlEntities(srcMatch[1]).trim();
                        if (!rawSrc || rawSrc.startsWith('data:'))
                            continue;
                        if (this.ignoreImageUrlRegex && this.ignoreImageUrlRegex.test(rawSrc))
                            continue;
                        const lowRaw = rawSrc.toLowerCase();
                        if (lowRaw.includes('/wp-content/themes/') ||
                            lowRaw.includes('/wp-content/plugins/') ||
                            lowRaw.includes('avatar') ||
                            lowRaw.includes('logo') ||
                            lowRaw.includes('banner') ||
                            lowRaw.includes('selo') ||
                            lowRaw.endsWith('.gif') ||
                            lowRaw.includes('live-action')) {
                            continue;
                        }
                        const strippedSrc = rawSrc.replace(/-\d+x\d+(?=\.\w+$)/, '');
                        let isGoogleUserContent = false;
                        try {
                            const host = new URL(strippedSrc, this.baseUrl).hostname.toLowerCase();
                            isGoogleUserContent = host === 'googleusercontent.com' || host.endsWith('.googleusercontent.com');
                        }
                        catch {
                            isGoogleUserContent = false;
                        }
                        if (strippedSrc.includes('wp-content/uploads') ||
                            isGoogleUserContent ||
                            strippedSrc.match(/\.(jpe?g|png|webp|avif)/i)) {
                            candidatePairs.push({ raw: rawSrc, stripped: strippedSrc });
                        }
                    }
                    // Probe the first stripped URL if -WxH was stripped; if 404/410, keep original URLs so valid scaled/thumbnail files are not lost.
                    let useRawUrls = false;
                    const firstStrippedDiff = candidatePairs.find((p) => p.raw !== p.stripped);
                    if (firstStrippedDiff) {
                        try {
                            const probeRes = await this.transport(firstStrippedDiff.stripped, {
                                method: 'HEAD',
                                headers: this.getImageHeaders(firstStrippedDiff.stripped),
                                signal: AbortSignal.timeout(5_000),
                            });
                            if (probeRes.status === 404 || probeRes.status === 410) {
                                useRawUrls = true;
                            }
                        }
                        catch {
                            // Keep default stripped behavior on transient probe error
                        }
                    }
                    for (const pair of candidatePairs) {
                        const chosen = useRawUrls ? pair.raw : pair.stripped;
                        if (!pages.includes(chosen))
                            pages.push(chosen);
                    }
                    if (pages.length <= 2 && hasVideoEmbedIframe(scopedHtml)) {
                        throw new Error(`CHAPTER_CONTENT_INVALID_PLACEHOLDER: Video/embed post without comic pages for ${sourceChapterId}`);
                    }
                }
            }
            if (pages.length > 0 && pages.length <= 2) {
                const filtered = pages.filter((p) => !/(?:promo|donate|pix|discord|telegram|recrutamento|parceria|button|selo|icon)/i.test(p));
                if (filtered.length !== pages.length) {
                    return filtered;
                }
            }
            return pages;
        }
        catch (err) {
            const msg = String(err?.message || '');
            if (msg.includes('CHAPTER_CONTENT_INVALID_PLACEHOLDER')) {
                this.logger.warn(`fetchChapterPages placeholder/offsite blocked for ${sourceChapterId}: ${msg}`);
                throw err;
            }
            if (/\bHTTP (?:404|410)\b/i.test(msg)) {
                this.logger.warn(`fetchChapterPages terminal 404/410 for ${sourceChapterId}: ${msg}`);
                throw new Error(`CHAPTER_CONTENT_INVALID_PLACEHOLDER: ${msg}`);
            }
            if (isTransientNetworkError(err)) {
                this.logger.warn(`fetchChapterPages transient error for ${sourceChapterId}: ${msg}`);
            }
            else {
                this.logger.error(`fetchChapterPages failed for ${sourceChapterId}: ${msg}`);
            }
            return [];
        }
    }
    async searchWorks(query) {
        const url = `${this.baseUrl}/wp-json/wp/v2/posts?search=${encodeURIComponent(query)}&per_page=20`;
        try {
            const posts = await this.fetchJson(url);
            if (!Array.isArray(posts))
                return [];
            return posts.map((p) => ({
                sourceWorkId: String(p.id),
                title: decodeHtmlEntities(stripHtml(p.title?.rendered || '')).trim(),
                slug: p.slug || slugify(p.title?.rendered || ''),
            }));
        }
        catch (err) {
            if (err?.status === 404 ||
                err?.status === 400 ||
                err?.status === 500 ||
                /unexpected token '<'/i.test(err?.message || '') ||
                /is not valid json/i.test(err?.message || '')) {
                return [];
            }
            if (isTransientNetworkError(err)) {
                this.logger.warn(`searchWorks transient error for query "${query}": ${err.message}`);
            }
            else {
                this.logger.error(`searchWorks failed for query "${query}": ${err.message}`);
            }
            throw err;
        }
    }
    getImageHeaders(url) {
        return {
            Referer: `${this.baseUrl}/`,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        };
    }
}
