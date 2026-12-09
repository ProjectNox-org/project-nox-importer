export type PublicationCategory = 'NORMAL' | 'ADULT_18';
export type WorkAudience = 'NORMAL' | 'ADULT' | 'AMBIGUOUS';
/**
 * Verbatim explicit adult tag slugs synchronized with `project-nox-manga/src/lib/adult-classification.ts` (PR #181).
 */
export declare const ADULT_TAG_SLUGS: readonly ["adulto", "adulto-18", "18", "plus-18", "18-plus", "mais-18", "adult", "hentai", "manga-hentai", "comics-hentai", "pornhwa", "nsfw", "smut", "erotica", "erotico", "futanari", "incesto", "incest", "creampie", "gozar-dentro-creampie", "ahegao", "bdsm", "netorare", "sex-toys", "violencia-sexual", "sem-censura", "com-censura", "orgia", "orgy", "gangbang", "mindbreak", "loli", "lolicon", "shotacon", "shota", "pedofilia", "doujinshi-18", "conteudo-adulto", "sexo-explicito", "pornografia", "pornografico", "porno", "explicit", "explicito"];
export declare const ADULT_TAG_EXACT_NAMES: readonly ["adulto", "adulto (+18)", "adult", "pornhwa", "manga hentai", "comics hentai", "ahegao", "netorare", "bdsm", "futanari", "gozar dentro (creampie)", "creampie", "incesto", "incest", "sex toys", "violência sexual", "violencia sexual", "sem censura", "com censura", "smut", "erotica", "erótico", "erotico", "pornográfico", "pornografico", "conteúdo adulto", "conteudo adulto", "sexo explícito", "sexo explicito"];
export declare const ADULT_CONTENT_RATINGS: readonly ["ADULT_18", "ADULT", "+18", "18+", "NSFW", "HENTAI", "EXPLICIT", "R18", "MATURE_18"];
/**
 * Editorial/demographic tags that are NOT automatically promoted to ADULT_18
 * without explicit +18 metadata or explicit adult tags.
 */
export declare const AMBIGUOUS_EDITORIAL_TAG_SLUGS: ReadonlySet<string>;
export type TagLike = string | {
    slug?: string | null;
    name?: string | null;
} | null | undefined;
export interface CategoryClassificationInput {
    contentRating?: string | null;
    ageRating?: number | string | null;
    tags?: readonly TagLike[] | null;
    tagNames?: readonly (string | null | undefined)[] | null;
    source?: string | null;
    sources?: readonly (string | null | undefined)[] | null;
    isAdult?: boolean | null;
}
export declare function isAdultTag(tag: TagLike): boolean;
export declare function hasExplicitAdultTag(tags?: readonly TagLike[] | null, tagNames?: readonly (string | null | undefined)[] | null): boolean;
/**
 * Classifies work audience symmetrically with `project-nox-manga` PR #181:
 * any explicit adult signal (content_rating, age_rating >= 18, adult tag, or adult-only source)
 * wins over GENERAL metadata so adult works never inflate NORMAL metrics.
 */
export declare function classifyWorkAudience(input: CategoryClassificationInput | null | undefined): WorkAudience;
/**
 * Canonical publication bucket for Importer 10+10 scheduling:
 * anything classified as ADULT by DB metadata, explicit adult tags, or ADULT_ONLY_SOURCES
 * routes to `ADULT_18`; otherwise `NORMAL`.
 */
export declare function classifyPublicationCategory(input: CategoryClassificationInput): PublicationCategory;
export declare const EXPLICIT_ADULT_TAG_SLUGS_SQL: string;
export declare const EXPLICIT_ADULT_TAG_NAMES_SQL: string;
export declare const ADULT_CONTENT_RATINGS_SQL: string;
export declare const ADULT_ONLY_SOURCES_SQL: string;
/**
 * Canonical PostgreSQL predicate matching `classifyWorkAudience(w) === 'ADULT'`
 * (synchronized with `project-nox-manga/src/lib/server/adult-classification.ts`).
 */
export declare function buildAdultTagPredicateSql(tagAlias?: string): string;
export declare function buildWorkIsAdultWithTagSetSql(alias?: string, adultTaggedAlias?: string): string;
export declare function buildWorkIsAdultWithTagIdsSql(alias?: string, adultTagIdsCte?: string): string;
export declare function buildWorkIsAdultSql(alias?: string): string;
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
