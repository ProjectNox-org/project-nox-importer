import { performance } from 'node:perf_hooks';
import { Logger } from '../../core/logger.js';
import { inspectImage } from '../../storage/media.js';
import { optimizePageToWebp } from '../../storage/webp-optimizer.js';
import { readImageBody } from '../../core/bounded-body.js';
import { matchWorkCandidate } from '../../core/matching.js';
import { redactMediocreToken, } from './mediocretoons-adapter.js';
export const MEDIOCRE_DIAGNOSTIC_SETTING_KEY = 'importer_mediocre_diagnostic_v1';
export const MEDIOCRE_PREFERRED_SETTING_KEY = 'importer_mediocre_preferred';
const logger = new Logger('MediocreDiagnostic');
export function isMediocrePreferredEnv() {
    return String(process.env.MEDIOCRE_PREFERRED || '').trim().toLowerCase() === 'true';
}
export async function resolveMediocrePreferred(pool) {
    if (isMediocrePreferredEnv())
        return true;
    if (!pool)
        return false;
    try {
        const res = await pool.query(`SELECT value FROM settings WHERE key = $1 LIMIT 1`, [MEDIOCRE_PREFERRED_SETTING_KEY]);
        const val = String(res.rows[0]?.value || '').trim().toLowerCase();
        return val === 'true' || val === '1' || val === '"true"';
    }
    catch {
        return false;
    }
}
export function sanitizeDiagnosticPayload(value) {
    const token = (process.env.TOKEN_MEDIOCRE || '').trim();
    const walk = (node) => {
        if (typeof node === 'string')
            return redactMediocreToken(node, token);
        if (Array.isArray(node))
            return node.map(walk);
        if (node && typeof node === 'object') {
            const out = {};
            for (const [k, v] of Object.entries(node)) {
                if (/token|secret|password|authorization|api.?key/i.test(k) && k !== 'tokenPresent') {
                    out[k] = '[REDACTED]';
                }
                else {
                    out[k] = walk(v);
                }
            }
            return out;
        }
        return node;
    };
    return walk(value);
}
export async function runMediocreStartupDiagnostic(pool, adapter) {
    const startedAt = new Date().toISOString();
    const report = {
        startedAt,
        tokenPresent: adapter.hasTokenConfigured(),
        baseUrl: adapter.baseUrl,
        preferredEnv: isMediocrePreferredEnv(),
        egress: null,
        hostProbes: [],
        auth: null,
        catalog: null,
        latest: null,
        searchMatches: [],
        workSamples: [],
        chapterBenchmark: null,
        errors: [],
    };
    if (!report.tokenPresent) {
        report.completedAt = new Date().toISOString();
        const safe = sanitizeDiagnosticPayload(report);
        await persistDiagnostic(pool, safe);
        return safe;
    }
    try {
        // 0. Public egress IP & per-host connectivity check (non-blocking diagnostics, zero secrets)
        try {
            const traceRes = await fetch('https://cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(5_000) });
            if (traceRes.ok) {
                const text = await traceRes.text();
                const kv = {};
                for (const line of text.split(/\r?\n/)) {
                    const eq = line.indexOf('=');
                    if (eq > 0)
                        kv[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
                }
                report.egress = {
                    ip: kv.ip || null,
                    loc: kv.loc || null,
                    colo: kv.colo || null,
                    warp: kv.warp || null,
                };
            }
        }
        catch (err) {
            report.egress = { error: redactMediocreToken(err?.message || 'trace_failed') };
        }
        for (const probeUrl of [
            'https://api.laranjatoons.com/obras/atualizadas-recentes?limit=1&offset=0',
            'https://laranjatoons.com',
            'https://cdn.laranjatoons.com',
        ]) {
            const h0 = performance.now();
            try {
                const r = await fetch(probeUrl, {
                    headers: { 'User-Agent': 'Mozilla/5.0' },
                    signal: AbortSignal.timeout(8_000),
                });
                await r.body?.cancel().catch(() => { });
                report.hostProbes.push({ url: probeUrl, status: r.status, latencyMs: Math.round(performance.now() - h0) });
            }
            catch (err) {
                report.hostProbes.push({
                    url: probeUrl,
                    status: null,
                    latencyMs: Math.round(performance.now() - h0),
                    error: redactMediocreToken(err?.message || 'probe_failed'),
                });
            }
        }
        // 1. Auth & admission probe
        const authStarted = performance.now();
        const probeRes = await adapter.admissionProbe.request();
        const authMs = Math.round(performance.now() - authStarted);
        const probeJson = await probeRes.json().catch(() => null);
        report.auth = {
            ok: probeRes.ok,
            httpStatus: probeRes.status,
            authMethod: adapter.getActiveAuthMode(),
            latencyMs: authMs,
            rateLimitHeaders: {
                limit: probeRes.headers.get('x-ratelimit-limit'),
                remaining: probeRes.headers.get('x-ratelimit-remaining'),
                reset: probeRes.headers.get('x-ratelimit-reset'),
            },
            sampleTotal: probeJson?.pagination?.total ?? probeJson?.pagination?.totalItems ?? null,
        };
        if (!probeRes.ok) {
            report.errors.push(`auth_probe_http_${probeRes.status}`);
            report.completedAt = new Date().toISOString();
            const safe = sanitizeDiagnosticPayload(report);
            await persistDiagnostic(pool, safe);
            return safe;
        }
        // 2. Full catalog (paginated buscar) + latest updates timing
        const catStarted = performance.now();
        const bootstrapRes = await adapter.fetchUpdatedWorks('1', { mode: 'bootstrap' });
        report.catalog = {
            latencyMs: Math.round(performance.now() - catStarted),
            sampleCount: bootstrapRes.works.length,
            hasNextCursor: Boolean(bootstrapRes.nextCursor),
            paginationTotal: probeJson?.pagination?.total ?? probeJson?.pagination?.totalItems ?? null,
            paginationTotalPages: probeJson?.pagination?.totalPages ?? null,
            sampleTitles: bootstrapRes.works.slice(0, 5).map((w) => ({ id: w.sourceWorkId, title: w.title })),
        };
        const latestStarted = performance.now();
        const latestRes = await adapter.fetchUpdatedWorks('0', { mode: 'maintenance' });
        report.latest = {
            latencyMs: Math.round(performance.now() - latestStarted),
            sampleCount: latestRes.works.length,
            hasNextCursor: Boolean(latestRes.nextCursor),
            sampleTitles: latestRes.works.slice(0, 5).map((w) => ({ id: w.sourceWorkId, title: w.title, updatedAt: w.updatedAt })),
        };
        // 3. Search & cross-check against existing PG18 works (anti-duplication verification)
        const sampleExisting = await pool.query(`SELECT id::text, title, slug, aliases
         FROM works
        WHERE published = true AND length(title) BETWEEN 4 AND 40
        ORDER BY updated_at DESC
        LIMIT 3`).catch(() => ({ rows: [] }));
        const queryStrings = [
            ...(bootstrapRes.works[0]?.title ? [bootstrapRes.works[0].title] : []),
            ...sampleExisting.rows.slice(0, 2).map((r) => r.title),
        ];
        for (const q of queryStrings.slice(0, 3)) {
            try {
                const s0 = performance.now();
                const found = await adapter.searchWorks(q);
                const searchMs = Math.round(performance.now() - s0);
                let matchedExistingTitle = null;
                for (const cand of found.slice(0, 5)) {
                    for (const existing of sampleExisting.rows) {
                        const m = matchWorkCandidate(existing, { title: cand.title, slug: cand.slug });
                        if (m.matched && m.confidenceScore >= 0.85) {
                            matchedExistingTitle = `${existing.title} (${m.matchMethod}:${m.confidenceScore.toFixed(2)})`;
                            break;
                        }
                    }
                    if (matchedExistingTitle)
                        break;
                }
                report.searchMatches.push({
                    query: q,
                    latencyMs: searchMs,
                    count: found.length,
                    firstTitle: found[0]?.title || null,
                    matchedExistingPgWork: matchedExistingTitle,
                });
            }
            catch (err) {
                report.errors.push(`search_${q}:${redactMediocreToken(err?.message || 'err')}`);
            }
        }
        // 4. Work details + chapters on up to 2 works
        const candidateWorks = latestRes.works.slice(0, 2);
        let benchmarkWorkAndChap = null;
        for (const w of candidateWorks) {
            try {
                const d0 = performance.now();
                const snap = await adapter.fetchWorkSnapshot(w.sourceWorkId);
                const detailsMs = Math.round(performance.now() - d0);
                report.workSamples.push({
                    sourceWorkId: snap.details.sourceWorkId,
                    title: snap.details.title,
                    altTitlesCount: snap.details.alternativeTitles?.length || 0,
                    hasCoverUrl: Boolean(snap.details.coverUrl),
                    coverUrlExt: snap.details.coverUrl ? snap.details.coverUrl.split('.').pop()?.split('?')[0] : null,
                    synopsisLength: (snap.details.synopsis || '').length,
                    author: snap.details.author || null,
                    artist: snap.details.artist || null,
                    kind: snap.details.kind || null,
                    status: snap.details.status || null,
                    ageRating: snap.details.ageRating ?? null,
                    tagsCount: snap.details.genres?.length || 0,
                    sampleTags: (snap.details.genres || []).slice(0, 8),
                    chaptersCount: snap.chapters.length,
                    latestChapter: snap.chapters.at(-1) ? {
                        id: snap.chapters.at(-1).sourceChapterId,
                        num: snap.chapters.at(-1).displayNumber,
                        createdAt: snap.chapters.at(-1).createdAt,
                    } : null,
                    latencyMs: detailsMs,
                });
                if (!benchmarkWorkAndChap && snap.chapters.length > 0) {
                    const ch = snap.chapters[0];
                    benchmarkWorkAndChap = {
                        workId: snap.details.sourceWorkId,
                        title: snap.details.title,
                        chapterId: ch.sourceChapterId,
                        chapterNum: ch.displayNumber || String(ch.number),
                    };
                }
            }
            catch (err) {
                report.errors.push(`work_${w.sourceWorkId}:${redactMediocreToken(err?.message || 'err')}`);
            }
        }
        // 5. Real chapter pages & WebP integrity/passthrough benchmark (capped at 5 pages)
        if (benchmarkWorkAndChap) {
            try {
                const p0 = performance.now();
                const pageUrls = await adapter.fetchChapterPages(benchmarkWorkAndChap.chapterId);
                const pagesListMs = Math.round(performance.now() - p0);
                const sampled = pageUrls.slice(0, 5);
                const pageStats = [];
                let totalSampleBytes = 0;
                let totalDownloadMs = 0;
                let allWebpMagic = sampled.length > 0;
                let allOptimizedSkipped = sampled.length > 0;
                for (let idx = 0; idx < sampled.length; idx++) {
                    const pageUrl = sampled[idx];
                    const dlStart = performance.now();
                    const res = await fetch(pageUrl, {
                        headers: adapter.getImageHeaders(pageUrl),
                        signal: AbortSignal.timeout(15_000),
                    });
                    const body = res.ok ? await readImageBody(res) : null;
                    const dlMs = Math.round(performance.now() - dlStart);
                    const contentType = res.headers.get('content-type');
                    if (!body) {
                        allWebpMagic = false;
                        allOptimizedSkipped = false;
                        pageStats.push({ idx: idx + 1, status: res.status, dlMs, error: 'DOWNLOAD_FAILED' });
                        continue;
                    }
                    totalSampleBytes += body.byteLength;
                    totalDownloadMs += dlMs;
                    const info = await inspectImage(body);
                    if (info.mime !== 'image/webp')
                        allWebpMagic = false;
                    const opt = await optimizePageToWebp(body);
                    if (opt.reencoded || !opt.skippedReason)
                        allOptimizedSkipped = false;
                    pageStats.push({
                        idx: idx + 1,
                        status: res.status,
                        contentType,
                        bytes: body.byteLength,
                        dlMs,
                        magicMime: info.mime,
                        width: info.width,
                        height: info.height,
                        webpReencoded: opt.reencoded,
                        webpSkippedReason: opt.skippedReason || null,
                        encodeMs: Math.round(opt.encodeMs),
                    });
                }
                const avgPageDlMs = sampled.length ? Math.round(totalDownloadMs / sampled.length) : 0;
                const estimatedFullChapterDownloadMs = pageUrls.length && sampled.length
                    ? Math.round((totalDownloadMs / sampled.length) * Math.ceil(pageUrls.length / 6))
                    : 0;
                report.chapterBenchmark = {
                    workId: benchmarkWorkAndChap.workId,
                    workTitle: benchmarkWorkAndChap.title,
                    chapterId: benchmarkWorkAndChap.chapterId,
                    chapterNum: benchmarkWorkAndChap.chapterNum,
                    totalPages: pageUrls.length,
                    sampledPages: sampled.length,
                    pagesListMs,
                    avgPageDownloadMs: avgPageDlMs,
                    estimatedWaveChapterDownloadMs: estimatedFullChapterDownloadMs,
                    totalSampleBytes,
                    throughputKBps: totalDownloadMs > 0 ? Math.round((totalSampleBytes / 1024) / (totalDownloadMs / 1000)) : 0,
                    allWebpVerifiedByMagicBytes: allWebpMagic,
                    allReencodeSkipped: allOptimizedSkipped,
                    pages: pageStats,
                };
            }
            catch (err) {
                report.errors.push(`chapter_bench:${redactMediocreToken(err?.message || 'err')}`);
            }
        }
    }
    catch (err) {
        report.errors.push(`fatal:${redactMediocreToken(err?.message || 'err')}`);
    }
    report.completedAt = new Date().toISOString();
    report.rateLimitHeaders = adapter.lastRateLimitHeaders;
    const safe = sanitizeDiagnosticPayload(report);
    await persistDiagnostic(pool, safe);
    logger.info('Mediocre startup diagnostic completed', {
        tokenPresent: safe.tokenPresent,
        authOk: safe.auth?.ok ?? false,
        authStatus: safe.auth?.httpStatus ?? null,
        totalWorks: safe.catalog?.paginationTotal ?? null,
        errorsCount: Array.isArray(safe.errors) ? safe.errors.length : 0,
    });
    return safe;
}
async function persistDiagnostic(pool, payload) {
    try {
        await pool.query(`INSERT INTO settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [MEDIOCRE_DIAGNOSTIC_SETTING_KEY, JSON.stringify(payload)]);
    }
    catch (err) {
        logger.warn('Failed to persist Mediocre startup diagnostic', {
            error: redactMediocreToken(err?.message || 'db_error'),
        });
    }
}
