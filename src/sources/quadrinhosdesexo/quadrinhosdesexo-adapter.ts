import { WpGalleryAdapter } from '../common/wpgallery-adapter.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';

/**
 * Quadrinhos de Sexo (WordPress REST API + srcset gallery).
 * Excludes non-comic photo/video categories matching the Kotlin extension.
 */
export class QuadrinhosDeSexoAdapter extends WpGalleryAdapter {
  constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch) {
    super(
      {
        id: 'quadrinhosdesexo',
        name: 'Quadrinhos de Sexo',
        baseUrl: 'https://www.quadrinhosdesexo.com',
        rateLimitRps: 2.0,
        excludeCategories: [1107, 661, 1292, 2360, 3387],
        preferLargestSrcset: true,
      },
      rateLimiter,
      transport,
    );
  }
}
