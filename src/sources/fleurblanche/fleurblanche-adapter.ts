import { MadaraAdapter } from '../common/madara-adapter.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';

export class FleurBlancheAdapter extends MadaraAdapter {
  constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch) {
    super(
      {
        id: 'fleurblanche',
        name: 'Fleur Blanche',
        baseUrl: 'https://squadxfbs.com',
        mangaSubString: 'manga',
        rateLimitRps: 8.0,
        legacyHosts: ['fbsquadx.com', 'www.fbsquadx.com'],
      },
      rateLimiter,
      transport
    );
  }
}
