import { HostRateLimiter } from '../../core/rate-limiter.js';
import { Logger } from '../../core/logger.js';
import { decodeHtmlEntities } from '../common/html-utils.js';
export const MEDIOCRE_DEFAULT_SITE_URL = 'https://laranjatoons.com';
export const MEDIOCRE_DEFAULT_API_URL = 'https://api.laranjatoons.com';
export const MEDIOCRE_DEFAULT_CDN_URL = 'https://cdn.laranjatoons.com';
const ALL_FORMATS_PARAM = '1,4,5,8,9,10,13';
const PAGE_SIZE = 24;
export function redactMediocreToken(input, explicitToken) {
    let out = String(input || '');
    for (const s of [
        explicitToken ?? '',
        process.env.TOKEN_MEDIOCRE ?? '',
        process.env.MEDIOCRE_PASSWORD ?? '',
        process.env.MEDIOCRE_EMAIL ?? '',
    ]) {
        const trimmed = s.trim();
        if (trimmed.length >= 4)
            out = out.split(trimmed).join('[REDACTED]');
    }
    out = out.replace(/(Authorization\s*:\s*Bearer\s+)[^\s"',;]+/gi, '$1[REDACTED]');
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._\-]{12,}/gi, '$1[REDACTED]');
    out = out.replace(/(x-app-key\s*[:=]\s*)[^\s"',;]+/gi, '$1[REDACTED]');
    out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_JWT]');
    return out;
}
function slugify(text) {
    return String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'obra';
}
export function parseMediocreAltTitles(raw) {
    const out = [];
    const visit = (value, depth = 0) => {
        if (value == null || depth > 4)
            return;
        if (Array.isArray(value)) {
            for (const item of value)
                visit(item, depth + 1);
            return;
        }
        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (!trimmed || /^null$/i.test(trimmed))
                return;
            if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
                try {
                    visit(JSON.parse(trimmed), depth + 1);
                    return;
                }
                catch {
                    // Fallback to literal cleaned string
                }
            }
            const cleaned = decodeHtmlEntities(trimmed).trim();
            if (cleaned && !/^null$/i.test(cleaned))
                out.push(cleaned);
        }
    };
    visit(raw, 0);
    return Array.from(new Set(out));
}
function mapStatus(rawStatus) {
    const normalized = String(rawStatus || '').trim().toLowerCase();
    if (!normalized)
        return 'UNKNOWN';
    if (normalized.includes('lancamento') || normalized.includes('lançamento') || normalized === 'ongoing' || normalized === 'ativo') {
        return 'ONGOING';
    }
    if (normalized.includes('finaliz') || normalized.includes('complet'))
        return 'COMPLETED';
    if (normalized.includes('hiato') || normalized.includes('paus'))
        return 'HIATUS';
    if (normalized.includes('cancel'))
        return 'CANCELLED';
    return 'UNKNOWN';
}
function mapKind(rawFormat, tagNames) {
    const fmt = String(rawFormat || '').trim().toLowerCase();
    const joined = `${fmt} ${tagNames.join(' ').toLowerCase()}`;
    if (joined.includes('webtoon'))
        return 'WEBTOON';
    if (joined.includes('manhua'))
        return 'MANHUA';
    if (joined.includes('manhwa'))
        return 'MANHWA';
    if (joined.includes('manga') || joined.includes('mangá'))
        return 'MANGA';
    if (joined.includes('pornhwa'))
        return 'PORNHWA';
    if (joined.includes('comic') || joined.includes('hq'))
        return 'MANHWA';
    return 'MANHWA';
}
function extractAgeRating(payload, tagNames) {
    const numericCandidates = [
        payload.obr_idade,
        payload.idade,
        payload.age_rating,
        payload.ageRating,
        payload.classificacao,
    ];
    for (const val of numericCandidates) {
        const n = Number(val);
        if (Number.isFinite(n) && n > 0 && n <= 21)
            return n;
    }
    const adultFlags = [payload.obr_adulto, payload.adulto, payload.hentai, payload.is_nsfw, payload.nsfw];
    if (adultFlags.some((v) => v === true || v === 1 || String(v).toLowerCase() === 'true'))
        return 18;
    const fmt = String(payload.formato_nome || payload.formato?.nome || payload.obr_formato || '').toLowerCase();
    const tagsLower = tagNames.map((t) => t.toLowerCase());
    if (fmt.includes('hentai') || fmt.includes('adult') || tagsLower.some((t) => /^(?:hentai|pornhwa|smut|nsfw|\+18|18\+|adulto\s*\+?18)$/i.test(t.trim()))) {
        return 18;
    }
    return undefined;
}
export function resolveMediocreCoverUrl(cdnUrl, workId, imagePath) {
    const raw = typeof imagePath === 'string' ? imagePath.trim() : '';
    if (!raw)
        return null;
    if (/^https?:\/\//i.test(raw))
        return raw;
    const cleanCdn = cdnUrl.replace(/\/+$/, '');
    const cleanPath = raw.replace(/^\/+/, '');
    if (cleanPath.startsWith(`obras/${workId}/`))
        return `${cleanCdn}/${cleanPath}`;
    if (cleanPath.startsWith('obras/'))
        return `${cleanCdn}/${cleanPath}`;
    return `${cleanCdn}/obras/${encodeURIComponent(String(workId))}/${cleanPath}`;
}
export function resolveMediocrePageUrl(cdnUrl, rawPath) {
    const raw = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!raw)
        return null;
    if (/^https?:\/\//i.test(raw))
        return raw;
    const cleanCdn = cdnUrl.replace(/\/+$/, '');
    return `${cleanCdn}/${raw.replace(/^\/+/, '')}`;
}
export class MediocreToonsAdapter {
    rateLimiter;
    transport;
    id = 'mediocretoons';
    name = 'Mediocre Toons';
    baseUrl;
    probeUrl;
    apiUrl;
    cdnUrl;
    apiHost;
    explicitToken;
    dynamicToken = '';
    dynamicRefreshToken = '';
    loginInflight = null;
    resolvedAuthMode;
    logger = new Logger('MediocreToonsAdapter');
    lastRateLimitHeaders = {};
    lastAuthMethodUsed = null;
    constructor(rateLimiter = new HostRateLimiter(4.0), transport = fetch, options = {}) {
        this.rateLimiter = rateLimiter;
        this.transport = transport;
        this.baseUrl = (options.siteUrl || process.env.MEDIOCRE_SITE_URL || MEDIOCRE_DEFAULT_SITE_URL).replace(/\/+$/, '');
        this.apiUrl = (options.apiUrl || process.env.MEDIOCRE_API_URL || MEDIOCRE_DEFAULT_API_URL).replace(/\/+$/, '');
        this.cdnUrl = (options.cdnUrl || process.env.MEDIOCRE_CDN_URL || MEDIOCRE_DEFAULT_CDN_URL).replace(/\/+$/, '');
        this.apiHost = new URL(this.apiUrl).host;
        this.probeUrl = `${this.apiUrl}/obras/buscar?limite=1&pagina=1&temCapitulo=true`;
        this.explicitToken = options.token;
        const envAuthMode = String(process.env.MEDIOCRE_AUTH_HEADER || '').trim().toLowerCase();
        this.resolvedAuthMode = options.preferredAuthMode
            || (envAuthMode === 'x-app-key' ? 'x-app-key' : 'bearer');
        // Conservative limits: live API exposes X-RateLimit-Limit: 1200/min (20/s).
        // Keep API calls conservative at 4 req/s (max 8 req/s) and CDN image reads at 12 req/s (max 24 req/s).
        this.rateLimiter.setHostRate(this.apiHost, 4.0, 8, 8.0);
        try {
            const cdnHost = new URL(this.cdnUrl).host;
            this.rateLimiter.setHostRate(cdnHost, 12.0, 24, 24.0);
        }
        catch {
            // Ignore malformed CDN host override
        }
    }
    getToken() {
        return (this.explicitToken !== undefined
            ? this.explicitToken
            : (this.dynamicToken || process.env.TOKEN_MEDIOCRE || '')).trim();
    }
    hasCredentialsConfigured() {
        return Boolean((process.env.MEDIOCRE_EMAIL || '').trim()
            && (process.env.MEDIOCRE_PASSWORD || '').trim());
    }
    hasTokenConfigured() {
        return this.getToken().length > 0 || this.hasCredentialsConfigured();
    }
    async ensureToken(forceRefresh = false) {
        if (!forceRefresh) {
            const existing = this.getToken();
            if (existing)
                return existing;
        }
        if (this.explicitToken !== undefined)
            return this.explicitToken.trim();
        if (!this.hasCredentialsConfigured()) {
            return (process.env.TOKEN_MEDIOCRE || '').trim();
        }
        if (this.loginInflight)
            return this.loginInflight;
        this.loginInflight = (async () => {
            const email = (process.env.MEDIOCRE_EMAIL || '').trim();
            const senha = (process.env.MEDIOCRE_PASSWORD || '').trim();
            const baseHeaders = {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/plain, */*',
                Origin: this.baseUrl,
                Referer: `${this.baseUrl}/`,
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            };
            if (this.dynamicRefreshToken) {
                try {
                    await this.rateLimiter.acquire(this.apiHost);
                    const refRes = await this.transport(`${this.apiUrl}/auth/refresh`, {
                        method: 'POST',
                        headers: baseHeaders,
                        body: JSON.stringify({ refresh_token: this.dynamicRefreshToken }),
                        signal: AbortSignal.timeout(15_000),
                    });
                    if (refRes.ok) {
                        const refJson = await refRes.json().catch(() => null);
                        const nextTok = String(refJson?.token || refJson?.access_token || refJson?.data?.token || '').trim();
                        if (nextTok) {
                            this.dynamicToken = nextTok;
                            if (refJson?.refresh_token)
                                this.dynamicRefreshToken = String(refJson.refresh_token).trim();
                            this.resolvedAuthMode = 'bearer';
                            return this.dynamicToken;
                        }
                    }
                }
                catch {
                    // Fall through to full credential login
                }
            }
            await this.rateLimiter.acquire(this.apiHost);
            const res = await this.transport(`${this.apiUrl}/auth/login`, {
                method: 'POST',
                headers: baseHeaders,
                body: JSON.stringify({ email, senha }),
                signal: AbortSignal.timeout(15_000),
            });
            const json = await res.json().catch(() => null);
            const tok = String(json?.token || json?.access_token || json?.data?.token || '').trim();
            if (!res.ok || !tok) {
                const msg = redactMediocreToken(String(json?.message || `HTTP ${res.status}`));
                throw new Error(`Mediocre Toons auth failed (${res.status}): ${msg}`);
            }
            this.dynamicToken = tok;
            this.dynamicRefreshToken = String(json?.refresh_token || json?.data?.refresh_token || '').trim();
            this.resolvedAuthMode = 'bearer';
            this.lastAuthMethodUsed = 'bearer';
            return this.dynamicToken;
        })().finally(() => {
            this.loginInflight = null;
        });
        return this.loginInflight;
    }
    getActiveAuthMode() {
        return this.resolvedAuthMode;
    }
    buildApiHeaders(authMode, token) {
        const base = {
            Accept: 'application/json, text/plain, */*',
            Origin: this.baseUrl,
            Referer: `${this.baseUrl}/`,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        };
        if (authMode === 'x-app-key') {
            base['x-app-key'] = token;
        }
        else {
            base.Authorization = `Bearer ${token}`;
        }
        return base;
    }
    admissionProbe = {
        url: `${MEDIOCRE_DEFAULT_API_URL}/obras/buscar?limite=1&pagina=1&temCapitulo=true`,
        expectedType: 'json',
        request: async () => {
            let token = await this.ensureToken().catch(() => '');
            if (!token) {
                return new Response(JSON.stringify({ message: 'TOKEN_MEDIOCRE / MEDIOCRE_EMAIL+MEDIOCRE_PASSWORD missing' }), {
                    status: 401,
                    headers: { 'content-type': 'application/json' },
                });
            }
            await this.rateLimiter.acquire(this.apiHost);
            const res = await this.transport(this.probeUrl, {
                headers: this.buildApiHeaders(this.resolvedAuthMode, token),
                signal: AbortSignal.timeout(15_000),
            });
            if (res.status === 401) {
                if (this.hasCredentialsConfigured()) {
                    token = await this.ensureToken(true).catch(() => token);
                    const refreshedRes = await this.transport(this.probeUrl, {
                        headers: this.buildApiHeaders('bearer', token),
                        signal: AbortSignal.timeout(15_000),
                    });
                    if (refreshedRes.ok) {
                        this.resolvedAuthMode = 'bearer';
                        this.lastAuthMethodUsed = 'bearer';
                        return refreshedRes;
                    }
                }
                const altMode = this.resolvedAuthMode === 'bearer' ? 'x-app-key' : 'bearer';
                const altRes = await this.transport(this.probeUrl, {
                    headers: this.buildApiHeaders(altMode, token),
                    signal: AbortSignal.timeout(15_000),
                });
                if (altRes.ok) {
                    this.resolvedAuthMode = altMode;
                    this.lastAuthMethodUsed = altMode;
                }
                return altRes;
            }
            if (res.ok)
                this.lastAuthMethodUsed = this.resolvedAuthMode;
            return res;
        },
    };
    getImageHeaders(url) {
        const headers = {
            Referer: `${this.baseUrl}/`,
            Origin: this.baseUrl,
            Accept: 'image/webp,image/avif,image/apng,image/*,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        };
        try {
            const host = new URL(url).host;
            const cdnHost = new URL(this.cdnUrl).host;
            if (host === this.apiHost || host === cdnHost) {
                const token = this.getToken();
                if (token && host === this.apiHost) {
                    if (this.resolvedAuthMode === 'x-app-key')
                        headers['x-app-key'] = token;
                    else
                        headers.Authorization = `Bearer ${token}`;
                }
            }
        }
        catch {
            // Relative or malformed URL keeps standard headers without credentials
        }
        return headers;
    }
    captureRateLimitHeaders(response) {
        const captured = {};
        for (const key of ['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'retry-after']) {
            const val = response.headers.get(key);
            if (val !== null)
                captured[key] = val;
        }
        if (Object.keys(captured).length > 0) {
            this.lastRateLimitHeaders = captured;
        }
    }
    async requestJson(url, options = {}) {
        const authenticated = options.authenticated !== false;
        let token = authenticated ? await this.ensureToken() : '';
        if (authenticated && !token) {
            const err = new Error('Mediocre Toons requires TOKEN_MEDIOCRE or MEDIOCRE_EMAIL/MEDIOCRE_PASSWORD in environment');
            err.status = 401;
            throw err;
        }
        const parsed = new URL(url);
        await this.rateLimiter.acquire(parsed.host);
        let authFallbackTried = false;
        let reloginTried = false;
        const maxAttempts = 3;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                const headers = authenticated
                    ? this.buildApiHeaders(this.resolvedAuthMode, token)
                    : {
                        Accept: 'application/json, text/plain, */*',
                        Origin: this.baseUrl,
                        Referer: `${this.baseUrl}/`,
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                    };
                const timeoutSignal = AbortSignal.timeout(25_000);
                const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
                const response = await this.transport(url, { headers, signal });
                this.captureRateLimitHeaders(response);
                if (authenticated && response.status === 401) {
                    if (!reloginTried && this.hasCredentialsConfigured()) {
                        reloginTried = true;
                        await response.body?.cancel().catch(() => { });
                        token = await this.ensureToken(true);
                        attempt--;
                        continue;
                    }
                    if (!authFallbackTried) {
                        authFallbackTried = true;
                        await response.body?.cancel().catch(() => { });
                        this.resolvedAuthMode = this.resolvedAuthMode === 'bearer' ? 'x-app-key' : 'bearer';
                        attempt--; // Try immediate alternate auth header cleanly without consuming retry budget
                        continue;
                    }
                }
                if (response.status === 429) {
                    const retryAfter = response.headers.get('Retry-After') || response.headers.get('x-ratelimit-reset');
                    this.rateLimiter.handle429(parsed.host, retryAfter, attempt);
                    await response.body?.cancel().catch(() => { });
                    const error = new Error(`Mediocre Toons HTTP 429 rate limited on ${parsed.host}`);
                    error.status = 429;
                    error.retryAfter = retryAfter;
                    if (attempt >= maxAttempts)
                        throw error;
                    continue;
                }
                if (!response.ok) {
                    const rawBody = await response.text().catch(() => '');
                    const safeSnippet = redactMediocreToken(rawBody.slice(0, 180), token);
                    const error = new Error(`Mediocre Toons request failed: HTTP ${response.status} - ${safeSnippet}`);
                    error.status = response.status;
                    throw error;
                }
                this.rateLimiter.recordSuccess(parsed.host);
                if (authenticated)
                    this.lastAuthMethodUsed = this.resolvedAuthMode;
                return (await response.json());
            }
            catch (err) {
                const sanitizedMsg = redactMediocreToken(String(err?.message || 'Request failed'), token);
                if (err && typeof err === 'object')
                    err.message = sanitizedMsg;
                if (err?.status && err.status >= 400 && err.status < 500 && err.status !== 429) {
                    throw err;
                }
                if (attempt >= maxAttempts)
                    throw err;
                await new Promise((r) => setTimeout(r, 800 * attempt));
            }
        }
        throw new Error(`Mediocre Toons request failed after ${maxAttempts} attempts`);
    }
    normalizeCatalogWork = (item) => {
        const idRaw = item.obr_id ?? item.id;
        const titleRaw = item.obr_nome ?? item.nome ?? item.title;
        if (idRaw == null || !titleRaw)
            return null;
        const title = decodeHtmlEntities(String(titleRaw)).trim();
        const id = String(idRaw);
        const slugRaw = typeof item.obr_slug === 'string' && item.obr_slug.trim()
            ? item.obr_slug.trim()
            : (typeof item.slug === 'string' && item.slug.trim() ? item.slug.trim() : slugify(title));
        return {
            sourceWorkId: id,
            title,
            slug: slugify(slugRaw),
            coverUrl: resolveMediocreCoverUrl(this.cdnUrl, id, item.obr_imagem ?? item.imagem ?? item.capa),
            updatedAt: item.atualizado_em || item.obr_atualizado_em || item.updatedAt || item.criada_em || undefined,
        };
    };
    async fetchUpdatedWorks(cursor, options) {
        const mode = options?.mode || 'maintenance';
        if (mode === 'bootstrap') {
            const page = Math.max(1, cursor ? parseInt(cursor, 10) || 1 : 1);
            const url = `${this.apiUrl}/obras/buscar?limite=${PAGE_SIZE}&pagina=${page}&temCapitulo=true&ordenarPor=view_geral&formato=${ALL_FORMATS_PARAM}`;
            const payload = await this.requestJson(url);
            const items = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload) ? payload : []);
            const works = items.map(this.normalizeCatalogWork).filter((w) => Boolean(w));
            const hasNext = Boolean(payload?.pagination?.hasNextPage)
                || (typeof payload?.pagination?.totalPages === 'number' && page < payload.pagination.totalPages)
                || (items.length === PAGE_SIZE && payload?.pagination?.hasNextPage !== false);
            return {
                works,
                nextCursor: hasNext ? String(page + 1) : null,
            };
        }
        const offset = Math.max(0, cursor ? parseInt(cursor, 10) || 0 : 0);
        const buildLatestUrl = (includeFormat) => `${this.apiUrl}/obras/atualizadas-recentes?limit=${PAGE_SIZE}&offset=${offset}${includeFormat ? `&formato=${encodeURIComponent(ALL_FORMATS_PARAM)}` : ''}`;
        let payload;
        try {
            payload = await this.requestJson(buildLatestUrl(true));
        }
        catch (err) {
            if (err?.status === 400 || err?.status === 422) {
                payload = await this.requestJson(buildLatestUrl(false));
            }
            else {
                throw err;
            }
        }
        const items = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload) ? payload : []);
        const works = items.map(this.normalizeCatalogWork).filter((w) => Boolean(w));
        const hasNext = Boolean(payload?.pagination?.hasNextPage)
            || (items.length === PAGE_SIZE && offset + items.length < Number(payload?.pagination?.total || items.length + 1));
        return {
            works,
            nextCursor: hasNext ? String(offset + items.length) : null,
        };
    }
    async searchWorks(query) {
        const clean = String(query || '').trim();
        if (!clean)
            return [];
        const url = `${this.apiUrl}/obras/buscar?limite=${PAGE_SIZE}&pagina=1&temCapitulo=true&formato=${ALL_FORMATS_PARAM}&string=${encodeURIComponent(clean)}`;
        const payload = await this.requestJson(url);
        const items = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload) ? payload : []);
        return items.map(this.normalizeCatalogWork).filter((w) => Boolean(w));
    }
    async fetchWorkSnapshot(sourceWorkId, signal) {
        const cleanId = encodeURIComponent(String(sourceWorkId).trim());
        const payload = await this.requestJson(`${this.apiUrl}/obras/${cleanId}`, { signal });
        const data = (payload?.data && typeof payload.data === 'object' && !Array.isArray(payload.data))
            ? payload.data
            : payload;
        const idNum = data?.obr_id ?? data?.id ?? sourceWorkId;
        const rawTitle = data?.obr_nome ?? data?.nome ?? data?.title;
        if (!data || !rawTitle) {
            throw new Error(`Work not found on Mediocre Toons: ${sourceWorkId}`);
        }
        const title = decodeHtmlEntities(String(rawTitle)).trim();
        const rawTags = Array.isArray(data.tags) ? data.tags : (Array.isArray(data.generos) ? data.generos : []);
        const genres = Array.from(new Set(rawTags
            .map((t) => decodeHtmlEntities(String(t?.tag_nome ?? t?.nome ?? t?.name ?? t ?? '')).trim())
            .filter(Boolean)));
        const alternativeTitles = parseMediocreAltTitles(data.obr_titulos_alternativos ?? data.titulos_alternativos ?? data.alternativeTitles);
        const synopsisRaw = data.obr_descricao ?? data.descricao ?? data.description ?? '';
        const synopsis = synopsisRaw ? decodeHtmlEntities(String(synopsisRaw)).trim() : '';
        const rawFormat = data.formato?.nome ?? data.formato_nome ?? data.obr_formato ?? data.formato;
        const kind = mapKind(rawFormat, genres);
        const ageRating = extractAgeRating(data, genres);
        const slug = slugify(typeof data.obr_slug === 'string' && data.obr_slug.trim() ? data.obr_slug : title);
        const details = {
            sourceWorkId: String(idNum),
            title,
            slug,
            coverUrl: resolveMediocreCoverUrl(this.cdnUrl, idNum, data.obr_imagem ?? data.imagem ?? data.capa),
            synopsis,
            author: typeof data.autor === 'string' ? decodeHtmlEntities(data.autor).trim() : (typeof data.obr_autor === 'string' ? decodeHtmlEntities(data.obr_autor).trim() : undefined),
            artist: typeof data.artista === 'string' ? decodeHtmlEntities(data.artista).trim() : (typeof data.obr_artista === 'string' ? decodeHtmlEntities(data.obr_artista).trim() : undefined),
            kind,
            status: mapStatus(data.obr_status ?? data.status?.nome ?? data.status),
            ageRating,
            contentRating: ageRating !== undefined ? (ageRating >= 18 ? 'ADULT_18' : 'GENERAL') : undefined,
            language: 'pt-BR',
            edition: 'default',
            genres,
            alternativeTitles,
            raw: {
                provider: 'mediocretoons',
                obr_id: data.obr_id ?? data.id ?? null,
                obr_status: data.obr_status ?? data.status ?? null,
                formato: rawFormat ?? null,
                ...(ageRating !== undefined ? { contentRating: ageRating >= 18 ? 'ADULT_18' : 'GENERAL', age_rating: ageRating } : {}),
                language: 'pt-BR',
                tags: genres,
                alternativeTitles,
            },
        };
        const rawChapters = Array.isArray(data.capitulos) ? data.capitulos : [];
        const chapters = [];
        for (const ch of rawChapters) {
            const capId = ch?.cap_id ?? ch?.id;
            const capNum = Number(ch?.cap_num ?? ch?.numero);
            if (capId == null || !Number.isFinite(capNum))
                continue;
            const capNumStr = String(ch?.cap_num ?? ch?.numero).replace(/\.0+$/, '');
            const capName = decodeHtmlEntities(String(ch?.cap_nome ?? ch?.nome ?? `Capítulo ${capNumStr}`)).trim();
            chapters.push({
                sourceChapterId: String(capId),
                displayNumber: capNumStr,
                number: capNum,
                title: capName,
                createdAt: ch?.cap_lancado_em || ch?.cap_criado_em || ch?.criado_em || undefined,
                pageCount: typeof ch?.paginas_total === 'number' ? ch.paginas_total : null,
            });
        }
        chapters.sort((a, b) => a.number - b.number);
        return { details, chapters };
    }
    async fetchWorkDetails(sourceWorkId) {
        return (await this.fetchWorkSnapshot(sourceWorkId)).details;
    }
    async fetchChapters(sourceWorkId) {
        return (await this.fetchWorkSnapshot(sourceWorkId)).chapters;
    }
    async fetchChapterPages(sourceChapterId, _chapterNumber) {
        const cleanCapId = encodeURIComponent(String(sourceChapterId).trim());
        const payload = await this.requestJson(`${this.apiUrl}/capitulos/${cleanCapId}`);
        const data = (payload?.data && typeof payload.data === 'object' && !Array.isArray(payload.data))
            ? payload.data
            : payload;
        if (!data) {
            throw new Error(`Chapter details not found on Mediocre Toons: ${sourceChapterId}`);
        }
        // Inline pages support if API directly embeds them
        const inlinePages = Array.isArray(data.paginas) ? data.paginas : (Array.isArray(data.imagens) ? data.imagens : null);
        if (inlinePages && inlinePages.length > 0) {
            return [...inlinePages]
                .sort((a, b) => Number(a?.ordem ?? 0) - Number(b?.ordem ?? 0))
                .map((p) => resolveMediocrePageUrl(this.cdnUrl, typeof p === 'string' ? p : (p?.url ?? p?.src ?? p?.caminho)))
                .filter((u) => Boolean(u));
        }
        const capUuid = String(data.cap_uuid ?? data.uuid ?? '').trim();
        const mangaId = data.obr_id ?? data.obra_id;
        const capNum = data.cap_num ?? data.numero;
        if (!capUuid) {
            throw new Error(`Mediocre chapter ${sourceChapterId} missing cap_uuid`);
        }
        const cleanCdn = this.cdnUrl.replace(/\/+$/, '');
        const manifestCandidates = [];
        if (mangaId != null && capNum != null && String(capNum).trim() !== '') {
            const cleanNum = String(capNum).trim().replace(/\.0+$/, '');
            manifestCandidates.push(`${cleanCdn}/obras/${encodeURIComponent(String(mangaId))}/capitulos/${encodeURIComponent(cleanNum)}/${encodeURIComponent(capUuid)}.json`);
        }
        manifestCandidates.push(`${cleanCdn}/capitulos/${encodeURIComponent(capUuid)}.json`);
        let lastErr;
        for (const manifestUrl of manifestCandidates) {
            try {
                const list = await this.requestJson(manifestUrl, { authenticated: false });
                if (!Array.isArray(list) || list.length === 0)
                    continue;
                return [...list]
                    .sort((a, b) => Number(a?.ordem ?? 0) - Number(b?.ordem ?? 0))
                    .map((item) => resolveMediocrePageUrl(this.cdnUrl, typeof item === 'string' ? item : (item?.url ?? item?.src)))
                    .filter((u) => Boolean(u));
            }
            catch (err) {
                lastErr = err;
            }
        }
        if (lastErr)
            throw lastErr;
        throw new Error(`Mediocre chapter ${sourceChapterId} returned empty page list`);
    }
}
