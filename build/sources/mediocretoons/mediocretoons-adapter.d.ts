import { SourceAdapter, SourceChapterSummary, SourceWorkDetails, SourceWorkSnapshot, SourceWorkSummary } from '../types.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
export declare const MEDIOCRE_DEFAULT_SITE_URL = "https://laranjatoons.com";
export declare const MEDIOCRE_DEFAULT_API_URL = "https://api.laranjatoons.com";
export declare const MEDIOCRE_DEFAULT_CDN_URL = "https://cdn.laranjatoons.com";
export type MediocreAuthMode = 'bearer' | 'x-app-key';
export declare function redactMediocreToken(input: string, explicitToken?: string): string;
export declare function parseMediocreAltTitles(raw: unknown): string[];
export declare function resolveMediocreCoverUrl(cdnUrl: string, workId: string | number, imagePath: unknown): string | null;
export declare function resolveMediocrePageUrl(cdnUrl: string, rawPath: unknown): string | null;
export interface MediocreAdapterOptions {
    apiUrl?: string;
    cdnUrl?: string;
    siteUrl?: string;
    token?: string;
    preferredAuthMode?: MediocreAuthMode;
}
export declare class MediocreToonsAdapter implements SourceAdapter {
    private rateLimiter;
    private transport;
    readonly id = "mediocretoons";
    readonly name = "Mediocre Toons";
    readonly baseUrl: string;
    readonly probeUrl: string;
    private readonly apiUrl;
    private readonly cdnUrl;
    private readonly apiHost;
    private readonly explicitToken?;
    private dynamicToken;
    private dynamicRefreshToken;
    private loginInflight;
    private resolvedAuthMode;
    private readonly logger;
    lastRateLimitHeaders: Record<string, string>;
    lastAuthMethodUsed: MediocreAuthMode | null;
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch, options?: MediocreAdapterOptions);
    private getToken;
    private hasCredentialsConfigured;
    hasTokenConfigured(): boolean;
    private ensureToken;
    getActiveAuthMode(): MediocreAuthMode;
    private buildApiHeaders;
    readonly admissionProbe: SourceAdapter['admissionProbe'];
    getImageHeaders(url: string): Record<string, string>;
    private captureRateLimitHeaders;
    private requestJson;
    private normalizeCatalogWork;
    fetchUpdatedWorks(cursor?: string | null, options?: {
        mode?: 'bootstrap' | 'maintenance';
    }): Promise<{
        works: SourceWorkSummary[];
        nextCursor: string | null;
    }>;
    searchWorks(query: string): Promise<SourceWorkSummary[]>;
    fetchWorkSnapshot(sourceWorkId: string, signal?: AbortSignal): Promise<SourceWorkSnapshot>;
    fetchWorkDetails(sourceWorkId: string): Promise<SourceWorkDetails>;
    fetchChapters(sourceWorkId: string): Promise<SourceChapterSummary[]>;
    fetchChapterPages(sourceChapterId: string, _chapterNumber?: number): Promise<string[]>;
}
