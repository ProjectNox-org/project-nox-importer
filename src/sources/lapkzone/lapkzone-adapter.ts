import { WpGalleryAdapter } from '../common/wpgallery-adapter.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';

/**
 * Lapkzone (WordPress REST API + srcset gallery).
 * Excludes sticky ad posts and off-site store banners.
 */
export class LapkzoneAdapter extends WpGalleryAdapter {
  constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch) {
    super(
      {
        id: 'lapkzone',
        name: 'Lapkzone',
        baseUrl: 'https://lapkzone.com',
        rateLimitRps: 2.0,
        excludeSticky: true,
        preferLargestSrcset: true,
        filterOffsiteAnchorImages: true,
        titleCleaner: (t) => t.replace(/\s*\(Traduzido(?:\s+PT-BR)?\)\s*$/i, '').trim(),
      },
      rateLimiter,
      transport,
    );
  }
}
