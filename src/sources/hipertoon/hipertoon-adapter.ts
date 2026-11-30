import { HiperAdapter } from '../common/hiper-adapter.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';

export class HipertoonAdapter extends HiperAdapter {
  constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch) {
    super(
      {
        id: 'hipertoon',
        name: 'Hipertoon',
        baseUrl: 'https://hipertoon.com',
        mangaPath: 'manga',
        rateLimitRps: 3.0,
        maxRating: 'pornographic',
      },
      rateLimiter,
      transport,
    );
  }
}
