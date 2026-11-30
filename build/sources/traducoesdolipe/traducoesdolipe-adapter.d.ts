import { ZeistMangaAdapter } from '../common/zeistmanga-adapter.js';
import { HostRateLimiter } from '../../core/rate-limiter.js';
import { SourceWorkSnapshot } from '../types.js';
/**
 * Traduções do Lipe (Blogger / ZeistManga).
 * Uses `Projeto` as series label, `Capítulo` for chapters, `catNameProject`
 * script label resolution, and `.chapter script` inline page array extraction.
 */
export declare class TraducoesDoLipeAdapter extends ZeistMangaAdapter {
    constructor(rateLimiter?: HostRateLimiter, transport?: typeof fetch);
    fetchWorkSnapshot(sourceWorkId: string, signal?: AbortSignal): Promise<SourceWorkSnapshot>;
    fetchChapterPages(sourceChapterId: string): Promise<string[]>;
}
