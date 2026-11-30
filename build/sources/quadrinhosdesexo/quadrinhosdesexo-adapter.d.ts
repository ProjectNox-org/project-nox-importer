import { WpGalleryAdapter } from '../common/wpgallery-adapter.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
/**
 * Quadrinhos de Sexo (WordPress REST API + srcset gallery).
 * Excludes non-comic photo/video categories matching the Kotlin extension.
 */
export declare class QuadrinhosDeSexoAdapter extends WpGalleryAdapter {
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
}
