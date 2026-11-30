import { HostRateLimiter } from '../../core/rate-limiter.js';
import { HtmlSourceBase } from '../common/html-source-base.js';
import { SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
export declare class LerMangaOnlineAdapter extends HtmlSourceBase {
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
    get probeUrl(): string;
    get admissionProbe(): {
        url: string;
        headers: Record<string, string>;
        expectedType: "html";
        usableHtmlMarker: RegExp;
    };
    private parseCatalog;
    fetchUpdatedWorks(cursor?: string | null, _options?: {
        mode?: 'bootstrap' | 'maintenance';
    }): Promise<{
        works: SourceWorkSummary[];
        nextCursor: string | null;
    }>;
    private extractChaptersFromHtml;
    fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot>;
    isChapterOwnedByWork(sourceWorkId: string, sourceChapterId: string): boolean;
    fetchChapterPages(sourceChapterId: string): Promise<string[]>;
    searchWorks(query: string): Promise<SourceWorkSummary[]>;
}
