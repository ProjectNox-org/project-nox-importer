export type PublicationCategory = 'NORMAL' | 'ADULT_18';
export interface CategoryClassificationInput {
    contentRating?: string | null;
    ageRating?: number | null;
}
/**
 * Canonical classification rule shared between Importer V3 and the split Home / Adult feeds:
 * works with `content_rating = 'ADULT_18'` or `age_rating >= 18` are `ADULT_18`; all others are `NORMAL`.
 */
export declare function classifyPublicationCategory(input: CategoryClassificationInput): PublicationCategory;
export interface DualCategoryBalancerOptions {
    targetPerCategoryPerMin?: number;
    rollingWindowMs?: number;
    retentionMs?: number;
}
export interface DualCategorySnapshot {
    targetPerCategoryPerMin: number;
    normalPublished1m: number;
    adultPublished1m: number;
    normalPublished5m: number;
    adultPublished5m: number;
    normalPublished30m: number;
    adultPublished30m: number;
    normalPublished60m: number;
    adultPublished60m: number;
    normalRate5mPerMin: number;
    adultRate5mPerMin: number;
    totalRate5mPerMin: number;
    activeNormalWorkers: number;
    activeAdultWorkers: number;
}
/**
 * Work-conserving dual-category throughput balancer targeting >= 10 chapters/min
 * for NORMAL works and >= 10 chapters/min for ADULT_18 works (>= 20/min combined),
 * without artificial ceilings and without letting any worker sit idle when work exists.
 */
export declare class DualCategoryThroughputBalancer {
    private readonly targetPerCategoryPerMin;
    private readonly rollingWindowMs;
    private readonly retentionMs;
    private normalTimestamps;
    private adultTimestamps;
    private activeNormal;
    private activeAdult;
    constructor(options?: DualCategoryBalancerOptions);
    private prune;
    recordPublished(category: PublicationCategory, nowMs?: number): void;
    acquireActive(category: PublicationCategory): void;
    releaseActive(category: PublicationCategory): void;
    countInWindow(category: PublicationCategory, windowMs: number, nowMs?: number): number;
    ratePerMin(category: PublicationCategory, windowMs?: number, nowMs?: number): number;
    /**
     * Selects which category the next available P1 worker should claim first.
     * Always returns an available category when at least one has backlog (zero artificial idle time).
     */
    choosePreferredCategory(availability: {
        normal: boolean;
        adult: boolean;
    }, nowMs?: number): PublicationCategory | null;
    getSnapshot(nowMs?: number): DualCategorySnapshot;
}
