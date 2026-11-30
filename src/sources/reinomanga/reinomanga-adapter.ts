import { HostRateLimiter } from '../../core/rate-limiter.js';
import { HtmlSourceBase } from '../common/html-source-base.js';
import {
  decodeHtmlEntities,
  normalizeWorkStatus,
  parseChapterDisplayAndNumber,
  parseFlexibleDate,
  slugify,
  stripHtml,
} from '../common/html-utils.js';
import { SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';

export class ReinoMangaAdapter extends HtmlSourceBase {
  constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch) {
    super(
      { id: 'reinomanga', name: 'Reino Mangá', baseUrl: 'https://reinomanga.com.br', rateLimitRps: 2.0 },
      rateLimiter,
      transport,
    );
  }

  get probeUrl(): string {
    return `${this.baseUrl}/catalogo/?ordem=updated-desc`;
  }

  get admissionProbe() {
    return { url: this.probeUrl, headers: this.headers, expectedType: 'html' as const, usableHtmlMarker: /\/manga\//i };
  }

  private parseCatalog(html: string): { works: SourceWorkSummary[]; hasNext: boolean } {
    const works: SourceWorkSummary[] = [];
    const seen = new Set<string>();
    const cardRe = /<a\b[^>]*href=["'](\/manga\/([^"'/?#]+)\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
    for (const m of html.matchAll(cardRe)) {
      const slug = m[2].trim();
      if (!slug || seen.has(slug)) continue;
      const inner = m[3];
      const titleMatch = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
      if (!titleMatch) continue;
      seen.add(slug);
      const title = stripHtml(titleMatch[1]);
      const imgMatch = inner.match(/<img[^>]+src=["']([^"']+)["']/i);
      works.push({
        sourceWorkId: slug,
        title: title || slug,
        slug,
        coverUrl: imgMatch?.[1] ? this.absUrl(decodeHtmlEntities(imgMatch[1])) : null,
      });
    }
    const hasNext = /nav[^>]*aria-label=["']?Pagina[çc][ãa]o["']?[\s\S]*?rel=["']?next["']?/i.test(html)
      || /rel=["']next["']/i.test(html);
    return { works, hasNext };
  }

  async fetchUpdatedWorks(
    cursor?: string | null,
    options?: { mode?: 'bootstrap' | 'maintenance' },
  ): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }> {
    const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
    const ordem = options?.mode === 'bootstrap' ? 'featured' : 'updated-desc';
    const url = `${this.baseUrl}/catalogo/?ordem=${ordem}${page > 1 ? `&pagina=${page}` : ''}`;
    const html = await this.fetchText(url);
    const { works, hasNext } = this.parseCatalog(html);
    return { works, nextCursor: hasNext && works.length > 0 ? String(page + 1) : null };
  }

  async fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot> {
    const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '');
    const html = await this.fetchText(`${this.baseUrl}/manga/${encodeURIComponent(slug)}/`);

    const title = stripHtml(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') || slug;
    const coverSrc = html.match(/<aside[\s\S]*?<img[^>]+src=["']([^"']+)["']/i)?.[1];
    const author = stripHtml(html.match(/<dt[^>]*>\s*Autor\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] || '') || undefined;
    const artist = stripHtml(html.match(/<dt[^>]*>\s*Artista\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] || '') || undefined;
    const synopsis = stripHtml(html.match(/<h2[^>]*>\s*Sinopse\s*<\/h2>\s*<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '') || undefined;
    const altRaw = stripHtml(html.match(/<h2[^>]*>\s*T[ií]tulos alternativos\s*<\/h2>\s*<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '');
    const alternativeTitles = altRaw ? altRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const genres = [...new Set(
      [...html.matchAll(/href=["']\/genero\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/gi)]
        .map((m) => stripHtml(m[1]))
        .filter(Boolean),
    )];
    const statusText = stripHtml(html.match(/<aside[\s\S]*?(?:Em andamento|Completo|Hiato|Cancelado)/i)?.[0] || '');

    const details: SourceWorkDetails = {
      sourceWorkId: slug,
      title,
      slug,
      coverUrl: coverSrc ? this.absUrl(decodeHtmlEntities(coverSrc)) : null,
      synopsis,
      author,
      artist,
      status: normalizeWorkStatus(statusText),
      language: 'pt-BR',
      genres: genres.length ? genres : undefined,
      alternativeTitles,
    };

    const panel = html.match(/id=["']painel-capitulos["'][\s\S]*?<\/section>/i)?.[0] || html;
    const chapters: SourceChapterSummary[] = [];
    const seen = new Set<string>();
    const chRe = /<a\b[^>]*href=["'](\/manga\/[^"'?#]+\/([^"'/?#]+)\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
    for (const m of panel.matchAll(chRe)) {
      const href = m[1];
      if (seen.has(href)) continue;
      seen.add(href);
      const inner = m[3];
      const nameRaw = stripHtml(inner.match(/<span[^>]*class=["'][^"']*truncate[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || inner);
      const dt = inner.match(/datetime=["']([^"']+)["']/i)?.[1];
      const { displayNumber, number } = parseChapterDisplayAndNumber(undefined, nameRaw || m[2]);
      chapters.push({
        sourceChapterId: href,
        displayNumber,
        number,
        title: nameRaw || `Capítulo ${displayNumber}`,
        createdAt: parseFlexibleDate(dt),
      });
    }
    chapters.sort((a, b) => a.number - b.number);
    return { details, chapters };
  }

  isChapterOwnedByWork(sourceWorkId: string, sourceChapterId: string): boolean {
    const slug = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^manga\//, '').toLowerCase();
    return sourceChapterId.toLowerCase().startsWith(`/manga/${slug}/`);
  }

  async fetchChapterPages(sourceChapterId: string): Promise<string[]> {
    const url = this.absUrl(sourceChapterId);
    const html = await this.fetchText(url);
    const main = html.match(/<main\b[\s\S]*?<\/main>/i)?.[0] || html;
    const pages: string[] = [];
    for (const m of main.matchAll(/<img\b[^>]*src=["']([^"']*\/chapters\/[^"']+)["']/gi)) {
      const abs = this.absUrl(decodeHtmlEntities(m[1]));
      if (abs && !pages.includes(abs)) pages.push(abs);
    }
    return pages;
  }

  async searchWorks(query: string): Promise<SourceWorkSummary[]> {
    const html = await this.fetchText(`${this.baseUrl}/catalogo/?q=${encodeURIComponent(query.trim())}`);
    return this.parseCatalog(html).works;
  }
}
