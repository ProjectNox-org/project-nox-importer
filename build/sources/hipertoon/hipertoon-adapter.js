import { HiperAdapter } from '../common/hiper-adapter.js';
export class HipertoonAdapter extends HiperAdapter {
    constructor(rateLimiter, transport) {
        super({
            id: 'hipertoon',
            name: 'Hipertoon',
            baseUrl: 'https://hipertoon.com',
            mangaPath: 'manga',
            rateLimitRps: 0.7,
            maxRating: 'pornographic',
        }, rateLimiter, transport);
    }
}
