import { HiperAdapter } from '../common/hiper-adapter.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
export declare class HipertoonAdapter extends HiperAdapter {
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
}
