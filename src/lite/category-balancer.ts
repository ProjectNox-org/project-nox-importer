import { ADULT_ONLY_SOURCES, isExplicitAdultCategory } from '../core/content-rating.js';

export type PublicationCategory = 'NORMAL' | 'ADULT_18';
export type WorkAudience = 'NORMAL' | 'ADULT' | 'AMBIGUOUS';

/**
 * Verbatim explicit adult tag slugs synchronized with `project-nox-manga/src/lib/adult-classification.ts` (PR #181).
 */
export const ADULT_TAG_SLUGS = [
  'adulto',
  'adulto-18',
  '18',
  'plus-18',
  '18-plus',
  'mais-18',
  'adult',
  'hentai',
  'manga-hentai',
  'comics-hentai',
  'pornhwa',
  'nsfw',
  'smut',
  'erotica',
  'erotico',
  'futanari',
  'incesto',
  'incest',
  'creampie',
  'gozar-dentro-creampie',
  'ahegao',
  'bdsm',
  'netorare',
  'sex-toys',
  'violencia-sexual',
  'sem-censura',
  'com-censura',
  'orgia',
  'orgy',
  'gangbang',
  'mindbreak',
  'loli',
  'lolicon',
  'shotacon',
  'shota',
  'pedofilia',
  'doujinshi-18',
  'conteudo-adulto',
  'sexo-explicito',
  'pornografia',
  'pornografico',
  'porno',
  'explicit',
  'explicito',
] as const;

export const ADULT_TAG_EXACT_NAMES = [
  'adulto',
  'adulto (+18)',
  'adult',
  'pornhwa',
  'manga hentai',
  'comics hentai',
  'ahegao',
  'netorare',
  'bdsm',
  'futanari',
  'gozar dentro (creampie)',
  'creampie',
  'incesto',
  'incest',
  'sex toys',
  'violência sexual',
  'violencia sexual',
  'sem censura',
  'com censura',
  'smut',
  'erotica',
  'erótico',
  'erotico',
  'pornográfico',
  'pornografico',
  'conteúdo adulto',
  'conteudo adulto',
  'sexo explícito',
  'sexo explicito',
] as const;

export const ADULT_CONTENT_RATINGS = [
  'ADULT_18',
  'ADULT',
  '+18',
  '18+',
  'NSFW',
  'HENTAI',
  'EXPLICIT',
  'R18',
  'MATURE_18',
] as const;

/**
 * Editorial/demographic tags that are NOT automatically promoted to ADULT_18
 * without explicit +18 metadata or explicit adult tags.
 */
export const AMBIGUOUS_EDITORIAL_TAG_SLUGS: ReadonlySet<string> = new Set([
  'seinen',
  'josei',
  'yaoi',
  'yuri',
  'ecchi',
  'harem',
  'harém',
  'maduro',
  'mature',
  'doujinshi',
  'suggestive',
  'sensual',
  'sexual-violence',
]);

const ADULT_TAG_SLUG_SET = new Set<string>(ADULT_TAG_SLUGS);
const ADULT_TAG_EXACT_NAME_SET = new Set<string>(ADULT_TAG_EXACT_NAMES);
const ADULT_CONTENT_RATING_SET = new Set<string>(ADULT_CONTENT_RATINGS);

export type TagLike = string | { slug?: string | null; name?: string | null } | null | undefined;

export interface CategoryClassificationInput {
  contentRating?: string | null;
  ageRating?: number | string | null;
  tags?: readonly TagLike[] | null;
  tagNames?: readonly (string | null | undefined)[] | null;
  source?: string | null;
  sources?: readonly (string | null | undefined)[] | null;
  isAdult?: boolean | null;
}

export function isAdultTag(tag: TagLike): boolean {
  if (!tag) return false;
  if (typeof tag === 'string') {
    const trimmed = tag.trim().toLowerCase();
    if (!trimmed) return false;
    return (
      ADULT_TAG_SLUG_SET.has(trimmed) ||
      ADULT_TAG_EXACT_NAME_SET.has(trimmed) ||
      trimmed.endsWith('-hentai') ||
      trimmed.includes('+18') ||
      trimmed.includes('18+') ||
      trimmed.includes('hentai') ||
      trimmed.includes('nsfw') ||
      isExplicitAdultCategory(trimmed)
    );
  }
  const slug = String(tag.slug ?? '').trim().toLowerCase();
  if (
    slug && (
      ADULT_TAG_SLUG_SET.has(slug) ||
      slug.endsWith('-hentai') ||
      slug.includes('+18') ||
      slug.includes('18+') ||
      slug.includes('hentai') ||
      slug.includes('nsfw') ||
      isExplicitAdultCategory(slug)
    )
  ) {
    return true;
  }
  const name = String(tag.name ?? '').trim().toLowerCase();
  if (!name) return false;
  return (
    ADULT_TAG_EXACT_NAME_SET.has(name) ||
    name.includes('+18') ||
    name.includes('18+') ||
    name.includes('hentai') ||
    name.includes('nsfw') ||
    isExplicitAdultCategory(name)
  );
}

export function hasExplicitAdultTag(
  tags?: readonly TagLike[] | null,
  tagNames?: readonly (string | null | undefined)[] | null,
): boolean {
  if (Array.isArray(tags)) {
    for (const tag of tags) {
      if (isAdultTag(tag)) return true;
    }
  }
  if (Array.isArray(tagNames)) {
    for (const name of tagNames) {
      if (isAdultTag({ name })) return true;
    }
  }
  return false;
}

function hasAdultOnlySource(input: CategoryClassificationInput): boolean {
  if (input.source && ADULT_ONLY_SOURCES.has(String(input.source).trim().toLowerCase())) {
    return true;
  }
  if (Array.isArray(input.sources)) {
    for (const src of input.sources) {
      if (src && ADULT_ONLY_SOURCES.has(String(src).trim().toLowerCase())) return true;
    }
  }
  return false;
}

function parseAgeRating(raw: unknown): { present: boolean; value: number | null } {
  if (raw === undefined || raw === null || raw === '') return { present: false, value: null };
  if (typeof raw === 'number') {
    return { present: true, value: Number.isFinite(raw) ? Math.trunc(raw) : null };
  }
  const str = String(raw).trim();
  if (!str) return { present: false, value: null };
  if (/^\+?18\+?$/.test(str)) return { present: true, value: 18 };
  if (/^-?\d+$/.test(str)) {
    const parsed = Number.parseInt(str, 10);
    return { present: true, value: Number.isFinite(parsed) ? parsed : null };
  }
  return { present: true, value: null };
}

/**
 * Classifies work audience symmetrically with `project-nox-manga` PR #181:
 * any explicit adult signal (content_rating, age_rating >= 18, adult tag, or adult-only source)
 * wins over GENERAL metadata so adult works never inflate NORMAL metrics.
 */
export function classifyWorkAudience(input: CategoryClassificationInput | null | undefined): WorkAudience {
  if (!input || typeof input !== 'object') return 'AMBIGUOUS';
  if (input.isAdult === true) return 'ADULT';

  const rating = String(input.contentRating ?? '').trim().toUpperCase();
  const { present: hasAge, value: parsedAge } = parseAgeRating(input.ageRating);

  if (ADULT_CONTENT_RATING_SET.has(rating)) return 'ADULT';
  if (parsedAge !== null && parsedAge >= 18) return 'ADULT';
  if (hasAdultOnlySource(input)) return 'ADULT';
  if (hasExplicitAdultTag(input.tags, input.tagNames)) return 'ADULT';

  if (rating && rating !== 'GENERAL') return 'AMBIGUOUS';
  if (hasAge && (parsedAge === null || parsedAge < 0)) return 'AMBIGUOUS';

  if (rating === 'GENERAL' && (parsedAge === null || parsedAge < 18)) return 'NORMAL';
  if (!rating && parsedAge !== null && parsedAge >= 0 && parsedAge < 18) return 'NORMAL';
  return 'AMBIGUOUS';
}

/**
 * Canonical publication bucket for Importer 10+10 scheduling:
 * anything classified as ADULT by DB metadata, explicit adult tags, or ADULT_ONLY_SOURCES
 * routes to `ADULT_18`; otherwise `NORMAL`.
 */
export function classifyPublicationCategory(input: CategoryClassificationInput): PublicationCategory {
  return classifyWorkAudience(input) === 'ADULT' ? 'ADULT_18' : 'NORMAL';
}

const SAFE_SQL_ALIAS_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export const EXPLICIT_ADULT_TAG_SLUGS_SQL = ADULT_TAG_SLUGS.map((s) => `'${s.replace(/'/g, "''")}'`).join(',');
export const EXPLICIT_ADULT_TAG_NAMES_SQL = ADULT_TAG_EXACT_NAMES.map((s) => `'${s.replace(/'/g, "''")}'`).join(',');
export const ADULT_CONTENT_RATINGS_SQL = ADULT_CONTENT_RATINGS.map((s) => `'${s.replace(/'/g, "''")}'`).join(',');
export const ADULT_ONLY_SOURCES_SQL = [...ADULT_ONLY_SOURCES].sort().map((s) => `'${s.replace(/'/g, "''")}'`).join(',');

/**
 * Canonical PostgreSQL predicate matching `classifyWorkAudience(w) === 'ADULT'`
 * (synchronized with `project-nox-manga/src/lib/server/adult-classification.ts`).
 */
export function buildAdultTagPredicateSql(tagAlias = 'tg'): string {
  if (!SAFE_SQL_ALIAS_RE.test(tagAlias)) throw new Error(`Unsafe SQL alias: ${tagAlias}`);
  return `(
    lower(${tagAlias}.slug) IN (${EXPLICIT_ADULT_TAG_SLUGS_SQL})
    OR lower(${tagAlias}.slug) LIKE '%-hentai'
    OR ${tagAlias}.name ILIKE '%+18%'
    OR ${tagAlias}.name ILIKE '%18+%'
    OR ${tagAlias}.name ILIKE '%hentai%'
    OR ${tagAlias}.name ILIKE '%nsfw%'
    OR lower(btrim(${tagAlias}.name)) IN (${EXPLICIT_ADULT_TAG_NAMES_SQL})
  )`;
}

export function buildWorkIsAdultWithTagSetSql(alias = 'w', adultTaggedAlias = 'atw'): string {
  if (!SAFE_SQL_ALIAS_RE.test(alias) || !SAFE_SQL_ALIAS_RE.test(adultTaggedAlias)) {
    throw new Error(`Unsafe SQL alias: ${alias}/${adultTaggedAlias}`);
  }
  return `(
    UPPER(BTRIM(COALESCE(${alias}.content_rating, ''))) IN (${ADULT_CONTENT_RATINGS_SQL})
    OR COALESCE(${alias}.age_rating, 0) >= 18
    OR ${adultTaggedAlias}.work_id IS NOT NULL
    OR EXISTS (
      SELECT 1
      FROM importer_work_mappings iwm
      WHERE iwm.work_id = ${alias}.id
        AND lower(iwm.source) IN (${ADULT_ONLY_SOURCES_SQL})
    )
  )`;
}

export function buildWorkIsAdultWithTagIdsSql(alias = 'w', adultTagIdsCte = 'adult_tag_ids'): string {
  if (!SAFE_SQL_ALIAS_RE.test(alias) || !SAFE_SQL_ALIAS_RE.test(adultTagIdsCte)) {
    throw new Error(`Unsafe SQL alias: ${alias}/${adultTagIdsCte}`);
  }
  return `(
    UPPER(BTRIM(COALESCE(${alias}.content_rating, ''))) IN (${ADULT_CONTENT_RATINGS_SQL})
    OR COALESCE(${alias}.age_rating, 0) >= 18
    OR EXISTS (
      SELECT 1
      FROM work_tags wt
      JOIN ${adultTagIdsCte} ati ON ati.id = wt.tag_id
      WHERE wt.work_id = ${alias}.id
    )
    OR EXISTS (
      SELECT 1
      FROM importer_work_mappings iwm
      WHERE iwm.work_id = ${alias}.id
        AND lower(iwm.source) IN (${ADULT_ONLY_SOURCES_SQL})
    )
  )`;
}

export function buildWorkIsAdultSql(alias = 'w'): string {
  if (!SAFE_SQL_ALIAS_RE.test(alias)) throw new Error(`Unsafe SQL alias: ${alias}`);
  return `(
    UPPER(BTRIM(COALESCE(${alias}.content_rating, ''))) IN (${ADULT_CONTENT_RATINGS_SQL})
    OR COALESCE(${alias}.age_rating, 0) >= 18
    OR EXISTS (
      SELECT 1
      FROM work_tags wt
      JOIN tags tg ON tg.id = wt.tag_id
      WHERE wt.work_id = ${alias}.id
        AND ${buildAdultTagPredicateSql('tg')}
    )
    OR EXISTS (
      SELECT 1
      FROM importer_work_mappings iwm
      WHERE iwm.work_id = ${alias}.id
        AND lower(iwm.source) IN (${ADULT_ONLY_SOURCES_SQL})
    )
  )`;
}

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
export class DualCategoryThroughputBalancer {
  private readonly targetPerCategoryPerMin: number;
  private readonly rollingWindowMs: number;
  private readonly retentionMs: number;
  private normalTimestamps: number[] = [];
  private adultTimestamps: number[] = [];
  private activeNormal = 0;
  private activeAdult = 0;

  constructor(options: DualCategoryBalancerOptions = {}) {
    this.targetPerCategoryPerMin = Math.max(1, Number(options.targetPerCategoryPerMin ?? 10));
    this.rollingWindowMs = Math.max(60_000, Number(options.rollingWindowMs ?? 300_000));
    this.retentionMs = Math.max(this.rollingWindowMs, Number(options.retentionMs ?? 3_600_000));
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.retentionMs;
    if (this.normalTimestamps.length > 0 && this.normalTimestamps[0] < cutoff) {
      this.normalTimestamps = this.normalTimestamps.filter((ts) => ts >= cutoff);
    }
    if (this.adultTimestamps.length > 0 && this.adultTimestamps[0] < cutoff) {
      this.adultTimestamps = this.adultTimestamps.filter((ts) => ts >= cutoff);
    }
  }

  recordPublished(category: PublicationCategory, nowMs = Date.now()): void {
    if (category === 'ADULT_18') {
      this.adultTimestamps.push(nowMs);
    } else {
      this.normalTimestamps.push(nowMs);
    }
    this.prune(nowMs);
  }

  acquireActive(category: PublicationCategory): void {
    if (category === 'ADULT_18') {
      this.activeAdult++;
    } else {
      this.activeNormal++;
    }
  }

  releaseActive(category: PublicationCategory): void {
    if (category === 'ADULT_18') {
      this.activeAdult = Math.max(0, this.activeAdult - 1);
    } else {
      this.activeNormal = Math.max(0, this.activeNormal - 1);
    }
  }

  countInWindow(category: PublicationCategory, windowMs: number, nowMs = Date.now()): number {
    this.prune(nowMs);
    const cutoff = nowMs - windowMs;
    const arr = category === 'ADULT_18' ? this.adultTimestamps : this.normalTimestamps;
    let count = 0;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i] < cutoff) break;
      count++;
    }
    return count;
  }

  ratePerMin(category: PublicationCategory, windowMs = this.rollingWindowMs, nowMs = Date.now()): number {
    const minutes = Math.max(1, windowMs / 60_000);
    return Math.round((this.countInWindow(category, windowMs, nowMs) / minutes) * 100) / 100;
  }

  /**
   * Selects which category the next available P1 worker should claim first.
   * Always returns an available category when at least one has backlog (zero artificial idle time).
   */
  choosePreferredCategory(
    availability: { normal: boolean; adult: boolean },
    nowMs = Date.now(),
  ): PublicationCategory | null {
    if (!availability.normal && !availability.adult) return null;
    if (availability.normal && !availability.adult) return 'NORMAL';
    if (!availability.normal && availability.adult) return 'ADULT_18';

    const target = this.targetPerCategoryPerMin;
    const n1m = this.countInWindow('NORMAL', 60_000, nowMs);
    const a1m = this.countInWindow('ADULT_18', 60_000, nowMs);
    const nRate = this.ratePerMin('NORMAL', this.rollingWindowMs, nowMs);
    const aRate = this.ratePerMin('ADULT_18', this.rollingWindowMs, nowMs);
    const totalActive = this.activeNormal + this.activeAdult;
    const nShare = totalActive > 0 ? this.activeNormal / totalActive : 0.5;
    const aShare = totalActive > 0 ? this.activeAdult / totalActive : 0.5;
    const safe1mFloor = Math.max(15, Math.ceil(target * 1.5));

    // Prevent bang-bang worker oscillation: keep >=36% active workers in each runnable category.
    if (totalActive >= 6) {
      if (aShare < 0.36 && a1m < safe1mFloor + 4 && nShare > 0.56) {
        return 'ADULT_18';
      }
      if (nShare < 0.36 && n1m < safe1mFloor + 4 && aShare > 0.56) {
        return 'NORMAL';
      }
    }

    // Fast 1-minute reactivity: prevent single-minute <10/min dips proactively (<13/min) while keeping both categories active.
    const proactiveBuffer = target + 3;
    const safeLeadFloor = Math.max(target + 2, 12);
    if (a1m < Math.max(safe1mFloor, proactiveBuffer) && n1m >= target && a1m < n1m) {
      const maxCatchupShare = a1m < target && n1m >= Math.ceil(target * 1.3)
        ? 0.75
        : (n1m >= safeLeadFloor ? 0.68 : 0.64);
      if (totalActive === 0 || aShare < maxCatchupShare) {
        return 'ADULT_18';
      }
      return 'NORMAL';
    }
    if (n1m < Math.max(safe1mFloor, proactiveBuffer) && a1m >= target && n1m < a1m) {
      const maxCatchupShare = n1m < target && a1m >= Math.ceil(target * 1.3)
        ? 0.75
        : (a1m >= safeLeadFloor ? 0.68 : 0.64);
      if (totalActive === 0 || nShare < maxCatchupShare) {
        return 'NORMAL';
      }
      return 'ADULT_18';
    }
    if ((a1m < target || n1m < target) && a1m !== n1m) {
      if (a1m < n1m && (totalActive === 0 || aShare < 0.64)) return 'ADULT_18';
      if (n1m < a1m && (totalActive === 0 || nShare < 0.64)) return 'NORMAL';
    }

    if (aRate < target && nRate >= target) {
      const maxCatchupShare = nRate >= target * 1.35 ? 0.65 : 0.60;
      if (totalActive === 0 || aShare < maxCatchupShare) {
        return 'ADULT_18';
      }
      return 'NORMAL';
    }
    if (nRate < target && aRate >= target) {
      const maxCatchupShare = aRate >= target * 1.35 ? 0.65 : 0.60;
      if (totalActive === 0 || nShare < maxCatchupShare) {
        return 'NORMAL';
      }
      return 'ADULT_18';
    }

    const n1mDeficit = Math.max(0, safe1mFloor - n1m) / safe1mFloor;
    const a1mDeficit = Math.max(0, safe1mFloor - a1m) / safe1mFloor;
    const nScore = n1mDeficit * 2.5 + (Math.max(0, target - nRate) / target) * 1.8 + (0.5 - nShare) - nRate / (target * 20);
    const aScore = a1mDeficit * 2.5 + (Math.max(0, target - aRate) / target) * 1.8 + (0.5 - aShare) - aRate / (target * 20);
    return aScore > nScore ? 'ADULT_18' : 'NORMAL';
  }

  getSnapshot(nowMs = Date.now()): DualCategorySnapshot {
    const normalRate5m = this.ratePerMin('NORMAL', 300_000, nowMs);
    const adultRate5m = this.ratePerMin('ADULT_18', 300_000, nowMs);
    return {
      targetPerCategoryPerMin: this.targetPerCategoryPerMin,
      normalPublished1m: this.countInWindow('NORMAL', 60_000, nowMs),
      adultPublished1m: this.countInWindow('ADULT_18', 60_000, nowMs),
      normalPublished5m: this.countInWindow('NORMAL', 300_000, nowMs),
      adultPublished5m: this.countInWindow('ADULT_18', 300_000, nowMs),
      normalPublished30m: this.countInWindow('NORMAL', 1_800_000, nowMs),
      adultPublished30m: this.countInWindow('ADULT_18', 1_800_000, nowMs),
      normalPublished60m: this.countInWindow('NORMAL', 3_600_000, nowMs),
      adultPublished60m: this.countInWindow('ADULT_18', 3_600_000, nowMs),
      normalRate5mPerMin: normalRate5m,
      adultRate5mPerMin: adultRate5m,
      totalRate5mPerMin: Math.round((normalRate5m + adultRate5m) * 100) / 100,
      activeNormalWorkers: this.activeNormal,
      activeAdultWorkers: this.activeAdult,
    };
  }
}
