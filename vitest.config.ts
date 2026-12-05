import { configDefaults, defineConfig } from 'vitest/config';

// Wall-clock benchmarks run alone via vitest.perf.config.ts: CPU contention from the parallel suite breaks their ms budgets (B-097).
export const PERF_FILES = [
  'src/lite/__tests__/multi-source-universal-e2e.test.ts',
  'tests/v3-dynamic-diversity-guarantees.test.ts',
];

export default defineConfig({ test: { exclude: [...configDefaults.exclude, '.ci/**', ...PERF_FILES] } });
