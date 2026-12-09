import { MadaraAdapter } from '../common/madara-adapter.js';
export class FleurBlancheAdapter extends MadaraAdapter {
    constructor(rateLimiter, transport) {
        super({
            id: 'fleurblanche',
            name: 'Fleur Blanche',
            baseUrl: 'https://squadxfbs.com',
            mangaSubString: 'manga',
            rateLimitRps: 8.0,
            legacyHosts: ['fbsquadx.com', 'www.fbsquadx.com'],
        }, rateLimiter, transport);
    }
}
