import { MadaraAdapter } from '../common/madara-adapter.js';
export class MonteTaiAdapter extends MadaraAdapter {
    constructor(rateLimiter, transport) {
        super({
            id: 'montetai',
            name: 'Monte Tai',
            baseUrl: 'https://montetaiscanlator.xyz',
            mangaSubString: 'manga',
            rateLimitRps: 1.5,
        }, rateLimiter, transport);
    }
}
