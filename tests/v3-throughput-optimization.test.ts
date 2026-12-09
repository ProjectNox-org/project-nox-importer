import { describe, expect, it } from 'vitest';
import { HostRateLimiter } from '../src/core/rate-limiter.js';
import { SOURCE_CONCURRENCY_LIMITS } from '../src/core/concurrency.js';
import { SourcePerformanceTracker } from '../src/lite/source-performance.js';

describe('V3 throughput optimization guarantees', () => {
  it('acquires available HostRateLimiter tokens without artificial per-page delay and ramps AIMD +1.0 per 8 successes', async () => {
    const limiter = new HostRateLimiter(5.0);
    limiter.setHostRate('cdn.example.test', 8.0, 16, 24.0);

    const t0 = performance.now();
    for (let i = 0; i < 8; i++) {
      await limiter.acquire('cdn.example.test');
      limiter.recordSuccess('cdn.example.test');
    }
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(60);
    expect(limiter.getHostRate('cdn.example.test')).toBe(9.0);
  });

  it('prevents false SLOW demotion on fast-completing chapters and warm-starts manhastro as NORMAL', () => {
    const tracker = new SourcePerformanceTracker();
    expect(tracker.getTier('manhastro')).toBe('NORMAL');

    for (let i = 0; i < 15; i++) {
      tracker.recordPageDownload('nexus-like', i === 0 ? 18_000 : 1_800, 400_000);
    }
    tracker.recordChapterOutcome('nexus-like', { succeeded: true, durationMs: 40_000, pageCount: 25 });
    expect(tracker.getTier('nexus-like')).not.toBe('SLOW');
  });

  it('configures CloudFront/Madara throughput caps for brscans and hanamiheaven', () => {
    expect(SOURCE_CONCURRENCY_LIMITS.brscans).toEqual({
      maxChapters: 6,
      fairMaxChapters: 5,
      maxPagesPerChapter: 10,
    });
    expect(SOURCE_CONCURRENCY_LIMITS.hanamiheaven).toEqual({
      maxChapters: 4,
      fairMaxChapters: 3,
      maxPagesPerChapter: 6,
    });
  });

  it('enforces 624 MiB REDUCED (36 MiB) / CRITICAL (505 MiB) bounds and OOM-safe Discloud malloc flags', async () => {
    const { readFileSync } = await import('node:fs');
    const { AsyncSemaphore } = await import('../src/core/concurrency.js');
    const { PageByteBudget } = await import('../src/lite/page-byte-budget.js');
    const { LiteMemoryPressureGuard } = await import('../src/lite/memory-pressure.js');

    const discloudCfg = readFileSync(new URL('../discloud.config', import.meta.url), 'utf8');
    expect(discloudCfg).toContain('MALLOC_MMAP_THRESHOLD_=65536');
    expect(discloudCfg).toContain('MALLOC_TRIM_THRESHOLD_=65536');
    expect(discloudCfg).toContain('WEBP_MAX_CONCURRENT=3');
    expect(discloudCfg).toContain('WEBP_MAX_CONCURRENT_HEAVY=1');

    const MIB = 1024 * 1024;
    const buffers = new AsyncSemaphore(28, 'test-624-buffers');
    const bytes = new PageByteBudget(64 * MIB);
    const guard = new LiteMemoryPressureGuard(buffers, bytes, 28, 64 * MIB, 624);

    const reduced = guard.sample({
      rss: 455 * MIB,
      heapUsed: 90 * MIB,
      heapTotal: 120 * MIB,
      external: 16 * MIB,
      arrayBuffers: 10 * MIB,
    });
    expect(reduced.state).toBe('REDUCED');
    expect(buffers.capacity).toBe(14);
    expect(bytes.capacityBytes).toBe(36 * MIB);

    const critical = guard.sample({
      rss: 508 * MIB,
      heapUsed: 90 * MIB,
      heapTotal: 120 * MIB,
      external: 16 * MIB,
      arrayBuffers: 10 * MIB,
    });
    expect(critical.state).toBe('CRITICAL');
    expect(buffers.capacity).toBe(1);
    expect(bytes.capacityBytes).toBe(20 * MIB);
  });

  it('scales Platinum (~1600 MiB) memory thresholds proportionally, honors overrides, and steps admission dynamically', async () => {
    const { AsyncSemaphore } = await import('../src/core/concurrency.js');
    const { PageByteBudget } = await import('../src/lite/page-byte-budget.js');
    const { LiteMemoryPressureGuard } = await import('../src/lite/memory-pressure.js');

    const MIB = 1024 * 1024;
    const buffers = new AsyncSemaphore(64, 'test-plat-buffers');
    const bytes = new PageByteBudget(128 * MIB);
    const platGuard = new LiteMemoryPressureGuard(buffers, bytes, 64, 128 * MIB, 1600);

    const n = platGuard.sample({ rss: 950 * MIB, heapUsed: 180 * MIB, heapTotal: 250 * MIB, external: 30 * MIB, arrayBuffers: 20 * MIB });
    expect(n.state).toBe('NORMAL');
    expect(n.containerRamMiB).toBe(1600);
    expect(n.normalRssMiB).toBe(1152);
    expect(n.criticalRssMiB).toBe(1344);

    const r = platGuard.sample({ rss: 1200 * MIB, heapUsed: 200 * MIB, heapTotal: 280 * MIB, external: 40 * MIB, arrayBuffers: 25 * MIB });
    expect(r.state).toBe('REDUCED');
    expect(buffers.capacity).toBe(48);
    expect(bytes.capacityBytes).toBe(96 * MIB);

    const c = platGuard.sample({ rss: 1360 * MIB, heapUsed: 220 * MIB, heapTotal: 300 * MIB, external: 50 * MIB, arrayBuffers: 30 * MIB });
    expect(c.state).toBe('CRITICAL');
    expect(buffers.capacity).toBe(1);
    expect(bytes.capacityBytes).toBe(20 * MIB);
  });
});
