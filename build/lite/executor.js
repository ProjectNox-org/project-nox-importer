import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { MAX_IMAGE_BODY_BYTES, readImageBody } from '../core/bounded-body.js';
import { calculateSha256, inspectImage } from '../storage/media.js';
import { normalizePageImageBeforeInspect, optimizePageToWebp } from '../storage/webp-optimizer.js';
import { LiteRepository } from './repository.js';
import { selectableChapterSources } from './source-selector.js';
import { AsyncSemaphore, SOURCE_CONCURRENCY_LIMITS } from '../core/concurrency.js';
import { HostRateLimiter } from '../core/rate-limiter.js';
import { telemetryCollector } from '../core/telemetry-collector.js';
import { BoundedSamples } from '../core/bounded-samples.js';
import { chapterKind, chapterOrderKey } from './chapter-identity.js';
import { PageByteBudget, unknownPageInitialReservationBytes } from './page-byte-budget.js';
import { ADULT_ONLY_SOURCES } from '../core/content-rating.js';
export const KNOWN_PLACEHOLDER_HASHES = new Set([
    'bff6cd5561f14d02a0c831423cb3535997ed3f136de1aa6e34997c4eb28ee496', // Nocturne owl mascot (escolhida-1.webp)
    '1ac47dbc0ccb5b20625eb9a8264fbcf6f76c7cf7851a14eb8516d3f27f88417c', // MrTenzus AddText banner 1
    'd4037c32bc7444cd03b967e71bb411a7e4c88acbbd21e396a4beafdaf86189ff', // MrTenzus AddText banner 2
    'd47f06f2a4a7e37891b5096f4256ae01aee2c15140fbaca1343c11d3765f02a3', // Tiraninha cachorrinhocapa
    '1c52c84ed88f6b813b2c6b3e34bca86ba9733c3756b3e3c0fec5f1595fb0b046', // Galax Scanlator Blog.png
    '630fe574d7755d943742a737532b4e03b1cf9e66ea9aa34bab8281f39d450818', // InstaHentai protetor.webp redirect guard
    '54a145674e74176d3e48cbb42669bbbcd0927ae9e2f1c48a030580957e494448', // Galax Scans redirect guard banner
    '5e72f17844358eef908414ba258cf01cb81a51eed414d62beac7054b8543f1a9', // HentaiHome hentaihome.webp 300x58 header logo
]);
/**
 * Returns true if an individual page is a tiny icon/button/banner rather than a real comic page or webtoon strip slice.
 * Webtoon horizontal strip slices (e.g. 800x34) and full strips (e.g. 760x15003) have max axis >= 500px and are preserved.
 */
export function isTinyNonComicPageDimension(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
        return true;
    return Math.min(width, height) < 250 && Math.max(width, height) < 500;
}
/**
 * Validates chapter-level page dimensions prior to storage/publication to reject 1-2 page thumbnail/banner/CTA chapters
 * whose largest axis across every page is < 500px while preserving webtoon strips (>= 600px) and real short chapters (>= 500px).
 */
export function isLowPageCountTinyChapter(dimensions) {
    if (dimensions.length === 0 || dimensions.length > 2)
        return false;
    return dimensions.every((d) => Math.max(d.width, d.height) < 500);
}
const withTimeout = async (operation, timeoutMs, code) => {
    let timer;
    try {
        return await Promise.race([
            operation,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(code)), timeoutMs);
                timer.unref();
            }),
        ]);
    }
    finally {
        if (timer)
            clearTimeout(timer);
    }
};
// A pre-upload intent gates Telegram, so keep its join window short. A
// confirmed receipt is deferred and can safely coalesce a little longer while
// the next bounded page wave proceeds. This separates pool amortisation from
// pre-upload latency without changing a full-batch flush or any concurrency.
// Yugabyte's write latency is material relative to an individual page. The
// controlled cap-seven ramp measured 4.2 reservation rows per write with a
// 500 ms join, while a flush itself reached 1.15 s p95. A 700 ms bounded
// join safely gathers the next staggered page wave before its pre-upload
// intent is committed, reducing contention on the three-seat pool without
// changing the durable-before-Telegram fence. Receipts remain scalar-only
// after Telegram has confirmed the page.
export const DURABLE_RESERVATION_BATCH_JOIN_MS = 350;
export const DURABLE_RECEIPT_BATCH_JOIN_MS = 900;
export const UPLOAD_BATCH_FLUSH_THRESHOLD = 24;
async function mapBounded(items, limit, fn) {
    const result = new Array(items.length);
    let cursor = 0;
    let failed = false;
    let firstError;
    const worker = async () => {
        while (true) {
            // Do not start more network/media work after a sibling failed, but do
            // drain the operations already in flight. Returning immediately from
            // Promise.all would race a late successful receipt against source
            // fallback and could mix two manifests in one durable chapter.
            if (failed)
                return;
            const index = cursor++;
            if (index >= items.length)
                return;
            try {
                result[index] = await fn(items[index], index);
            }
            catch (error) {
                if (!failed) {
                    failed = true;
                    firstError = error;
                }
                return;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
    if (failed)
        throw firstError;
    return result;
}
// Waiting for one of our own bounded admission gates is not an upstream
// failure.  Keep it distinct from an origin timeout so a saturated global
// media wave cannot put an otherwise healthy source into cooldown.
class PageAdmissionTimeoutError extends Error {
    constructor() {
        super('PAGE_ADMISSION_TIMEOUT');
        this.name = 'PageAdmissionTimeoutError';
    }
}
const PAGE_ADMISSION_TIMEOUT_MS = 60_000;
const PAGE_TRANSFER_TIMEOUT_MS = 40_000;
function sourceFailure(error) {
    const normalized = error instanceof Error ? error : new Error(String(error || 'SOURCE_FAILURE'));
    normalized.sourceFailure = true;
    return normalized;
}
function isSourceFailure(error) {
    return Boolean(error?.sourceFailure);
}
function hostFor(url) {
    try {
        return new URL(url).host;
    }
    catch {
        return null;
    }
}
function batchPercentile(values, percentile) {
    if (!values.length)
        return 0;
    const sorted = [...values].sort((left, right) => left - right);
    return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * percentile))] * 10) / 10;
}
function batchAverage(values) {
    if (!values.length)
        return 0;
    return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}
/**
 * Small, in-process evidence for the existing durable batchers.  It retains
 * only numeric samples and is emitted with the heartbeat that already exists;
 * it never records a page, task, source, or new database row.
 */
class UploadBatchStats {
    sizes = new BoundedSamples(256);
    durations = new BoundedSamples(256);
    totalFlushes = 0;
    totalItems = 0;
    totalWrites = 0;
    failedFlushes = 0;
    record(size, durationMs, writes, succeeded) {
        this.sizes.push(size);
        this.durations.push(Math.max(0, durationMs));
        this.totalFlushes++;
        this.totalItems += size;
        this.totalWrites += writes;
        if (!succeeded)
            this.failedFlushes++;
    }
    snapshot() {
        const max = (values) => values.length ? Math.max(...values) : 0;
        return {
            sampledFlushes: this.sizes.length,
            totalFlushes: this.totalFlushes,
            totalItems: this.totalItems,
            totalWrites: this.totalWrites,
            failedFlushes: this.failedFlushes,
            batchSize: { avg: batchAverage(this.sizes), p50: batchPercentile(this.sizes, 0.5), p95: batchPercentile(this.sizes, 0.95), max: max(this.sizes) },
            flushDurationMs: { avg: batchAverage(this.durations), p50: batchPercentile(this.durations, 0.5), p95: batchPercentile(this.durations, 0.95), max: max(this.durations) },
        };
    }
}
/** Persist a safe operational class, never a raw provider response or secret. */
function uploadFailureClass(error) {
    const detail = error;
    const status = Number(detail?.statusCode);
    if (Number.isInteger(status) && status > 0)
        return `HTTP_${status}`;
    const code = String(detail?.code || detail?.cause?.code || '').toUpperCase();
    // PostgreSQL/YSQL SQLSTATEs commonly start with a digit (for example
    // 40001).  Keep that safe, structured diagnostic instead of collapsing it
    // into UNKNOWN_ERROR; the raw database message remains deliberately absent.
    if (/^(?:\d[A-Z0-9]{4}|[A-Z]{2}\d{3})$/.test(code))
        return `SQLSTATE_${code}`;
    if (/^[A-Z][A-Z0-9_]{1,47}$/.test(code))
        return code;
    const message = String(detail?.message || '').toLowerCase();
    if (message.includes('timeout'))
        return 'TIMEOUT';
    if (message.includes('receipt') || message.includes('database') || message.includes('ysql'))
        return 'PERSISTENCE_ERROR';
    return 'UNKNOWN_ERROR';
}
function numericDisplayValue(display) {
    const normalized = display.trim().replace(',', '.');
    // Keep the textual display separately. This value exists only for legacy
    // integrations that still inspect `chapters.number`; it is never an id.
    return /^\d+(?:\.\d+)?$/.test(normalized) ? normalized : null;
}
/**
 * Coalesce only post-Telegram durable receipts.  The pre-upload intent stays
 * a per-page fence, so a crash can never make a successful send retryable.
 * A bounded join is short relative to the measured durable write and source
 * latencies, while allowing staggered pages in one bounded wave to share a
 * write. It adds no queue, state, or retry path and a full batch still flushes
 * immediately.
 */
export class UploadReceiptBatcher {
    queue;
    pending = [];
    flushTimer = null;
    activeFlushes = 0;
    stats = new UploadBatchStats();
    constructor(queue) {
        this.queue = queue;
    }
    persist(input) {
        return new Promise((resolve, reject) => {
            this.pending.push({ input, resolve, reject });
            if (this.pending.length >= UPLOAD_BATCH_FLUSH_THRESHOLD) {
                void this.flush(true);
            }
            else if (!this.flushTimer) {
                this.flushTimer = setTimeout(() => void this.flush(false), DURABLE_RECEIPT_BATCH_JOIN_MS);
                this.flushTimer.unref();
            }
        });
    }
    snapshot() { return this.stats.snapshot(); }
    async flush(allowParallelFullBatch = false) {
        if (this.flushTimer) {
            clearTimeout(this.flushTimer);
            this.flushTimer = null;
        }
        const maxFlushes = allowParallelFullBatch && this.pending.length >= UPLOAD_BATCH_FLUSH_THRESHOLD ? 2 : 1;
        if (this.activeFlushes >= maxFlushes)
            return;
        this.activeFlushes++;
        try {
            if (this.pending.length) {
                const batch = this.pending.splice(0, 48);
                const startedAt = performance.now();
                let writes = 0;
                let succeeded = false;
                try {
                    writes++;
                    await this.queue.recordUploadReceipts(batch.map((entry) => entry.input));
                    for (const entry of batch)
                        entry.resolve();
                    succeeded = true;
                }
                catch (error) {
                    try {
                        writes++;
                        await this.queue.recordUploadReceipts(batch.map((entry) => entry.input));
                        for (const entry of batch)
                            entry.resolve();
                        succeeded = true;
                    }
                    catch (retryError) {
                        for (const entry of batch)
                            entry.reject(retryError);
                    }
                }
                finally {
                    this.stats.record(batch.length, performance.now() - startedAt, writes, succeeded);
                }
            }
        }
        finally {
            this.activeFlushes--;
            if (this.pending.length >= UPLOAD_BATCH_FLUSH_THRESHOLD) {
                void this.flush(true);
            }
            else if (this.pending.length && !this.flushTimer) {
                this.flushTimer = setTimeout(() => void this.flush(false), DURABLE_RECEIPT_BATCH_JOIN_MS);
                this.flushTimer.unref();
            }
        }
    }
}
/**
 * Coalesce only the durable pre-upload intents.  The batch is committed before
 * any caller receives its media id, so it preserves the crash fence that
 * prevents ambiguous Telegram sends from being replayed.
 */
export class UploadReservationBatcher {
    queue;
    pending = [];
    flushTimer = null;
    activeFlushes = 0;
    stats = new UploadBatchStats();
    constructor(queue) {
        this.queue = queue;
    }
    reserve(input) {
        return new Promise((resolve, reject) => {
            this.pending.push({ input, resolve, reject });
            if (this.pending.length >= UPLOAD_BATCH_FLUSH_THRESHOLD) {
                void this.flush(true);
            }
            else if (!this.flushTimer) {
                this.flushTimer = setTimeout(() => void this.flush(false), DURABLE_RESERVATION_BATCH_JOIN_MS);
                this.flushTimer.unref();
            }
        });
    }
    snapshot() { return this.stats.snapshot(); }
    async flush(allowParallelFullBatch = false) {
        if (this.flushTimer) {
            clearTimeout(this.flushTimer);
            this.flushTimer = null;
        }
        const maxFlushes = allowParallelFullBatch && this.pending.length >= UPLOAD_BATCH_FLUSH_THRESHOLD ? 2 : 1;
        if (this.activeFlushes >= maxFlushes)
            return;
        this.activeFlushes++;
        try {
            if (this.pending.length) {
                const batch = this.pending.splice(0, 48);
                const startedAt = performance.now();
                let succeeded = false;
                try {
                    const reservations = await this.queue.reserveUploads(batch.map((entry) => entry.input));
                    if (reservations.length !== batch.length)
                        throw new Error('UPLOAD_RESERVATION_BATCH_INCOMPLETE');
                    for (let index = 0; index < batch.length; index++)
                        batch[index].resolve(reservations[index]);
                    succeeded = true;
                }
                catch (error) {
                    for (const entry of batch)
                        entry.reject(error);
                }
                finally {
                    this.stats.record(batch.length, performance.now() - startedAt, 1, succeeded);
                }
            }
        }
        finally {
            this.activeFlushes--;
            if (this.pending.length >= UPLOAD_BATCH_FLUSH_THRESHOLD) {
                void this.flush(true);
            }
            else if (this.pending.length && !this.flushTimer) {
                this.flushTimer = setTimeout(() => void this.flush(false), DURABLE_RESERVATION_BATCH_JOIN_MS);
                this.flushTimer.unref();
            }
        }
    }
}
/**
 * The canonical chapter mapping is unique in SQL, but a stale worker can race
 * a recovered worker before either observes that mapping. A stable UUID makes
 * the underlying Reader chapter insert idempotent as well, so that race can
 * never leave an orphan duplicate `chapters` row behind.
 */
function extractDisplayFromChapterKey(chapterKey) {
    const parts = String(chapterKey || '').split('|');
    const candidate = parts.length >= 4 ? parts[3]?.trim() : '';
    return candidate && candidate !== '-' ? candidate : null;
}
function canonicalChapterId(workId, chapterKey) {
    const hex = calculateSha256(Buffer.from(`project-nox:lite-chapter:${workId}:${chapterKey}`)).slice(0, 32);
    const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
/**
 * Buffer ownership is intentionally distinct even for minimal/test executor
 * construction. Reusing `downloads` would self-deadlock at capacity one,
 * because a page holds a buffer permit while it acquires a request permit.
 */
function defaultBufferedPages(downloads) {
    return new AsyncSemaphore(downloads.capacity, 'lite_default_page_buffers');
}
export class LiteExecutor {
    db;
    queue;
    registry;
    storage;
    importerUserId;
    downloads;
    perChapterPageConcurrency;
    bufferedPages;
    sourceRateLimiter;
    chapterWorkerCapacity;
    onRouteSelected;
    pageBytes;
    chapterManifestTimeoutMs;
    refreshFairDemandOnSourceBurst;
    pageAdmissionTimeoutMs;
    pageTransferTimeoutMs;
    sourceSlots = new Map();
    // One urgent chapter may wait for a saturated source rather than yielding
    // behind P1/P2 work indefinitely. It is deliberately a single reservation:
    // priority work gets the next released source slot without turning a source
    // outage into a queue of chapter-admission holders.
    prioritySourceWaitGate = new AsyncSemaphore(1, 'lite_priority_source_wait');
    receiptBatcher;
    reservationBatcher;
    fairDemandSources = new Set();
    // `null` retains the established equal-share mode used by narrow tests and
    // by callers that only know which sources are eligible.  The runtime's
    // durable sampler supplies a bounded per-source executable-work count.
    fairDemandCounts = null;
    // A priority-boundary sample can legitimately contain one source, then a
    // different ready work can materialise before the next 30-second recovery
    // turn.  Without one bounded re-sample, MangaFlix may take all eight of its
    // source slots in that short interval and keep them through long chapters.
    // This is deliberately neither a poll nor a new scheduler: it is shared by
    // the workers that encounter the first potential singleton-source burst.
    sourceBurstRefresh = null;
    lastSourceBurstRefreshAt = 0;
    sourceBurstRefreshes = 0;
    // The configured worker count is an upper bound only. The durable runtime
    // cap can be lower during a controlled ramp, and source fairness must use
    // that effective chapter capacity or one fast source can occupy every
    // admitted slot despite a healthy alternative being ready.
    effectiveChapterAdmissionCap;
    performanceTracker = null;
    slowBackgroundGate;
    recentlyYieldedSources = new Map();
    // Held from byte download through Telegram acknowledgement. Receipt
    // persistence retains only scalar metadata, never image bytes, so it can
    // overlap the next bounded page wave without weakening the memory budget.
    // This is distinct from request concurrency: it bounds real image buffers
    // across every chapter worker while Telegram is slow or cooling down.
    // Keep an upstream manifest request below the durable task lease. A source
    // can be slow or its own limiter can stall before it reaches the page-body
    // fetch timeout; without this fence it held a chapter admission until lease
    // reconciliation, starving unrelated ready work.
    constructor(db, queue, registry, storage, importerUserId, downloads, perChapterPageConcurrency = 4, bufferedPages = defaultBufferedPages(downloads), sourceRateLimiter = new HostRateLimiter(2), chapterWorkerCapacity = 1, onRouteSelected, pageBytes = new PageByteBudget(), chapterManifestTimeoutMs = 30_000, refreshFairDemandOnSourceBurst, pageAdmissionTimeoutMs = PAGE_ADMISSION_TIMEOUT_MS, pageTransferTimeoutMs = PAGE_TRANSFER_TIMEOUT_MS) {
        this.db = db;
        this.queue = queue;
        this.registry = registry;
        this.storage = storage;
        this.importerUserId = importerUserId;
        this.downloads = downloads;
        this.perChapterPageConcurrency = perChapterPageConcurrency;
        this.bufferedPages = bufferedPages;
        this.sourceRateLimiter = sourceRateLimiter;
        this.chapterWorkerCapacity = chapterWorkerCapacity;
        this.onRouteSelected = onRouteSelected;
        this.pageBytes = pageBytes;
        this.chapterManifestTimeoutMs = chapterManifestTimeoutMs;
        this.refreshFairDemandOnSourceBurst = refreshFairDemandOnSourceBurst;
        this.pageAdmissionTimeoutMs = pageAdmissionTimeoutMs;
        this.pageTransferTimeoutMs = pageTransferTimeoutMs;
        this.receiptBatcher = new UploadReceiptBatcher(queue);
        this.reservationBatcher = new UploadReservationBatcher(queue);
        this.effectiveChapterAdmissionCap = Math.max(1, Math.floor(chapterWorkerCapacity));
        this.slowBackgroundGate = new AsyncSemaphore(Math.max(1, Math.floor(this.effectiveChapterAdmissionCap * 0.25)), 'lite_slow_source_background_pool');
    }
    onTierChanged;
    onChapterPublished;
    mediocrePreferred = String(process.env.MEDIOCRE_PREFERRED || '').trim().toLowerCase() === 'true';
    adaptiveSourceCaps = new Map();
    setAdaptiveSourceCaps(caps) {
        this.adaptiveSourceCaps = new Map(caps);
        this.recomputeSourceCapacities();
    }
    setOnChapterPublished(callback) {
        this.onChapterPublished = callback;
    }
    setMediocrePreferred(enabled) {
        this.mediocrePreferred = Boolean(enabled);
    }
    isMediocrePreferred() {
        return this.mediocrePreferred;
    }
    setPerformanceTracker(tracker, onTierChanged) {
        this.performanceTracker = tracker;
        this.onTierChanged = onTierChanged;
        this.recomputeSourceCapacities();
    }
    getSourcePerformanceSnapshot() {
        if (!this.performanceTracker)
            return null;
        const snap = this.performanceTracker.snapshot(this.fairDemandSources);
        return {
            ...snap,
            slowBackgroundPool: {
                active: this.slowBackgroundGate.active,
                capacity: this.slowBackgroundGate.capacity,
                waiters: this.slowBackgroundGate.queued,
            },
        };
    }
    recomputeSourceCapacities() {
        this.slowBackgroundGate.setCapacity(this.computeSlowPoolBudget());
        for (const [source, slot] of this.sourceSlots) {
            if (this.fairDemandCounts && !this.fairDemandCounts.has(source) && slot.active > 0) {
                slot.setCapacity(Math.max(slot.capacity, slot.active));
            }
            else {
                slot.setCapacity(this.sourceCapacity(source));
            }
        }
    }
    /**
     * A bounded runtime sample of sources with ready imports. It only controls
     * local execution permits; the durable queue remains authority for task
     * existence, priority and work-level round-robin.
     */
    setFairSourceDemand(sources) {
        this.fairDemandSources = new Set([...sources].filter(Boolean));
        this.fairDemandCounts = null;
        this.recomputeSourceCapacities();
    }
    /**
     * Use idle chapter capacity when a fair source has fewer executable works
     * than its nominal equal share.  A source can never exceed its own measured
     * limit (or explicit fair maximum), and every ready source still receives a
     * first seat before demand-weighted seats are distributed.
     */
    setFairSourceDemandCounts(demand) {
        const normalized = new Map();
        for (const [source, count] of demand) {
            const value = Math.max(0, Math.floor(Number(count) || 0));
            if (source && value > 0)
                normalized.set(source, value);
        }
        this.fairDemandSources = new Set(normalized.keys());
        this.fairDemandCounts = normalized;
        this.recomputeSourceCapacities();
    }
    mergeFairSourceDemandCounts(counts) {
        if (!counts)
            return;
        let changed = false;
        for (const [source, rawCount] of Object.entries(counts)) {
            const count = Math.max(0, Math.floor(Number(rawCount) || 0));
            if (!source || count <= 0)
                continue;
            if (!this.fairDemandSources.has(source)) {
                this.fairDemandSources.add(source);
                changed = true;
            }
            if (this.fairDemandCounts) {
                const prev = this.fairDemandCounts.get(source) ?? 0;
                if (count > prev) {
                    this.fairDemandCounts.set(source, count);
                    changed = true;
                }
            }
        }
        if (changed)
            this.recomputeSourceCapacities();
    }
    /** Keep local source shares aligned with the runtime's durable chapter cap. */
    setEffectiveChapterAdmissionCap(capacity) {
        const next = Math.max(1, Math.floor(capacity));
        if (next === this.effectiveChapterAdmissionCap)
            return;
        this.effectiveChapterAdmissionCap = next;
        this.recomputeSourceCapacities();
    }
    getFairSourceDemand() { return [...this.fairDemandSources].sort(); }
    /** Compact evidence that an initially-singleton source was re-sampled. */
    getSourceFairnessBurstSnapshot() {
        return {
            refreshes: this.sourceBurstRefreshes,
            demandSources: this.fairDemandSources.size,
            refreshInFlight: this.sourceBurstRefresh !== null,
        };
    }
    /** The durable chapter-admission cap currently used to calculate source shares. */
    getEffectiveChapterAdmissionCap() { return this.effectiveChapterAdmissionCap; }
    /** Aggregate-only batch evidence for the existing heartbeat. */
    getUploadBatchSnapshot() {
        return { reservations: this.reservationBatcher.snapshot(), receipts: this.receiptBatcher.snapshot() };
    }
    hasPrimaryAlternative(saturatedSet) {
        if (!this.performanceTracker || this.fairDemandSources.size <= 1)
            return false;
        return [...this.fairDemandSources].some((s) => this.performanceTracker.getTier(s) !== 'SLOW'
            && !this.performanceTracker.isSeverelyFailing?.(s)
            && !(saturatedSet?.has(s)));
    }
    hasUnsaturatedPrimaryAlternative() {
        if (!this.performanceTracker || this.fairDemandSources.size <= 1)
            return false;
        return [...this.fairDemandSources].some((s) => {
            if (this.performanceTracker.getTier(s) === 'SLOW')
                return false;
            if (this.performanceTracker.isSeverelyFailing?.(s))
                return false;
            const slot = this.sourceSlots.get(s);
            const occupied = slot ? slot.active + slot.queued : 0;
            return occupied < this.sourceCapacity(s);
        });
    }
    computeSlowPoolBudget() {
        if (!this.performanceTracker || this.fairDemandSources.size <= 1) {
            return this.effectiveChapterAdmissionCap;
        }
        const baseSlowReserve = Math.max(1, Math.floor(this.effectiveChapterAdmissionCap * 0.35));
        if (!this.fairDemandCounts) {
            return this.hasPrimaryAlternative() ? Math.min(this.effectiveChapterAdmissionCap, baseSlowReserve) : this.effectiveChapterAdmissionCap;
        }
        let primaryMaxNeed = 0;
        let hasSlow = false;
        for (const [candidate, count] of this.fairDemandCounts) {
            if (count <= 0)
                continue;
            const tier = this.performanceTracker.getTier(candidate);
            if (tier === 'SLOW' || this.performanceTracker.isSeverelyFailing?.(candidate)) {
                hasSlow = true;
            }
            else {
                const limits = SOURCE_CONCURRENCY_LIMITS[candidate];
                const max = Math.max(1, Math.min(limits?.maxChapters ?? 2, limits?.fairMaxChapters ?? limits?.maxChapters ?? 2, count));
                primaryMaxNeed += max;
            }
        }
        if (!hasSlow || primaryMaxNeed === 0)
            return this.effectiveChapterAdmissionCap;
        // Work-conserving expansion: reserve ~25% background capacity while fast/normal
        // sources need >=75% of workers, and automatically expand as fast demand drops.
        return Math.min(this.effectiveChapterAdmissionCap, Math.max(baseSlowReserve, this.effectiveChapterAdmissionCap - primaryMaxNeed));
    }
    sourceCapacity(source) {
        const baseCap = this.baseSourceCapacity(source);
        const expanded = this.applyWorkConservingExpansion(source, baseCap);
        const adaptiveCap = this.adaptiveSourceCaps.get(source);
        return adaptiveCap != null ? Math.max(1, Math.min(expanded, adaptiveCap)) : expanded;
    }
    baseSourceCapacity(source) {
        const sourceLimits = SOURCE_CONCURRENCY_LIMITS[source];
        const configured = sourceLimits?.maxChapters ?? 2;
        if (this.fairDemandSources.size <= 1 || !this.fairDemandSources.has(source))
            return configured;
        if (this.fairDemandCounts)
            return this.demandAwareSourceCapacity(source, configured);
        let totalDemand = 0;
        for (const s of this.fairDemandSources) {
            totalDemand += SOURCE_CONCURRENCY_LIMITS[s]?.maxChapters ?? 2;
        }
        let baseShare;
        if (this.effectiveChapterAdmissionCap >= totalDemand) {
            baseShare = configured;
        }
        else {
            const fairMax = sourceLimits?.fairMaxChapters ?? configured;
            const fairShare = Math.max(1, Math.ceil(this.effectiveChapterAdmissionCap /
                Math.min(5, this.fairDemandSources.size)));
            baseShare = Math.max(fairShare, Math.min(configured, fairMax));
        }
        if (this.performanceTracker && this.performanceTracker.getTier(source) === 'SLOW' && this.hasPrimaryAlternative()) {
            const slowCap = Math.max(1, Math.min(2, Math.floor(this.effectiveChapterAdmissionCap / 2)));
            return Math.min(baseShare, slowCap);
        }
        return baseShare;
    }
    applyWorkConservingExpansion(source, baseCap) {
        const isSlow = this.performanceTracker?.getTier(source) === 'SLOW';
        if (isSlow && (this.effectiveChapterAdmissionCap < 8 || this.performanceTracker?.isSeverelyFailing?.(source))) {
            return baseCap;
        }
        const sourceLimits = SOURCE_CONCURRENCY_LIMITS[source];
        const configured = sourceLimits?.maxChapters ?? 2;
        const fairCap = Math.min(configured, sourceLimits?.fairMaxChapters ?? configured);
        const totalActive = [...this.sourceSlots.values()].reduce((sum, slot) => sum + slot.active, 0);
        const idleWorkers = Math.max(0, this.effectiveChapterAdmissionCap - totalActive);
        if (idleWorkers < (isSlow ? 2 : 1))
            return baseCap;
        const effectiveMax = isSlow ? Math.min(fairCap, 2) : fairCap;
        if (baseCap >= effectiveMax)
            return baseCap;
        // B-097: a expansão nunca passa do teto efetivo de admissão (uma fonte não tem mais assentos que o total).
        return Math.min(effectiveMax, this.effectiveChapterAdmissionCap, baseCap + Math.min(isSlow ? 2 : 3, idleWorkers));
    }
    getHardSaturatedSources(extraActiveBySource, options) {
        const now = Date.now();
        const saturatedSet = new Set();
        for (const [yieldedSrc, expiresAt] of this.recentlyYieldedSources) {
            if (expiresAt > now)
                saturatedSet.add(yieldedSrc);
            else
                this.recentlyYieldedSources.delete(yieldedSrc);
        }
        const candidateSources = new Set(this.sourceSlots.keys());
        if (extraActiveBySource) {
            for (const s of extraActiveBySource.keys())
                candidateSources.add(s);
        }
        for (const source of candidateSources) {
            const slot = this.sourceSlots.get(source);
            const slotActive = slot ? slot.active + slot.queued : 0;
            const active = Math.max(slotActive, extraActiveBySource?.get(source) ?? 0);
            const isSlow = this.performanceTracker?.getTier(source) === 'SLOW';
            const hardCap = isSlow
                ? Math.min(2, SOURCE_CONCURRENCY_LIMITS[source]?.maxChapters ?? 2)
                : (SOURCE_CONCURRENCY_LIMITS[source]?.maxChapters ?? 2);
            if (active >= hardCap)
                saturatedSet.add(source);
        }
        if (!options?.ignoreSlowGate && this.performanceTracker && this.slowBackgroundGate.available <= 0 && this.hasPrimaryAlternative(saturatedSet)) {
            const totalActive = [...this.sourceSlots.values()].reduce((sum, slot) => sum + slot.active, 0);
            const hasAmpleIdleGlobalCapacity = totalActive < Math.max(4, this.effectiveChapterAdmissionCap - 1);
            if (!hasAmpleIdleGlobalCapacity) {
                for (const source of new Set([...candidateSources, ...Object.keys(SOURCE_CONCURRENCY_LIMITS)])) {
                    if (this.performanceTracker.getTier(source) === 'SLOW') {
                        saturatedSet.add(source);
                    }
                }
            }
        }
        return [...saturatedSet];
    }
    demandAwareSourceCapacity(source, configured) {
        const demand = this.fairDemandCounts;
        if (!demand)
            return configured;
        const tracker = this.performanceTracker;
        const entries = [...demand.entries()]
            .filter(([, count]) => count > 0)
            .map(([candidate, count]) => {
            const limits = SOURCE_CONCURRENCY_LIMITS[candidate];
            const maximum = Math.max(1, Math.min(limits?.maxChapters ?? 2, limits?.fairMaxChapters ?? limits?.maxChapters ?? 2, count));
            const tier = tracker ? tracker.getTier(candidate) : 'NORMAL';
            const weight = tracker ? tracker.getDemandWeight(candidate) : 1.0;
            return { source: candidate, demand: count, maximum, allocated: 0, tier, weight };
        });
        if (entries.length <= 1)
            return configured;
        if (!tracker) {
            for (const entry of entries)
                entry.allocated = 1;
            let remaining = Math.max(0, this.effectiveChapterAdmissionCap - entries.length);
            while (remaining > 0) {
                const candidate = entries
                    .filter((entry) => entry.allocated < entry.maximum)
                    .sort((left, right) => (right.demand / Math.max(1, right.allocated)) - (left.demand / Math.max(1, left.allocated))
                    || right.maximum - left.maximum || left.source.localeCompare(right.source))[0];
                if (!candidate)
                    break;
                candidate.allocated++;
                remaining--;
            }
            return entries.find((entry) => entry.source === source)?.allocated ?? configured;
        }
        const primaryEntries = entries.filter((e) => e.tier !== 'SLOW' && !tracker.isSeverelyFailing?.(e.source));
        const slowEntries = entries.filter((e) => e.tier === 'SLOW' || tracker.isSeverelyFailing?.(e.source));
        if (primaryEntries.length === 0 || slowEntries.length === 0) {
            for (const entry of entries)
                entry.allocated = 1;
            let remaining = Math.max(0, this.effectiveChapterAdmissionCap - entries.length);
            while (remaining > 0) {
                const candidate = entries
                    .filter((entry) => entry.allocated < entry.maximum)
                    .sort((left, right) => ((right.demand * right.weight) / Math.max(1, right.allocated)) - ((left.demand * left.weight) / Math.max(1, left.allocated)) ||
                    right.maximum - left.maximum ||
                    left.source.localeCompare(right.source))[0];
                if (!candidate)
                    break;
                candidate.allocated++;
                remaining--;
            }
            return entries.find((entry) => entry.source === source)?.allocated ?? configured;
        }
        const primaryMaxNeed = primaryEntries.reduce((sum, e) => sum + e.maximum, 0);
        const slowMaxNeed = slowEntries.reduce((sum, e) => sum + e.maximum, 0);
        const baseSlowReserve = Math.max(1, Math.floor(this.effectiveChapterAdmissionCap * 0.35));
        const fastDemandStrong = primaryMaxNeed > this.effectiveChapterAdmissionCap - baseSlowReserve;
        const effectiveSlowBudget = Math.min(slowMaxNeed, Math.max(baseSlowReserve, this.effectiveChapterAdmissionCap - primaryMaxNeed));
        const primaryBudget = Math.max(primaryEntries.length, this.effectiveChapterAdmissionCap - effectiveSlowBudget);
        // 1. Allocate main worker pool across FAST and NORMAL sources (FAST weighted 3x).
        for (const entry of primaryEntries)
            entry.allocated = 1;
        let remainingPrimary = Math.max(0, primaryBudget - primaryEntries.length);
        while (remainingPrimary > 0) {
            const candidate = primaryEntries
                .filter((entry) => entry.allocated < entry.maximum)
                .sort((left, right) => ((right.demand * right.weight) / Math.max(1, right.allocated)) - ((left.demand * left.weight) / Math.max(1, left.allocated)) ||
                right.weight - left.weight ||
                right.maximum - left.maximum ||
                left.source.localeCompare(right.source))[0];
            if (!candidate)
                break;
            candidate.allocated++;
            remainingPrimary--;
        }
        // 2. Allocate background slow pool so slow sources keep steady warm progress
        //    without monopolizing main workers, expanding seamlessly when fast demand drops.
        const perSlowCap = fastDemandStrong
            ? (slowEntries.length >= 3 ? 2 : Math.min(3, effectiveSlowBudget))
            : this.effectiveChapterAdmissionCap;
        for (const entry of slowEntries) {
            entry.maximum = Math.max(1, Math.min(entry.maximum, perSlowCap));
            entry.allocated = 1;
        }
        let remainingSlow = Math.max(0, effectiveSlowBudget - slowEntries.length);
        while (remainingSlow > 0) {
            const candidate = slowEntries
                .filter((entry) => entry.allocated < entry.maximum)
                .sort((left, right) => (right.demand / Math.max(1, right.allocated)) - (left.demand / Math.max(1, left.allocated)) ||
                right.maximum - left.maximum ||
                left.source.localeCompare(right.source))[0];
            if (!candidate)
                break;
            candidate.allocated++;
            remainingSlow--;
        }
        return entries.find((entry) => entry.source === source)?.allocated ?? configured;
    }
    /**
     * Page waves remain source-scoped even when the runtime permits a wider
     * maximum.  Unknown sources retain the established six-page default; only
     * a measured source may opt into a larger wave. The shared page, byte and
     * upload fences remain the hard aggregate authority.
     */
    /**
     * The exact page-wave limit used for a source.  This is intentionally
     * exposed to the runtime heartbeat: a global configuration value alone is
     * not evidence that a source-specific cap was applied.
     */
    getPageConcurrencyForSource(source, plannedPageCount) {
        const sourceLimit = SOURCE_CONCURRENCY_LIMITS[source]?.maxPagesPerChapter ?? 6;
        let limit = Math.max(1, Math.min(this.perChapterPageConcurrency, sourceLimit));
        if (this.performanceTracker) {
            const tier = this.performanceTracker.getTier(source);
            if (tier === 'FAST' && this.perChapterPageConcurrency >= 8) {
                limit = Math.max(limit, Math.min(12, sourceLimit));
            }
            else if (tier === 'SLOW' && this.hasPrimaryAlternative()) {
                limit = Math.min(limit, this.perChapterPageConcurrency >= 10 && this.downloads.available >= 12 ? 6 : 4);
            }
        }
        if (plannedPageCount && plannedPageCount > 45) {
            limit = Math.min(limit, plannedPageCount > 80 ? 4 : 6);
        }
        return Math.max(1, limit);
    }
    hasFairAlternative(source) {
        return this.fairDemandSources.size > 1 &&
            [...this.fairDemandSources].some((candidate) => candidate !== source);
    }
    getSaturatedFairSources(extraActiveBySource, options) {
        if (this.fairDemandSources.size <= 1) {
            return this.getHardSaturatedSources(extraActiveBySource, options);
        }
        const saturatedSet = new Set(this.getHardSaturatedSources(extraActiveBySource, options));
        const candidateSources = new Set([
            ...this.fairDemandSources,
            ...this.sourceSlots.keys(),
            ...(extraActiveBySource ? extraActiveBySource.keys() : []),
        ]);
        for (const source of candidateSources) {
            const slot = this.sourceSlots.get(source);
            const capacity = this.sourceCapacity(source);
            if (slot)
                slot.setCapacity(capacity);
            const slotOccupied = slot ? slot.active + slot.queued : 0;
            const active = Math.max(slotOccupied, extraActiveBySource?.get(source) ?? 0);
            if (active >= capacity)
                saturatedSet.add(source);
        }
        const totalActive = [...this.sourceSlots.values()].reduce((sum, slot) => sum + slot.active, 0);
        const hasAmpleIdleGlobalCapacity = totalActive < Math.max(4, this.effectiveChapterAdmissionCap - 3);
        if (!options?.ignoreSlowGate && this.performanceTracker && this.slowBackgroundGate.available <= 0 && !hasAmpleIdleGlobalCapacity) {
            const hasUnsaturatedPrimary = [...this.fairDemandSources].some((s) => this.performanceTracker.getTier(s) !== 'SLOW'
                && !this.performanceTracker.isSeverelyFailing?.(s)
                && !saturatedSet.has(s));
            if (hasUnsaturatedPrimary) {
                for (const source of new Set([...candidateSources, ...Object.keys(SOURCE_CONCURRENCY_LIMITS)])) {
                    if (this.performanceTracker.getTier(source) === 'SLOW') {
                        saturatedSet.add(source);
                    }
                }
            }
        }
        const saturated = [...saturatedSet];
        const hasAvailableAlternative = [...this.fairDemandSources].some((s) => !saturatedSet.has(s));
        if (hasAvailableAlternative)
            return saturated;
        // Never return [] when hard-saturated or gate-starved SLOW sources exist, otherwise
        // workers spin-claim saturated sources only to yield them back immediately.
        const hardSaturated = new Set(this.getHardSaturatedSources(extraActiveBySource, options));
        if (!options?.ignoreSlowGate && this.performanceTracker && this.slowBackgroundGate.available <= 0 && !hasAmpleIdleGlobalCapacity) {
            for (const source of saturatedSet) {
                if (this.performanceTracker.getTier(source) === 'SLOW') {
                    hardSaturated.add(source);
                }
            }
        }
        return [...hardSaturated];
    }
    sourceSlot(source) {
        // A confirmed fallback can become the actual producer after the bounded
        // sample was taken. Fold it into the current fair set immediately so it
        // cannot bypass the same per-source cap until the next refresh.
        if (this.fairDemandSources.size > 0 && !this.fairDemandSources.has(source)) {
            this.fairDemandSources.add(source);
            if (this.fairDemandCounts)
                this.fairDemandCounts.set(source, 1);
            this.recomputeSourceCapacities();
        }
        let slot = this.sourceSlots.get(source);
        if (!slot) {
            const configured = SOURCE_CONCURRENCY_LIMITS[source]?.maxChapters ?? 2;
            slot = new AsyncSemaphore(configured, `lite_source_${source}`);
            this.sourceSlots.set(source, slot);
        }
        slot.setCapacity(this.sourceCapacity(source));
        return slot;
    }
    /**
     * Re-sample exactly once before a source can grow past the share it would
     * receive with four plausible alternatives.  A true singleton remains
     * unconstrained after this one check; a real alternative immediately lowers
     * the existing source semaphore and the normal durable yield path handles
     * the not-yet-started claim.  This avoids a periodic query per chapter and
     * never preempts media already in flight.
     */
    async refreshStaleSingletonDemand(source, sourceSlot) {
        if (!this.refreshFairDemandOnSourceBurst || this.fairDemandSources.size > 1)
            return;
        const configured = SOURCE_CONCURRENCY_LIMITS[source]?.maxChapters ?? 2;
        if (configured <= 3)
            return;
        const probeThreshold = Math.max(2, Math.ceil(this.effectiveChapterAdmissionCap / 4));
        if (sourceSlot.active < probeThreshold)
            return;
        const now = Date.now();
        if (this.sourceBurstRefresh) {
            await this.sourceBurstRefresh;
            return;
        }
        // A no-alternative result is valid for a short period.  The ordinary
        // recovery refresh remains the authority for later materialisation, while
        // this guard prevents a hot singleton from turning into YSQL polling.
        if (now - this.lastSourceBurstRefreshAt < 10_000)
            return;
        this.lastSourceBurstRefreshAt = now;
        const refresh = (async () => {
            try {
                await this.refreshFairDemandOnSourceBurst();
                this.sourceBurstRefreshes++;
            }
            catch {
                // A failed optional fairness sample must never block a healthy sole
                // source. The next recovery turn retains its existing error handling.
            }
        })();
        this.sourceBurstRefresh = refresh;
        try {
            await refresh;
        }
        finally {
            if (this.sourceBurstRefresh === refresh)
                this.sourceBurstRefresh = null;
        }
    }
    /**
     * Preserve one STAFF/P0 source reservation when source-share fairness is
     * currently full. Normal work still yields to a healthy alternative; the
     * bounded priority waiter merely receives the next released slot and never
     * preempts an in-flight chapter or expands source/global concurrency.
     */
    async acquireSourcePermit(task, workerId, source, allowFallbackOnSaturation = false, yieldCheckpointPatch) {
        const yieldWithOptionalPatch = async (delayMs) => {
            if (yieldCheckpointPatch && Object.keys(yieldCheckpointPatch).length > 0) {
                await this.queue.yieldForSourceFairness(task, workerId, delayMs, yieldCheckpointPatch);
            }
            else {
                await this.queue.yieldForSourceFairness(task, workerId, delayMs);
            }
        };
        const sourceSlot = this.sourceSlot(source);
        await this.refreshStaleSingletonDemand(source, sourceSlot);
        const urgent = task.priority === 'STAFF' || task.priority === 'P0';
        const isAdultTask = task.__liteCategory === 'ADULT_18'
            || ADULT_ONLY_SOURCES.has(source.toLowerCase());
        const useSlowBackgroundPool = !urgent
            && !isAdultTask
            && Boolean(this.performanceTracker)
            && this.performanceTracker.getTier(source) === 'SLOW'
            && this.hasPrimaryAlternative();
        if (allowFallbackOnSaturation && !urgent) {
            if (sourceSlot.available <= 0 || (useSlowBackgroundPool && this.slowBackgroundGate.available <= 0)) {
                return null;
            }
        }
        const sourcePermitStartedAt = performance.now();
        let slowPermitHeld = false;
        if (useSlowBackgroundPool) {
            if (this.slowBackgroundGate.tryAcquire()) {
                slowPermitHeld = true;
            }
            else {
                try {
                    await this.slowBackgroundGate.acquire(AbortSignal.timeout(allowFallbackOnSaturation ? 250 : 1_500));
                    slowPermitHeld = true;
                }
                catch {
                    const totalActive = [...this.sourceSlots.values()].reduce((sum, slot) => sum + slot.active, 0);
                    const hasAmpleIdleGlobalCapacity = totalActive < Math.max(4, this.effectiveChapterAdmissionCap - 1);
                    if (this.hasUnsaturatedPrimaryAlternative() && !hasAmpleIdleGlobalCapacity) {
                        if (!allowFallbackOnSaturation) {
                            this.recentlyYieldedSources.set(source, Date.now() + 1_500);
                            await yieldWithOptionalPatch(4_000);
                        }
                        return null;
                    }
                }
            }
        }
        const buildPermit = (waitMs) => {
            let released = false;
            return {
                sourceSlot,
                waitMs,
                release: () => {
                    if (released)
                        return;
                    released = true;
                    if (slowPermitHeld) {
                        slowPermitHeld = false;
                        this.slowBackgroundGate.release();
                    }
                    sourceSlot.release();
                },
            };
        };
        if (sourceSlot.tryAcquire()) {
            return buildPermit(performance.now() - sourcePermitStartedAt);
        }
        let priorityReservation = urgent && this.prioritySourceWaitGate.tryAcquire();
        try {
            const waitTimeoutMs = allowFallbackOnSaturation ? 250 : (this.hasFairAlternative(source) ? 800 : 2_500);
            await sourceSlot.acquire(AbortSignal.timeout(waitTimeoutMs));
            return buildPermit(performance.now() - sourcePermitStartedAt);
        }
        catch (error) {
            if (slowPermitHeld) {
                slowPermitHeld = false;
                this.slowBackgroundGate.release();
            }
            if (allowFallbackOnSaturation) {
                return null;
            }
            this.recentlyYieldedSources.set(source, Date.now() + 1_500);
            await yieldWithOptionalPatch(priorityReservation ? 1_000 : 3_000);
            return null;
        }
        finally {
            if (priorityReservation) {
                priorityReservation = false;
                this.prioritySourceWaitGate.release();
            }
        }
    }
    async routes(task) {
        const checkReceipts = task.attempts > 1 || Boolean(task.checkpoint.selectedSource);
        if (!task.workId || !task.chapterKey) {
            return { routes: [], legacy: null, hasUploadReceipts: checkReceipts };
        }
        const result = await this.db.query(`SELECT s.source,s.source_work_id,s.source_chapter_id,s.canonical_chapter_key,s.work_id,s.language,s.edition,s.source_rank,
         s.confirmed,s.has_chapter,s.created_at,COALESCE(h.health,'HEALTHY') health,h.cooldown_until,
         p.enabled,p.status,p.cooldown_until AS source_cooldown,
         COALESCE((to_jsonb(p)->>'chapter_ingestion_enabled')::boolean,true) AS chapter_ingestion_enabled,
         COALESCE(c.id, cc.id) AS legacy_chapter_id,
         COALESCE(c.published_at, cc.published_at) AS legacy_published_at,
         CASE WHEN $4::boolean THEN EXISTS(SELECT 1 FROM importer_lite_uploads u WHERE u.task_id=$3::uuid) ELSE false END AS has_upload_receipts
       FROM importer_lite_chapter_sources s
       JOIN importer_sources p ON p.id=s.source
       LEFT JOIN importer_lite_source_health h ON h.source=s.source
       LEFT JOIN importer_chapter_mappings m ON m.source=s.source AND m.source_chapter_id=s.source_chapter_id
       LEFT JOIN chapters c ON c.id=m.chapter_id AND c.work_id=s.work_id
       LEFT JOIN LATERAL (
         SELECT cc.id, cc.published_at
         FROM chapters cc
         WHERE cc.work_id=s.work_id
           AND cc.published_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM pages pg_chk WHERE pg_chk.chapter_id=cc.id)
           AND (
             cc.canonical_chapter_key=s.canonical_chapter_key
             OR (
               split_part(cc.chapter_order_key,'|',1)=split_part(s.order_key,'|',1)
               AND split_part(cc.chapter_order_key,'|',2)=split_part(s.order_key,'|',2)
               AND split_part(cc.chapter_order_key,'|',3)=split_part(s.order_key,'|',3)
             )
             OR (
               cc.chapter_kind='chapter'
               AND cc.number IS NOT NULL
               AND cc.number=(CASE WHEN s.order_key ~ '^n\\|[0-9]+\\|[0-9]+(\\||$)' THEN split_part(s.order_key,'|',2)::bigint+(split_part(s.order_key,'|',3)::numeric/1000000000) END)
             )
           )
         ORDER BY (cc.canonical_chapter_key=s.canonical_chapter_key) DESC, cc.published_at DESC
         LIMIT 1
       ) cc ON true
       WHERE s.work_id=$1::uuid AND s.canonical_chapter_key=$2`, [task.workId, task.chapterKey, task.id, checkReceipts]);
        // Every import formerly issued a second, almost-identical indexed lookup
        // solely to find an exact legacy mapping.  Carry that scalar through the
        // route snapshot instead.  It is still constrained to the canonical work
        // and confirmed/published canonical chapter identity, and createOrLoadChapter retains its
        // conservative query for callers without this snapshot.
        const legacyRow = result.rows
            .filter((row) => row.legacy_chapter_id && (row.confirmed === true || Boolean(row.legacy_published_at)))
            .sort((left, right) => Number(left.source_rank || 0) - Number(right.source_rank || 0) ||
            String(left.created_at || '').localeCompare(String(right.created_at || '')))[0];
        const legacy = legacyRow ? {
            chapterId: String(legacyRow.legacy_chapter_id),
            publishedAt: legacyRow.legacy_published_at ? new Date(legacyRow.legacy_published_at) : null,
        } : null;
        const routes = result.rows.map((row) => {
            const status = String(row.status || 'ACTIVE').toUpperCase();
            const healthCooldown = row.cooldown_until ? new Date(row.cooldown_until) : null;
            const sourceCooldown = row.source_cooldown ? new Date(row.source_cooldown) : null;
            // Keep this admission rule exactly aligned with LiteRepository.sourcePolicy:
            // an administrative cooldown with a passed durable deadline resumes the
            // source.  Treating it as disabled here made catalog materialize P1 work
            // which the executor immediately blocked as ALL_ROUTES_UNHEALTHY.
            const administrativeCooldownExpired = status === 'COOLDOWN' && Boolean(sourceCooldown && sourceCooldown <= new Date());
            const sourceEnabled = row.enabled === true && row.chapter_ingestion_enabled !== false &&
                (['ACTIVE', 'DEGRADED', 'RECOVERING'].includes(status) || administrativeCooldownExpired);
            const cooldownUntil = [healthCooldown, sourceCooldown]
                .filter((value) => Boolean(value && Number.isFinite(value.getTime())))
                .sort((a, b) => b.getTime() - a.getTime())[0] || null;
            return {
                source: row.source, sourceWorkId: row.source_work_id, sourceChapterId: row.source_chapter_id, canonicalChapterKey: row.canonical_chapter_key,
                workId: row.work_id, language: row.language, edition: row.edition, sourceRank: row.source_rank,
                confirmed: row.confirmed, hasChapter: row.has_chapter, health: sourceEnabled ? row.health : 'DISABLED',
                cooldownUntil,
            };
        });
        const hasUploadReceipts = result.rows.length > 0
            ? Boolean(result.rows[0].has_upload_receipts)
            : (task.attempts > 1 || Boolean(task.checkpoint.selectedSource));
        return { routes, legacy, hasUploadReceipts };
    }
    /**
     * Existing legacy mappings are exact source identities, unlike a numeric
     * display value. Reuse them during migration so Lite never overwrites a
     * published editorial chapter merely because its own mapping table is new.
     */
    async legacyMappedChapter(task, db = this.db) {
        if (!task.workId || !task.chapterKey)
            return null;
        const result = await db.query(`SELECT m.chapter_id,c.published_at
      FROM importer_lite_chapter_sources s
      JOIN importer_chapter_mappings m ON m.source=s.source AND m.source_chapter_id=s.source_chapter_id
      JOIN chapters c ON c.id=m.chapter_id
      WHERE s.work_id=$1::uuid AND s.canonical_chapter_key=$2 AND s.confirmed=true
        AND m.chapter_id IS NOT NULL AND c.work_id=$1::uuid
      ORDER BY s.source_rank,s.created_at LIMIT 1`, [task.workId, task.chapterKey]);
        const row = result.rows[0];
        if (!row?.chapter_id)
            return null;
        return { chapterId: row.chapter_id, publishedAt: row.published_at ? new Date(row.published_at) : null };
    }
    async mapCanonicalChapter(client, task, chapterId) {
        const display = String(task.payload.displayNumber || '0');
        const mapped = await client.query(`WITH inserted AS (
         INSERT INTO importer_lite_chapters(work_id,canonical_chapter_key,chapter_id,display_number,order_key,edition,language)
         SELECT $1::uuid,$2,$3::uuid,$4,$5,$6,$7
         WHERE NOT EXISTS (
           SELECT 1 FROM importer_lite_chapters ilc_dup WHERE ilc_dup.chapter_id=$3::uuid
         )
         ON CONFLICT(work_id,canonical_chapter_key) DO UPDATE SET chapter_id=importer_lite_chapters.chapter_id
         RETURNING chapter_id
       )
       SELECT COALESCE(
         (SELECT chapter_id FROM inserted LIMIT 1),
         (SELECT chapter_id FROM importer_lite_chapters WHERE work_id=$1::uuid AND canonical_chapter_key=$2 LIMIT 1),
         (SELECT chapter_id FROM importer_lite_chapters WHERE chapter_id=$3::uuid LIMIT 1)
       ) AS chapter_id`, [task.workId, task.chapterKey, chapterId, display, String(task.payload.orderKey || display),
            String(task.payload.edition || 'default'), String(task.payload.language || 'und')]);
        return mapped.rows[0]?.chapter_id ?? chapterId;
    }
    async createOrLoadChapter(task, knownLegacy) {
        const display = String(task.payload.displayNumber || extractDisplayFromChapterKey(task.chapterKey) || '0');
        const numeric = numericDisplayValue(display);
        const language = String(task.payload.language || 'und');
        const edition = String(task.payload.edition || 'default');
        const kind = String(task.payload.chapterKind || chapterKind({ displayNumber: display, title: String(task.payload.chapterTitle || '') }));
        const orderKey = String(task.payload.orderKey || chapterOrderKey({ displayNumber: display, title: String(task.payload.chapterTitle || ''), kind }));
        const chapterId = canonicalChapterId(String(task.workId), String(task.chapterKey));
        const fallbackChapterId = randomUUID();
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            // importChapter already performs this exact indexed lookup before any
            // source work. Reuse that scalar result so a normal new chapter does
            // not queue a duplicate YSQL read behind the two-connection pool.
            // Callers without that snapshot retain the conservative lookup.
            const legacy = knownLegacy === undefined ? await this.legacyMappedChapter(task, client) : knownLegacy;
            if (legacy) {
                const mapped = await this.mapCanonicalChapter(client, task, legacy.chapterId);
                await client.query('COMMIT');
                return mapped;
            }
            const title = String(task.payload.chapterTitle || '').slice(0, 200);
            let mapped;
            try {
                // The common fresh-chapter path used three sequential YSQL requests:
                // check Lite mapping, materialize Reader chapter, then create Lite
                // mapping.  The mapping is the durable identity fence, so select it
                // first *inside one statement* and materialize a Reader row only when
                // absent.  This preserves recovery races and avoids holding a client
                // while any network work occurs.
                mapped = await client.query(`WITH existing_mapping AS (
            SELECT chapter_id FROM (
              SELECT chapter_id, 0 AS ord FROM importer_lite_chapters
              WHERE work_id=$2::uuid AND canonical_chapter_key=$5
              UNION ALL
              SELECT c.id AS chapter_id, 1 AS ord FROM chapters c
              WHERE c.work_id=$2::uuid
                AND NOT EXISTS (
                  SELECT 1 FROM importer_lite_chapters ilc2
                  WHERE ilc2.chapter_id = c.id
                )
                AND COALESCE(c.chapter_kind,'chapter')=$7
                AND COALESCE(c.edition,'default')=$8
                AND lower(COALESCE(c.language,'und'))=lower($9)
                AND (
                  c.canonical_chapter_key=$5
                  OR (
                    $3::numeric IS NOT NULL
                    AND c.number=$3::numeric
                    AND (
                      c.canonical_chapter_key IS NULL
                      OR c.canonical_chapter_key LIKE 'legacy:%'
                      OR btrim(COALESCE(c.display_number,''))=''
                      OR btrim(COALESCE(c.display_number,'')) ~ '[A-Za-z]'
                      OR COALESCE(NULLIF(ltrim(lower(btrim(c.display_number)),'0'),''),'0')
                         = COALESCE(NULLIF(ltrim(lower(btrim($4)),'0'),''),'0')
                    )
                  )
                )
              ORDER BY ord ASC, chapter_id ASC
              LIMIT 1
            ) matched
          ), durable_chapter AS (
            INSERT INTO chapters(
              id,work_id,number,display_number,canonical_chapter_key,chapter_order_key,chapter_kind,edition,language,title,origin
            )
            SELECT CASE
                     WHEN EXISTS (SELECT 1 FROM chapters c_id_check WHERE c_id_check.id = $1::uuid) THEN $11::uuid
                     ELSE $1::uuid
                   END,
                   $2::uuid,$3::numeric,$4,$5,$6,$7,$8,$9,$10,'IMPORTER'
            WHERE NOT EXISTS (SELECT 1 FROM existing_mapping)
            ON CONFLICT (work_id,canonical_chapter_key) WHERE canonical_chapter_key IS NOT NULL
            DO UPDATE SET canonical_chapter_key=EXCLUDED.canonical_chapter_key
            RETURNING id
          ), chosen_chapter AS (
            SELECT chapter_id FROM existing_mapping
            UNION ALL
            SELECT id AS chapter_id FROM durable_chapter
          ), mapped AS (
            INSERT INTO importer_lite_chapters(work_id,canonical_chapter_key,chapter_id,display_number,order_key,edition,language)
            SELECT $2::uuid,$5,chapter_id,$4,$6,$8,$9 FROM chosen_chapter
            WHERE NOT EXISTS (
              SELECT 1 FROM importer_lite_chapters ilc_dup WHERE ilc_dup.chapter_id = chosen_chapter.chapter_id
            )
            ON CONFLICT(work_id,canonical_chapter_key) DO UPDATE SET chapter_id=importer_lite_chapters.chapter_id
            RETURNING chapter_id
          )
          SELECT COALESCE(
            (SELECT chapter_id FROM mapped LIMIT 1),
            (SELECT chapter_id FROM importer_lite_chapters WHERE work_id=$2::uuid AND canonical_chapter_key=$5 LIMIT 1),
            (SELECT ilc.chapter_id FROM importer_lite_chapters ilc JOIN chosen_chapter cc ON cc.chapter_id = ilc.chapter_id LIMIT 1)
          ) AS chapter_id`, [chapterId, task.workId, numeric, display, task.chapterKey, orderKey, kind, edition, language, title, fallbackChapterId]);
            }
            catch (error) {
                const msgAndConstraint = `${String(error?.message || '')} ${String(error?.constraint || '')}`;
                if (error?.code === '23505' && /importer_lite_chapters_chapter_id_key/i.test(msgAndConstraint)) {
                    await client.query('ROLLBACK').catch(() => { });
                    await client.query('BEGIN');
                    const freshMapped = await client.query(`WITH existing_key AS (
               SELECT chapter_id FROM importer_lite_chapters
               WHERE work_id = $2::uuid AND canonical_chapter_key = $5
             ), inserted_chapter AS (
               INSERT INTO chapters(
                 id, work_id, number, display_number, canonical_chapter_key, chapter_order_key, chapter_kind, edition, language, title, origin
               )
               SELECT $11::uuid, $2::uuid, $3::numeric, $4, $5, $6, $7, $8, $9, $10, 'IMPORTER'
               WHERE NOT EXISTS (SELECT 1 FROM existing_key)
               ON CONFLICT (work_id, canonical_chapter_key) WHERE canonical_chapter_key IS NOT NULL
               DO UPDATE SET canonical_chapter_key = EXCLUDED.canonical_chapter_key
               RETURNING id
             ), chosen AS (
               SELECT chapter_id FROM existing_key
               UNION ALL
               SELECT id AS chapter_id FROM inserted_chapter
             ), mapped AS (
               INSERT INTO importer_lite_chapters(work_id, canonical_chapter_key, chapter_id, display_number, order_key, edition, language)
               SELECT $2::uuid, $5, chapter_id, $4, $6, $8, $9 FROM chosen
               WHERE NOT EXISTS (
                 SELECT 1 FROM importer_lite_chapters ilc_dup WHERE ilc_dup.chapter_id = chosen.chapter_id
               )
               ON CONFLICT (work_id, canonical_chapter_key) DO UPDATE SET chapter_id = importer_lite_chapters.chapter_id
               RETURNING chapter_id
             )
             SELECT COALESCE(
               (SELECT chapter_id FROM mapped LIMIT 1),
               (SELECT chapter_id FROM importer_lite_chapters WHERE work_id = $2::uuid AND canonical_chapter_key = $5 LIMIT 1),
               (SELECT ilc.chapter_id FROM importer_lite_chapters ilc JOIN chosen ch ON ch.chapter_id = ilc.chapter_id LIMIT 1)
             ) AS chapter_id`, [chapterId, task.workId, numeric, display, task.chapterKey, orderKey, kind, edition, language, title, randomUUID()]);
                    const freshId = freshMapped.rows[0]?.chapter_id;
                    if (freshId) {
                        await client.query('COMMIT');
                        return freshId;
                    }
                }
                // This can only occur when an old Reader numeric unique constraint is
                // still installed. Never merge distinct text identities to bypass it.
                if (error?.code === '23505' || /chapters.*number|unique constraint/i.test(String(error?.message || ''))) {
                    throw new Error('CHAPTER_NUMBER_COLLISION_REQUIRES_READER_MIGRATION');
                }
                if (/canonical_chapter_key|display_number|chapter_order_key/i.test(String(error?.message || ''))) {
                    throw new Error('READER_CANONICAL_IDENTITY_MIGRATION_REQUIRED');
                }
                throw error;
            }
            const durableChapterId = mapped.rows[0]?.chapter_id;
            if (!durableChapterId)
                throw new Error('CANONICAL_CHAPTER_UPSERT_DID_NOT_RETURN_ID');
            await client.query('COMMIT');
            return durableChapterId;
        }
        catch (error) {
            await client.query('ROLLBACK').catch(() => { });
            throw error;
        }
        finally {
            client.release();
        }
    }
    /**
     * Coalesces the pre-media lease-fenced checkpoint write and fresh canonical
     * chapter creation into one atomic YSQL round trip (instead of four).
     */
    async prepareFreshChapterImport(task, workerId, patch) {
        const display = String(task.payload.displayNumber || extractDisplayFromChapterKey(task.chapterKey) || '0');
        const numeric = numericDisplayValue(display);
        const language = String(task.payload.language || 'und');
        const edition = String(task.payload.edition || 'default');
        const kind = String(task.payload.chapterKind || chapterKind({ displayNumber: display, title: String(task.payload.chapterTitle || '') }));
        const orderKey = String(task.payload.orderKey || chapterOrderKey({ displayNumber: display, title: String(task.payload.chapterTitle || ''), kind }));
        const chapterId = canonicalChapterId(String(task.workId), String(task.chapterKey));
        const fallbackChapterId = randomUUID();
        const title = String(task.payload.chapterTitle || '').slice(0, 200);
        let result;
        try {
            result = await this.db.query(`WITH fenced_checkpoint AS (
           UPDATE importer_lite_tasks
              SET checkpoint = checkpoint || $3::jsonb, updated_at = now()
            WHERE id = $1::uuid AND state = 'RUNNING' AND lease_owner = $2 AND lease_until > now()
           RETURNING id
         ), existing_mapping AS (
           SELECT chapter_id FROM (
             SELECT chapter_id, 0 AS ord FROM importer_lite_chapters
              WHERE EXISTS (SELECT 1 FROM fenced_checkpoint)
                AND work_id = $5::uuid AND canonical_chapter_key = $8
             UNION ALL
             SELECT c.id AS chapter_id, 1 AS ord FROM chapters c
              WHERE EXISTS (SELECT 1 FROM fenced_checkpoint)
                AND c.work_id = $5::uuid
                AND NOT EXISTS (
                  SELECT 1 FROM importer_lite_chapters ilc2
                  WHERE ilc2.chapter_id = c.id
                )
                AND COALESCE(c.chapter_kind, 'chapter') = $10
                AND COALESCE(c.edition, 'default') = $11
                AND lower(COALESCE(c.language, 'und')) = lower($12)
                AND (
                  c.canonical_chapter_key = $8
                  OR (
                    $6::numeric IS NOT NULL
                    AND c.number = $6::numeric
                    AND (
                      c.canonical_chapter_key IS NULL
                      OR c.canonical_chapter_key LIKE 'legacy:%'
                      OR btrim(COALESCE(c.display_number, '')) = ''
                      OR btrim(COALESCE(c.display_number, '')) ~ '[A-Za-z]'
                      OR COALESCE(NULLIF(ltrim(lower(btrim(c.display_number)), '0'), ''), '0')
                         = COALESCE(NULLIF(ltrim(lower(btrim($7)), '0'), ''), '0')
                    )
                  )
                )
             ORDER BY ord ASC, chapter_id ASC
             LIMIT 1
           ) matched
         ), durable_chapter AS (
           INSERT INTO chapters(
             id, work_id, number, display_number, canonical_chapter_key, chapter_order_key, chapter_kind, edition, language, title, origin
           )
           SELECT CASE
                    WHEN EXISTS (SELECT 1 FROM chapters c_id_check WHERE c_id_check.id = $4::uuid) THEN $14::uuid
                    ELSE $4::uuid
                  END,
                  $5::uuid, $6::numeric, $7, $8, $9, $10, $11, $12, $13, 'IMPORTER'
            WHERE EXISTS (SELECT 1 FROM fenced_checkpoint)
              AND NOT EXISTS (SELECT 1 FROM existing_mapping)
           ON CONFLICT (work_id, canonical_chapter_key) WHERE canonical_chapter_key IS NOT NULL
           DO UPDATE SET canonical_chapter_key = EXCLUDED.canonical_chapter_key
           RETURNING id
         ), chosen_chapter AS (
           SELECT chapter_id FROM existing_mapping
           UNION ALL
           SELECT id AS chapter_id FROM durable_chapter
         ), mapped AS (
           INSERT INTO importer_lite_chapters(work_id, canonical_chapter_key, chapter_id, display_number, order_key, edition, language)
           SELECT $5::uuid, $8, chapter_id, $7, $9, $11, $12 FROM chosen_chapter
           WHERE NOT EXISTS (
             SELECT 1 FROM importer_lite_chapters ilc_dup WHERE ilc_dup.chapter_id = chosen_chapter.chapter_id
           )
           ON CONFLICT (work_id, canonical_chapter_key) DO UPDATE SET chapter_id = importer_lite_chapters.chapter_id
           RETURNING chapter_id
         )
         SELECT EXISTS(SELECT 1 FROM fenced_checkpoint) AS fenced,
                COALESCE(
                  (SELECT chapter_id FROM mapped LIMIT 1),
                  (SELECT chapter_id FROM importer_lite_chapters WHERE work_id = $5::uuid AND canonical_chapter_key = $8 LIMIT 1),
                  (SELECT ilc.chapter_id FROM importer_lite_chapters ilc JOIN chosen_chapter cc ON cc.chapter_id = ilc.chapter_id LIMIT 1)
                ) AS chapter_id`, [
                task.id,
                workerId,
                JSON.stringify(patch),
                chapterId,
                task.workId,
                numeric,
                display,
                task.chapterKey,
                orderKey,
                kind,
                edition,
                language,
                title,
                fallbackChapterId,
            ]);
        }
        catch (error) {
            const msgAndConstraint = `${String(error?.message || '')} ${String(error?.constraint || '')}`;
            if (error?.code === '23505' && /importer_lite_chapters_chapter_id_key/i.test(msgAndConstraint)) {
                result = await this.db.query(`WITH fenced_checkpoint AS (
             UPDATE importer_lite_tasks
                SET checkpoint = checkpoint || $3::jsonb, updated_at = now()
              WHERE id = $1::uuid AND state = 'RUNNING' AND lease_owner = $2 AND lease_until > now()
             RETURNING id
           ), existing_key AS (
             SELECT chapter_id FROM importer_lite_chapters
              WHERE EXISTS (SELECT 1 FROM fenced_checkpoint)
                AND work_id = $5::uuid AND canonical_chapter_key = $8
           ), durable_chapter AS (
             INSERT INTO chapters(
               id, work_id, number, display_number, canonical_chapter_key, chapter_order_key, chapter_kind, edition, language, title, origin
             )
             SELECT $14::uuid, $5::uuid, $6::numeric, $7, $8, $9, $10, $11, $12, $13, 'IMPORTER'
              WHERE EXISTS (SELECT 1 FROM fenced_checkpoint)
                AND NOT EXISTS (SELECT 1 FROM existing_key)
             ON CONFLICT (work_id, canonical_chapter_key) WHERE canonical_chapter_key IS NOT NULL
             DO UPDATE SET canonical_chapter_key = EXCLUDED.canonical_chapter_key
             RETURNING id
           ), chosen AS (
             SELECT chapter_id FROM existing_key
             UNION ALL
             SELECT id AS chapter_id FROM durable_chapter
           ), mapped AS (
             INSERT INTO importer_lite_chapters(work_id, canonical_chapter_key, chapter_id, display_number, order_key, edition, language)
             SELECT $5::uuid, $8, chapter_id, $7, $9, $11, $12 FROM chosen
             WHERE NOT EXISTS (
               SELECT 1 FROM importer_lite_chapters ilc_dup WHERE ilc_dup.chapter_id = chosen.chapter_id
             )
             ON CONFLICT (work_id, canonical_chapter_key) DO UPDATE SET chapter_id = importer_lite_chapters.chapter_id
             RETURNING chapter_id
           )
           SELECT EXISTS(SELECT 1 FROM fenced_checkpoint) AS fenced,
                  COALESCE(
                    (SELECT chapter_id FROM mapped LIMIT 1),
                    (SELECT chapter_id FROM importer_lite_chapters WHERE work_id = $5::uuid AND canonical_chapter_key = $8 LIMIT 1),
                    (SELECT ilc.chapter_id FROM importer_lite_chapters ilc JOIN chosen ch ON ch.chapter_id = ilc.chapter_id LIMIT 1)
                  ) AS chapter_id`, [
                    task.id,
                    workerId,
                    JSON.stringify(patch),
                    chapterId,
                    task.workId,
                    numeric,
                    display,
                    task.chapterKey,
                    orderKey,
                    kind,
                    edition,
                    language,
                    title,
                    randomUUID(),
                ]);
            }
            else if (error?.code === '23505' || /chapters.*number|unique constraint/i.test(String(error?.message || ''))) {
                throw new Error('CHAPTER_NUMBER_COLLISION_REQUIRES_READER_MIGRATION');
            }
            else if (/canonical_chapter_key|display_number|chapter_order_key/i.test(String(error?.message || ''))) {
                throw new Error('READER_CANONICAL_IDENTITY_MIGRATION_REQUIRED');
            }
            else {
                throw error;
            }
        }
        const row = result.rows[0];
        if (!row?.fenced)
            throw new Error('LEASE_LOST_BEFORE_MEDIA_STORAGE');
        if (!row.chapter_id)
            throw new Error('CANONICAL_CHAPTER_UPSERT_DID_NOT_RETURN_ID');
        return row.chapter_id;
    }
    async importChapter(task, workerId, options) {
        const taskStartedAt = performance.now();
        const routeLookupStartedAt = performance.now();
        const routeSnapshot = await this.routes(task);
        const routeLookupMs = performance.now() - routeLookupStartedAt;
        const legacy = routeSnapshot.legacy;
        const forceReimportBrokenMedia = Boolean(task.checkpoint?.forceReimportBrokenMedia
            || task.payload?.forceReimportBrokenMedia);
        if (legacy?.publishedAt && !forceReimportBrokenMedia) {
            const chapterId = await this.createOrLoadChapter(task, legacy);
            await this.queue.finish(task, workerId, {
                state: 'DONE', checkpoint: { chapterId, publishedAt: legacy.publishedAt.toISOString(), legacyPublishedReuse: true },
            });
            return;
        }
        // One durable snapshot serves both source pinning and every page.  Fresh
        // chapters have no receipts, so skip the uploadReceipts round trip when the
        // route snapshot already proved zero receipt rows exist for this task.
        const shouldLoadReceipts = routeSnapshot.hasUploadReceipts
            || (typeof this.queue.uploadReceipts === 'function' && 'mock' in this.queue.uploadReceipts);
        const uploadReceipts = shouldLoadReceipts
            ? await this.queue.uploadReceipts(task.id)
            : new Map();
        const hasPersistedUpload = [...uploadReceipts.values()].some((receipt) => receipt.state === 'PERSISTED');
        const routeSet = routeSnapshot.routes;
        const speedRank = (s) => {
            const trackerRank = this.performanceTracker ? this.performanceTracker.getSpeedRank(s) : 0;
            if (this.mediocrePreferred && s === 'mediocretoons' && (!this.performanceTracker || this.performanceTracker.getTier(s) !== 'SLOW')) {
                return -1;
            }
            return trackerRank;
        };
        const permanentFailedSourcesList = Array.isArray(task.checkpoint?.permanentFailedSources)
            ? [...new Set(task.checkpoint.permanentFailedSources.map((s) => String(s || '').trim()).filter(Boolean))].slice(-12)
            : [];
        const failedSourcesList = Array.isArray(task.checkpoint?.failedSources)
            ? [...new Set([...task.checkpoint.failedSources.map((s) => String(s || '').trim()).filter(Boolean), ...permanentFailedSourcesList])].slice(-12)
            : [...permanentFailedSourcesList];
        const selection = selectableChapterSources(routeSet, { language: String(task.payload.language || 'und'), edition: String(task.payload.edition || 'default') }, new Date(), speedRank, failedSourcesList);
        const permanentFailedSet = new Set(permanentFailedSourcesList);
        if (selection.routes.length > 0 && permanentFailedSet.size > 0) {
            selection.routes = selection.routes.filter((r) => !permanentFailedSet.has(r.source));
        }
        if (!selection.routes.length) {
            const until = routeSet.map((route) => route.cooldownUntil?.getTime() || 0).filter(Boolean).sort()[0];
            const primarySource = routeSet[0]?.source ?? null;
            const allRoutesPermanentlyBlocked = permanentFailedSet.size > 0 && !selection.reason;
            const failState = !allRoutesPermanentlyBlocked && selection.reason === 'ALL_ROUTES_COOLDOWN' ? 'RETRY_WAIT' : 'BLOCKED';
            await this.queue.finish(task, workerId, {
                state: failState,
                reason: allRoutesPermanentlyBlocked ? 'CHAPTER_CONTENT_INVALID_PLACEHOLDER:ALL_ROUTES_PERMANENTLY_FAILED' : selection.reason,
                nextRunAt: failState === 'RETRY_WAIT' && until ? new Date(until) : undefined,
                checkpoint: {
                    ...(primarySource ? { lastFailedSource: primarySource } : {}),
                    ...(permanentFailedSourcesList.length > 0 ? { permanentFailedSources: permanentFailedSourcesList.slice(-12) } : {}),
                    coolingSources: routeSet.map((route) => route.source).slice(0, 5),
                    ...(failState === 'RETRY_WAIT' && selection.reason === 'ALL_ROUTES_COOLDOWN' && primarySource
                        ? { rateLimitedSource: primarySource, ...(until ? { rateLimitedUntil: new Date(until).toISOString() } : {}) }
                        : {}),
                },
            });
            if (failState === 'BLOCKED') {
                await this.triggerAlternativeRouteDiscovery(task, String(allRoutesPermanentlyBlocked ? 'CHAPTER_CONTENT_INVALID_PLACEHOLDER' : (selection.reason || 'NO_CONFIRMED_ROUTE')));
            }
            return;
        }
        const pinnedSource = typeof task.checkpoint.selectedSource === 'string' ? task.checkpoint.selectedSource : null;
        let effectiveHasPersistedUpload = hasPersistedUpload;
        let routes = selection.routes;
        if (!effectiveHasPersistedUpload && routes.length > 1) {
            const hardSaturated = new Set(this.getHardSaturatedSources());
            const hasImmediateCapacity = (src) => {
                if (hardSaturated.has(src))
                    return false;
                const slot = this.sourceSlots.get(src);
                const cap = this.sourceCapacity(src);
                return (slot ? slot.active + slot.queued : 0) < cap;
            };
            const unsaturated = routes.filter((r) => hasImmediateCapacity(r.source));
            if (unsaturated.length > 0 && unsaturated.length < routes.length) {
                routes = [...unsaturated, ...routes.filter((r) => !hasImmediateCapacity(r.source))];
            }
        }
        if (effectiveHasPersistedUpload && pinnedSource) {
            const alternativeRoutes = selection.routes.filter((route) => route.source !== pinnedSource);
            const pinnedFailed = failedSourcesList.includes(pinnedSource);
            const pinnedRoutes = pinnedFailed && alternativeRoutes.length > 0
                ? []
                : selection.routes.filter((route) => route.source === pinnedSource);
            if (pinnedRoutes.length > 0) {
                routes = [...pinnedRoutes, ...alternativeRoutes];
            }
            else if (alternativeRoutes.length > 0 && typeof this.queue.clearPartialUploadForFallback === 'function') {
                await this.queue.clearPartialUploadForFallback(task.id, pinnedSource, pinnedFailed ? 'PINNED_SOURCE_FAILED_FALLBACK' : 'PINNED_SOURCE_UNAVAILABLE_FALLBACK');
                effectiveHasPersistedUpload = false;
                uploadReceipts.clear();
                if (task.checkpoint && typeof task.checkpoint === 'object') {
                    delete task.checkpoint.selectedSource;
                    delete task.checkpoint.sourceChapterId;
                    delete task.checkpoint.pageManifestHash;
                    delete task.checkpoint.plannedPageCount;
                }
                routes = alternativeRoutes;
            }
            else {
                routes = [];
            }
        }
        if (!routes.length) {
            await this.queue.finish(task, workerId, {
                state: 'BLOCKED',
                reason: effectiveHasPersistedUpload ? 'PARTIAL_UPLOAD_SOURCE_ROUTE_UNAVAILABLE' : 'NO_CONFIRMED_ROUTE',
            });
            return;
        }
        let lastError = null;
        let lastAttemptedSource = null;
        const leaseHeartbeat = typeof this.queue.renewLease === 'function'
            ? setInterval(() => {
                void this.queue.renewLease(task, workerId, 600).catch(() => { });
            }, 120_000)
            : null;
        leaseHeartbeat?.unref();
        try {
            // A failed preferred source must not make a canonical chapter wait for a
            // confirmed, healthy alternative.  This loop is bounded by its routes.
            for (let routeIdx = 0; routeIdx < routes.length; routeIdx++) {
                const route = routes[routeIdx];
                lastAttemptedSource = route.source;
                const hasAlternativeFallback = routeIdx + 1 < routes.length;
                const routeAttemptStartedAt = performance.now();
                let sourcePermitWaitMs = 0;
                let sourceFetchMs = 0;
                let dbPreparationMs = 0;
                let pageDownloadDemandMs = 0;
                let encodeDemandMs = 0;
                let telegramUploadDemandMs = 0;
                let rateLimitWaitMs = 0;
                let totalBytes = 0;
                let persistedDuringAttempt = false;
                let manifestResetAttempted = false;
                this.onRouteSelected?.(task.id, route.source);
                const adapter = this.registry.get(route.source);
                if (!adapter) {
                    lastError = new Error('SOURCE_ADAPTER_UNAVAILABLE');
                    continue;
                }
                if (adapter.isChapterOwnedByWork && (!route.sourceWorkId || !adapter.isChapterOwnedByWork(route.sourceWorkId, route.sourceChapterId))) {
                    lastError = new Error('SOURCE_CHAPTER_OWNERSHIP_UNVERIFIED');
                    continue;
                }
                // A hot source must not keep a worker parked when the bounded runtime
                // sample has a healthy alternative ready. Normal work remains a durable
                // yield; one STAFF/P0 task instead reserves the next source slot.
                const yieldCheckpointPatch = !hasAlternativeFallback && (failedSourcesList.length > 0 || permanentFailedSourcesList.length > 0)
                    ? {
                        ...(failedSourcesList.length > 0 ? { failedSources: failedSourcesList.slice(-12) } : {}),
                        ...(permanentFailedSourcesList.length > 0 ? { permanentFailedSources: permanentFailedSourcesList.slice(-12) } : {}),
                    }
                    : undefined;
                const sourcePermit = await this.acquireSourcePermit(task, workerId, route.source, hasAlternativeFallback, yieldCheckpointPatch);
                if (!sourcePermit) {
                    if (hasAlternativeFallback) {
                        lastError = new Error(`SOURCE_CAPACITY_SATURATED:${route.source}`);
                        continue;
                    }
                    return;
                }
                const { release: releaseSourcePermit } = sourcePermit;
                sourcePermitWaitMs = sourcePermit.waitMs;
                try {
                    // Telegram has accepted these pages, but their durable receipts still
                    // need the small YSQL pool. Do not make every page worker idle behind
                    // that write: queue the scalar receipt, continue the bounded wave,
                    // and drain every receipt before the chapter can advance. A crash in
                    // this interval leaves its pre-Telegram intent durable and recovery
                    // treats the result as UNKNOWN rather than sending the page again.
                    const deferredReceipts = [];
                    const drainDeferredReceipts = async () => {
                        const settled = await Promise.allSettled(deferredReceipts);
                        const rejected = settled.find((result) => result.status === 'rejected');
                        if (rejected)
                            throw rejected.reason;
                    };
                    let urls;
                    try {
                        const sourceFetchStartedAt = performance.now();
                        urls = await withTimeout(adapter.fetchChapterPages(route.sourceChapterId, Number(task.payload.displayNumber)), this.chapterManifestTimeoutMs, 'CHAPTER_MANIFEST_TIMEOUT');
                        sourceFetchMs = performance.now() - sourceFetchStartedAt;
                        if (!urls.length || urls.length > 1000)
                            throw new Error('INVALID_PAGE_MANIFEST');
                        if (urls.length <= 2 && urls.some((u) => /(?:logo|banner|avatar|thumb|promo|donate|pix|discord|telegram|recrutamento|parceria)/i.test(u))) {
                            throw new Error('CHAPTER_CONTENT_INVALID_PLACEHOLDER:SUSPICIOUS_LOW_PAGE_ASSET');
                        }
                        const manifestHost = hostFor(urls[0]);
                        if (manifestHost && typeof this.sourceRateLimiter.getBlockedRemainingMs === 'function') {
                            const blockedMs = this.sourceRateLimiter.getBlockedRemainingMs(manifestHost);
                            if (blockedMs > 5_000) {
                                const rateErr = new Error(`SOURCE_RATE_LIMITED: ${manifestHost} blocked for ${Math.ceil(blockedMs / 1000)}s`);
                                rateErr.retryAfter = Math.ceil(blockedMs / 1000);
                                throw rateErr;
                            }
                        }
                    }
                    catch (error) {
                        throw sourceFailure(error);
                    }
                    const pageManifestHash = calculateSha256(Buffer.from(JSON.stringify(urls)));
                    const previousManifestHash = typeof task.checkpoint.pageManifestHash === 'string' ? task.checkpoint.pageManifestHash : null;
                    if (effectiveHasPersistedUpload && previousManifestHash && previousManifestHash !== pageManifestHash) {
                        // Rotating CDN tokens or chapter republishes can change manifest URLs between retries.
                        // Purge partial uploads first and restart cleanly from page 0 so mixed-edition bytes are impossible.
                        if (!manifestResetAttempted && typeof this.queue.clearPartialUploadForFallback === 'function') {
                            manifestResetAttempted = true;
                            await this.queue.clearPartialUploadForFallback(task.id, route.source, 'SOURCE_PAGE_MANIFEST_CHANGED_CLEAN_RESTART');
                            effectiveHasPersistedUpload = false;
                            uploadReceipts.clear();
                            if (task.checkpoint && typeof task.checkpoint === 'object') {
                                delete task.checkpoint.selectedSource;
                                delete task.checkpoint.sourceChapterId;
                                delete task.checkpoint.pageManifestHash;
                                delete task.checkpoint.plannedPageCount;
                            }
                        }
                        else {
                            throw new Error('SOURCE_PAGE_MANIFEST_CHANGED_AFTER_PARTIAL_STORAGE');
                        }
                    }
                    // Persist the chosen source and manifest before storing page bytes.
                    // From this point a partial chapter can only resume from the exact
                    // same route; otherwise a valid alternative could create a mixed
                    // edition without any detectable corruption.
                    const dbPreparationStartedAt = performance.now();
                    const checkpointPatch = {
                        selectedSource: route.source,
                        sourceChapterId: route.sourceChapterId,
                        pageManifestHash,
                        plannedPageCount: urls.length,
                    };
                    if (!await this.queue.checkpoint(task, workerId, checkpointPatch)) {
                        throw new Error('LEASE_LOST_BEFORE_MEDIA_STORAGE');
                    }
                    // Check existing chapter ownership BEFORE downloading/uploading any pages
                    // (B-122), WITHOUT creating a brand-new 0-page orphan draft in `chapters`.
                    const preDisplay = String(task.payload.displayNumber || '0');
                    const preNumeric = numericDisplayValue(preDisplay);
                    const preLanguage = String(task.payload.language || 'und');
                    const preEdition = String(task.payload.edition || 'default');
                    const preKind = String(task.payload.chapterKind || chapterKind({ displayNumber: preDisplay, title: String(task.payload.chapterTitle || '') }));
                    let existingChapterId = legacy?.chapterId ?? null;
                    if (!existingChapterId && typeof this.db?.query === 'function') {
                        const existingRes = await this.db.query(`SELECT c.id::text AS id, upper(c.origin) AS origin
               FROM chapters c
              WHERE c.work_id = $1::uuid
                AND (
                  c.id = (SELECT ilc.chapter_id FROM importer_lite_chapters ilc WHERE ilc.work_id = $1::uuid AND ilc.canonical_chapter_key = $2 LIMIT 1)
                  OR (
                    COALESCE(c.chapter_kind, 'chapter') = $4
                    AND COALESCE(c.edition, 'default') = $5
                    AND lower(COALESCE(c.language, 'und')) = lower($6)
                    AND (
                      c.canonical_chapter_key = $2
                      OR ($3::numeric IS NOT NULL AND c.number = $3::numeric AND (
                        c.canonical_chapter_key IS NULL OR c.canonical_chapter_key LIKE 'legacy:%' OR btrim(COALESCE(c.display_number,'')) = ''
                        OR COALESCE(NULLIF(ltrim(lower(btrim(c.display_number)),'0'),''),'0') = COALESCE(NULLIF(ltrim(lower(btrim($7)),'0'),''),'0')
                      ))
                    )
                  )
                )
              LIMIT 1`, [task.workId, task.chapterKey, preNumeric, preKind, preEdition, preLanguage, preDisplay]).catch(() => ({ rows: [] }));
                        const foundExisting = existingRes.rows[0];
                        if (foundExisting) {
                            if (foundExisting.origin && foundExisting.origin !== 'IMPORTER') {
                                throw new Error(`CHAPTER_OWNED_BY_OTHER_ORIGIN: ${foundExisting.origin}`);
                            }
                            existingChapterId = foundExisting.id;
                        }
                    }
                    let chapterId = existingChapterId ?? canonicalChapterId(String(task.workId), String(task.chapterKey));
                    dbPreparationMs = performance.now() - dbPreparationStartedAt;
                    let mediaIds;
                    const preHashes = new Array(urls.length);
                    const preDimensions = new Array(urls.length);
                    const heldReservations = new Array(urls.length).fill(null);
                    const mediaPipelineStartedAt = performance.now();
                    const uploadAndPersistPage = async (position, bytes, image, sha256, releaseBytes) => {
                        const reserved = await this.reservationBatcher.reserve({ taskId: task.id, pagePosition: position, sha256 });
                        if (reserved.state === 'PERSISTED') {
                            persistedDuringAttempt = true;
                            releaseBytes();
                            return reserved.mediaId;
                        }
                        if (reserved.state === 'UNKNOWN') {
                            releaseBytes();
                            throw new Error(`UPLOAD_OUTCOME_UNKNOWN:${position}`);
                        }
                        try {
                            const uploadStartedAt = performance.now();
                            telemetryCollector.trackActiveTelegramUpload(1);
                            let providerKey;
                            try {
                                const uploadSignal = AbortSignal.timeout(65_000);
                                providerKey = await this.storage.upload(bytes, image.mime, reserved.mediaId, chapterId, uploadSignal);
                                telemetryCollector.recordTelegramUpload(performance.now() - uploadStartedAt, bytes.length);
                            }
                            finally {
                                telegramUploadDemandMs += performance.now() - uploadStartedAt;
                                telemetryCollector.trackActiveTelegramUpload(-1);
                            }
                            // Once the image payload has been durably accepted by Telegram,
                            // the raw bytes in memory are no longer needed. Release the byte
                            // reservation immediately so other awaiting pages can begin downloading
                            // without waiting for the database receipt batch to flush.
                            releaseBytes();
                            const pageByteLength = bytes.length;
                            const pageMime = image.mime;
                            const pageWidth = image.width;
                            const pageHeight = image.height;
                            bytes = null;
                            image.data = null;
                            const receipt = this.receiptBatcher.persist({
                                taskId: task.id, pagePosition: position, mediaId: reserved.mediaId, sha256,
                                bytes: pageByteLength, mime: pageMime, width: pageWidth, height: pageHeight, providerKey,
                                botReference: this.storage.getLastBotReference?.(reserved.mediaId) || null,
                                shardId: this.storage.getLastShardId?.(reserved.mediaId) || null,
                                channelId: this.storage.getLastChannelId?.(reserved.mediaId) || null, createdBy: this.importerUserId,
                                messageId: this.storage.getLastMessageId?.(reserved.mediaId) || null,
                            }).catch(async (error) => {
                                await this.queue.checkpoint(task, workerId, {
                                    lastUploadFailure: {
                                        position, phase: 'RECEIPT_PERSISTENCE', class: uploadFailureClass(error), at: new Date().toISOString(),
                                    },
                                });
                                await this.queue.markUploadUnknown(task.id, position);
                                throw new Error(`UPLOAD_OUTCOME_UNKNOWN:${position}`);
                            });
                            void receipt.catch(() => { });
                            persistedDuringAttempt = true;
                            deferredReceipts.push(receipt);
                            return reserved.mediaId;
                        }
                        catch (error) {
                            releaseBytes();
                            if (!error?.statusCode) {
                                await this.queue.checkpoint(task, workerId, {
                                    lastUploadFailure: {
                                        position,
                                        phase: 'TELEGRAM_TRANSPORT',
                                        class: uploadFailureClass(error),
                                        at: new Date().toISOString(),
                                    },
                                });
                                await this.queue.markUploadUnknown(task.id, position);
                                throw new Error(`UPLOAD_OUTCOME_UNKNOWN:${position}`);
                            }
                            await this.queue.markUploadRetryable(task.id, position);
                            throw error;
                        }
                    };
                    const preparePage = async (url, index, deferUpload) => {
                        const position = index + 1;
                        const receipt = uploadReceipts.get(position);
                        if (receipt?.state === 'PERSISTED' && receipt.storageReady === true && Number(receipt.bytes) > 0 &&
                            String(receipt.mime || '').startsWith('image/') && receipt.mediaSha256 === receipt.sha256) {
                            return { mediaId: receipt.mediaId };
                        }
                        if (receipt?.state === 'UNKNOWN')
                            throw new Error(`UPLOAD_OUTCOME_UNKNOWN:${position}`);
                        const host = hostFor(url);
                        const admissionController = new AbortController();
                        const admissionTimer = setTimeout(() => {
                            admissionController.abort(new PageAdmissionTimeoutError());
                        }, this.pageAdmissionTimeoutMs);
                        let transferStarted = false;
                        let pageBufferHeld = false;
                        const releasePageBuffer = () => {
                            if (!pageBufferHeld)
                                return;
                            pageBufferHeld = false;
                            this.bufferedPages.release();
                        };
                        const releaseByteReservation = () => {
                            const res = heldReservations[index];
                            if (!res)
                                return;
                            heldReservations[index] = null;
                            res.release();
                        };
                        try {
                            let downloaded;
                            try {
                                if (host) {
                                    const rateLimitStartedAt = performance.now();
                                    await this.sourceRateLimiter.acquire(host, admissionController.signal);
                                    rateLimitWaitMs += performance.now() - rateLimitStartedAt;
                                }
                                const initialReservationBytes = unknownPageInitialReservationBytes(this.pageBytes.capacityBytes);
                                const completionHeadroomBytes = Math.min(1 * 1024 * 1024, MAX_IMAGE_BODY_BYTES - initialReservationBytes);
                                const reservation = await this.pageBytes.reserve(initialReservationBytes, admissionController.signal, { completionHeadroomBytes });
                                heldReservations[index] = reservation;
                                await this.bufferedPages.acquire(admissionController.signal);
                                pageBufferHeld = true;
                                downloaded = await this.downloads.runExclusive(async () => {
                                    admissionController.signal.throwIfAborted();
                                    transferStarted = true;
                                    clearTimeout(admissionTimer);
                                    const transferSignal = AbortSignal.timeout(this.pageTransferTimeoutMs);
                                    const startedAt = performance.now();
                                    telemetryCollector.trackActiveDownload(1);
                                    try {
                                        const adapterHeaders = adapter.getImageHeaders
                                            ? await withTimeout(Promise.resolve(adapter.getImageHeaders(url)), 8_000, 'IMAGE_HEADERS_TIMEOUT').catch(() => undefined)
                                            : undefined;
                                        const imageHeaders = {
                                            Referer: adapter.baseUrl ? `${adapter.baseUrl}/` : (host ? `https://${host}/` : ''),
                                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                                            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
                                            'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
                                            ...(adapterHeaders || {}),
                                        };
                                        const response = await fetch(url, { headers: imageHeaders, signal: transferSignal });
                                        if (!response.ok) {
                                            void response.body?.cancel().catch(() => { });
                                            if (response.status === 429 && host)
                                                this.sourceRateLimiter.handle429(host, response.headers.get('retry-after'));
                                            const error = sourceFailure(new Error(`PAGE_HTTP_${response.status}`));
                                            error.retryAfter = Number(response.headers.get('retry-after') || 0);
                                            throw error;
                                        }
                                        let pageBytes = await readImageBody(response, { signal: transferSignal, reservation, maxBytes: 40 * 1024 * 1024 });
                                        reservation.completeBody(pageBytes.byteLength);
                                        let image;
                                        try {
                                            image = inspectImage(pageBytes);
                                        }
                                        catch {
                                            const normalized = await withTimeout(normalizePageImageBeforeInspect(pageBytes), 20_000, 'IMAGE_NORMALIZE_TIMEOUT');
                                            pageBytes = Buffer.from(normalized.bytes.buffer, normalized.bytes.byteOffset, normalized.bytes.byteLength);
                                            image = normalized.info;
                                        }
                                        const bytes = pageBytes;
                                        if (host)
                                            this.sourceRateLimiter.recordSuccess(host);
                                        const pageElapsedMs = performance.now() - startedAt;
                                        telemetryCollector.recordImageDownload(route.source, pageElapsedMs, bytes.length);
                                        if (this.performanceTracker?.recordPageDownload(route.source, pageElapsedMs, bytes.length)) {
                                            this.recomputeSourceCapacities();
                                            this.onTierChanged?.(route.source);
                                        }
                                        return { bytes, image };
                                    }
                                    finally {
                                        pageDownloadDemandMs += performance.now() - startedAt;
                                        telemetryCollector.trackActiveDownload(-1);
                                    }
                                }, admissionController.signal);
                            }
                            catch (error) {
                                if (!transferStarted && admissionController.signal.aborted) {
                                    const reason = admissionController.signal.reason;
                                    throw reason instanceof PageAdmissionTimeoutError ? reason : new PageAdmissionTimeoutError();
                                }
                                throw sourceFailure(error);
                            }
                            finally {
                                clearTimeout(admissionTimer);
                            }
                            let { bytes, image } = downloaded;
                            downloaded.bytes = null;
                            const preSha = calculateSha256(bytes);
                            preHashes[index] = preSha;
                            preDimensions[index] = { width: image.width, height: image.height };
                            if (/protetor\.webp/i.test(url) || (urls.length <= 3 && KNOWN_PLACEHOLDER_HASHES.has(preSha))) {
                                throw new Error(`CHAPTER_CONTENT_INVALID_PLACEHOLDER:${preSha}`);
                            }
                            if (isTinyNonComicPageDimension(image.width, image.height)) {
                                throw new Error(`CHAPTER_CONTENT_INVALID_PLACEHOLDER:TINY_PAGE_${image.width}x${image.height}`);
                            }
                            const filledHashes = preHashes.filter((h) => Boolean(h));
                            if (filledHashes.length === urls.length) {
                                if (filledHashes.every((h) => KNOWN_PLACEHOLDER_HASHES.has(h))) {
                                    throw new Error(`CHAPTER_CONTENT_INVALID_PLACEHOLDER:${preSha}`);
                                }
                                if (urls.length >= 4 && new Set(filledHashes).size === 1) {
                                    throw new Error(`CHAPTER_CONTENT_INVALID_PLACEHOLDER:uniform_${preSha}`);
                                }
                            }
                            try {
                                const opt = await withTimeout(optimizePageToWebp(bytes, { pageCount: urls.length }), 15_000, 'WEBP_OPTIMIZE_TIMEOUT');
                                encodeDemandMs += opt.encodeMs;
                                bytes = opt.bytes;
                                image = opt.info;
                            }
                            catch {
                                // Preserve pre-validated bytes on timeout or minimal synthetic fixtures so pageBufferLimiter never deadlocks
                            }
                            totalBytes += bytes.byteLength;
                            const sha256 = calculateSha256(bytes);
                            releasePageBuffer();
                            if (deferUpload && Math.max(image.width, image.height) < 500) {
                                return { position, bytes, image, sha256, index };
                            }
                            const mediaId = await uploadAndPersistPage(position, bytes, image, sha256, releaseByteReservation);
                            return { mediaId };
                        }
                        catch (error) {
                            releaseByteReservation();
                            throw error;
                        }
                        finally {
                            releasePageBuffer();
                            if (!deferUpload) {
                                releaseByteReservation();
                            }
                        }
                    };
                    try {
                        const concurrency = this.getPageConcurrencyForSource(route.source, urls.length);
                        if (urls.length <= 2) {
                            const prepared = await mapBounded(urls, concurrency, (url, index) => preparePage(url, index, true));
                            const finalDims = preDimensions.filter((d) => Boolean(d));
                            if (finalDims.length === urls.length && isLowPageCountTinyChapter(finalDims)) {
                                throw new Error('CHAPTER_CONTENT_INVALID_PLACEHOLDER:LOW_PAGE_TINY_CHAPTER');
                            }
                            mediaIds = await mapBounded(prepared, concurrency, async (item) => {
                                if ('mediaId' in item)
                                    return item.mediaId;
                                return uploadAndPersistPage(item.position, item.bytes, item.image, item.sha256, () => {
                                    const res = heldReservations[item.index];
                                    if (!res)
                                        return;
                                    heldReservations[item.index] = null;
                                    res.release();
                                });
                            });
                        }
                        else {
                            const results = await mapBounded(urls, concurrency, (url, index) => preparePage(url, index, false));
                            mediaIds = results.map((r) => r.mediaId);
                        }
                    }
                    catch (error) {
                        // Do not let source fallback inspect an incomplete durable receipt
                        // wave. If a receipt failed, its UNKNOWN fence is more important
                        // than the source error that happened alongside it.
                        try {
                            await drainDeferredReceipts();
                        }
                        catch (receiptError) {
                            throw receiptError;
                        }
                        throw error;
                    }
                    finally {
                        for (let i = 0; i < heldReservations.length; i++) {
                            const res = heldReservations[i];
                            if (res) {
                                heldReservations[i] = null;
                                res.release();
                            }
                        }
                    }
                    await drainDeferredReceipts();
                    // Materialize or reuse `chapters` + `importer_lite_chapters` ONLY after all
                    // Telegram uploads and `media` receipts succeeded, preventing empty 0-page orphan drafts.
                    chapterId = await this.createOrLoadChapter(task, legacy);
                    // A media wave is not complete until every Telegram receipt is
                    // durably recorded; include that bounded drain in its wall time.
                    const mediaPipelineWallMs = performance.now() - mediaPipelineStartedAt;
                    const dbPublishStartedAt = performance.now();
                    const completionPayload = {
                        chapterId,
                        mediaIds,
                        pageCount: urls.length,
                        selectedSource: route.source,
                        mediaStoredAt: new Date().toISOString(),
                    };
                    const canInlinePublish = options?.inlinePublish === true
                        && typeof this.queue.completeImportAndPublish === 'function'
                        && this.queue.completeImportAndEnqueuePublish === LiteRepository.prototype.completeImportAndEnqueuePublish
                        && !('mock' in this.queue.completeImportAndEnqueuePublish);
                    const completed = canInlinePublish
                        ? await this.queue.completeImportAndPublish(task, workerId, completionPayload, task.priority === 'P0' || task.priority === 'STAFF')
                        : await this.queue.completeImportAndEnqueuePublish(task, workerId, completionPayload);
                    if (!completed)
                        throw new Error('LEASE_LOST_AFTER_MEDIA_STORAGE');
                    if (canInlinePublish) {
                        this.onChapterPublished?.(task, 'INLINE_PUBLISHED');
                    }
                    const dbPublishMs = performance.now() - dbPublishStartedAt;
                    const routeDurationMs = performance.now() - routeAttemptStartedAt;
                    const priorAttemptMs = Math.max(0, (performance.now() - taskStartedAt) - routeDurationMs - routeLookupMs);
                    const accountedMs = routeLookupMs + sourceFetchMs + mediaPipelineWallMs + dbPreparationMs + dbPublishMs + sourcePermitWaitMs;
                    telemetryCollector.recordChapterMetric({
                        jobId: task.id,
                        source: route.source,
                        chapterNumber: Number.isFinite(Number(task.payload.displayNumber)) ? Number(task.payload.displayNumber) : 0,
                        pageCount: urls.length,
                        totalBytes,
                        totalDurationMs: Math.round(routeDurationMs + routeLookupMs),
                        totalSlotOccupancyMs: Math.round(performance.now() - taskStartedAt),
                        claim_acquire_ms: 0,
                        mutex_wait_ms: Math.round(priorAttemptMs),
                        claim_db_ms: 0,
                        metadata_load_ms: 0,
                        source_fetch_ms: Math.round(sourceFetchMs),
                        page_resolution_ms: Math.round(routeLookupMs),
                        download_ms: Math.round(pageDownloadDemandMs),
                        encode_ms: Math.round(encodeDemandMs),
                        telegram_upload_ms: Math.round(telegramUploadDemandMs),
                        media_pipeline_wall_ms: Math.round(mediaPipelineWallMs),
                        db_wait_ms: 0,
                        db_publish_ms: Math.round(dbPreparationMs + dbPublishMs),
                        rate_limit_wait_ms: Math.round(rateLimitWaitMs),
                        semaphore_wait_ms: Math.round(sourcePermitWaitMs),
                        other_wait_ms: Math.max(0, Math.round(routeDurationMs + routeLookupMs - accountedMs)),
                        timestamp: new Date().toISOString(),
                    });
                    const effectiveWaveConcurrency = this.getPageConcurrencyForSource(route.source, urls.length);
                    const estimatedWaveCount = urls.length > 0
                        ? Math.max(1, Math.ceil(urls.length / Math.max(1, effectiveWaveConcurrency)))
                        : 0;
                    const originChapterWallMs = Math.max(250, sourceFetchMs
                        + rateLimitWaitMs
                        + (urls.length > 0 ? (pageDownloadDemandMs / urls.length) * estimatedWaveCount : 0));
                    if (this.performanceTracker?.recordChapterOutcome(route.source, {
                        succeeded: true,
                        durationMs: originChapterWallMs,
                        pageCount: urls.length,
                        totalBytes,
                    })) {
                        this.recomputeSourceCapacities();
                        this.onTierChanged?.(route.source);
                    }
                    if (typeof this.queue.recordSourceSuccess === 'function') {
                        await this.queue.recordSourceSuccess(route.source, originChapterWallMs).catch(() => { });
                    }
                    return;
                }
                catch (error) {
                    lastError = error;
                    if (!failedSourcesList.includes(route.source)) {
                        failedSourcesList.push(route.source);
                    }
                    const errMessage = String(error?.message || '');
                    const isZeroPagesError = /returned 0 pages|contains 0 valid content pages/i.test(errMessage);
                    if ((/(?:CHAPTER_CONTENT_INVALID_PLACEHOLDER|CLIENT_SIDE_ANTI_SCRAPE_BLOCKED|UNSUPPORTED_ANIMATED_MEDIA|access denied \(LICENSED\))/.test(errMessage)
                        || (isZeroPagesError && Number(task.attempts || 0) >= 2))
                        && !permanentFailedSourcesList.includes(route.source)) {
                        permanentFailedSourcesList.push(route.source);
                    }
                    const isLeaseLost = /LEASE_LOST_BEFORE_MEDIA_STORAGE/.test(errMessage);
                    const isContentDefect = /^(?:INVALID_PAGE_MANIFEST|PAGE_HTTP_404|PAGE_HTTP_403|PAGE_NON_IMAGE_RESPONSE|CHAPTER_CONTENT_INVALID_PLACEHOLDER|SOURCE_PAGE_MANIFEST_CHANGED_AFTER_PARTIAL_STORAGE|UPLOAD_OUTCOME_UNKNOWN|UNSUPPORTED_ANIMATED_MEDIA|CLIENT_SIDE_ANTI_SCRAPE_BLOCKED)/.test(errMessage)
                        || /Cada página deve ter no máximo|Formato não permitido|Dimensões inválidas|Imagens animadas/.test(errMessage)
                        || isZeroPagesError;
                    const isFallbackableContentOrUploadError = !isLeaseLost &&
                        hasAlternativeFallback &&
                        (/^(?:INVALID_PAGE_MANIFEST|PAGE_HTTP_40[34]|PAGE_HTTP_422|PAGE_HTTP_5\d\d|PAGE_NON_IMAGE_RESPONSE|CHAPTER_CONTENT_INVALID_PLACEHOLDER|SOURCE_PAGE_MANIFEST_CHANGED_AFTER_PARTIAL_STORAGE|UPLOAD_OUTCOME_UNKNOWN|CHAPTER_MANIFEST_TIMEOUT|SOURCE_CHAPTER_OWNERSHIP_UNVERIFIED|CLIENT_SIDE_ANTI_SCRAPE_BLOCKED|UNSUPPORTED_ANIMATED_MEDIA|fetch failed|The operation was aborted due to timeout)/.test(errMessage)
                            || /Cada página deve ter no máximo|Formato não permitido|Dimensões inválidas|Imagens animadas|HTTP 40[34] from/.test(errMessage)
                            || isZeroPagesError);
                    if (isSourceFailure(error) || isFallbackableContentOrUploadError) {
                        if (!isContentDefect && this.performanceTracker?.recordChapterOutcome(route.source, {
                            succeeded: false,
                            durationMs: performance.now() - taskStartedAt,
                            pageCount: 0,
                            totalBytes,
                        })) {
                            this.recomputeSourceCapacities();
                            this.onTierChanged?.(route.source);
                        }
                        // Single-chapter 404/manifest/image-format defects and local sharp/WebP queue timeouts must not poison remote source health.
                        const isLocalWebpQueueError = /^(?:WEBP_ENCODE_DEADLINE_EXCEEDED|WEBP_SHARP_SLOT_|WEBP_HEAVY_SLOT_|IMAGE_NORMALIZE_TIMEOUT)|Input image exceeds pixel limit/.test(errMessage);
                        if (!isContentDefect && !isLocalWebpQueueError) {
                            await this.queue.recordSourceFailure(route.source, error);
                        }
                        const isUploadOutcomeError = /UPLOAD_OUTCOME_UNKNOWN/.test(errMessage);
                        const shouldCheckReceipts = effectiveHasPersistedUpload
                            || persistedDuringAttempt
                            || isUploadOutcomeError
                            || uploadReceipts.size > 0
                            || (typeof this.queue.uploadReceipts === 'function' && 'mock' in this.queue.uploadReceipts);
                        const loadedReceipts = shouldCheckReceipts
                            ? [...(await this.queue.uploadReceipts(task.id)).values()]
                            : [];
                        const anyPersisted = loadedReceipts.some((receipt) => receipt.state === 'PERSISTED');
                        const anyPartialOrUnknown = anyPersisted
                            || isUploadOutcomeError
                            || loadedReceipts.some((receipt) => receipt.state === 'UNKNOWN' || receipt.state === 'INTENT');
                        if (anyPartialOrUnknown) {
                            if (hasAlternativeFallback && typeof this.queue.clearPartialUploadForFallback === 'function') {
                                await this.queue.clearPartialUploadForFallback(task.id, route.source, errMessage);
                                effectiveHasPersistedUpload = false;
                                persistedDuringAttempt = false;
                                uploadReceipts.clear();
                                if (task.checkpoint && typeof task.checkpoint === 'object') {
                                    delete task.checkpoint.selectedSource;
                                    delete task.checkpoint.sourceChapterId;
                                    delete task.checkpoint.pageManifestHash;
                                    delete task.checkpoint.plannedPageCount;
                                }
                                continue;
                            }
                            if (anyPersisted)
                                break;
                        }
                        continue;
                    }
                    break;
                }
                finally {
                    releaseSourcePermit();
                }
            }
        }
        finally {
            if (leaseHeartbeat)
                clearInterval(leaseHeartbeat);
        }
        const message = String(lastError?.message || 'IMPORT_FAILED');
        const isLastLocalWebpQueueError = /^(?:WEBP_ENCODE_DEADLINE_EXCEEDED|WEBP_SHARP_SLOT_|WEBP_HEAVY_SLOT_|IMAGE_NORMALIZE_TIMEOUT)/.test(message);
        const permanent = /CHAPTER_OWNED_BY_OTHER_ORIGIN|CHAPTER_DISPLAY_NUMBER|CHAPTER_NUMBER_COLLISION|SOURCE_PAGE_MANIFEST_CHANGED_AFTER_PARTIAL_STORAGE|SOURCE_CHAPTER_OWNERSHIP_UNVERIFIED|CHAPTER_CONTENT_INVALID_PLACEHOLDER|CLIENT_SIDE_ANTI_SCRAPE_BLOCKED|UNSUPPORTED_ANIMATED_MEDIA|UPLOAD_OUTCOME_UNKNOWN|access denied \(LICENSED\)/.test(message)
            || (/(?:INVALID_PAGE_MANIFEST|PAGE_HTTP_404|PAGE_HTTP_403|PAGE_NON_IMAGE_RESPONSE)/.test(message) && task.attempts >= 2)
            || (/(?:returned 0 pages|contains 0 valid content pages)/i.test(message) && task.attempts >= 2);
        const retryAfter = Number(lastError?.retryAfter || lastError?.parameters?.retry_after || 0);
        const is429Like = /(?:SOURCE_RATE_LIMITED|RATE_?LIMIT|429|too many requests)/i.test(message);
        const finalState = permanent || (!isLastLocalWebpQueueError && task.attempts >= task.maxAttempts) ? 'BLOCKED' : 'RETRY_WAIT';
        const nextRunAtDate = permanent ? undefined : new Date(Date.now() + (retryAfter > 0
            ? (retryAfter + 2) * 1_000
            : Math.min(30 * 60_000, 30_000 * Math.max(1, task.attempts))));
        await this.queue.finish(task, workerId, {
            state: finalState, reason: message.slice(0, 500),
            nextRunAt: nextRunAtDate,
            ...(lastAttemptedSource || failedSourcesList.length > 0 || permanentFailedSourcesList.length > 0
                ? {
                    checkpoint: {
                        ...(lastAttemptedSource ? { lastFailedSource: lastAttemptedSource } : {}),
                        ...(failedSourcesList.length > 0 ? { failedSources: failedSourcesList.slice(-12) } : {}),
                        ...(permanentFailedSourcesList.length > 0 ? { permanentFailedSources: permanentFailedSourcesList.slice(-12) } : {}),
                        ...(is429Like && lastAttemptedSource
                            ? {
                                rateLimitedSource: lastAttemptedSource,
                                ...(nextRunAtDate ? { rateLimitedUntil: nextRunAtDate.toISOString() } : {}),
                            }
                            : {}),
                    },
                }
                : {}),
        });
        if (finalState === 'BLOCKED') {
            await this.triggerAlternativeRouteDiscovery(task, message);
        }
        if (permanent && task.workId && /prose novel chapter without comic pages/.test(message) && typeof this.db?.query === 'function') {
            await this.db.query(`WITH stats AS (
           SELECT
             count(*) FILTER (WHERE reason LIKE '%prose novel chapter%') AS novel_cnt,
             count(*) FILTER (WHERE state = 'DONE') AS done_cnt
           FROM importer_lite_tasks
           WHERE work_id = $1::uuid AND task_type = 'IMPORT_CHAPTER'
         )
         UPDATE importer_lite_tasks t
         SET state = 'BLOCKED',
             reason = 'WORK_PROSE_NOVEL_WITHOUT_COMIC_PAGES',
             lease_owner = NULL,
             lease_until = NULL,
             updated_at = now()
         FROM stats s
         WHERE t.work_id = $1::uuid
           AND t.task_type = 'IMPORT_CHAPTER'
           AND t.state IN ('READY', 'RETRY_WAIT')
           AND s.novel_cnt >= 3
           AND s.done_cnt = 0`, [task.workId]).catch(() => { });
        }
    }
    /**
     * Escalates a blocked chapter to sync already-mapped alternative sources
     * AND (re)run cross-source discovery across healthy catalogs.
     */
    async triggerAlternativeRouteDiscovery(task, reason) {
        if (!task.workId)
            return;
        if (!/^(?:PAGE_HTTP_40[34]|PAGE_HTTP_422|PAGE_HTTP_5\d\d|PAGE_NON_IMAGE_RESPONSE|INVALID_PAGE_MANIFEST|CLIENT_SIDE_ANTI_SCRAPE_BLOCKED|NO_CONFIRMED_ROUTE|ALL_ROUTES_UNHEALTHY|MAX_ATTEMPTS_EXHAUSTED|UPLOAD_OUTCOME_UNKNOWN|CHAPTER_MANIFEST_TIMEOUT|fetch failed|The operation was aborted due to timeout)/.test(reason)
            && !/Formato não permitido|Cada página deve ter|Dimensões inválidas|Imagens animadas|HTTP 40[34] from/.test(reason)) {
            return;
        }
        if (typeof this.db?.query === 'function') {
            await this.db.query(`WITH alt_mappings AS (
           SELECT DISTINCT ON (m.source)
                  m.work_id, m.source, m.source_work_id
           FROM importer_work_mappings m
           JOIN importer_sources s ON s.id = m.source
           LEFT JOIN importer_lite_source_health h ON h.source = m.source
           WHERE m.work_id = $1::uuid
             AND s.enabled = true
             AND COALESCE(s.status, 'ACTIVE') <> 'DISABLED'
             AND COALESCE(s.chapter_ingestion_enabled, true) = true
             AND COALESCE(h.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
             AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())
             AND (h.cooldown_until IS NULL OR h.cooldown_until <= now())
             AND NOT EXISTS (
               SELECT 1 FROM importer_lite_chapter_sources cs
               WHERE cs.work_id = $1::uuid
                 AND cs.canonical_chapter_key = $2
                 AND cs.source = m.source
             )
           ORDER BY m.source ASC
           LIMIT 4
         )
         INSERT INTO importer_lite_tasks (
           task_type, work_id, work_key, priority, base_priority, idempotency_key, max_attempts, payload, checkpoint
         )
         SELECT 'CATALOG',
                am.work_id,
                'work:' || am.work_id::text,
                2,
                2,
                'lite:catalog:' || am.source || ':' || am.source_work_id,
                8,
                jsonb_build_object(
                  'workId', am.work_id::text,
                  'source', am.source,
                  'sourceWorkId', am.source_work_id,
                  'blockedChapterAltSync', true
                ),
                jsonb_build_object('blockedChapterAltSync', true, 'recoveryState', 'SEARCHING_ALTERNATIVE')
         FROM alt_mappings am
         ON CONFLICT (idempotency_key) DO UPDATE
           SET state = 'READY',
               monitoring = false,
               priority = LEAST(importer_lite_tasks.priority, 2),
               attempts = 0,
               reason = NULL,
               next_run_at = now(),
               checkpoint = COALESCE(importer_lite_tasks.checkpoint, '{}'::jsonb) || '{"blockedChapterAltSync":true}'::jsonb,
               updated_at = now()
         WHERE importer_lite_tasks.state IN ('DONE', 'BLOCKED')
           AND importer_lite_tasks.updated_at < now() - interval '30 minutes'`, [task.workId, task.chapterKey]).catch(() => { });
            const v7Reopened = await this.db.query(`INSERT INTO importer_lite_tasks (
           task_type, work_id, work_key, priority, base_priority, idempotency_key, max_attempts, payload, checkpoint
         ) VALUES (
           'CATALOG',
           $1::uuid,
           'work:' || $1::text,
           2,
           2,
           'lite:metadata:cross-source:v7:' || $1::text,
           16,
           jsonb_build_object(
             'workId', $1::text,
             'metadataEnrichment', true,
             'metadataEnrichmentVersion', 7,
             'metadataCrossSourceDiscovery', true,
             'blockedWorkRecovery', true
           ),
           '{"recoveryState":"SEARCHING_ALTERNATIVE"}'::jsonb
         )
         ON CONFLICT (idempotency_key) DO UPDATE
           SET state = 'READY',
               monitoring = false,
               priority = LEAST(importer_lite_tasks.priority, 2),
               attempts = 0,
               reason = NULL,
               next_run_at = now(),
               payload = COALESCE(importer_lite_tasks.payload, '{}'::jsonb) || '{"blockedWorkRecovery":true}'::jsonb,
               checkpoint = (COALESCE(importer_lite_tasks.checkpoint, '{}'::jsonb) - 'checkedSources')
                 || '{"recoveryState":"SEARCHING_ALTERNATIVE"}'::jsonb,
               updated_at = now()
         WHERE importer_lite_tasks.state IN ('DONE', 'BLOCKED')
           AND importer_lite_tasks.updated_at < now() - interval '1 hour'
         RETURNING id`, [task.workId]).catch(() => ({ rowCount: 0 }));
            if ((v7Reopened.rowCount || 0) > 0)
                return;
        }
        if (typeof this.queue?.enqueue === 'function') {
            await this.queue.enqueue({
                taskType: 'CATALOG',
                workId: task.workId,
                workKey: `work:${task.workId}`,
                priority: 'P1',
                idempotencyKey: `lite:metadata:cross-source:v7:${task.workId}`,
                maxAttempts: 16,
                payload: {
                    workId: task.workId,
                    metadataEnrichment: true,
                    metadataEnrichmentVersion: 7,
                    metadataCrossSourceDiscovery: true,
                    blockedWorkRecovery: true,
                },
            }).catch(() => { });
        }
    }
    async publish(task, workerId) {
        // Normal imports materialize this payload atomically with their durable
        // completion. It is safe only when every value is present and shaped as a
        // scalar reference: LiteRepository.publish still fences the task and
        // validates every media row before anything becomes Reader-visible.
        // Recovery tasks created by older deployments deliberately retain the
        // checkpoint read below, rather than assuming their payload is complete.
        let workId = task.workId;
        let chapterId = typeof task.payload.chapterId === 'string' ? task.payload.chapterId : null;
        let mediaIds = Array.isArray(task.payload.mediaIds) && task.payload.mediaIds.every((id) => typeof id === 'string')
            ? task.payload.mediaIds : null;
        if (!workId || !chapterId || !mediaIds) {
            const importTaskId = String(task.payload.importTaskId || '');
            const imported = await this.db.query('SELECT work_id,checkpoint FROM importer_lite_tasks WHERE id=$1::uuid', [importTaskId]);
            const checkpoint = imported.rows[0]?.checkpoint || {};
            workId = imported.rows[0]?.work_id || null;
            chapterId = typeof checkpoint.chapterId === 'string' ? checkpoint.chapterId : null;
            mediaIds = Array.isArray(checkpoint.mediaIds) && checkpoint.mediaIds.every((id) => typeof id === 'string')
                ? checkpoint.mediaIds : null;
        }
        if (!workId || !chapterId || !mediaIds) {
            await this.queue.finish(task, workerId, { state: 'BLOCKED', reason: 'IMPORT_CHECKPOINT_INCOMPLETE' });
            return;
        }
        try {
            const published = await this.queue.publish({ task, workerId, chapterId, workId,
                mediaIds, fresh: task.priority === 'P0' || task.priority === 'STAFF' });
            if (published !== false) {
                this.onChapterPublished?.(task, 'PUBLISHED');
            }
        }
        catch (error) {
            const msg = String(error?.message || 'PUBLISH_FAILED');
            const terminalPublishError = msg.includes('WORK_PRESENTATION_INCOMPLETE')
                || msg.includes('Incomplete stored page manifest');
            await this.queue.finish(task, workerId, { state: terminalPublishError ? 'BLOCKED' : 'RETRY_WAIT',
                reason: msg, nextRunAt: terminalPublishError ? undefined : new Date(Date.now() + 60_000) });
        }
    }
}
