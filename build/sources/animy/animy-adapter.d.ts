import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
export declare class AnimyAdapter implements SourceAdapter {
    private readonly rateLimiter;
    private readonly transport;
    readonly id = "animy";
    readonly name = "Animy";
    readonly baseUrl = "https://animy.net";
    private readonly logger;
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
    get probeUrl(): string;
    get admissionProbe(): NonNullable<SourceAdapter['admissionProbe']>;
    private headers;
    private getJson;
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
