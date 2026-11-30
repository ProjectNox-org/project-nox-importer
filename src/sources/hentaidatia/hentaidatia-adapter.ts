import { HostRateLimiter } from '../../core/rate-limiter.js';
import { HtmlSourceBase, curlAwareFetch } from '../common/html-source-base.js';
import {
  decodeHtmlEntities,
  extractLargestSrcsetUrl,
  parseFlexibleDate,
  slugify,
  stripHtml,
} from '../common/html-utils.js';
import { SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';

const SIZE_SUFFIX_RE = /-\d+x\d+(?=\.\w+$)/;

export class HentaiDaTiaAdapter extends HtmlSourceBase {
  constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch) {
    super(
      { id: 'hentaidatia', name: 'Hentai da Tia', baseUrl: 'https://hentaidatia.com', rateLimitRps: 2.0 },
      rateLimiter,
      transport,
    );
  }

  get probeUrl(): string {
    return `${this.baseUrl}/`;
  }

  get admissionProbe() {
    return {
      url: this.probeUrl,
      headers: this.headers,
      expectedType: 'html' as const,
      usableHtmlMarker: /thumb-conteudo/i,
      request: async () => (await curlAwareFetch(this.probeUrl, { headers: this.headers }, this.transport, 10_000)).response,
    };
  }

  private extractImgUrl(tag: string): string | null {
    const srcset = tag.match(/\b(?:data-srcset|srcset)=["']([^"']+)["']/i)?.[1];
    const fromSrcset = extractLargestSrcsetUrl(srcset, this.baseUrl);
    if (fromSrcset) return fromSrcset;
    const raw = tag.match(/\b(?:data-src|src)=["']([^"']+)["']/i)?.[1];
    if (!raw) return null;
    return this.absUrl(decodeHtmlEntities(raw)).replace(SIZE_SUFFIX_RE, '');
  }

  private parseListing(html: string): { works: SourceWorkSummary[]; hasNext: boolean } {
    const blocks = html.split(/class=["'][^"']*\blista\b[^"']*["']/i);
    const listHtml = blocks.length > 1 ? blocks[blocks.length - 1] : html;
    const works: SourceWorkSummary[] = [];
    const seen = new Set<string>();

    const cardRe = /class=["'][^"']*thumb-conteudo[^"']*["'][^>]*>[\s\S]{0,600}?<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    for (const m of listHtml.matchAll(cardRe)) {
      const abs = this.absUrl(decodeHtmlEntities(m[1]));
      if (!abs) continue;
      let slug = '';
      try {
        slug = new URL(abs).pathname.replace(/^\/+|\/+$/g, '');
      } catch {}
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      const inner = m[2];
      const title = stripHtml(inner.match(/class=["'][^"']*thumb-titulo[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] || '')
        || decodeHtmlEntities(inner.match(/\balt=["']([^"']+)["']/i)?.[1] || '').trim()
        || slug;
      const imgTag = inner.match(/<img\b[^>]*>/i)?.[0] || '';
      works.push({
        sourceWorkId: slug,
        title,
        slug: slugify(title) || slug,
        coverUrl: imgTag ? this.extractImgUrl(imgTag) : null,
      });
    }
    const hasNext = /class=["'][^"']*paginacao[^"']*["'][\s\S]*?class=["'][^"']*\bnext\b/i.test(html);
    return { works, hasNext };
  }

  async fetchUpdatedWorks(cursor?: string | null): Promise<{ works: SourceWorkSummary[]; nextCursor: string | null }> {
    const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
    const url = page === 1 ? `${this.baseUrl}/` : `${this.baseUrl}/page/${page}/`;
    const html = await this.fetchText(url);
    const { works, hasNext } = this.parseListing(html);
    return { works, nextCursor: hasNext && works.length > 0 ? String(page + 1) : null };
  }

  async fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot> {
    const slug = sourceWorkId.replace(/^\/+|\/+$/g, '');
    const html = await this.fetchText(`${this.baseUrl}/${encodeURIComponent(slug)}/`);

    const title = stripHtml(html.match(/<h1[^>]*class=["'][^"']*post-titulo[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') || slug;
    const coverTag = html.match(/class=["'][^"']*post-capa[^"']*["'][\s\S]{0,400}?(<img\b[^>]*>)/i)?.[1] || '';
    const synopsis = stripHtml(html.match(/class=["'][^"']*post-texto[^"']*["'][^>]*>\s*<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '') || undefined;
    const genres = [...new Set(
      [...html.matchAll(/href=["'][^"']*\/(?:tag|parodia|categoria)\/[^"']+["'][^>]*>([\s\S]*?)<\/a>/gi)]
        .map((m) => stripHtml(m[1]))
        .filter(Boolean),
    )];
    const published = html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i)?.[1];

    const details: SourceWorkDetails = {
      sourceWorkId: slug,
      title,
      slug: slugify(title) || slug,
      coverUrl: coverTag ? this.extractImgUrl(coverTag) : null,
      synopsis,
      status: 'COMPLETED',
      ageRating: 18,
      contentRating: 'ADULT_18',
      language: 'pt-BR',
      genres: genres.length ? genres : undefined,
      raw: { adult_only: true },
    };

    const chapters: SourceChapterSummary[] = [
      {
        sourceChapterId: slug,
        displayNumber: '1',
        number: 1,
        title: 'Capítulo Único',
        createdAt: parseFlexibleDate(published),
      },
    ];
    return { details, chapters };
  }

  isChapterOwnedByWork(sourceWorkId: string, sourceChapterId: string): boolean {
    return sourceWorkId.replace(/^\/+|\/+$/g, '').toLowerCase() === sourceChapterId.replace(/^\/+|\/+$/g, '').toLowerCase();
  }

  async fetchChapterPages(sourceChapterId: string): Promise<string[]> {
    const slug = sourceChapterId.replace(/^\/+|\/+$/g, '');
    const html = await this.fetchText(`${this.baseUrl}/${encodeURIComponent(slug)}/`);
    const gallery = html.match(/<ul\b[^>]*class=["'][^"']*post-fotos[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i)?.[1] || '';
    const pages: string[] = [];
    for (const m of gallery.matchAll(/<img\b[^>]*>/gi)) {
      const url = this.extractImgUrl(m[0]);
      if (url && !pages.includes(url)) pages.push(url);
    }
    return pages;
  }

  async searchWorks(query: string): Promise<SourceWorkSummary[]> {
    const html = await this.fetchText(`${this.baseUrl}/?s=${encodeURIComponent(query.trim())}`);
    return this.parseListing(html).works;
  }
}
