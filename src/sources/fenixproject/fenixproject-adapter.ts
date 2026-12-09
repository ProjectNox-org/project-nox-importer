import { HostRateLimiter } from '../../core/rate-limiter.js';
import { HtmlSourceBase } from '../common/html-source-base.js';
import {
  decodeHtmlEntities,
  normalizeWorkStatus,
  parseChapterDisplayAndNumber,
  parseFlexibleDate,
  stripHtml,
} from '../common/html-utils.js';
import { SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';

export class FenixProjectAdapter extends HtmlSourceBase {
  constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch) {
    super(
      { id: 'fenixproject', name: 'Fenix Project', baseUrl: 'https://fenixproject.website', rateLimitRps: 2.0 },
      rateLimiter,
      transport,
    );
  }

  get probeUrl(): string {
    return `${this.baseUrl}/manhwas?pagina=1`;
  }

  get admissionProbe() {
    return { url: this.probeUrl, headers: this.headers, expectedType: 'html' as const, usableHtmlMarker: /works-grid|\/manga\//i };
  }

  private parseListing(html: string): { works: SourceWorkSummary[]; hasNext: boolean } {
    const works: SourceWorkSummary[] = [];
    const seen = new Set<string>();
    const cardRe = /<a\b[^>]*href=["'](\/manga\/([^"'/?#]+)\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
    for (const m of html.matchAll(cardRe)) {
      const slug = m[2].trim();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      const inner = m[3];
      const title = stripHtml(inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)?.[1] || '')
        || decodeHtmlEntities(inner.match(/\balt=["']([^"']+)["']/i)?.[1] || '').trim()
        || slug;
      const img = inner.match(/<img[^>]+src=["']([^"']+)["']/i)?.[1];
      works.push({
        sourceWorkId: slug,
        title,
        slug,
        coverUrl: img ? this.absUrl(decodeHtmlEntities(img)) : null,
      });
    }
    const hasNext = /rel=["']next["']/i.test(html);
    return { works, hasNext };
  }

  async fetchUpdatedWorks(
    cursor?: string | null,
    _options?: { mode?: 'bootstrap' | 'maintenance' },
  ): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }> {
    const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
    const html = await this.fetchText(`${this.baseUrl}/manhwas?pagina=${page}`);
    const { works, hasNext } = this.parseListing(html);
    return { works, nextCursor: hasNext && works.length > 0 ? String(page + 1) : null };
  }

  async fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot> {
    const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '');
    const html = await this.fetchText(`${this.baseUrl}/manga/${encodeURIComponent(slug)}`);

    const title = stripHtml(html.match(/<main[\s\S]*?<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') || slug;
    const cover = html.match(/<main[\s\S]*?<img[^>]+alt=["'][^"']+["'][^>]+src=["']([^"']+)["']/i)?.[1];
    const fields = new Map<string, string>();
    for (const dm of html.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi)) {
      fields.set(stripHtml(dm[1]), stripHtml(dm[2]));
    }
    const synopsis = stripHtml(html.match(/<h2[^>]*>\s*Sinopse\s*<\/h2>\s*<[^>]+>([\s\S]*?)<\/(?:p|div)>/i)?.[1] || '') || undefined;
    const genres = [...new Set(
      [...html.matchAll(/href=["'][^"']*genero=[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)]
        .map((m) => stripHtml(m[1]))
        .filter(Boolean),
    )];

    const details: SourceWorkDetails = {
      sourceWorkId: slug,
      title,
      slug,
      coverUrl: cover ? this.absUrl(decodeHtmlEntities(cover)) : null,
      synopsis,
      author: fields.get('Autor') && fields.get('Autor') !== '—' ? fields.get('Autor') : undefined,
      artist: fields.get('Artista') && fields.get('Artista') !== '—' ? fields.get('Artista') : undefined,
      status: normalizeWorkStatus(fields.get('Status')),
      language: 'pt-BR',
      genres: genres.length ? genres : undefined,
    };

    const chapters: SourceChapterSummary[] = [];
    const seen = new Set<string>();
    const cardRe = /id=["']chapter-card-[^"']+["'][\s\S]*?href=["']([^"']*\/capitulo-[^"'?#]+)["'][\s\S]*?(?:<\/a>|<\/div>)/gi;
    const cardLinks = [...html.matchAll(/href=["']([^"']*\/capitulo-[^"'?#]+)["']/gi)].map((m) => m[1]);
    let fullLinks = [...new Set(cardLinks)];

    if (fullLinks.length >= 10 && fullLinks[0]) {
      try {
        const chHtml = await this.fetchText(this.absUrl(fullLinks[0]));
        const selectBlock = chHtml.match(/id=["']chapter-select-top["'][\s\S]*?<\/div>/i)?.[0] || '';
        const allFromSelect = [...selectBlock.matchAll(/href=["']([^"']*\/capitulo-[^"'?#]+)["']/gi)].map((m) => m[1]);
        if (allFromSelect.length > fullLinks.length) fullLinks = [...new Set(allFromSelect)];
      } catch {}
    }

    for (const href of fullLinks) {
      if (seen.has(href)) continue;
      seen.add(href);
      const { displayNumber, number } = parseChapterDisplayAndNumber(undefined, href);
      chapters.push({
        sourceChapterId: href,
        displayNumber,
        number,
        title: `Capítulo ${displayNumber}`,
      });
    }
    chapters.sort((a, b) => a.number - b.number);
    return { details, chapters };
  }

  isChapterOwnedByWork(sourceWorkId: string, sourceChapterId: string): boolean {
    const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '').toLowerCase();
    return sourceChapterId.toLowerCase().includes(`/manga/${slug}/`);
  }

  async fetchChapterPages(sourceChapterId: string): Promise<string[]> {
    const html = await this.fetchText(this.absUrl(sourceChapterId));
    const pages: string[] = [];
    const main = html.match(/<main\b[\s\S]*?<\/main>/i)?.[0] || html;
    // Prefer explicit reader container (#reader-pages / data-page) so cover/group
    // thumbnails in the page header/sidebar (e.g. /storage/derivadas/.../142.webp)
    // are never mistaken for chapter pages when a chapter has no reader images.
    const readerStart = main.search(/<div\b[^>]*id=["']reader-pages["'][^>]*>/i);
    const scope = readerStart >= 0 ? main.slice(readerStart) : main;
    for (const m of scope.matchAll(/<img\b[^>]*>/gi)) {
      const tag = m[0];
      if (/\brounded-full\b/i.test(tag)) continue;
      const srcMatch = tag.match(/\b(?:data-src|src)=["']([^"']+\.(?:webp|jpe?g|png|avif)[^"']*)["']/i);
      if (!srcMatch?.[1]) continue;
      const abs = this.absUrl(decodeHtmlEntities(srcMatch[1]));
      if (!abs || /logo|avatar|icon|cover/i.test(abs)) continue;
      if (/\/storage\/derivadas\/[^/]+\/(?:40|80|120|142|160|180|200|240|300)\.(?:webp|jpe?g|png|avif)(?:\?|$)/i.test(abs)) {
        continue;
      }
      if (!pages.includes(abs)) pages.push(abs);
    }
    return pages;
  }

  async searchWorks(query: string): Promise<SourceWorkSummary[]> {
    const html = await this.fetchText(`${this.baseUrl}/pesquisar?q=${encodeURIComponent(query.trim())}&pagina=1`);
    return this.parseListing(html).works;
  }
}
