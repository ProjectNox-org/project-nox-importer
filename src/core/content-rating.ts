import { isProtectedEditorialProvenance } from './ptbr-title-localization.js';

/**
 * Strictly adult-only (+18 / hentai) provider IDs.
 * Mixed general/BL providers (e.g. cafecomyaoi, hotcabaretscan, nexus,
 * manhastro, mangaflix, mangotoons, mediocretoons) are intentionally excluded
 * so non-explicit yaoi/seinen/romance works are never blanket-flagged +18.
 */
export const ADULT_ONLY_SOURCES = new Set<string>([
  'brasilhentai',
  'hanamiheaven',
  'hentaidatia',
  'hentaifusion',
  'hentaihome',
  'hentaiseason',
  'hentaiteca',
  'hentaitokyo',
  'hipercool',
  'horahentai',
  'hqdesexo',
  'instahentai',
  'lapkzone',
  'megahentai',
  'mundohentai',
  'nhentaibr',
  'quadrinhosdesexo',
  'tankouhentai',
  'universohentai',
  'zettahq',
]);

export type ContentRatingValue = 'GENERAL' | 'ADULT_18';
export type ContentRatingDecision = 'CONFIRMED_ADULT_18' | 'CONFIRMED_GENERAL' | 'UNKNOWN';
export type ContentRatingEvidenceType =
  | 'ADULT_ONLY_SOURCE'
  | 'OFFICIAL_RATING_FIELD'
  | 'NSFW_FLAG'
  | 'EXPLICIT_ADULT_CATEGORY'
  | 'EXPLICIT_SAFE_RATING'
  | 'GENERAL_METADATA'
  | 'INSUFFICIENT_EVIDENCE';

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
  reconciliationOutcome:
    | 'CONFIRMED_ADULT_18'
    | 'UPGRADED_TO_ADULT_18'
    | 'PRESERVED_ADULT_18_MONOTONIC'
    | 'CONFLICT_ADULT_VS_SAFE_PRESERVED_ADULT'
    | 'CONFLICT_MANUAL_LOCK_PRESERVED'
    | 'CONFIRMED_GENERAL'
    | 'PENDING_VERIFICATION_HELD';
  holdPublication: boolean;
  conflict: boolean;
  provenancePatch: Record<string, any>;
}

const EXPLICIT_ADULT_CATEGORY_PATTERNS: RegExp[] = [
  /^hentai$/i,
  /^pornhwa$/i,
  /^smut$/i,
  /^er[oó]tica?$/i,
  /^pornographic$/i,
  /^porn[oô]$/i,
  /^nsfw$/i,
  /^(?:adulto\s*\+?18|\+?18\s*adulto|18\+|\+18|r[\s-]?18|nc[\s-]?17)$/i,
  /\b(?:hentai|pornhwa|comics?\s+porno|quadrinhos?\s+(?:porno|er[oó]ticos?|de\s+sexo)|sexo\s+expl[ií]cito|manga\s+hentai|doujinshi\s+hentai)\b/i,
];

function normalizeCategory(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isExplicitAdultCategory(raw: string): boolean {
  const norm = normalizeCategory(raw);
  if (!norm) return false;
  return EXPLICIT_ADULT_CATEGORY_PATTERNS.some((pattern) => pattern.test(norm));
}

function parseBoolFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
  if (typeof value === 'string') {
    const low = value.trim().toLowerCase();
    if (low === 'true' || low === '1' || low === 'sim' || low === 'yes') return true;
    if (low === 'false' || low === '0' || low === 'nao' || low === 'não' || low === 'no') return false;
  }
  return null;
}

function parseOfficialRatingString(value: unknown): 'ADULT' | 'SAFE' | null {
  if (typeof value !== 'string') return null;
  const norm = value.trim().toUpperCase().replace(/[^A-Z0-9+_]/g, '');
  if (!norm) return null;
  if (
    norm === 'ADULT_18' ||
    norm === 'ADULT' ||
    norm === 'ADULTO' ||
    norm === 'PORNOGRAPHIC' ||
    norm === 'EROTICA' ||
    norm === 'NSFW' ||
    norm === '18' ||
    norm === '+18' ||
    norm === '18+' ||
    norm === 'R18' ||
    norm === 'MA18' ||
    norm === 'NC17' ||
    norm === 'MATURE_18'
  ) {
    return 'ADULT';
  }
  if (
    norm === 'SAFE' ||
    norm === 'GENERAL' ||
    norm === 'ALL_AGES' ||
    norm === 'LIVRE' ||
    norm === 'PG' ||
    norm === 'SUGGESTIVE' ||
    norm === 'TEEN' ||
    norm === '12+' ||
    norm === '+12' ||
    norm === '14+' ||
    norm === '+14' ||
    norm === '16+' ||
    norm === '+16'
  ) {
    return 'SAFE';
  }
  return null;
}

export function classifyWorkContentRating(
  input: ContentRatingClassificationInput,
): ContentRatingClassification {
  const source = String(input.source || '').trim().toLowerCase();
  const raw = input.rawMetadata && typeof input.rawMetadata === 'object' ? input.rawMetadata : {};
  const matchedSignals: string[] = [];

  if (source && ADULT_ONLY_SOURCES.has(source)) {
    matchedSignals.push(`adult_only_source:${source}`);
    return {
      decision: 'CONFIRMED_ADULT_18',
      contentRating: 'ADULT_18',
      ageRating: Math.max(18, Number(input.ageRating || 18)),
      confidence: 0.99,
      evidenceType: 'ADULT_ONLY_SOURCE',
      status: 'CONFIRMED',
      matchedSignals,
    };
  }

  // Official string/numeric rating fields across adapters & schemas
  const ratingFields = [
    input.contentRating,
    raw.content_rating,
    raw.contentRating,
    raw.classificacao,
    raw.classificacao_etaria,
    raw.obr_classificacao,
    raw.rating,
  ];
  let explicitSafeField = false;
  for (const field of ratingFields) {
    const parsed = parseOfficialRatingString(field);
    if (parsed === 'ADULT') {
      matchedSignals.push(`official_rating:${String(field)}`);
      return {
        decision: 'CONFIRMED_ADULT_18',
        contentRating: 'ADULT_18',
        ageRating: 18,
        confidence: 0.98,
        evidenceType: 'OFFICIAL_RATING_FIELD',
        status: 'CONFIRMED',
        matchedSignals,
      };
    }
    if (parsed === 'SAFE') {
      explicitSafeField = true;
      matchedSignals.push(`safe_rating:${String(field)}`);
    }
  }

  const numericAgeCandidates = [
    input.ageRating,
    raw.age_rating,
    raw.ageRating,
    raw.obr_idade,
    raw.idade,
    raw.min_age,
  ];
  let explicitSafeAge: number | null = null;
  for (const candidate of numericAgeCandidates) {
    if (candidate === null || candidate === undefined || candidate === '') continue;
    const num = Number(candidate);
    if (!Number.isFinite(num) || num < 0) continue;
    if (num >= 18) {
      matchedSignals.push(`numeric_age:${num}`);
      return {
        decision: 'CONFIRMED_ADULT_18',
        contentRating: 'ADULT_18',
        ageRating: Math.min(21, Math.round(num)),
        confidence: 0.97,
        evidenceType: 'OFFICIAL_RATING_FIELD',
        status: 'CONFIRMED',
        matchedSignals,
      };
    }
    if (num > 0 && num < 18) {
      explicitSafeAge = Math.round(num);
      matchedSignals.push(`numeric_safe_age:${explicitSafeAge}`);
    }
  }

  // Explicit boolean NSFW / adult flags
  const flagEntries: Array<[string, unknown]> = [
    ['is_nsfw', raw.is_nsfw],
    ['nsfw', raw.nsfw],
    ['is_adult', raw.is_adult],
    ['isAdult', raw.isAdult],
    ['adult', raw.adult],
    ['adulto', raw.adulto],
    ['obr_adulto', raw.obr_adulto],
    ['hentai', raw.hentai],
    ['adult_badge', raw.adult_badge],
  ];
  let explicitNonAdultFlag = false;
  for (const [key, val] of flagEntries) {
    const parsed = parseBoolFlag(val);
    if (parsed === true) {
      matchedSignals.push(`nsfw_flag:${key}=true`);
      return {
        decision: 'CONFIRMED_ADULT_18',
        contentRating: 'ADULT_18',
        ageRating: 18,
        confidence: 0.95,
        evidenceType: 'NSFW_FLAG',
        status: 'CONFIRMED',
        matchedSignals,
      };
    }
    if (parsed === false) {
      explicitNonAdultFlag = true;
      matchedSignals.push(`non_adult_flag:${key}=false`);
    }
  }

  // Explicit sexual-adult categories (never blanket Yaoi/Yuri/Seinen/Ecchi/Romance/Violence)
  const rawGenres = [
    ...(Array.isArray(input.genres) ? input.genres : []),
    ...(Array.isArray(raw.genres) ? raw.genres : []),
    ...(Array.isArray(raw.tags) ? raw.tags.map((t: any) => (typeof t === 'string' ? t : t?.tag_nome ?? t?.nome ?? t?.name ?? '')) : []),
  ].filter((g): g is string => typeof g === 'string' && g.trim().length > 0);

  for (const genre of rawGenres) {
    if (isExplicitAdultCategory(genre)) {
      matchedSignals.push(`explicit_category:${genre}`);
      return {
        decision: 'CONFIRMED_ADULT_18',
        contentRating: 'ADULT_18',
        ageRating: 18,
        confidence: 0.90,
        evidenceType: 'EXPLICIT_ADULT_CATEGORY',
        status: 'CONFIRMED',
        matchedSignals,
      };
    }
  }

  if (explicitSafeField || explicitSafeAge !== null || explicitNonAdultFlag) {
    return {
      decision: 'CONFIRMED_GENERAL',
      contentRating: 'GENERAL',
      ageRating: explicitSafeAge ?? 12,
      confidence: 0.90,
      evidenceType: 'EXPLICIT_SAFE_RATING',
      status: 'CONFIRMED',
      matchedSignals,
    };
  }

  if (rawGenres.length > 0) {
    matchedSignals.push(`non_adult_genres_count:${rawGenres.length}`);
    return {
      decision: 'CONFIRMED_GENERAL',
      contentRating: 'GENERAL',
      ageRating: 12,
      confidence: 0.72,
      evidenceType: 'GENERAL_METADATA',
      status: 'CONFIRMED',
      matchedSignals,
    };
  }

  // Insufficient evidence: do NOT silently assume SAFE; hold public exposure on new works
  return {
    decision: 'UNKNOWN',
    contentRating: 'GENERAL',
    ageRating: 12,
    confidence: 0,
    evidenceType: 'INSUFFICIENT_EVIDENCE',
    status: 'PENDING_VERIFICATION',
    matchedSignals: ['insufficient_rating_and_taxonomy_evidence'],
  };
}

export function reconcileContentRating(
  existing: ContentRatingReconcileExisting,
  incoming: ContentRatingReconcileIncoming,
): ContentRatingReconcileOutcome {
  const now = incoming.verifiedAt || new Date().toISOString();
  const prevRating = String(existing.contentRating || 'GENERAL').toUpperCase() === 'ADULT_18' ? 'ADULT_18' : 'GENERAL';
  const prevAge = Number(existing.ageRating || 12);
  const prov = existing.metadataProvenance && typeof existing.metadataProvenance === 'object' ? existing.metadataProvenance : {};
  const existingProv = prov.content_rating && typeof prov.content_rating === 'object' ? prov.content_rating : null;
  const isManualProtected = isProtectedEditorialProvenance(existingProv) && String(existingProv?.source || '').toLowerCase() !== 'factual_metadata_v2';
  const cls = incoming.classification;

  const baseEntry = {
    source: incoming.source,
    source_work_id: incoming.sourceWorkId ?? null,
    rating: cls.decision === 'CONFIRMED_ADULT_18' ? 'ADULT_18' : cls.decision === 'CONFIRMED_GENERAL' ? 'GENERAL' : 'UNKNOWN',
    status: cls.status,
    confidence: cls.confidence,
    evidence_type: cls.evidenceType,
    signals: cls.matchedSignals,
    verified_at: now,
  };

  // Case 1: Existing work is already ADULT_18
  if (prevRating === 'ADULT_18') {
    const isExplicitSafeConflict =
      cls.decision === 'CONFIRMED_GENERAL' &&
      cls.evidenceType === 'EXPLICIT_SAFE_RATING' &&
      cls.confidence >= 0.90;

    if (isExplicitSafeConflict) {
      return {
        nextContentRating: 'ADULT_18',
        nextAgeRating: Math.max(18, prevAge),
        shouldUpdate: true,
        reconciliationOutcome: 'CONFLICT_ADULT_VS_SAFE_PRESERVED_ADULT',
        holdPublication: false,
        conflict: true,
        provenancePatch: {
          content_rating_conflict: {
            existing_rating: 'ADULT_18',
            incoming_rating: 'GENERAL',
            incoming_source: incoming.source,
            incoming_source_work_id: incoming.sourceWorkId ?? null,
            incoming_confidence: cls.confidence,
            incoming_evidence_type: cls.evidenceType,
            resolution: 'PRESERVED_ADULT_18_FOR_SAFETY',
            detected_at: now,
          },
        },
      };
    }

    return {
      nextContentRating: 'ADULT_18',
      nextAgeRating: Math.max(18, prevAge),
      shouldUpdate: prevAge < 18,
      reconciliationOutcome: 'PRESERVED_ADULT_18_MONOTONIC',
      holdPublication: false,
      conflict: false,
      provenancePatch: prevAge < 18 ? { age_rating: { source: incoming.source, updated_at: now } } : {},
    };
  }

  // Case 2: Existing work is GENERAL and incoming evidence confirms ADULT_18
  if (cls.decision === 'CONFIRMED_ADULT_18') {
    if (isManualProtected) {
      return {
        nextContentRating: 'GENERAL',
        nextAgeRating: prevAge,
        shouldUpdate: true,
        reconciliationOutcome: 'CONFLICT_MANUAL_LOCK_PRESERVED',
        holdPublication: !existing.published,
        conflict: true,
        provenancePatch: {
          content_rating_conflict: {
            existing_rating: 'GENERAL',
            incoming_rating: 'ADULT_18',
            incoming_source: incoming.source,
            incoming_source_work_id: incoming.sourceWorkId ?? null,
            incoming_confidence: cls.confidence,
            incoming_evidence_type: cls.evidenceType,
            resolution: 'MANUAL_LOCK_PRESERVED_FOR_REVIEW',
            detected_at: now,
          },
        },
      };
    }

    return {
      nextContentRating: 'ADULT_18',
      nextAgeRating: Math.max(18, cls.ageRating, prevAge),
      shouldUpdate: true,
      reconciliationOutcome: 'UPGRADED_TO_ADULT_18',
      holdPublication: false,
      conflict: false,
      provenancePatch: {
        content_rating: {
          ...baseEntry,
          updated_at: now,
          previous_rating: prevRating,
          reconciliation_outcome: 'UPGRADED_TO_ADULT_18',
        },
        age_rating: { source: incoming.source, updated_at: now },
        adult_source: { source: incoming.source, updated_at: now },
      },
    };
  }

  // Case 3: Incoming is GENERAL on existing GENERAL work
  if (cls.decision === 'CONFIRMED_GENERAL') {
    const existingWasPending = String(existingProv?.status || '').toUpperCase() === 'PENDING_VERIFICATION';
    return {
      nextContentRating: 'GENERAL',
      nextAgeRating: prevAge,
      shouldUpdate: existingWasPending,
      reconciliationOutcome: 'CONFIRMED_GENERAL',
      holdPublication: false,
      conflict: false,
      provenancePatch: existingWasPending
        ? {
            content_rating: {
              ...baseEntry,
              updated_at: now,
              reconciliation_outcome: 'CONFIRMED_GENERAL',
            },
          }
        : {},
    };
  }

  // Case 4: Incoming UNKNOWN on existing work -> never downgrade or clobber confirmed status
  const keepPending = String(existingProv?.status || '').toUpperCase() === 'PENDING_VERIFICATION' && !existing.published;
  return {
    nextContentRating: 'GENERAL',
    nextAgeRating: prevAge,
    shouldUpdate: false,
    reconciliationOutcome: 'PENDING_VERIFICATION_HELD',
    holdPublication: keepPending,
    conflict: false,
    provenancePatch: {},
  };
}
