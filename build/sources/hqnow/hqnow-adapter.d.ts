import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
export declare class HQNowAdapter implements SourceAdapter {
    private readonly rateLimiter;
    private readonly transport;
    readonly id = "hqnow";
    readonly name = "HQ Now!";
    readonly baseUrl = "https://www.hq-now.com";
    private readonly graphqlUrl;
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
    get probeUrl(): string;
    get admissionProbe(): NonNullable<SourceAdapter['admissionProbe']>;
    private headers;
    private gql;
    private mapSummary;
    fetchUpdatedWorks(cursor?: string | null, options?: {
        mode?: 'bootstrap' | 'maintenance';
    }): Promise<{
        works: SourceWorkSummary[];
        nextCursor: string | null;
    }>;
    fetchWorkSnapshot(sourceWorkId: string): Promise<SourceWorkSnapshot>;
    fetchWorkDetails(sourceWorkId: string): Promise<SourceWorkDetails>;
    fetchChapters(sourceWorkId: string): Promise<SourceChapterSummary[]>;
    isChapterOwnedByWork(sourceWorkId: string, sourceChapterId: string): boolean;
    fetchChapterPages(sourceChapterId: string): Promise<string[]>;
    searchWorks(query: string): Promise<SourceWorkSummary[]>;
    getImageHeaders(): Record<string, string>;
}
