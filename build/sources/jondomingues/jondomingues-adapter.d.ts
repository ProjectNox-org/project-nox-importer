import { WpGalleryAdapter } from '../common/wpgallery-adapter.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
/**
 * Jon Domingues (WordPress REST API + reader-link fallback).
 * General comics (DC/Marvel/Vertigo/etc. in PT-BR), not adult-only.
 */
export declare class JonDominguesAdapter extends WpGalleryAdapter {
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
    fetchChapterPages(sourceChapterId: string): Promise<string[]>;
}
