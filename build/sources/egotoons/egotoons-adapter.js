import { HostRateLimiter, abortableDelay } from '../../core/rate-limiter.js';
import { normalizeWorkStatus, parseChapterDisplayAndNumber, parseFlexibleDate, slugify, stripHtml } from '../common/html-utils.js';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export class EgoToonsAdapter {
    rateLimiter;
    transport;
    id = 'egotoons';
    name = 'Ego Toons';
    baseUrl = 'https://egotoons.com';
    apiUrl = 'https://api.egotoons.com';
    constructor(rateLimiter = new HostRateLimiter(2.0), transport = fetch) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.rateLimiter.setHostRate('egotoons.com', 1.5, 3, 3);
        this.rateLimiter.setHostRate('api.egotoons.com', 1.2, 2, 2.5, 0.5);
    }
    get probeUrl() {
        return `${this.baseUrl}/api/obras.js?pagina=1&limite=1&ordenarPor=recentes`;
    }
    get admissionProbe() {
        return { url: this.probeUrl, headers: this.headers(), expectedType: 'json' };
    }
    headers(referer = `${this.baseUrl}/`) {
        return {
            'User-Agent': DEFAULT_UA,
            Accept: 'application/json, text/plain, */*',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            Origin: this.baseUrl,
            Referer: referer,
        };
    }
    async getJson(url, referer) {
        const host = new URL(url).host;
        for (let attempt = 1; attempt <= 2; attempt++) {
            await this.rateLimiter.acquire(host);
            const res = await this.transport(url, { headers: this.headers(referer), signal: AbortSignal.timeout(15_000) });
            if (res.status === 429 && attempt === 1) {
                this.rateLimiter.handle429(host, res.headers.get('Retry-After'), attempt);
                try {
                    await res.body?.cancel();
                }
                catch { }
                await abortableDelay(900);
                continue;
            }
            if (!res.ok)
                throw new Error(`EgoToons HTTP ${res.status} from ${url}`);
            this.rateLimiter.recordSuccess(host);
            return (await res.json());
        }
        throw new Error(`EgoToons failed from ${url}`);
    }
    resolveUrl(pathOrUrl, base = this.baseUrl) {
        if (!pathOrUrl)
            return null;
        try {
            return new URL(pathOrUrl, `${base}/`).toString();
        }
        catch {
            return null;
        }
    }
    async fetchUpdatedWorks(cursor, options) {
        const page = Math.max(1, Number.parseInt(cursor || '1', 10) || 1);
        const sort = options?.mode === 'bootstrap' ? 'populares' : 'recentes';
        const data = await this.getJson(`${this.baseUrl}/api/obras.js?pagina=${page}&limite=24&ordenarPor=${sort}`);
        const obras = Array.isArray(data?.obras) ? data.obras : [];
        const works = obras.map((o) => ({
            sourceWorkId: String(o.id),
            title: String(o.nome || `Obra ${o.id}`).trim(),
            slug: slugify(String(o.nome || o.slug || o.id)),
            coverUrl: this.resolveUrl(o.imagem, this.baseUrl),
        }));
        return { works, nextCursor: data?.pagination?.hasNextPage ? String(page + 1) : null };
    }
    async fetchWorkSnapshot(sourceWorkId) {
        const id = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^obra\//, '');
        const detailsRes = await this.getJson(`${this.baseUrl}/api/obras/${encodeURIComponent(id)}`);
        const obra = detailsRes?.obra;
        if (!obra || !obra.id)
            throw new Error(`Work not found on EgoToons: ${sourceWorkId}`);
        const genres = [
            obra.formato_nome,
            ...(Array.isArray(obra.tags) ? obra.tags.map((t) => t?.nome) : []),
        ].filter((g) => Boolean(g && String(g).trim()));
        const details = {
            sourceWorkId: String(obra.id),
            title: String(obra.nome || obra.id).trim(),
            slug: slugify(String(obra.nome || obra.id)),
            coverUrl: this.resolveUrl(obra.imagem, this.baseUrl),
            synopsis: obra.descricao ? stripHtml(String(obra.descricao)) : undefined,
            status: normalizeWorkStatus(obra.status_nome),
            language: 'pt-BR',
            genres: genres.length ? [...new Set(genres)] : undefined,
            raw: obra,
        };
        const first = await this.getJson(`${this.baseUrl}/api/obras/${encodeURIComponent(id)}/capitulos.js?pagina=1&limite=80&ordenar=desc&fields=list`);
        const allChapters = [...(first?.capitulos || [])];
        const totalPages = first?.pagination?.totalPaginas ?? 1;
        for (let p = 2; p <= totalPages; p++) {
            const next = await this.getJson(`${this.baseUrl}/api/obras/${encodeURIComponent(id)}/capitulos.js?pagina=${p}&limite=80&ordenar=desc&fields=list`);
            if (Array.isArray(next?.capitulos))
                allChapters.push(...next.capitulos);
        }
        const chapters = allChapters.map((ch) => {
            const slug = ch.numero_key ? String(ch.numero_key).trim() : String(ch.numero ?? '').replace(/\.0+$/, '');
            const { displayNumber, number } = parseChapterDisplayAndNumber(slug || ch.numero, ch.titulo || ch.nome);
            const rawTitle = ch.titulo?.trim() || ch.nome?.trim() || '';
            return {
                sourceChapterId: `${obra.id}|${slug}|${ch.id}`,
                displayNumber,
                number,
                title: rawTitle || `Capítulo ${displayNumber}`,
                createdAt: parseFlexibleDate(ch.criado_em),
            };
        });
        chapters.sort((a, b) => a.number - b.number);
        return { details, chapters };
    }
    async fetchWorkDetails(sourceWorkId) {
        return (await this.fetchWorkSnapshot(sourceWorkId)).details;
    }
    async fetchChapters(sourceWorkId) {
        return (await this.fetchWorkSnapshot(sourceWorkId)).chapters;
    }
    isChapterOwnedByWork(sourceWorkId, sourceChapterId) {
        const workId = sourceWorkId.replace(/^\/+|\/+$/g, '').replace(/^obra\//, '').trim();
        const chapWorkId = sourceChapterId.split('|')[0]?.trim();
        return Boolean(workId && chapWorkId && workId === chapWorkId);
    }
    async fetchChapterPages(sourceChapterId) {
        const [mangaId, chapSlug, knownChapterId] = sourceChapterId.split('|');
        let chapterId = knownChapterId;
        if (!chapterId) {
            const detail = await this.getJson(`${this.baseUrl}/api/obras/${encodeURIComponent(mangaId)}/capitulos/${encodeURIComponent(chapSlug)}/index.js`);
            chapterId = detail?.capitulo?.id ? String(detail.capitulo.id) : '';
        }
        if (!chapterId)
            return [];
        const readerUrl = `${this.baseUrl}/obra/${mangaId}/capitulo/${chapSlug}`;
        const pages = [];
        let offset = 0;
        while (true) {
            const manifest = await this.getJson(`${this.apiUrl}/api/leitor/capitulos/${encodeURIComponent(chapterId)}/manifest?offset=${offset}&limit=24`, readerUrl);
            for (const p of manifest?.pages || []) {
                const resolved = this.resolveUrl(p.url, this.apiUrl);
                if (resolved)
                    pages.push({ index: p.index ?? pages.length, url: resolved });
            }
            if (manifest?.nextOffset == null)
                break;
            offset = manifest.nextOffset;
        }
        return pages.sort((a, b) => a.index - b.index).map((p) => p.url);
    }
    async searchWorks(query) {
        const data = await this.getJson(`${this.baseUrl}/api/obras.js?pagina=1&limite=24&ordenarPor=recentes&busca=${encodeURIComponent(query.trim())}`);
        return (data?.obras || []).map((o) => ({
            sourceWorkId: String(o.id),
            title: String(o.nome || o.id).trim(),
            slug: slugify(String(o.nome || o.id)),
            coverUrl: this.resolveUrl(o.imagem, this.baseUrl),
        }));
    }
    getImageHeaders() {
        return {
            Origin: this.baseUrl,
            Referer: `${this.baseUrl}/`,
            'User-Agent': DEFAULT_UA,
            Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
            'Sec-Fetch-Site': 'same-site',
            'Sec-Fetch-Mode': 'no-cors',
            'Sec-Fetch-Dest': 'image',
        };
    }
}
