/**
 * Project Nox Importer Supremo V3.0 — Adaptive Pre-Telegram WebP Optimizer (Gate G3)
 *
 * - Configures sharp.cache(false) & sharp.concurrency(1) with a bounded global
 *   semaphore to prevent native libvips arena bloat and OOM kills.
 * - Aims for ~5 MB average per chapter while preserving small-text readability (quality
 *   floor >= 64), alpha/transparency, and animated frames without wasteful re-encoding
 *   of already-small WebP images.
 */
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import { inspectImage } from './media.js';
import { detectContainerRamMiB } from '../lite/memory-pressure.js';
function resolveRssBypassBytes() {
    const explicit = Number(process.env.MEMORY_WEBP_BYPASS_RSS_MIB || '');
    if (Number.isFinite(explicit) && explicit >= 380) {
        return Math.floor(explicit) * 1024 * 1024;
    }
    const containerMiB = detectContainerRamMiB();
    const mib = containerMiB >= 900 ? Math.round(containerMiB * 0.56) : 460;
    return mib * 1024 * 1024;
}
function isUnderRssPressure() {
    return process.memoryUsage().rss >= resolveRssBypassBytes();
}
function toZeroCopyBuffer(bytes) {
    return Buffer.isBuffer(bytes)
        ? bytes
        : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
sharp.cache(false);
sharp.concurrency(1);
// Bounds simultaneous native libvips decodes/encodes so worker RSS stays inside container envelope.
// Heavy strips (> 4.5 MP) are serialized on a 1-slot native lane so 800x15587 strips never overlap (~200 MiB libwebp spikes).
const MAX_CONCURRENT_SHARP_JOBS = Math.min(2, Math.max(1, Number(process.env.WEBP_MAX_CONCURRENT || '1')));
const HEAVY_STRIP_PIXELS = 4_500_000;
const MAX_CONCURRENT_HEAVY_STRIPS = Math.max(1, Number(process.env.WEBP_MAX_CONCURRENT_HEAVY || '1'));
const WEBP_SLOT_WAIT_TIMEOUT_MS = Math.max(1_000, Number(process.env.WEBP_SLOT_WAIT_TIMEOUT_MS || '8000'));
const WEBP_ENCODE_TIMEOUT_MS = Math.max(2_000, Number(process.env.WEBP_ENCODE_TIMEOUT_MS || '12000'));
const NORMALIZE_LIMIT_INPUT_PIXELS = 64_000_000;
const OPTIMIZE_LIMIT_INPUT_PIXELS = 32_000_000;
let activeSharpJobs = 0;
let activeHeavyStrips = 0;
let lastGcHintAt = 0;
const sharpWaiters = [];
const heavyStripWaiters = [];
function maybeHintGcForLargeImage(bytesIn, pixels) {
    const rss = process.memoryUsage().rss;
    const highNativeRssBytes = Math.min(720, Math.round(detectContainerRamMiB() * 0.48)) * 1024 * 1024;
    if (bytesIn <= 2_500_000 && pixels <= 4_500_000 && rss <= highNativeRssBytes)
        return;
    const gcFn = globalThis.gc;
    if (typeof gcFn !== 'function')
        return;
    const now = Date.now();
    if (now - lastGcHintAt < 10_000)
        return;
    if (rss > 460 * 1024 * 1024) {
        lastGcHintAt = now;
        gcFn();
    }
}
async function acquireBoundedLane(getActive, setActive, waiters, capacity, maxQueued, timeoutCode) {
    if (getActive() >= capacity && waiters.length >= maxQueued) {
        throw new Error(`${timeoutCode}_QUEUE_SATURATED`);
    }
    while (getActive() >= capacity) {
        await new Promise((resolve, reject) => {
            let settled = false;
            const waiter = () => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                resolve();
            };
            const timer = setTimeout(() => {
                if (settled)
                    return;
                settled = true;
                const idx = waiters.indexOf(waiter);
                if (idx >= 0)
                    waiters.splice(idx, 1);
                reject(new Error(`${timeoutCode}_WAIT_TIMEOUT`));
            }, WEBP_SLOT_WAIT_TIMEOUT_MS);
            timer.unref();
            waiters.push(waiter);
        });
    }
    setActive(getActive() + 1);
    return () => {
        setActive(Math.max(0, getActive() - 1));
        const next = waiters.shift();
        if (next)
            next();
    };
}
async function withSharpSlot(fn) {
    const release = await acquireBoundedLane(() => activeSharpJobs, (v) => { activeSharpJobs = v; }, sharpWaiters, MAX_CONCURRENT_SHARP_JOBS, Math.max(6, MAX_CONCURRENT_SHARP_JOBS * 6), 'WEBP_SHARP_SLOT');
    try {
        return await fn();
    }
    finally {
        release();
    }
}
async function withHeavyStripSlot(fn) {
    const release = await acquireBoundedLane(() => activeHeavyStrips, (v) => { activeHeavyStrips = v; }, heavyStripWaiters, MAX_CONCURRENT_HEAVY_STRIPS, Math.max(12, MAX_CONCURRENT_HEAVY_STRIPS * 12), 'WEBP_HEAVY_SLOT');
    try {
        return await fn();
    }
    finally {
        release();
    }
}
async function withEncodeDeadline(fn, timeoutMs) {
    let timer;
    try {
        return await Promise.race([
            fn(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('WEBP_ENCODE_DEADLINE_EXCEEDED')), timeoutMs);
                timer.unref();
            }),
        ]);
    }
    finally {
        if (timer)
            clearTimeout(timer);
    }
}
async function runBoundedSharpTask(isHeavy, fn, timeoutMs = WEBP_ENCODE_TIMEOUT_MS) {
    const run = () => withSharpSlot(fn);
    return withEncodeDeadline(() => (isHeavy ? withHeavyStripSlot(run) : run()), timeoutMs);
}
export const DEFAULT_CHAPTER_TARGET_BYTES = 5 * 1024 * 1024; // 5 MiB average per chapter
export const DEFAULT_READABLE_MIN_QUALITY = 64;
export function isAnimatedGif(bytes) {
    if (bytes.byteLength < 14 || bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46)
        return false;
    let gceCount = 0;
    for (let i = 10; i < bytes.byteLength - 2; i++) {
        if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) {
            gceCount += 1;
            if (gceCount >= 2)
                return true;
        }
    }
    return false;
}
export async function convertAnimatedWebpToStaticWebp(inputBytes) {
    if (isUnderRssPressure() && inputBytes.byteLength > 8_000_000) {
        throw new Error('RSS_PRESSURE_ANIMATED_WEBP_SKIPPED');
    }
    const isHeavy = inputBytes.byteLength > 2_500_000;
    return runBoundedSharpTask(isHeavy, async () => {
        const out = await sharp(toZeroCopyBuffer(inputBytes), {
            animated: false,
            page: 0,
            limitInputPixels: 48_000_000,
            sequentialRead: true,
        })
            .resize({ width: 4096, height: 16000, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 82, effort: 1 })
            .toBuffer();
        const outBytes = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
        return { bytes: outBytes, info: inspectImage(outBytes) };
    });
}
function isTextOrHtmlPayload(bytes) {
    const sample = Buffer.from(bytes.subarray(0, Math.min(256, bytes.byteLength)))
        .toString('utf8')
        .trimStart()
        .toLowerCase();
    return sample.startsWith('<!doctype')
        || sample.startsWith('<html')
        || sample.startsWith('<head')
        || sample.startsWith('<body')
        || sample.startsWith('<?xml')
        || (sample.startsWith('{') && sample.includes('"error"'));
}
/**
 * Normalizes oversized (>19 MB), extreme-dimension (>10k px or >80M px), or
 * animated WebP/GIF buffers before `inspectImage()` runs so legitimate large
 * comics never fail ingestion unnecessarily.
 */
export async function normalizePageImageBeforeInspect(inputBytes) {
    try {
        const info = inspectImage(inputBytes);
        if (!isAnimatedGif(inputBytes)) {
            return { bytes: inputBytes, info };
        }
    }
    catch (err) {
        if (isTextOrHtmlPayload(inputBytes)) {
            throw new Error('PAGE_NON_IMAGE_RESPONSE: Origin returned HTML/JSON instead of image bytes.');
        }
        const msg = String(err?.message || '');
        const recoverableImageError = msg.includes('animadas')
            || msg.includes('máximo 19 MB')
            || msg.includes('Dimensões inválidas')
            || msg.includes('PNG incompleto')
            || msg.includes('JPEG inválido')
            || msg.includes('AVIF inválido');
        if (!recoverableImageError) {
            throw err;
        }
    }
    if (isUnderRssPressure() && inputBytes.byteLength > 4_000_000) {
        throw new Error('RSS_PRESSURE_NORMALIZE_SKIPPED');
    }
    const inputView = toZeroCopyBuffer(inputBytes);
    const normalizeSharpOpts = {
        animated: false,
        page: 0,
        limitInputPixels: NORMALIZE_LIMIT_INPUT_PIXELS,
        sequentialRead: true,
    };
    return runBoundedSharpTask(true, async () => {
        const meta = await sharp(inputView, normalizeSharpOpts)
            .metadata()
            .catch(() => null);
        const width = Number(meta?.width || 0);
        const height = Number(meta?.height || 0);
        if (width > 0 && height > 0 && width * height > NORMALIZE_LIMIT_INPUT_PIXELS) {
            throw new Error(`Dimensões inválidas ou imagem muito grande (${width}x${height}).`);
        }
        const isWebtoonStrip = width > 0 && height > 0 && width <= 2600 && height / width >= 4;
        const maxW = isWebtoonStrip ? Math.min(width, 2000) : Math.min(width || 2400, 2400);
        const maxH = isWebtoonStrip ? Math.min(height, 16000) : Math.min(height || 16000, 16000);
        const qualities = inputBytes.byteLength > 20_000_000 ? [72] : [78, 68];
        for (const quality of qualities) {
            const out = await sharp(inputView, normalizeSharpOpts)
                .resize({ width: maxW, height: maxH, fit: 'inside', withoutEnlargement: true })
                .webp({ quality, effort: 1 })
                .toBuffer();
            if (out.byteLength <= 18_500_000 || quality === qualities[qualities.length - 1]) {
                const outBytes = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
                return { bytes: outBytes, info: inspectImage(outBytes) };
            }
        }
        throw new Error('Cada página deve ter no máximo 19 MB e no mínimo 24 bytes.');
    }, 18_000);
}
export async function optimizePageToWebp(inputBytes, options = {}) {
    const bytesIn = inputBytes.byteLength;
    const pageCount = Math.max(1, options.pageCount ?? 15);
    const targetChapterBytes = options.targetChapterBytes ?? DEFAULT_CHAPTER_TARGET_BYTES;
    const budgetBytes = options.budgetBytesPerPage ?? Math.max(85_000, Math.floor(targetChapterBytes / pageCount));
    const minQuality = Math.max(60, options.minQuality ?? DEFAULT_READABLE_MIN_QUALITY);
    const effort = Math.min(6, Math.max(0, options.effort ?? 3));
    // Quick animation guard via raw binary inspection before sharp decode
    if (isAnimatedGif(inputBytes)) {
        const info = inspectImage(inputBytes);
        return {
            bytes: inputBytes,
            info,
            mime: info.mime,
            bytesIn,
            bytesOut: bytesIn,
            encodeMs: 0,
            qualityUsed: null,
            reencoded: false,
            hasAlpha: true,
            animated: true,
            skippedReason: 'ANIMATED_GIF_PRESERVED',
        };
    }
    let preInfo;
    try {
        preInfo = inspectImage(inputBytes);
    }
    catch (err) {
        // Convert animated WebP frame 0 to static WebP cleanly instead of failing with 'Imagens animadas'
        if (String(err?.message || '').includes('animadas')) {
            const converted = await convertAnimatedWebpToStaticWebp(inputBytes);
            return {
                bytes: converted.bytes,
                info: converted.info,
                mime: 'image/webp',
                bytesIn,
                bytesOut: converted.bytes.byteLength,
                encodeMs: 0,
                qualityUsed: 82,
                reencoded: true,
                hasAlpha: false,
                animated: false,
                skippedReason: null,
            };
        }
        throw err;
    }
    const pixels = Math.max(1, (preInfo.width || 800) * (preInfo.height || 1200));
    // Skip wasted re-encoding when already compact WebP within per-page budget
    if (preInfo.mime === 'image/webp' && bytesIn <= budgetBytes) {
        return {
            bytes: inputBytes,
            info: preInfo,
            mime: 'image/webp',
            bytesIn,
            bytesOut: bytesIn,
            encodeMs: 0,
            qualityUsed: null,
            reencoded: false,
            hasAlpha: false,
            animated: false,
            skippedReason: 'ALREADY_WEBP_WITHIN_BUDGET',
        };
    }
    // Also avoid wasteful generation-loss or OOM-prone native libvips decodes on already-compact WebPs up to 2.5 MiB
    if (preInfo.mime === 'image/webp' && bytesIn <= Math.max(budgetBytes, 2_500_000)) {
        return {
            bytes: inputBytes,
            info: preInfo,
            mime: 'image/webp',
            bytesIn,
            bytesOut: bytesIn,
            encodeMs: 0,
            qualityUsed: null,
            reencoded: false,
            hasAlpha: false,
            animated: false,
            skippedReason: 'ALREADY_COMPACT_WEBP_PRESERVED',
        };
    }
    // JPEGs up to 1.5 MiB (or per-page budget) do not need CPU/RAM-heavy libvips re-encoding
    if (preInfo.mime === 'image/jpeg' && bytesIn <= Math.max(budgetBytes, 1_500_000)) {
        return {
            bytes: inputBytes,
            info: preInfo,
            mime: 'image/jpeg',
            bytesIn,
            bytesOut: bytesIn,
            encodeMs: 0,
            qualityUsed: null,
            reencoded: false,
            hasAlpha: false,
            animated: false,
            skippedReason: 'ALREADY_COMPACT_JPEG_PRESERVED',
        };
    }
    // Protect containers from giant vertical webtoon strips (>28M pixels allocates >112 MiB raw RGBA in libvips)
    if (pixels > 28_000_000) {
        return {
            bytes: inputBytes,
            info: preInfo,
            mime: preInfo.mime,
            bytesIn,
            bytesOut: bytesIn,
            encodeMs: 0,
            qualityUsed: null,
            reencoded: false,
            hasAlpha: false,
            animated: false,
            skippedReason: 'OVERSIZED_DIMENSIONS_PRESERVED',
        };
    }
    // Under high RSS for the container envelope, bypass sharp allocations unconditionally for any
    // already-validated image (including >8 MB pages) so libvips never triggers a native OOM kill.
    if (isUnderRssPressure()) {
        return {
            bytes: inputBytes,
            info: preInfo,
            mime: preInfo.mime,
            bytesIn,
            bytesOut: bytesIn,
            encodeMs: 0,
            qualityUsed: null,
            reencoded: false,
            hasAlpha: false,
            animated: false,
            skippedReason: 'RSS_PRESSURE_BYPASS',
        };
    }
    const t0 = performance.now();
    const inputView = toZeroCopyBuffer(inputBytes);
    const sharpOpts = { limitInputPixels: OPTIMIZE_LIMIT_INPUT_PIXELS, sequentialRead: true };
    const isHeavyStrip = pixels > HEAVY_STRIP_PIXELS || bytesIn > 4_000_000;
    // Optional WebP compression must never fill or starve required image normalization lanes.
    if ((activeSharpJobs >= MAX_CONCURRENT_SHARP_JOBS && sharpWaiters.length >= 2)
        || (isHeavyStrip && activeHeavyStrips >= MAX_CONCURRENT_HEAVY_STRIPS && heavyStripWaiters.length >= 1)) {
        return {
            bytes: inputBytes,
            info: preInfo,
            mime: preInfo.mime,
            bytesIn,
            bytesOut: bytesIn,
            encodeMs: 0,
            qualityUsed: null,
            reencoded: false,
            hasAlpha: false,
            animated: false,
            skippedReason: 'SHARP_LANE_BUSY',
        };
    }
    const encodeTask = () => {
        return (async () => {
            let hasAlpha = false;
            let isMultiFrame = false;
            if (preInfo.mime === 'image/jpeg') {
                hasAlpha = false;
            }
            else if (preInfo.mime === 'image/png') {
                // IHDR colorType at offset 25: 4 = Grayscale+Alpha, 6 = RGBA
                hasAlpha = inputBytes.byteLength > 25 && (inputBytes[25] === 4 || inputBytes[25] === 6);
            }
            else {
                const imgMeta = await sharp(inputView, sharpOpts).metadata();
                hasAlpha = Boolean(imgMeta.hasAlpha);
                isMultiFrame = (imgMeta.pages ?? 1) > 1;
            }
            if (isMultiFrame) {
                return {
                    bytes: inputBytes,
                    info: preInfo,
                    mime: preInfo.mime,
                    bytesIn,
                    bytesOut: bytesIn,
                    encodeMs: Math.round(performance.now() - t0),
                    qualityUsed: null,
                    reencoded: false,
                    hasAlpha,
                    animated: true,
                    skippedReason: 'MULTI_FRAME_ANIMATED_PRESERVED',
                };
            }
            // Bounded single-pass quality target with effort <= 1 to prevent libvips/event-loop CPU stalls
            const cappedEffort = Math.min(effort, 1);
            const fastEffort = pixels > 8_000_000 ? 0 : cappedEffort;
            const candidateLadder = pixels > 2_500_000 || bytesIn > budgetBytes * 6
                ? [Math.max(minQuality, 70)]
                : [Math.max(minQuality, 72)];
            const qualityLadder = candidateLadder.filter((q, idx, arr) => q >= minQuality && arr.indexOf(q) === idx);
            if (qualityLadder.length === 0)
                qualityLadder.push(minQuality);
            let bestBytes = null;
            let bestQuality = qualityLadder[0];
            for (const quality of qualityLadder) {
                const outBuf = await sharp(inputView, sharpOpts)
                    .webp({
                    quality,
                    alphaQuality: hasAlpha ? 90 : undefined,
                    effort: fastEffort,
                    smartSubsample: pixels <= 2_500_000,
                })
                    .toBuffer();
                const outArr = new Uint8Array(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength);
                bestBytes = outArr;
                bestQuality = quality;
                if (outArr.byteLength <= budgetBytes) {
                    break;
                }
            }
            const encodeMs = Math.max(1, Math.round(performance.now() - t0));
            maybeHintGcForLargeImage(bytesIn, pixels);
            // If re-encoding an already-WebP image unexpectedly bloated size without hitting budget, keep original
            if (bestBytes && preInfo.mime === 'image/webp' && bestBytes.byteLength >= bytesIn) {
                return {
                    bytes: inputBytes,
                    info: preInfo,
                    mime: 'image/webp',
                    bytesIn,
                    bytesOut: bytesIn,
                    encodeMs,
                    qualityUsed: bestQuality,
                    reencoded: false,
                    hasAlpha,
                    animated: false,
                    skippedReason: 'KEPT_SMALLER_ORIGINAL_WEBP',
                };
            }
            const finalBytes = bestBytes ?? inputBytes;
            const finalInfo = inspectImage(finalBytes);
            return {
                bytes: finalBytes,
                info: finalInfo,
                mime: finalInfo.mime,
                bytesIn,
                bytesOut: finalBytes.byteLength,
                encodeMs,
                qualityUsed: bestQuality,
                reencoded: finalBytes !== inputBytes,
                hasAlpha,
                animated: false,
                skippedReason: null,
            };
        })();
    };
    try {
        return await runBoundedSharpTask(isHeavyStrip, encodeTask, WEBP_ENCODE_TIMEOUT_MS);
    }
    catch {
        return {
            bytes: inputBytes,
            info: preInfo,
            mime: preInfo.mime,
            bytesIn,
            bytesOut: bytesIn,
            encodeMs: Math.round(performance.now() - t0),
            qualityUsed: null,
            reencoded: false,
            hasAlpha: false,
            animated: false,
            skippedReason: 'ENCODE_TIMEOUT_FALLBACK',
        };
    }
}
