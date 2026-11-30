import { HostRateLimiter } from '../../core/rate-limiter.js';
import { HtmlSourceBase } from '../common/html-source-base.js';
import { decodeHtmlEntities, parseFlexibleDate, slugify, stripHtml } from '../common/html-utils.js';
import { SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';

export class HqDeSexoAdapter extends HtmlSourceBase {
  constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch) {
    super(
      { id: 'hqdesexo', name: 'HQ de Sexo', baseUrl: 'https://www.hqdesexo.com', rateLimitRps: 2.0 },
      rateLimiter,
      transport,
    );
  }

  get probeUrl(): string {
    return `${this.baseUrl}/`;
  }

  get admissionProbe() {
    return { url: this.probeUrl, headers: this.headers, expectedType: 'html' as const, usableHtmlMarker: /listamaster/i };
  }

  private parseListing(html: string): { works: SourceWorkSummary[]; hasNext: boolean } {
    const works: SourceWorkSummary[] = [];
    const seen = new Set<string>();
    const thumbRe = /class=["'][^"']*\bthumb\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*(?:<\/div>|<div\s+class=["'][^"']*thumb)/gi;
    // Match anchor to .html inside .titulo
    for (const m of html.matchAll(/<h3[^>]*class=["'][^"']*titulo[^"']*["'][^>]*>\s*<a\b[^>]*href=["']([^"']+\.html)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const abs = this.absUrl(decodeHtmlEntities(m[1]));
      let pathId = '';
      try { pathId = new URL(abs).pathname.replace(/^\/+/, ''); } catch {}
      if (!pathId || seen.has(pathId)) continue;
      seen.add(pathId);
      const title = stripHtml(m[2]) || pathId;
      const before = html.slice(Math.max(0, (m.index ?? 0) - 500), m.index ?? 0);
      const imgMatch = [...before.matchAll(/<img\b[^>]+src=["']([^"']+)["']/gi)].pop();
      works.push({
        sourceWorkId: pathId,
        title,
        slug: slugify(title) || pathId.replace(/\.html$/i, ''),
        coverUrl: imgMatch?.[1] ? this.absUrl(decodeHtmlEntities(imgMatch[1])) : null,
      });
    }
    const hasNext = /class=["'][^"']*paginacao[^"']*["'][\s\S]*?class=["'][^"']*current[^"']*["'][\s\S]{0,120}?<a\b/i.test(html);
    return { works, hasNext };
  }

  async fetchUpdatedWorks(
    cursor?: string | null,
    options?: { mode?: 'bootstrap' | 'maintenance' },
  ): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }> {
    const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
    const url = options?.mode === 'bootstrap' && page === 1
      ? `${this.baseUrl}/topviews/`
      : (page === 1 ? `${this.baseUrl}/` : `${this.baseUrl}/${page}/`);
    const html = await this.fetchText(url);
    const { works, hasNext } = this.parseListing(html);
    const canPaginate = options?.mode !== 'bootstrap' && hasNext && works.length > 0;
    return { works, nextCursor: canPaginate ? String(page + 1) : null };
  }

  async fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot> {
    const pathId = sourceWorkId.replace(/^\/+/, '');
    const html = await this.fetchText(`${this.baseUrl}/${pathId}`);

    const title = stripHtml(html.match(/class=["'][^"']*descpost[^"']*["'][\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] || '')
      || pathId.replace(/\.html$/i, '');
    const cover = html.match(/<img\b[^>]*class=["'][^"']*\bfull\b[^"']*["'][^>]+src=["']([^"']+)["']/i)?.[1];
    const descBlock = html.match(/class=["'][^"']*descpost[^"']*["'][\s\S]*?<\/div>/i)?.[0] || '';
    const synopsis = [...descBlock.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((p) => stripHtml(p[1]))
      .filter(Boolean)
      .join('\n\n') || undefined;
    const genres = [...new Set(
      [...html.matchAll(/href=["'][^"']*\/categoria\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/gi)]
        .map((m) => stripHtml(m[1]).replace(/^\//, ''))
        .filter(Boolean),
    )];
    const dateStr = stripHtml(html.match(/class=["'][^"']*datapost[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] || '');
    const isPreview = /continuar/i.test(html.match(/<article[^>]*class=["'][^"']*post[^"']*["'][\s\S]*?<\/article>/i)?.[0] || '');

    const details: SourceWorkDetails = {
      sourceWorkId: pathId,
      title,
      slug: slugify(title) || pathId.replace(/\.html$/i, ''),
      coverUrl: cover ? this.absUrl(decodeHtmlEntities(cover)) : null,
      synopsis,
      status: 'COMPLETED',
      ageRating: 18,
      contentRating: 'ADULT_18',
      language: 'pt-BR',
      genres: genres.length ? genres : undefined,
      raw: { adult_only: true },
    };

    const hasPages = /class=["'][^"']*\bfull\b[^"']*["']/i.test(html);
    const chapters: SourceChapterSummary[] = hasPages
      ? [{
          sourceChapterId: pathId,
          displayNumber: '1',
          number: 1,
          title: isPreview ? 'Prévia' : 'Capítulo Único',
          createdAt: parseFlexibleDate(dateStr),
        }]
      : [];

    return { details, chapters };
  }

  isChapterOwnedByWork(sourceWorkId: string, sourceChapterId: string): boolean {
    return sourceWorkId.replace(/^\/+/, '').toLowerCase() === sourceChapterId.replace(/^\/+/, '').toLowerCase();
  }

  async fetchChapterPages(sourceChapterId: string): Promise<string[]> {
    const pathId = sourceChapterId.replace(/^\/+/, '');
    const html = await this.fetchText(`${this.baseUrl}/${pathId}`);
    const pages: string[] = [];
    for (const m of html.matchAll(/<img\b[^>]*class=["'][^"']*\bfull\b[^"']*["'][^>]*>/gi)) {
      const src = m[0].match(/\bsrc=["']([^"']+)["']/i)?.[1];
      if (!src) continue;
      const abs = this.absUrl(decodeHtmlEntities(src));
      if (abs && !pages.includes(abs)) pages.push(abs);
    }
    return pages;
  }

  async searchWorks(query: string): Promise<SourceWorkSummary[]> {
    const html = await this.fetchText(`${this.baseUrl}/pesquisa/?q=${encodeURIComponent(query.trim())}&pg=1`);
    return this.parseListing(html).works;
  }
}
