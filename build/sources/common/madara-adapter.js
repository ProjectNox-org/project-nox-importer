import { HostRateLimiter, abortableDelay } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';
import { slugify, decodeHtmlEntities, stripHtml, extractChapterNumber } from './html-utils.js';
export class MadaraAdapter {
    rateLimiter;
    transport;
    id;
    name;
    baseUrl;
    mangaSubString;
    legacyHosts;
    /**
     * Madara homepages are frequently protected independently from their
     * catalog.  Probe the same catalog route fetchUpdatedWorks uses; subsequent
     * admission stages prove the entire import path rather than trusting it.
     */
    get probeUrl() {
        return `${this.baseUrl}/${this.mangaSubString}/?order=update`;
    }
    get admissionProbe() {
        return {
            url: this.probeUrl,
            headers: this.headers,
            expectedType: 'html',
            allowInlineJsDetection: true,
            usableHtmlMarker: /\bwp-manga\b/i,
        };
    }
    logger;
    constructor(options, rateLimiter = new HostRateLimiter(2.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.id = options.id;
        this.name = options.name;
        this.baseUrl = options.baseUrl.replace(/\/$/, '');
        this.mangaSubString = options.mangaSubString || 'manga';
        this.legacyHosts = new Set((options.legacyHosts || []).map((h) => h.trim().toLowerCase()).filter(Boolean));
        this.logger = new Logger(`MadaraAdapter:${this.id}`);
        const host = new URL(this.baseUrl).host;
        const rps = options.rateLimitRps || 4.5;
        this.rateLimiter.setHostRate(host, rps, Math.ceil(rps * 2), rps * 2);
    }
    get headers() {
        return {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            Referer: `${this.baseUrl}/`,
        };
    }
    async fetchHtml(url, options = {}) {
        const host = new URL(url).host;
        await this.rateLimiter.acquire(host, options.signal || undefined);
        let attempts = 0;
        const maxAttempts = 3;
        while (attempts < maxAttempts) {
            attempts++;
            try {
                const res = await this.transport(url, {
                    ...options,
                    headers: {
                        ...this.headers,
                        ...(options.headers || {}),
                    },
                    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
                });
                if (res.status === 429) {
                    const retryAfter = res.headers.get('Retry-After');
                    this.rateLimiter.handle429(host, retryAfter, attempts);
                    if (attempts >= maxAttempts)
                        throw new Error(`Rate limited (429) for ${host}`);
                    await abortableDelay(1000 * attempts, options.signal || undefined);
                    continue;
                }
                if (!res.ok) {
                    throw new Error(`HTTP ${res.status} from ${url}`);
                }
                this.rateLimiter.recordSuccess(host);
                return await res.text();
            }
            catch (err) {
                if (options.signal?.aborted || attempts >= maxAttempts)
                    throw err;
                await abortableDelay(600 * attempts, options.signal || undefined);
            }
        }
        throw new Error(`Failed to fetch ${url} after ${maxAttempts} attempts`);
    }
    /**
     * Madara chapter URLs are scoped by the work slug:
     *   /manga/<source-work-id>/capitulo-<n>/
     *
     * Some themes render recommendation/sidebar links beside an otherwise
     * incomplete chapter list.  Treating those links as chapters of the page
     * being parsed corrupts the canonical work.  This intentionally rejects
     * an unfamiliar URL shape rather than guessing its ownership.
     */
    normalizeChapterUrl(sourceChapterId) {
        const raw = sourceChapterId.startsWith('http')
            ? sourceChapterId
            : `${this.baseUrl}${sourceChapterId.startsWith('/') ? '' : '/'}${sourceChapterId}`;
        if (!this.legacyHosts.size)
            return raw;
        try {
            const parsed = new URL(raw);
            if (this.legacyHosts.has(parsed.hostname.toLowerCase())) {
                const canonical = new URL(this.baseUrl);
                parsed.protocol = canonical.protocol;
                parsed.hostname = canonical.hostname;
                parsed.port = canonical.port;
                return parsed.href;
            }
        }
        catch {
            // ignore invalid URLs
        }
        return raw;
    }
    isChapterOwnedByWork(sourceWorkId, sourceChapterId) {
        try {
            const chapterUrl = new URL(this.normalizeChapterUrl(sourceChapterId), `${this.baseUrl}/`);
            const sourceUrl = new URL(this.baseUrl);
            if (chapterUrl.origin !== sourceUrl.origin)
                return false;
            const workSlug = decodeURIComponent(String(sourceWorkId || ''))
                .trim()
                .replace(/^\/+|\/+$/g, '')
                .toLocaleLowerCase();
            if (!workSlug || workSlug.includes('/'))
                return false;
            const path = decodeURIComponent(chapterUrl.pathname)
                .replace(/\/+/g, '/')
                .toLocaleLowerCase();
            // `baseUrl` may itself be hosted under a stable WordPress subdirectory
            // (for example /bruxonas).  Compare the chapter path against that
            // normalized base path as well as the Madara manga route; otherwise a
            // legitimate /subpath/manga/work/chapter URL looks like a sidebar link
            // and silently leaves the work with an empty manifest.
            const basePath = decodeURIComponent(sourceUrl.pathname)
                .replace(/\/+/g, '/')
                .replace(/^\/+|\/+$/g, '')
                .toLocaleLowerCase();
            const expectedPrefix = `/${basePath ? `${basePath}/` : ''}${this.mangaSubString.toLocaleLowerCase()}/${workSlug}/`;
            return path.startsWith(expectedPrefix);
        }
        catch {
            return false;
        }
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = cursor ? Math.max(1, parseInt(cursor, 10)) : 1;
        let html = '';
        try {
            // 1. Primary: Madara AJAX load more
            html = await this.fetchHtml(`${this.baseUrl}/wp-admin/admin-ajax.php`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                    'X-Requested-With': 'XMLHttpRequest',
                    Referer: `${this.baseUrl}/${this.mangaSubString}/`,
                },
                body: `action=madara_load_more&page=${page - 1}&template=madara-core%2Fcontent%2Fcontent-archive&vars%5Bpaged%5D=1&vars%5Btemplate%5D=archive&vars%5Bposts_per_page%5D=24&vars%5Bpost_type%5D=wp-manga&vars%5Bpost_status%5D=publish`,
            });
        }
        catch { }
        if (!html || html.trim() === '0' || html.trim().length < 50) {
            // 2. Fallback: standard pagination
            const pageUrl = page === 1 ? `${this.baseUrl}/${this.mangaSubString}/` : `${this.baseUrl}/${this.mangaSubString}/page/${page}/`;
            try {
                html = await this.fetchHtml(pageUrl);
            }
            catch (err) {
                if (page > 1 && /\b404\b/.test(String(err?.message || ''))) {
                    return { works: [], nextCursor: null };
                }
                throw err;
            }
        }
        const works = [];
        const seenSlugs = new Set();
        const regex = new RegExp(`href="([^"]*(?:\\/${this.mangaSubString}\\/|\\/obra\\/|\\/projeto\\/)([^"\\/?#]+)\\/?)"[^>]*>([^<]+)?`, 'gi');
        let match;
        while ((match = regex.exec(html)) !== null) {
            const fullLink = match[1];
            const rawSlug = match[2].trim();
            if (!rawSlug || rawSlug === this.mangaSubString || rawSlug === 'feed' || rawSlug === 'page' || rawSlug === 'order' || seenSlugs.has(rawSlug))
                continue;
            seenSlugs.add(rawSlug);
            const title = this.extractCardTitle(html, match, rawSlug);
            const chunkStart = Math.max(0, match.index - 500);
            const chunkEnd = Math.min(html.length, match.index + 500);
            const chunk = html.slice(chunkStart, chunkEnd);
            // Robust cover extraction: prioritize lazy-load data attributes, ignore theme placeholders
            let coverUrl = null;
            const isPlaceholder = (u) => /dflazy|placeholder|1x1|spacer|blank|\.svg/i.test(u);
            const dataSrcMatch = (chunk.match(/data-(?:src|full-url|lazy-src|orig-file)=["']([^"']+)["']/i) || [])[1];
            if (dataSrcMatch && !isPlaceholder(dataSrcMatch)) {
                coverUrl = dataSrcMatch.trim();
            }
            else {
                const srcMatch = (chunk.match(/<img[^>]+src=["']([^"']+)["']/i) || [])[1];
                if (srcMatch && !isPlaceholder(srcMatch)) {
                    coverUrl = srcMatch.trim();
                }
            }
            if (coverUrl && coverUrl.startsWith('//'))
                coverUrl = `https:${coverUrl}`;
            works.push({
                sourceWorkId: rawSlug,
                slug: slugify(rawSlug),
                title,
                coverUrl,
                updatedAt: new Date().toISOString(),
            });
        }
        const hasNextPage = works.length >= 10;
        return {
            works,
            nextCursor: hasNextPage ? String(page + 1) : null,
        };
    }
    parseWorkDetails(sourceWorkId, html) {
        // Title
        const titleMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) ||
            html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);
        let title = sourceWorkId;
        if (titleMatch) {
            const cleanedTitleHtml = titleMatch[1].replace(/<span[^>]*class="[^"]*manga-title-badges[^"]*"[^>]*>[\s\S]*?<\/span>/gi, ' ');
            title = stripHtml(cleanedTitleHtml).replace(/^Manga\s*-\s*/i, '').trim();
        }
        // Cover: Prioritize data-src in summary_image, fallback to og:image/twitter:image, fallback to non-placeholder src
        const isPlaceholder = (u) => /dflazy|placeholder|1x1|spacer|blank|\.svg/i.test(u);
        const summaryBlock = (html.match(/class="[^"]*summary_image[^"]*"[\s\S]*?<\/div>/i) || [])[0] || '';
        let coverUrl = null;
        if (summaryBlock) {
            const dataSrc = (summaryBlock.match(/data-(?:src|full-url|lazy-src|orig-file)=["']([^"']+)["']/i) || [])[1];
            if (dataSrc && !isPlaceholder(dataSrc)) {
                coverUrl = dataSrc.trim();
            }
        }
        if (!coverUrl) {
            const ogMatch = (html.match(/<meta\s+(?:property="og:image"|name="twitter:image")\s+content="([^"]+)"/i) ||
                html.match(/content="([^"]+)"\s+(?:property="og:image"|name="twitter:image")/i) || [])[1];
            if (ogMatch && !isPlaceholder(ogMatch)) {
                coverUrl = ogMatch.trim();
            }
        }
        if (!coverUrl && summaryBlock) {
            const srcMatch = (summaryBlock.match(/<img[^>]+src=["']([^"']+)["']/i) || [])[1];
            if (srcMatch && !isPlaceholder(srcMatch)) {
                coverUrl = srcMatch.trim();
            }
        }
        if (coverUrl && coverUrl.startsWith('//'))
            coverUrl = `https:${coverUrl}`;
        // Synopsis
        const synopsisMatch = html.match(/class="[^"]*(?:summary__content|description-summary|manga-excerpt)[^"]*"[\s\S]*?<p>([\s\S]*?)<\/p>/i) ||
            html.match(/<meta\s+property="og:description"\s+content="([^"]+)"/i);
        const synopsis = synopsisMatch ? stripHtml(synopsisMatch[1]) : undefined;
        // Author
        const authorMatch = html.match(/class="[^"]*author-content[^"]*"[\s\S]*?<a[^>]*>([^<]+)<\/a>/i) ||
            html.match(/<span[^>]*class="[^"]*attr-label[^"]*"[^>]*>\s*AUTOR(?:ES)?\s*<\/span>\s*<span[^>]*class="[^"]*attr-value[^"]*"[^>]*>([^<]+)<\/span>/i);
        const author = authorMatch && !/^[-—]+$/.test(authorMatch[1].trim()) ? stripHtml(authorMatch[1]) : undefined;
        // Artist
        const artistMatch = html.match(/class="[^"]*artist-content[^"]*"[\s\S]*?<a[^>]*>([^<]+)<\/a>/i) ||
            html.match(/<span[^>]*class="[^"]*attr-label[^"]*"[^>]*>\s*ARTISTAS?\s*<\/span>\s*<span[^>]*class="[^"]*attr-value[^"]*"[^>]*>([^<]+)<\/span>/i);
        const artist = artistMatch && !/^[-—]+$/.test(artistMatch[1].trim()) ? stripHtml(artistMatch[1]) : undefined;
        // Status
        let status = 'UNKNOWN';
        if (/completo|completed|finalizado/i.test(html)) {
            status = 'COMPLETED';
        }
        else if (/hiato|hiatus/i.test(html)) {
            status = 'HIATUS';
        }
        else if (/cancelado|cancelled/i.test(html)) {
            status = 'CANCELLED';
        }
        // Genres — scope to work metadata container (never global <nav>/<header> menus)
        const genresBlockMatch = html.match(/<div[^>]*class="[^"]*\bgenres-content\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
            html.match(/<div[^>]*class="[^"]*\bpost-content_item\b[^"]*"[^>]*>[\s\S]*?<(?:div|h[1-6]|span)[^>]*class="[^"]*summary-heading[^"]*"[^>]*>[\s\S]{0,120}(?:G[êe]nero|Genres?|Categorias?)[\s\S]*?<div[^>]*class="[^"]*summary-content[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
        const genreHtmlScope = genresBlockMatch
            ? genresBlockMatch[1]
            : html
                .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ')
                .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, ' ')
                .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, ' ');
        const genreMatches = Array.from(genreHtmlScope.matchAll(/href="[^"]*(?:\/manga-genre\/|\/genero\/)[^"]*"[^>]*>([^<]+)<\/a>/gi));
        const genres = genreMatches.map((m) => stripHtml(m[1])).filter(Boolean);
        // Alternative Titles
        let alternativeTitles = [];
        const altRegex = /(?:outro\(s\)\s*nome\(s\)|outros?\s+nomes?|t[ií]tulo\(s\)\s*alternativ[ao]\(s\)|t[ií]tulos?\s+alternativ[ao]s?|nome\(s\)\s*alternativ[ao]\(s\)|nomes?\s+alternativ[ao]s?|nomes?\s+associados?|associados?|alternativ[ao]s?|t[ií]tulos?\s+originais?|t[ií]tulo\s+original|nome\s+original|sin[oô]nimos?|alternative\s*(?:titles?|names?)?|alt\s*names?|other\s*names?)[^<]*<\/(?:h[1-6]|div|span|strong|b|p)>[\s\S]*?<(?:div|span)[^>]*class="[^"]*(?:summary-content|attr-value)[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/i;
        const fallbackAltRegex = /(?:outro\(s\)\s*nome\(s\)|outros?\s+nomes?|t[ií]tulo\(s\)\s*alternativ[ao]\(s\)|t[ií]tulos?\s+alternativ[ao]s?|nome\(s\)\s*alternativ[ao]\(s\)|nomes?\s+alternativ[ao]s?|nomes?\s+associados?|associados?|alternativ[ao]s?|t[ií]tulos?\s+originais?|t[ií]tulo\s+original|nome\s+original|sin[oô]nimos?|alternative\s*(?:titles?|names?)?|alt\s*names?|other\s*names?)\s*:\s*([^<\n\r]+)/i;
        const altMatch = html.match(altRegex) || html.match(fallbackAltRegex);
        if (altMatch) {
            const normalizedRaw = altMatch[1].replace(/<br\s*\/?>/gi, '\n');
            const rawAlt = stripHtml(normalizedRaw);
            const lines = rawAlt.includes('\n')
                ? rawAlt.split(/[\r\n]+/)
                : rawAlt.includes(';')
                    ? rawAlt.split(/;+/)
                    : rawAlt.includes(' / ')
                        ? rawAlt.split(/\s+\/\s+/)
                        : [rawAlt];
            alternativeTitles = lines.map(s => decodeHtmlEntities(stripHtml(s).trim())).filter(s => s.length >= 1 && !/^(?:n\/a|none|sem\s+t[ií]tulo|-)$/i.test(s));
        }
        const isExplicitAdultHtml = /class="[^"]*\b(?:manga-title-badges\s+adult|adult-badge|badge-18|nsfw-badge)\b[^"]*"/i.test(html) ||
            /class="[^"]*summary-heading[^"]*"[\s\S]{0,120}(?:Classifica[çc][ãa]o|Age\s*Rating|Conte[úu]do\s*Adulto)[\s\S]{0,200}(?:\+18|18\+|ADULTO|NSFW|ADULT)/i.test(html);
        return {
            sourceWorkId,
            slug: slugify(sourceWorkId),
            title: decodeHtmlEntities(title),
            coverUrl,
            synopsis,
            author,
            artist,
            status,
            ageRating: isExplicitAdultHtml ? 18 : undefined,
            genres: genres.length > 0 ? Array.from(new Set(genres)) : undefined,
            alternativeTitles: alternativeTitles.length > 0 ? alternativeTitles : undefined,
            raw: isExplicitAdultHtml ? { adult_badge: true } : undefined,
        };
    }
    extractOwnedUrls(rawMatches, sourceWorkId, seen, ignoredCount) {
        const owned = [];
        for (let chapUrl of rawMatches) {
            chapUrl = chapUrl.trim();
            if (!chapUrl || seen.has(chapUrl))
                continue;
            const relativeOrFull = chapUrl.startsWith('http')
                ? chapUrl
                : `${this.baseUrl}${chapUrl.startsWith('/') ? '' : '/'}${chapUrl}`;
            if (!this.isChapterOwnedByWork(sourceWorkId, relativeOrFull)) {
                ignoredCount.count++;
                continue;
            }
            seen.add(chapUrl);
            owned.push(relativeOrFull);
        }
        return owned;
    }
    async extractChaptersFromHtml(sourceWorkId, workUrl, html, signal) {
        const ignoredStats = { count: 0 };
        const seenRaw = new Set();
        const wpMangaChapterRegex = /<li[^>]*class="[^"]*wp-manga-chapter[^"]*"[\s\S]*?<a[^>]+href="([^"]+)"/gi;
        // 1. Standard wp-manga-chapter list items scoped to this work
        let ownedChapterUrls = this.extractOwnedUrls(Array.from(html.matchAll(wpMangaChapterRegex)).map((m) => m[1]), sourceWorkId, seenRaw, ignoredStats);
        let ajaxError = null;
        let modernAjaxSucceeded = false;
        // 2. Modern Madara AJAX endpoint: /ajax/chapters/ BEFORE broad HTML href scan
        // so sidebar/header chapter links cannot short-circuit AJAX chapter loading.
        if (ownedChapterUrls.length === 0) {
            try {
                const ajaxHtml = await this.fetchHtml(`${workUrl}ajax/chapters/`, {
                    method: 'POST', signal,
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                        Referer: workUrl,
                    },
                });
                modernAjaxSucceeded = true;
                ownedChapterUrls = this.extractOwnedUrls(Array.from(ajaxHtml.matchAll(wpMangaChapterRegex)).map((m) => m[1]), sourceWorkId, seenRaw, ignoredStats);
                if (ownedChapterUrls.length === 0) {
                    ownedChapterUrls = this.extractOwnedUrls(Array.from(ajaxHtml.matchAll(/href="([^"]*(?:\/capitulo|\/cap-|\/ch-|\/chapter)[^"]*)"/gi)).map((m) => m[1]), sourceWorkId, seenRaw, ignoredStats);
                }
            }
            catch (error) {
                if (signal?.aborted)
                    throw error;
                ajaxError = error;
            }
        }
        // 3. Fallback to general owned chapter path matching on work HTML (strip nav/header/footer noise)
        if (ownedChapterUrls.length === 0) {
            const mainScope = html
                .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ')
                .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, ' ')
                .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, ' ');
            ownedChapterUrls = this.extractOwnedUrls(Array.from(mainScope.matchAll(/href="([^"]*(?:\/capitulo|\/cap-|\/ch-|\/chapter)[^"]*)"/gi)).map((m) => m[1]), sourceWorkId, seenRaw, ignoredStats);
        }
        // 4. Legacy Madara AJAX endpoint: /wp-admin/admin-ajax.php (only when explicit chapter holder/bookmark post ID exists)
        if (ownedChapterUrls.length === 0 && !modernAjaxSucceeded) {
            const postIdMatch = html.match(/id="manga-chapters-holder"\s+data-id="(\d+)"/i) ||
                html.match(/class="[^"]*wp-manga-action-button[^"]*"[^>]*data-post="(\d+)"/i);
            if (postIdMatch) {
                try {
                    const ajaxHtml = await this.fetchHtml(`${this.baseUrl}/wp-admin/admin-ajax.php`, {
                        method: 'POST', signal,
                        headers: {
                            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                            'X-Requested-With': 'XMLHttpRequest',
                            Referer: workUrl,
                        },
                        body: `action=manga_get_chapters&manga=${postIdMatch[1]}`,
                    });
                    ownedChapterUrls = this.extractOwnedUrls(Array.from(ajaxHtml.matchAll(wpMangaChapterRegex)).map((m) => m[1]), sourceWorkId, seenRaw, ignoredStats);
                    if (ownedChapterUrls.length === 0) {
                        ownedChapterUrls = this.extractOwnedUrls(Array.from(ajaxHtml.matchAll(/href="([^"]*(?:\/capitulo|\/cap-|\/ch-|\/chapter)[^"]*)"/gi)).map((m) => m[1]), sourceWorkId, seenRaw, ignoredStats);
                    }
                }
                catch (error) {
                    if (signal?.aborted)
                        throw error;
                    const msg = String(error?.message || '');
                    // Deprecated admin-ajax chapter endpoint commonly returns HTTP 400 on newer themes; treat 400 as empty.
                    if (!/\bHTTP 400\b/i.test(msg)) {
                        ajaxError = error;
                    }
                }
            }
        }
        if (!ownedChapterUrls.length && ajaxError && !modernAjaxSucceeded)
            throw ajaxError;
        if (ignoredStats.count > 0) {
            this.logger.debug('Ignored chapter URLs outside source work scope', {
                sourceWorkId,
                ignoredCount: ignoredStats.count,
            });
        }
        const chapters = ownedChapterUrls.map((relativeOrFull) => {
            const num = extractChapterNumber(relativeOrFull);
            return {
                sourceChapterId: relativeOrFull,
                number: num,
                title: `Capítulo ${num}`,
            };
        });
        chapters.sort((a, b) => a.number - b.number);
        return chapters;
    }
    async fetchWorkDetails(sourceWorkId) {
        const workUrl = `${this.baseUrl}/${this.mangaSubString}/${sourceWorkId}/`;
        return this.parseWorkDetails(sourceWorkId, await this.fetchHtml(workUrl));
    }
    /**
     * Madara puts the work metadata and the initial chapter list in the same
     * HTML document. A sync previously fetched that document once per value,
     * serializing two identical source reads through the catalog lane.
     */
    async fetchWorkSnapshot(sourceWorkId, signal) {
        const workUrl = `${this.baseUrl}/${this.mangaSubString}/${sourceWorkId}/`;
        const html = await this.fetchHtml(workUrl, { signal });
        return {
            details: this.parseWorkDetails(sourceWorkId, html),
            chapters: await this.extractChaptersFromHtml(sourceWorkId, workUrl, html, signal),
        };
    }
    async fetchChapters(sourceWorkId) {
        const workUrl = `${this.baseUrl}/${this.mangaSubString}/${sourceWorkId}/`;
        return this.extractChaptersFromHtml(sourceWorkId, workUrl, await this.fetchHtml(workUrl));
    }
    async fetchChapterPages(sourceChapterId, _chapterNumber) {
        const chapterUrl = this.normalizeChapterUrl(sourceChapterId);
        const html = await this.fetchHtml(chapterUrl);
        // 0. Detect text novel chapters disguised as manga
        // In WordPress Madara, web novel chapters render text in reading-content/text-left
        // with decorative mascots/banners and zero manga page images.
        const isProseNovel = /class="[^"]*(?:text-left|reading-text|reading-content-text)[^"]*"|reading-content[\s\S]*?<p>[^<]{100,}<\/p>/i.test(html)
            && !/wp-manga-chapter-img/i.test(html);
        if (isProseNovel) {
            this.logger.warn('Skipping novel chapter without comic pages', { sourceChapterId });
            throw new Error('CHAPTER_CONTENT_INVALID_PLACEHOLDER: prose novel chapter without comic pages');
        }
        // Madara's paged reader renders only its first image in HTML. The complete
        // chapter is a JSON array; sidebar thumbnails must never become chapter pages.
        const pagedManifest = html.match(/\b(?:var|let|const)\s+chapter_preloaded_images\s*=\s*(\[[\s\S]*?\])\s*(?=[,;])/i);
        if (pagedManifest) {
            const urls = JSON.parse(pagedManifest[1]);
            if (!Array.isArray(urls) || urls.length === 0 || urls.some(url => typeof url !== 'string')) {
                throw new Error('Invalid paged chapter image manifest');
            }
            return [...new Set(urls.map(raw => {
                    const url = new URL(raw, chapterUrl);
                    if (!['https:', 'http:'].includes(url.protocol))
                        throw new Error('Invalid chapter image URL');
                    return url.href;
                }))];
        }
        // Extract all img tags
        const imgTags = html.match(/<img[^>]+>/gi) || [];
        const hasWpMangaImg = imgTags.some((tag) => /wp-manga-chapter-img/i.test(tag));
        const seen = new Set();
        const pages = [];
        for (const tag of imgTags) {
            if (hasWpMangaImg) {
                if (!/wp-manga-chapter-img/i.test(tag))
                    continue;
            }
            else {
                if (!/wp-manga-chapter-img|page-break|chapter-image/i.test(tag) &&
                    !/wp-content\/uploads\/WP-manga\/data\//i.test(tag)) {
                    continue;
                }
            }
            // Priority: data-lzl-src -> data-lazy-src -> data-src -> data-full-url -> data-orig-src -> src
            const dataLzl = (tag.match(/data-lzl-src=["']([^"']+)["']/i) || [])[1];
            const dataLazy = (tag.match(/data-lazy-src=["']([^"']+)["']/i) || [])[1];
            const dataSrc = (tag.match(/data-src=["']([^"']+)["']/i) || [])[1];
            const dataFull = (tag.match(/data-full-url=["']([^"']+)["']/i) || [])[1];
            const dataOrig = (tag.match(/data-orig-src=["']([^"']+)["']/i) || [])[1];
            const rawSrc = (tag.match(/src=["']([^"']+)["']/i) || [])[1];
            let candidate = (dataLzl || dataLazy || dataSrc || dataFull || dataOrig || rawSrc || '').trim();
            if (!candidate)
                continue;
            // Avoid base64 data URIs or generic placeholders
            if (candidate.startsWith('data:') || /dflazy|placeholder|loading/i.test(candidate)) {
                const fallbacks = [dataLzl, dataLazy, dataSrc, dataFull, dataOrig, rawSrc];
                const validFallback = fallbacks.find((u) => u && !u.startsWith('data:') && !/dflazy|placeholder|loading/i.test(u));
                if (validFallback) {
                    candidate = validFallback.trim();
                }
                else {
                    continue;
                }
            }
            const filename = candidate.split('/').pop()?.split('?')[0] || '';
            if (/(?:^|[_\-.])(logo|avatar|icon|banner|ads|advert|discord|telegram|capa|thumb|thun|fechar|loading|credit|escolhida|AddText|Blog|cachorrinhocapa|doacao|recrutamento)(?:[_\-.]|$)/i.test(filename))
                continue;
            if (/-\d+x\d+\.(?:jpe?g|png|webp|avif)/i.test(filename))
                continue;
            if (candidate.startsWith('//'))
                candidate = `https:${candidate}`;
            else if (candidate.startsWith('/'))
                candidate = `${this.baseUrl}${candidate}`;
            if (seen.has(candidate))
                continue;
            seen.add(candidate);
            pages.push(candidate);
        }
        if (pages.length === 0) {
            if (/class="[^"]*\bmaintenance\b[^"]*"|site em manuten[cç][aã]o|wp-content\/plugins\/maintenance/i.test(html)) {
                throw new Error('SOURCE_MAINTENANCE_BLOCKED: Site em manutenção');
            }
            if (/id=["']secure-manga-reader["']|gatekeeper\.php|wp-manga-chapter-images-protection|plugin\.obf\.js/i.test(html)) {
                throw new Error('CLIENT_SIDE_ANTI_SCRAPE_BLOCKED: Encrypted/protected chapter reader (no bypass)');
            }
        }
        return pages;
    }
    extractCardTitle(html, match, rawSlug) {
        const inlineText = stripHtml(match[3] || '').replace(/[<>]/g, '').trim();
        if (inlineText && inlineText.toLowerCase() !== 'feed' && !/^(?:design[_\s-]*sem[_\s-]*nome)$/i.test(inlineText)) {
            return inlineText;
        }
        const escapedSlug = rawSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const windowStart = Math.max(0, match.index - 400);
        const windowEnd = Math.min(html.length, match.index + 2000);
        const wideChunk = html.slice(windowStart, windowEnd);
        // Prefer heading links specifically pointing to this work slug so long srcset
        // attributes never cause title truncation or bleed into adjacent cards.
        const slugHeadingMatch = wideChunk.match(new RegExp(`class="[^"]*post-title[^"]*"[^>]*>[\\s\\S]{0,200}<a[^>]*href="[^"]*\\/${escapedSlug}\\/?"[^>]*>([^<]+)<\\/a>`, 'i')) ||
            wideChunk.match(new RegExp(`<h[1-6][^>]*>[\\s\\S]{0,160}<a[^>]*href="[^"]*\\/${escapedSlug}\\/?"[^>]*>([^<]+)<\\/a>`, 'i'));
        if (slugHeadingMatch?.[1]?.trim()) {
            return decodeHtmlEntities(slugHeadingMatch[1].trim());
        }
        const linkTitleMatch = match[0].match(/\btitle="([^"]+)"/i);
        if (linkTitleMatch?.[1]?.trim()) {
            return decodeHtmlEntities(linkTitleMatch[1].trim());
        }
        const localChunk = html.slice(match.index, Math.min(html.length, match.index + 900));
        const localPostTitle = localChunk.match(/class="[^"]*post-title[^"]*"[^>]*>[\s\S]*?<a[^>]*>([^<]+)<\/a>/i) ||
            localChunk.match(/<h[345][^>]*>[\s\S]*?<a[^>]*>([^<]+)<\/a>/i);
        if (localPostTitle?.[1]?.trim()) {
            return decodeHtmlEntities(localPostTitle[1].trim());
        }
        const altMatch = localChunk.match(/\balt="([^"]+)"/i);
        const altText = altMatch?.[1] ? decodeHtmlEntities(altMatch[1].trim()) : '';
        if (altText &&
            !/^(?:design[_\s-]*sem[_\s-]*nome|capa|cover|thumb|thumbnail|image|img|\d+)$/i.test(altText)) {
            return altText;
        }
        return rawSlug;
    }
    async searchWorks(query) {
        const url = `${this.baseUrl}/?s=${encodeURIComponent(query)}&post_type=wp-manga`;
        const html = await this.fetchHtml(url);
        const bySlug = new Map();
        const regex = new RegExp(`href="([^"]*(?:\\/${this.mangaSubString}\\/|\\/obra\\/|\\/projeto\\/)([^"\\/?#]+)\\/?)"[^>]*>([^<]+)?`, 'gi');
        let match;
        while ((match = regex.exec(html)) !== null) {
            const rawSlug = match[2].trim();
            if (!rawSlug || rawSlug === this.mangaSubString || rawSlug === 'feed' || rawSlug === 'page' || rawSlug === 'order')
                continue;
            const title = this.extractCardTitle(html, match, rawSlug);
            const chunkStart = Math.max(0, match.index - 500);
            const chunkEnd = Math.min(html.length, match.index + 500);
            const chunk = html.slice(chunkStart, chunkEnd);
            if (title.toLowerCase() === 'feed')
                continue;
            const existing = bySlug.get(rawSlug);
            if (!existing || (existing.title === rawSlug && title !== rawSlug)) {
                bySlug.set(rawSlug, {
                    sourceWorkId: rawSlug,
                    slug: slugify(rawSlug),
                    title,
                });
            }
        }
        return Array.from(bySlug.values());
    }
    getImageHeaders(url) {
        return {
            Referer: `${this.baseUrl}/`,
            'User-Agent': this.headers['User-Agent'],
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        };
    }
}
