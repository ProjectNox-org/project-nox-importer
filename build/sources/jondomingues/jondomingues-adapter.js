import { WpGalleryAdapter } from '../common/wpgallery-adapter.js';
import { decodeHtmlEntities } from '../common/html-utils.js';
const IGNORE_IMG_KEYWORDS = [
    'logo', 'avatar', 'icon', 'banner', 'whatsapp', 'instagram', 'twitter', 'facebook',
    'telegram', 'discord', 'tiktok', 'youtube', 'twitch', 'pinterest', 'badge', 'button',
    'btn', 'spinner', 'loader', 'placeholder', '(?:^|[/._-])ads?(?:[/._-]|$)', 'promo', 'sponsor',
    'footer', 'header', 'sidebar', 'widget', 'gravatar', 'capa', 'thumb',
];
function cleanJonTitle(raw) {
    return raw
        .replace(/\s*[–-]\s*Ler Online e Download.*$/i, '')
        .replace(/\s*-\s*Jon Domingues.*$/i, '')
        .trim();
}
/**
 * Jon Domingues (WordPress REST API + reader-link fallback).
 * General comics (DC/Marvel/Vertigo/etc. in PT-BR), not adult-only.
 */
export class JonDominguesAdapter extends WpGalleryAdapter {
    constructor(rateLimiter, transport) {
        super({
            id: 'jondomingues',
            name: 'Jon Domingues',
            baseUrl: 'https://jondomingues.com',
            rateLimitRps: 2.0,
            titleCleaner: cleanJonTitle,
            ignoreImageUrlRegex: new RegExp(IGNORE_IMG_KEYWORDS.join('|'), 'i'),
        }, rateLimiter, transport);
    }
    async fetchChapterPages(sourceChapterId) {
        const pages = await super.fetchChapterPages(sourceChapterId);
        if (pages.length > 0)
            return pages;
        const [, link] = sourceChapterId.split('|');
        if (!link)
            return [];
        try {
            const html = await this.fetchHtml(link);
            const lerOnlineMatch = html.match(/<a[^>]+href=["']([^"']+)["'][^>]*>[^<]*ler\s+online[^<]*<\/a>/i) ||
                html.match(/<a[^>]+href=["']([^"']*(?:\/ler-|\/ler_|\/ler\/)[^"']+)["']/i);
            if (!lerOnlineMatch?.[1])
                return [];
            const readerUrl = new URL(decodeHtmlEntities(lerOnlineMatch[1]), `${this.baseUrl}/`).toString();
            const readerHtml = await this.fetchHtml(readerUrl);
            const result = [];
            for (const m of readerHtml.matchAll(/<img[^>]+(?:data-lazy-src|data-src|src)=["']([^"']+)["']/gi)) {
                const raw = decodeHtmlEntities(m[1]).trim();
                const abs = raw.startsWith('//') ? `https:${raw}` : raw.startsWith('/') ? `${this.baseUrl}${raw}` : raw;
                if (!/wp-content\/uploads/i.test(abs))
                    continue;
                if (this.ignoreImageUrlRegex?.test(abs))
                    continue;
                if (!result.includes(abs))
                    result.push(abs);
            }
            return result;
        }
        catch {
            return [];
        }
    }
}
