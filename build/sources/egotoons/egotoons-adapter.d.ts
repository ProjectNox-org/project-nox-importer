import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
export declare class EgoToonsAdapter implements SourceAdapter {
    private readonly rateLimiter;
    private readonly transport;
    readonly id = "egotoons";
    readonly name = "Ego Toons";
    readonly baseUrl = "https://egotoons.com";
    private readonly apiUrl;
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
    get probeUrl(): string;
    get admissionProbe(): NonNullable<SourceAdapter['admissionProbe']>;
    private headers;
    private getJson;
    private resolveUrl;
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
