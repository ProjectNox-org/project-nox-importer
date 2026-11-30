import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';
export interface HiperOptions {
    id: string;
    name: string;
    baseUrl: string;
    mangaPath?: string;
    rateLimitRps?: number;
    maxRating?: 'safe' | 'suggestive' | 'erotica' | 'pornographic';
}
/**
 * Shared adapter for sites built on the `Hiper` tRPC multisrc theme.
 * Refreshes the site session cookie (`__st`) automatically via a plain
 * public homepage fetch if tRPC returns HTTP 401.
 */
export declare class HiperAdapter implements SourceAdapter {
    protected rateLimiter: HostRateLimiter;
    protected transport: typeof fetch;
    readonly id: string;
    readonly name: string;
    readonly baseUrl: string;
    readonly mangaPath: string;
    readonly maxRating: 'safe' | 'suggestive' | 'erotica' | 'pornographic';
    protected logger: Logger;
    private cookieHeader;
    constructor(options: HiperOptions, rateLimiter?: HostRateLimiter, transport?: typeof fetch);
    get probeUrl(): string;
    get admissionProbe(): NonNullable<SourceAdapter['admissionProbe']>;
    protected apiHeaders(): Record<string, string>;
    private ensureSessionCookie;
    private trpc;
    private mapContentRating;
    private mapWorkSummary;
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
    fetchChapterPages(sourceChapterId: string, chapterNumber?: number): Promise<string[]>;
    searchWorks(query: string): Promise<SourceWorkSummary[]>;
    getImageHeaders(): Record<string, string>;
}
