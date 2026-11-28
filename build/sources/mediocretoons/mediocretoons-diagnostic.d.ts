import type { Pool } from 'pg';
import { MediocreToonsAdapter } from './mediocretoons-adapter.js';
export declare const MEDIOCRE_DIAGNOSTIC_SETTING_KEY = "importer_mediocre_diagnostic_v1";
export declare const MEDIOCRE_PREFERRED_SETTING_KEY = "importer_mediocre_preferred";
export declare function isMediocrePreferredEnv(): boolean;
export declare function resolveMediocrePreferred(pool?: Pick<Pool, 'query'>): Promise<boolean>;
export declare function sanitizeDiagnosticPayload<T>(value: T): T;
export declare function runMediocreStartupDiagnostic(pool: Pick<Pool, 'query'>, adapter: MediocreToonsAdapter): Promise<Record<string, unknown>>;
