import { HostRateLimiter } from '../../core/rate-limiter.js';
import { HtmlSourceBase } from '../common/html-source-base.js';
import { SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
export declare class HentaiDaTiaAdapter extends HtmlSourceBase {
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
    get probeUrl(): string;
    get admissionProbe(): {
        url: string;
        headers: Record<string, string>;
        expectedType: "html";
        usableHtmlMarker: RegExp;
        request: () => Promise<Response>;
    };
    private extractImgUrl;
    private parseListing;
    fetchUpdatedWorks(cursor?: string | null): Promise<{
        works: SourceWorkSummary[];
        nextCursor: string | null;
    }>;
    fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot>;
    isChapterOwnedByWork(sourceWorkId: string, sourceChapterId: string): boolean;
    fetchChapterPages(sourceChapterId: string): Promise<string[]>;
    searchWorks(query: string): Promise<SourceWorkSummary[]>;
}
