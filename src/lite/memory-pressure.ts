import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import v8 from 'node:v8';
import { AsyncSemaphore } from '../core/concurrency.js';
import { LITE_PAGE_BUFFER_BUDGET_BYTES, PageByteBudget } from './page-byte-budget.js';

const MIB = 1024 * 1024;
const BASELINE_CONTAINER_RAM_MIB = 512;

export function detectContainerRamMiB(): number {
  const explicitRaw = Number(process.env.DISCLOUD_RAM_MB || process.env.CONTAINER_RAM_MIB || '');
  const explicit = Number.isFinite(explicitRaw) && explicitRaw >= BASELINE_CONTAINER_RAM_MIB
    ? Math.min(8192, Math.floor(explicitRaw))
    : null;
  if (process.env.NODE_ENV !== 'test') {
    for (const cgroupPath of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
      try {
        const raw = readFileSync(cgroupPath, 'utf8').trim();
        const bytes = Number(raw);
        if (Number.isFinite(bytes) && bytes >= BASELINE_CONTAINER_RAM_MIB * MIB && bytes <= 8192 * MIB) {
          const cgroupMiB = Math.floor(bytes / MIB);
          return explicit !== null ? Math.max(explicit, cgroupMiB) : cgroupMiB;
        }
      } catch {
        // Ignore absent cgroup files outside Linux containers.
      }
    }
    if (explicit !== null) return explicit;
    try {
      const discloudCfg = readFileSync(resolve(process.cwd(), 'discloud.config'), 'utf8');
      const ramMatch = discloudCfg.match(/^\s*RAM\s*=\s*(\d+)/im);
      if (ramMatch?.[1]) {
        const cfgMiB = Number(ramMatch[1]);
        if (Number.isFinite(cfgMiB) && cfgMiB >= BASELINE_CONTAINER_RAM_MIB) {
          return Math.min(8192, Math.floor(cfgMiB));
        }
      }
    } catch {
      // Ignore absent discloud.config outside container root.
    }
    try {
      const heapLimitMiB = Math.floor(v8.getHeapStatistics().heap_size_limit / MIB);
      if (Number.isFinite(heapLimitMiB) && heapLimitMiB >= 900) {
        return Math.min(8192, Math.max(1448, Math.round(heapLimitMiB * 1.4)));
      }
    } catch {
      // Ignore v8 stats errors.
    }
  }
  if (explicit !== null) return explicit;
  return BASELINE_CONTAINER_RAM_MIB;
}
// A 512 MiB container exists to absorb a bounded media wave.  Production has
// already shown a stable native allocator plateau above 330 MiB; reducing
// admission at 350 and collapsing to a one-page wave at 400 therefore turned
// healthy available memory into a permanent throughput cap.  Keep NORMAL
// through 420 MiB, use REDUCED only as a measured warning band, and retain a
// 62 MiB margin for the hard one-page brake at 450 MiB.
const NORMAL_RSS_MIB = 390;
const CRITICAL_RSS_MIB = 430;
const REDUCED_RECOVERY_RSS_MIB = 365;
const CRITICAL_RECOVERY_RSS_MIB = 405;
// A process can retain libc/undici arenas after a media wave even after the
// JS heap, ArrayBuffers and the authoritative page-byte budget have drained.
// Keeping optional JSON-only metadata paused forever in that condition turns
// a protective page brake into a permanent onboarding/backfill starvation.
// This is deliberately not a relaxation of the page brake: it only allows the
// already one-seat metadata path back after a quiet, low-live-memory window,
// and immediately closes again if RSS grows.
const RETAINED_RSS_METADATA_RESUME_AFTER_MS = 60_000;
// At the higher hard-media brake, a flat allocator plateau near 415 MiB must
// still be able to run the already-bounded one-seat metadata lane.  It does
// not relax the page brake or admit media; live external/ArrayBuffer checks
// and the growth check below remain mandatory.
const RETAINED_RSS_METADATA_MAX_MIB = 450;
const RETAINED_RSS_METADATA_MAX_GROWTH_MIB = 4;
const RETAINED_RSS_METADATA_MAX_EXTERNAL_MIB = 32;
const RETAINED_RSS_METADATA_MAX_ARRAY_BUFFER_MIB = 16;
const RETAINED_RSS_METADATA_MAX_RESERVED_PAGE_BYTES = 4 * MIB;
// Node is started with --expose-gc.  A bounded second collection is useful
// when allocator-retained page backing stores lift RSS through the CRITICAL
// fence after the first NORMAL->REDUCED collection.  Do not turn this into a
// continuous stop-the-world loop under genuine live-media pressure.
const FORCED_GC_COOLDOWN_MS = 10_000;

export type LiteMemoryPressureState = 'NORMAL' | 'REDUCED' | 'CRITICAL';

export type LiteMemoryPressureSnapshot = {
  state: LiteMemoryPressureState;
  rssMiB: number;
  heapUsedMiB: number;
  heapTotalMiB: number;
  externalMiB: number;
  arrayBuffersMiB: number;
  /** Approximate RSS not accounted for by V8 heap/external memory. */
  unattributedNativeMiB: number;
  pageBufferCapacity: number;
  pageByteCapacity: number;
  /** A high but stable native-RSS plateau may admit one metadata seat only. */
  retainedRssMetadataResume: boolean;
  pauseLowPriorityMetadata: boolean;
  containerRamMiB?: number;
  normalRssMiB?: number;
  criticalRssMiB?: number;
};

export type LiteMemoryGuardOverrides = {
  normalRssMiB?: number;
  criticalRssMiB?: number;
  reducedPageByteCapMiB?: number;
  reducedPageBufferCap?: number;
};

export type LiteNormalMediaProfile = {
  pageBufferCapacity: number;
  pageByteCapacity: number;
};

type MemoryUsageLike = Pick<NodeJS.MemoryUsage, 'rss' | 'heapUsed' | 'heapTotal' | 'external' | 'arrayBuffers'>;

/**
 * Small runtime-local memory brake for the Lite media path. It controls only
 * future page admission: an in-flight image/upload keeps its permits and can
 * finish its durable receipt safely. The hysteresis matters because Node may
 * retain freed native allocations in RSS for later reuse.
 */
export class LiteMemoryPressureGuard {
  private state: LiteMemoryPressureState = 'NORMAL';
  private snapshotValue: LiteMemoryPressureSnapshot;
  private normalPageBufferCapacity: number;
  private normalPageByteCapacity: number;
  private lastForcedGcAt = 0;
  private retainedCriticalSince: number | null = null;
  private retainedCriticalBaselineMiB = 0;
  private retainedRssMetadataResume = false;
  private readonly normalRssMiB: number;
  private readonly criticalRssMiB: number;
  private readonly reducedRecoveryRssMiB: number;
  private readonly criticalRecoveryRssMiB: number;
  private readonly retainedRssMetadataMaxMiB: number;
  private readonly idleGcRssMiB: number;
  private readonly reducedPageBufferCap: number;
  private readonly reducedPageByteCap: number;
  private readonly containerRamMiB: number;

  constructor(
    private readonly pageBuffers: AsyncSemaphore,
    private readonly pageBytes: PageByteBudget,
    normalPageBufferCapacity: number,
    normalPageByteCapacity = LITE_PAGE_BUFFER_BUDGET_BYTES,
    containerRamMiB = BASELINE_CONTAINER_RAM_MIB,
    overrides?: LiteMemoryGuardOverrides,
  ) {
    this.containerRamMiB = Math.max(BASELINE_CONTAINER_RAM_MIB, Math.floor(containerRamMiB));
    const extraMiB = Math.max(0, Math.min(1024, this.containerRamMiB - BASELINE_CONTAINER_RAM_MIB));
    const isWidePlatinum = this.containerRamMiB >= 1550;
    const isMidLarge = this.containerRamMiB >= 900 && !isWidePlatinum;
    const isPlatinum = isWidePlatinum || isMidLarge;
    const is600Plus = this.containerRamMiB >= 600;
    // Mid-large (~1448 MiB) containers run Node + V8 + libvips native allocations; keep
    // CRITICAL well below 1050 MiB so sudden native spikes cannot hit cgroup exit 137.
    const defaultNormal = isWidePlatinum
      ? Math.round(this.containerRamMiB * 0.62)
      : isMidLarge
        ? Math.round(this.containerRamMiB * 0.56)
        : (is600Plus ? 450 : NORMAL_RSS_MIB);
    const defaultCritical = isWidePlatinum
      ? Math.round(this.containerRamMiB * 0.74)
      : isMidLarge
        ? Math.round(this.containerRamMiB * 0.66)
        : (is600Plus ? 505 : CRITICAL_RSS_MIB);
    this.normalRssMiB = overrides?.normalRssMiB
      ? Math.max(360, Math.min(this.containerRamMiB - 40, Math.floor(overrides.normalRssMiB)))
      : defaultNormal;
    this.criticalRssMiB = overrides?.criticalRssMiB
      ? Math.max(this.normalRssMiB + 20, Math.min(this.containerRamMiB - 14, Math.floor(overrides.criticalRssMiB)))
      : defaultCritical;
    this.reducedRecoveryRssMiB = overrides?.normalRssMiB
      ? this.normalRssMiB - 20
      : (isPlatinum ? this.normalRssMiB - (isMidLarge ? 55 : 60) : (is600Plus ? 425 : REDUCED_RECOVERY_RSS_MIB));
    this.criticalRecoveryRssMiB = overrides?.criticalRssMiB
      ? this.criticalRssMiB - 20
      : (isPlatinum ? this.criticalRssMiB - (isMidLarge ? 55 : 60) : (is600Plus ? 475 : CRITICAL_RECOVERY_RSS_MIB));
    this.retainedRssMetadataMaxMiB = overrides?.criticalRssMiB
      ? Math.min(this.containerRamMiB - 8, this.criticalRssMiB + 15)
      : (isWidePlatinum
        ? Math.round(this.containerRamMiB * 0.80)
        : isMidLarge
          ? Math.round(this.containerRamMiB * 0.72)
          : (is600Plus ? 525 : RETAINED_RSS_METADATA_MAX_MIB));
    this.idleGcRssMiB = isWidePlatinum
      ? Math.round(this.containerRamMiB * 0.55)
      : isMidLarge
        ? Math.round(this.containerRamMiB * 0.48)
        : (330 + Math.round(extraMiB * 0.75));
    this.reducedPageBufferCap = overrides?.reducedPageBufferCap
      ? Math.max(4, Math.floor(overrides.reducedPageBufferCap))
      : (isMidLarge ? 24 : (is600Plus ? 48 : 40));
    this.reducedPageByteCap = overrides?.reducedPageByteCapMiB
      ? Math.max(24, Math.floor(overrides.reducedPageByteCapMiB)) * MIB
      : (isWidePlatinum ? 96 : (isMidLarge ? 48 : (is600Plus ? 64 : 48))) * MIB;
    this.normalPageBufferCapacity = normalPageBufferCapacity;
    this.normalPageByteCapacity = normalPageByteCapacity;
    this.snapshotValue = this.buildSnapshot(process.memoryUsage());
  }

  /**
   * The durable chapter-admission cap bounds how many page waves can exist at
   * once. Keep the normal media profile no wider than that cap needs, while
   * retaining the established 48/80 profile for a wider measured ramp.
   *
   * A pressure state remains authoritative: changing the operator cap never
   * widens an already reduced or critical process mid-wave.
   */
  setNormalMediaProfile(profile: LiteNormalMediaProfile): void {
    if (!Number.isSafeInteger(profile.pageBufferCapacity) || profile.pageBufferCapacity < 1 ||
        !Number.isSafeInteger(profile.pageByteCapacity) || profile.pageByteCapacity < 1) {
      throw new Error('LITE_NORMAL_MEDIA_PROFILE_INVALID');
    }
    this.normalPageBufferCapacity = profile.pageBufferCapacity;
    this.normalPageByteCapacity = profile.pageByteCapacity;
    if (this.state === 'NORMAL') {
      this.pageBuffers.setCapacity(profile.pageBufferCapacity);
      this.pageBytes.setCapacityBytes(profile.pageByteCapacity);
      this.snapshotValue = this.buildSnapshot(process.memoryUsage());
    }
  }

  getNormalMediaProfile(): LiteNormalMediaProfile {
    return {
      pageBufferCapacity: this.normalPageBufferCapacity,
      pageByteCapacity: this.normalPageByteCapacity,
    };
  }

  sample(memory?: MemoryUsageLike): LiteMemoryPressureSnapshot {
    let observed = memory || process.memoryUsage();
    const rssMiBBeforeGc = observed.rss / MIB;
    // V8's heap can remain small while completed image ArrayBuffers are ready
    // for collection. A first collection happens before NORMAL yields. Once
    // REDUCED has drained its bounded page wave, collect again on the same
    // cooldown instead of waiting for CRITICAL: production retained 286 MiB
    // of native RSS at 364 MiB after all tasks, page bytes and ArrayBuffers
    // were already idle. This cannot run during a live page wave.
    const pageBytes = this.pageBytes.snapshot().reservedBytes;
    const drainedPageWave = pageBytes <= RETAINED_RSS_METADATA_MAX_RESERVED_PAGE_BYTES &&
      (observed.external || 0) / MIB <= RETAINED_RSS_METADATA_MAX_EXTERNAL_MIB &&
      (observed.arrayBuffers || 0) / MIB <= RETAINED_RSS_METADATA_MAX_ARRAY_BUFFER_MIB;
    const shouldCollect = this.state === 'CRITICAL'
      ? true
      : this.state === 'NORMAL'
        ? rssMiBBeforeGc >= this.normalRssMiB || (rssMiBBeforeGc >= this.idleGcRssMiB && drainedPageWave)
        : rssMiBBeforeGc >= this.criticalRssMiB || drainedPageWave;
    if (!memory && shouldCollect && Date.now() - this.lastForcedGcAt >= FORCED_GC_COOLDOWN_MS) {
      const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc;
      if (typeof gc === 'function') {
        this.lastForcedGcAt = Date.now();
        gc();
        observed = process.memoryUsage();
      }
    }
    const rssMiB = observed.rss / MIB;
    const next = this.nextState(rssMiB);
    if (next !== this.state) {
      this.state = next;
      const profile = this.profile(next);
      this.pageBuffers.setCapacity(profile.pageBufferCapacity);
      this.pageBytes.setCapacityBytes(profile.pageByteCapacity);
    }
    this.retainedRssMetadataResume = this.updateRetainedRssMetadataResume(observed);
    this.snapshotValue = this.buildSnapshot(observed);
    return this.snapshotValue;
  }

  snapshot(): LiteMemoryPressureSnapshot {
    return this.snapshotValue;
  }

  private nextState(rssMiB: number): LiteMemoryPressureState {
    if (this.state === 'CRITICAL') {
      if (rssMiB >= this.criticalRecoveryRssMiB) return 'CRITICAL';
      return rssMiB >= this.normalRssMiB ? 'REDUCED' : 'NORMAL';
    }
    if (this.state === 'REDUCED') {
      if (rssMiB >= this.criticalRssMiB) return 'CRITICAL';
      return rssMiB >= this.reducedRecoveryRssMiB ? 'REDUCED' : 'NORMAL';
    }
    if (rssMiB >= this.criticalRssMiB) return 'CRITICAL';
    if (rssMiB >= this.normalRssMiB) return 'REDUCED';
    return 'NORMAL';
  }

  private profile(state: LiteMemoryPressureState): { pageBufferCapacity: number; pageByteCapacity: number } {
    if (state === 'CRITICAL') {
      // One 20 MiB maximum image can still complete, but no new wave starts.
      return { pageBufferCapacity: 1, pageByteCapacity: 20 * MIB };
    }
    if (state === 'REDUCED') {
      // An operator profile at or below the former reduced 48 MiB ceiling
      // must still have a smaller REDUCED mode.  Otherwise cap 1--3 profiles
      // (8/48, 16/48 and 24/48) only changed the state label while admitting
      // exactly the same media load.  Production demonstrated that failure:
      // cap 2 reached 359 MiB RSS with 50 MiB live external memory, yet its
      // 16/48 normal profile was identical to REDUCED.  Halve both bounded
      // gates in that compact operating mode; NORMAL recovery restores the
      // operator-selected envelope through the existing hysteresis.
      if (this.normalPageByteCapacity <= 48 * MIB) {
        return {
          pageBufferCapacity: Math.max(1, Math.floor(this.normalPageBufferCapacity / 2)),
          pageByteCapacity: Math.min(this.normalPageByteCapacity, 32 * MIB),
        };
      }
      if (this.normalPageByteCapacity <= this.reducedPageByteCap) {
        return {
          pageBufferCapacity: Math.max(this.containerRamMiB >= 900 ? 8 : 4, Math.floor(this.normalPageBufferCapacity / 2)),
          pageByteCapacity: this.containerRamMiB >= 900
            ? Math.round(this.normalPageByteCapacity * 0.6)
            : Math.min(this.normalPageByteCapacity, 36 * MIB),
        };
      }
      return {
        // RSS can retain allocator arenas after a completed media wave even
        // when the live page payload is well below the reduced byte fence.
        // This permit now owns only active HTTP body/validation (it is
        // released before the Telegram upload), so cutting it below the
        // measured 24-request fence made REDUCED a permanent source-download
        // bottleneck without reducing retained media. Keep the same 48 MiB
        // authoritative byte ceiling; CRITICAL remains the one-page brake.
        pageBufferCapacity: Math.min(this.normalPageBufferCapacity, this.reducedPageBufferCap),
        // Production showed the 32 MiB reduced budget itself saturated with
        // many small pages while RSS was stable around 310 MiB.  It left
        // capacity unused in the 512 MiB container and turned REDUCED into a
        // permanent 3--6 chapter/minute state.  48 MiB (64 MiB on >=600 MiB
        // containers) stays safely below the normal fence while keeping CRITICAL intact.
        pageByteCapacity: Math.min(this.normalPageByteCapacity, this.reducedPageByteCap),
      };
    }
    return {
      pageBufferCapacity: this.normalPageBufferCapacity,
      pageByteCapacity: this.normalPageByteCapacity,
    };
  }

  /**
   * Distinguish active media pressure from allocator-retained RSS. The latter
   * is observable when V8/external memory and the page budget are all low for
   * a full minute, while RSS is flat and still comfortably below the
   * container ceiling. Keep CRITICAL page admission intact in both cases;
   * this merely unblocks the existing single-seat metadata/onboarding lane.
   */
  private updateRetainedRssMetadataResume(memory: MemoryUsageLike): boolean {
    if (this.state !== 'CRITICAL') {
      this.resetRetainedCriticalWindow();
      return false;
    }
    const rssMiB = memory.rss / MIB;
    const externalMiB = (memory.external || 0) / MIB;
    const arrayBuffersMiB = (memory.arrayBuffers || 0) / MIB;
    const pageBytes = this.pageBytes.snapshot().reservedBytes;
    const lowLiveMemory = externalMiB <= RETAINED_RSS_METADATA_MAX_EXTERNAL_MIB
      && arrayBuffersMiB <= RETAINED_RSS_METADATA_MAX_ARRAY_BUFFER_MIB
      && pageBytes <= RETAINED_RSS_METADATA_MAX_RESERVED_PAGE_BYTES;

    if (!lowLiveMemory || rssMiB >= this.retainedRssMetadataMaxMiB) {
      this.resetRetainedCriticalWindow();
      return false;
    }

    const now = Date.now();
    if (this.retainedCriticalSince === null ||
        rssMiB - this.retainedCriticalBaselineMiB > RETAINED_RSS_METADATA_MAX_GROWTH_MIB) {
      this.retainedCriticalSince = now;
      this.retainedCriticalBaselineMiB = rssMiB;
      return false;
    }
    return now - this.retainedCriticalSince >= RETAINED_RSS_METADATA_RESUME_AFTER_MS;
  }

  private resetRetainedCriticalWindow(): void {
    this.retainedCriticalSince = null;
    this.retainedCriticalBaselineMiB = 0;
  }

  private buildSnapshot(memory: MemoryUsageLike): LiteMemoryPressureSnapshot {
    const heapTotalMiB = Math.round((memory.heapTotal || 0) / MIB);
    const externalMiB = Math.round((memory.external || 0) / MIB);
    const rssMiB = Math.round(memory.rss / MIB);
    return {
      state: this.state,
      rssMiB,
      heapUsedMiB: Math.round((memory.heapUsed || 0) / MIB),
      heapTotalMiB,
      externalMiB,
      arrayBuffersMiB: Math.round((memory.arrayBuffers || 0) / MIB),
      unattributedNativeMiB: Math.max(0, rssMiB - heapTotalMiB - externalMiB),
      pageBufferCapacity: this.pageBuffers.capacity,
      pageByteCapacity: this.pageBytes.capacityBytes,
      // Reduced mode limits source metadata to one lane in the runtime. It
      // only pauses it completely at CRITICAL so allocator-retained RSS cannot
      // turn a short media burst into a permanent metadata freeze.
      retainedRssMetadataResume: this.retainedRssMetadataResume,
      pauseLowPriorityMetadata: this.state === 'CRITICAL' && !this.retainedRssMetadataResume,
      containerRamMiB: this.containerRamMiB,
      normalRssMiB: this.normalRssMiB,
      criticalRssMiB: this.criticalRssMiB,
    };
  }
}
