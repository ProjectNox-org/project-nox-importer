/**
 * Strictly adult-only (+18 / hentai) provider IDs.
 * Mixed general/BL providers (e.g. cafecomyaoi, hotcabaretscan, nexus,
 * manhastro, mangaflix, mangotoons, mediocretoons) are intentionally excluded
 * so non-explicit yaoi/seinen/romance works are never blanket-flagged +18.
 */
export declare const ADULT_ONLY_SOURCES: Set<string>;
export type ContentRatingValue = 'GENERAL' | 'ADULT_18';
export type ContentRatingDecision = 'CONFIRMED_ADULT_18' | 'CONFIRMED_GENERAL' | 'UNKNOWN';
export type ContentRatingEvidenceType = 'ADULT_ONLY_SOURCE' | 'OFFICIAL_RATING_FIELD' | 'NSFW_FLAG' | 'EXPLICIT_ADULT_CATEGORY' | 'EXPLICIT_SAFE_RATING' | 'GENERAL_METADATA' | 'INSUFFICIENT_EVIDENCE';
export interface ContentRatingClassificationInput {
    source?: string | null;
    ageRating?: number | null;
    contentRating?: string | null;
    genres?: readonly string[] | null;
    rawMetadata?: Record<string, any> | null;
}
export interface ContentRatingClassification {
    decision: ContentRatingDecision;
    contentRating: ContentRatingValue;
    ageRating: number;
    confidence: number;
    evidenceType: ContentRatingEvidenceType;
    status: 'CONFIRMED' | 'PENDING_VERIFICATION';
    matchedSignals: string[];
}
export interface ContentRatingReconcileExisting {
    workId?: string;
    contentRating?: string | null;
    ageRating?: number | null;
    published?: boolean;
    metadataProvenance?: Record<string, any> | null;
}
export interface ContentRatingReconcileIncoming {
    source: string;
    sourceWorkId?: string | null;
    classification: ContentRatingClassification;
    verifiedAt?: string;
}
export interface ContentRatingReconcileOutcome {
    nextContentRating: ContentRatingValue;
    nextAgeRating: number;
    shouldUpdate: boolean;
    reconciliationOutcome: 'CONFIRMED_ADULT_18' | 'UPGRADED_TO_ADULT_18' | 'PRESERVED_ADULT_18_MONOTONIC' | 'CONFLICT_ADULT_VS_SAFE_PRESERVED_ADULT' | 'CONFLICT_MANUAL_LOCK_PRESERVED' | 'CONFIRMED_GENERAL' | 'PENDING_VERIFICATION_HELD';
    holdPublication: boolean;
    conflict: boolean;
    provenancePatch: Record<string, any>;
}
export declare function isExplicitAdultCategory(raw: string): boolean;
export declare function classifyWorkContentRating(input: ContentRatingClassificationInput): ContentRatingClassification;
export declare function reconcileContentRating(existing: ContentRatingReconcileExisting, incoming: ContentRatingReconcileIncoming): ContentRatingReconcileOutcome;
