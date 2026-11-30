import { WpGalleryAdapter } from '../common/wpgallery-adapter.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
/**
 * Lapkzone (WordPress REST API + srcset gallery).
 * Excludes sticky ad posts and off-site store banners.
 */
export declare class LapkzoneAdapter extends WpGalleryAdapter {
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
}
