import type pg from 'pg';
/**
 * One-time, idempotent production reconciliation for the 2026-10 source
 * audit.  Registry membership alone is intentionally not enough to schedule
 * a provider: Lite also reads importer_sources.  Keeping this narrow list
 * here prevents a validated provider from being present only in code while
 * avoiding a broad "enable every registered adapter" action on each boot.
 */
export declare const SOURCE_AUDIT_RELEASE = "2026-10-17";
export declare const KURO_RETIREMENT_RELEASE = "2026-10-18";
export declare const BLOCKED_SOURCE_RETIREMENT_RELEASE = "2026-11-30";
export declare const PTBR_21_EXPANSION_RELEASE = "2026-11-30";
/** 16 permanently retired/unviable sources removed from active Importer operations. */
export declare const PERMANENTLY_RETIRED_SOURCES: Set<string>;
type Queryable = Pick<pg.Pool, 'query'>;
/** Permanently retired after a full production admission-gate audit. */
export declare const BLOCKED_SOURCE_RETIREMENTS: readonly [readonly ["acervohentai", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["amuy", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["arthurscan", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["geasscomics", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["inkapk", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["mangaonline", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["mangastop", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["pointzerotoons", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["vegitoons", "AUDIT_2026_10_API_BLOCK"], readonly ["yaoifanclub", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["yuriverso", "AUDIT_2026_10_JS_CHALLENGE"], readonly ["maidscan", "AUDIT_2026_11_CLOUDFLARE_DATACENTER_BLOCK"], readonly ["hentaitokyo", "AUDIT_2026_11_CLOUDFLARE_DATACENTER_BLOCK"]];
/** 21 verified PT-BR sources added via feat/new-ptbr-sources with catalog discovery enabled. */
export declare const PTBR_21_NEW_SOURCES: readonly [readonly ["animy", "Animy", "https://animy.net", 3, 15], readonly ["neotoons", "NeoToons", "https://neotoons.com.br", 3, 15], readonly ["hipertoon", "Hipertoon", "https://hipertoon.com", 3, 15], readonly ["egotoons", "Ego Toons", "https://egotoons.com", 3, 15], readonly ["zinnes", "Zinnes", "https://www.zinnes.com.br", 2, 15], readonly ["cerisescans", "Cerise Scan (LoversToon)", "https://loverstoon.net", 2.5, 15], readonly ["dropescan", "Drope Scan", "https://beta.dropescan.com", 2, 15], readonly ["toonbr", "ToonBr", "https://beta.toonbr.com", 2, 15], readonly ["sukimangas", "SukiMangas", "https://www.sukimangas.com", 3, 15], readonly ["hqnow", "HQ Now!", "https://www.hq-now.com", 2, 30], readonly ["reinomanga", "Reino Mangá", "https://reinomanga.com.br", 2, 15], readonly ["gomangas", "GoMangas", "https://gomangas.com", 2.5, 15], readonly ["lermangaonline", "Ler Mangá Online", "https://lermangaonline.com.br", 3, 15], readonly ["fenixproject", "Fenix Project", "https://fenixproject.website", 2, 30], readonly ["jondomingues", "Jon Domingues", "https://jondomingues.com", 2, 30], readonly ["traducoesdolipe", "Traduções do Lipe", "https://traducoesdolipe.blogspot.com", 2, 30], readonly ["quadrinhosdesexo", "Quadrinhos de Sexo", "https://www.quadrinhosdesexo.com", 2, 15], readonly ["lapkzone", "Lapkzone", "https://lapkzone.com", 2, 15], readonly ["hentaidatia", "Hentai da Tia", "https://hentaidatia.com", 2.5, 15], readonly ["hqdesexo", "HQ de Sexo", "https://www.hqdesexo.com", 2, 30], readonly ["horahentai", "Hora Hentai", "https://horahentai.com", 2, 15]];
export declare function reconcileAuditedSources(pool: Queryable): Promise<void>;
export {};
