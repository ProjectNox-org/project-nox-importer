import { defineConfig } from 'vitest/config';
import { PERF_FILES } from './vitest.config';

export default defineConfig({ test: { include: PERF_FILES, fileParallelism: false } });
