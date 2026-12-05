import { afterEach, describe, expect, it, vi } from 'vitest';
import { AsyncSemaphore } from '../src/core/concurrency.js';
import { HostRateLimiter } from '../src/core/rate-limiter.js';
import { Logger } from '../src/core/logger.js';
import { SourceRegistry } from '../src/sources/registry.js';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';

function createP2SlotRuntime(claimSpy: ReturnType<typeof vi.fn>, enqueueSpy: ReturnType<typeof vi.fn>) {
  const registry = new SourceRegistry();
  registry.register({
    id: 'src-ptbr',
    name: 'Src PT-BR',
    baseUrl: 'https://src-ptbr.example',
    fetchUpdatedWorks: async () => ({
      works: [
        { sourceWorkId: 'w1', title: 'Obra Nova 1' },
        { sourceWorkId: 'w2', title: 'Obra Nova 2' },
        { sourceWorkId: 'w3', title: 'Obra Nova 3' },
      ],
      nextCursor: null,
    }),
  } as any);

  const runtime = Object.create(ImporterLiteRuntime.prototype) as any;
  Object.assign(runtime, {
    stopped: false,
    isRuntimeLeader: true,
    manualProtectiveStop: { active: false },
    metadataReplayV4Exclusive: { enabled: false },
    sitePausedUntil: 0,
    lastNewWorkPressureTurnAt: 0,
    lastNewWorkDiscoveryAt: 0,
    lastP2PacedSlotAt: 0,
    activeP2PacedTurn: false,
    p2SubordinationState: { subordinated: false, reason: null, checkedAt: null },
    newWorkCatalogGate: new AsyncSemaphore(1, 'test_p2_slot'),
    shouldPauseLowPriorityMetadata: () => false,
    hasSustainedSourceMetadataPoolPressure: () => false,
    sourceRateLimiter: new HostRateLimiter(50),
    registry,
    config: { SOURCE_OPERATION_TIMEOUT_MS: 5_000, QUEUE_LEASE_DURATION_SECONDS: 120 },
    logger: new Logger('TestP2PacedSlot'),
    queue: {
      hasExecutableOrRecoverableP1Backlog: async () => ({ pending: true, reason: 'P1_RUNNING' }),
      // B-097: a full focus group includes the adult pool (14), else runtime sees an adult deficit (17a204a6 #1111).
      getP1FocusGroupSnapshot: () => ({ refreshedAt: new Date().toISOString(), targetSize: 10, focusWorkCount: 10, adultFocusPoolSize: 14 }),
      sourcePolicy: async () => ({ runnable: true, catalogDiscoveryEnabled: true, syncIntervalMs: 300_000, status: 'ACTIVE', cooldownUntil: null }),
      claimNewWorkCatalog: claimSpy,
      claimDueDiscovery: vi.fn().mockResolvedValue({
        id: 'disc-1',
        taskType: 'DISCOVER',
        priority: 'P2',
        attempts: 0,
        payload: { source: 'src-ptbr' },
        checkpoint: {},
      }),
      existingSourceWorkMappings: async () => new Map<string, string>(),
      enqueueMany: enqueueSpy,
      enqueue: enqueueSpy,
      finish: vi.fn().mockResolvedValue(undefined),
      getSourceHealth: async () => ({ health: 'HEALTHY', consecutiveFailures: 0, cooldownUntil: null }),
      recordSourceSuccess: vi.fn().mockResolvedValue(undefined),
    },
  });
  return runtime;
}

describe('V3 P2 Bounded Paced Slot under P1 Subordination', () => {
  const originalEnv = process.env.V3_P2_PACED_SLOT_INTERVAL_MS;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.V3_P2_PACED_SLOT_INTERVAL_MS;
    } else {
      process.env.V3_P2_PACED_SLOT_INTERVAL_MS = originalEnv;
    }
  });

  it('keeps legacy test subordination strict when V3_P2_PACED_SLOT_INTERVAL_MS is unset in NODE_ENV=test', async () => {
    delete process.env.V3_P2_PACED_SLOT_INTERVAL_MS;
    const claimSpy = vi.fn().mockResolvedValue(null);
    const enqueueSpy = vi.fn().mockResolvedValue(undefined);
    const runtime = createP2SlotRuntime(claimSpy, enqueueSpy);

    await runtime.runNewWorkCatalog();

    expect(runtime.p2SubordinationState.subordinated).toBe(true);
    expect(runtime.p2SubordinationState.reason).toBe('P1_RUNNING');
    expect(claimSpy).not.toHaveBeenCalled();
  });

  it('opens 1 bounded P2 turn (max 1 unmapped work) when V3_P2_PACED_SLOT_INTERVAL_MS is configured, then re-subordinates until next interval', async () => {
    process.env.V3_P2_PACED_SLOT_INTERVAL_MS = '60000';
    const claimSpy = vi.fn().mockResolvedValue(null);
    const enqueueSpy = vi.fn().mockResolvedValue(undefined);
    const runtime = createP2SlotRuntime(claimSpy, enqueueSpy);

    await runtime.runNewWorkCatalog();

    expect(runtime.p2SubordinationState.subordinated).toBe(false);
    expect(runtime.p2SubordinationState.reason).toBe('P2_PACED_SLOT_1_PER_15M');
    expect(claimSpy).toHaveBeenCalledTimes(1);
    // Single-work enqueue uses queue.enqueue (since catalogInputs.length === 1)
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    const enqueuedPayload = enqueueSpy.mock.calls[0][0];
    expect(Array.isArray(enqueuedPayload) ? enqueuedPayload.length : 1).toBe(1);
    expect(runtime.activeP2PacedTurn).toBe(false);

    // Immediate second call within 60s must remain subordinated
    await runtime.runNewWorkCatalog();
    expect(runtime.p2SubordinationState.subordinated).toBe(true);
    expect(runtime.p2SubordinationState.reason).toBe('P1_RUNNING');
    expect(claimSpy).toHaveBeenCalledTimes(1);
  });
});
