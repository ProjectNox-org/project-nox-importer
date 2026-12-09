/**
 * Project Nox Importer Supremo V3.0 — Adaptive Pre-Telegram WebP Optimizer (Gate G3)
 *
 * - Configures sharp.cache(false) & sharp.concurrency(1) with a bounded global
 *   semaphore to prevent native libvips arena bloat and OOM kills.
 * - Aims for ~5 MB average per chapter while preserving small-text readability (quality
 *   floor >= 64), alpha/transparency, and animated frames without wasteful re-encoding
 *   of already-small WebP images.
 */
import { type ImageInfo } from './media.js';
export declare const DEFAULT_CHAPTER_TARGET_BYTES: number;
export declare const DEFAULT_READABLE_MIN_QUALITY = 64;
export interface WebpOptimizeOptions {
    pageCount?: number;
    targetChapterBytes?: number;
    budgetBytesPerPage?: number;
    minQuality?: number;
    effort?: number;
}
export interface WebpOptimizeResult {
    bytes: Uint8Array;
    info: ImageInfo;
    mime: ImageInfo['mime'];
    bytesIn: number;
    bytesOut: number;
    encodeMs: number;
    qualityUsed: number | null;
    reencoded: boolean;
    hasAlpha: boolean;
    animated: boolean;
    skippedReason: string | null;
}
export declare function isAnimatedGif(bytes: Uint8Array): boolean;
export declare function convertAnimatedWebpToStaticWebp(inputBytes: Uint8Array): Promise<{
    bytes: Uint8Array;
    info: ImageInfo;
}>;
/**
 * Normalizes oversized (>19 MB), extreme-dimension (>10k px or >80M px), or
 * animated WebP/GIF buffers before `inspectImage()` runs so legitimate large
 * comics never fail ingestion unnecessarily.
 */
export declare function normalizePageImageBeforeInspect(inputBytes: Uint8Array): Promise<{
    bytes: Uint8Array;
    info: ImageInfo;
}>;
export declare function optimizePageToWebp(inputBytes: Uint8Array, options?: WebpOptimizeOptions): Promise<WebpOptimizeResult>;
