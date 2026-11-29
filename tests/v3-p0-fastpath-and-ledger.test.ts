import { describe, expect, it, vi } from 'vitest';
import { AsyncSemaphore } from '../src/core/concurrency.js';
import { HostRateLimiter } from '../src/core/rate-limiter.js';
import { Logger } from '../src/core/logger.js';
import { SourceRegistry } from '../src/sources/registry.js';
import { P0CycleCoordinator, SourceCatalogMatcher } from '../src/lite/p0-cycle-coordinator.js';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';
import { P0UniversalScanner } from '../src/lite/p0-universal-scanner.js';
import { P1CohortAndP2GateController } from '../src/lite/p1-cohort-manager.js';
import { P2MetadataConsolidator, type P2MainSourceEvidence } from '../src/lite/p2-metadata-consolidator.js';
import { InMemoryP2OnboardingPersistence, P2OnboardingPipeline } from '../src/lite/p2-onboarding-pipeline.js';
import { MockStorageProvider } from '../src/storage/mock.js';

function makeValidWebpCover(width = 800, height = 1150, extraBytes = 90_000): Uint8Array {
  const total = 30 + extraBytes;
  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  buf.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, total - 8, true);
  buf.set([0x57, 0x45, 0x42, 0x50], 8);
  buf.set([0x56, 0x50, 0x38, 0x58], 12);
  view.setUint32(16, 10, true);
  buf[24] = (width - 1) & 0xff;
  buf[25] = ((width - 1) >> 8) & 0xff;
  buf[26] = ((width - 1) >> 16) & 0xff;
  buf[27] = (height - 1) & 0xff;
  buf[28] = ((height - 1) >> 8) & 0xff;
  buf[29] = ((height - 1) >> 16) & 0xff;
  buf.fill(0xcd, 30);
  return buf;
}

describe('V3 P0 Fast Path, P0/P1 Frontier Independence, Pair Ledger & P2 Pipeline', () => {
  it('P0-1 & P0-4: runP0CycleTurn wakes matched updated works, persists pair ledger, and marks failed sources cleanly', async () => {
    const works = [
      { id: '11111111-1111-4111-8111-111111111111', title: 'Crônica Alpha', slug: 'cronica-alpha', aliases: [] },
      { id: '22222222-2222-4222-8222-222222222222', title: 'Crônica Beta', slug: 'cronica-beta', aliases: [] },
    ];
    const coordinator = new P0CycleCoordinator({
      matcher: new SourceCatalogMatcher(works),
      eligibleWorkCount: works.length,
      canonicalWorkCount: works.length,
    });
    await coordinator.resumeOrCreateCycle();

    const wakeSpy = vi.fn().mockResolvedValue(2);
    const persistedQueries: Array<{ sql: string; params: any[] }> = [];
    const registry = new SourceRegistry();
    registry.register({
      id: 'src-fast',
      name: 'Src Fast',
      baseUrl: 'https://src-fast.example',
      fetchUpdatedWorks: async () => ({
        works: [
          { sourceWorkId: 'sw-alpha', title: 'Crônica Alpha', slug: 'cronica-alpha' },
          { sourceWorkId: 'sw-beta-renamed', title: 'Outro Nome', slug: 'outro-nome' },
        ],
        nextCursor: null,
      }),
    } as any);
    registry.register({
      id: 'src-empty',
      name: 'Src Empty',
      baseUrl: 'https://src-empty.example',
      fetchUpdatedWorks: async () => ({ works: [], nextCursor: null }),
    } as any);

    const runtime = Object.create(ImporterLiteRuntime.prototype) as any;
    Object.assign(runtime, {
      stopped: false,
      isRuntimeLeader: true,
      manualProtectiveStop: { active: false },
      shouldPauseLowPriorityMetadata: () => false,
      p0CycleRunnerGate: new AsyncSemaphore(1, 'test_p0_cycle'),
      p0CycleCoordinator: coordinator,
      p0CycleCoordinatorPromise: Promise.resolve(coordinator),
      initP0CycleCoordinator: async () => coordinator,
      p0CycleSourceIndex: 0,
      registry,
      sourceRateLimiter: new HostRateLimiter(50),
      config: { SOURCE_OPERATION_TIMEOUT_MS: 5_000 },
      logger: new Logger('TestRuntime'),
      sourceMetadataPool: {
        query: async (sql: string, params: any[] = []) => {
          persistedQueries.push({ sql, params });
          return { rows: [] };
        },
      },
      pool: { query: async () => ({ rows: [] }) },
      queue: {
        enabledSources: async () => ['src-fast', 'src-empty'],
        sourcePolicy: async () => ({ runnable: true, status: 'ACTIVE', health: 'HEALTHY' }),
        existingSourceWorkMappings: async (_src: string, ids: string[]) =>
          new Map(ids.includes('sw-beta-renamed') ? [['sw-beta-renamed', works[1].id]] : []),
        wakeP0MonitorsForSourceWorks: wakeSpy,
      },
    });

    const okFirst = await runtime.runP0CycleTurn();
    expect(okFirst).toBe(true);
    expect(wakeSpy).toHaveBeenCalledTimes(1);
    expect(wakeSpy.mock.calls[0][0]).toBe('src-fast');
    expect(wakeSpy.mock.calls[0][1]).toEqual([
      { sourceWorkId: 'sw-alpha', workId: works[0].id },
      { sourceWorkId: 'sw-beta-renamed', workId: works[1].id },
    ]);
    expect(persistedQueries.some((q) => q.sql.includes('importer_p0_pair_coverage_checkpoints'))).toBe(true);

    const emptySecond = await runtime.runP0CycleTurn();
    expect(emptySecond).toBe(false);
    const history = coordinator.getCycleHistory();
    expect(history).toHaveLength(1);
    expect(history[0].status).toBe('COMPLETED_WITH_PENDING');
    expect(coordinator.getCycleMetrics().status).toBe('RUNNING');

    // Verify completed cycle ledger row was persisted BEFORE advanceToNextCycle() reset status/sources
    const ledgerWrites = persistedQueries
      .filter((q) => q.sql.includes('importer_p0_pair_coverage_checkpoints'))
      .map((q) => ({
        cycleId: q.params[0],
        status: q.params[1],
        completedSources: q.params[5],
        counts: JSON.parse(String(q.params[6])),
        completedAt: q.params[9],
      }));
    const finalizedWrite = ledgerWrites.find((w) => w.cycleId === history[0].cycleId && w.status === 'COMPLETED_WITH_PENDING');
    expect(finalizedWrite).toBeDefined();
    expect(finalizedWrite?.completedSources).toEqual(['src-fast', 'src-empty']);
    expect(finalizedWrite?.counts.fastPathWoken).toBe(2);
    expect(finalizedWrite?.counts.fastPathMatches).toBe(2);
    expect(finalizedWrite?.completedAt).not.toBeNull();
  });

  it('P0-2 & P0-7: monitored work with active P1 backlog keeps new beyond-frontier releases (up to 3) at P0 while historical chapters stay P1', async () => {
    const workId = '33333333-3333-4333-8333-333333333333';
    const enqueuedBatches: any[][] = [];
    const finishSpy = vi.fn().mockResolvedValue(undefined);

    const runtime = Object.create(ImporterLiteRuntime.prototype) as any;
    Object.assign(runtime, {
      registry: {
        get: () => ({
          id: 'src-live',
          fetchWorkSnapshot: async () => ({
            details: {
              sourceWorkId: 'sw-333',
              title: 'Obra P1 Em Curso',
              slug: 'obra-p1-em-curso',
              status: 'ONGOING',
              language: 'pt-BR',
              edition: 'default',
              genres: ['Ação'],
            },
            chapters: [
              { sourceChapterId: 'c10', number: 10, displayNumber: '10', title: 'Cap 10' },
              { sourceChapterId: 'c100', number: 100, displayNumber: '100', title: 'Cap 100' },
              { sourceChapterId: 'c101', number: 101, displayNumber: '101', title: 'Cap 101' },
              { sourceChapterId: 'c102', number: 102, displayNumber: '102', title: 'Cap 102' },
            ],
          }),
        }),
      },
      monitorSqlQueue: () => ({
        sourcePolicy: async () => ({
          runnable: true,
          status: 'ACTIVE',
          health: 'HEALTHY',
          chapterIngestionEnabled: true,
          catalogDiscoveryEnabled: true,
          syncIntervalMs: 30 * 60_000,
        }),
        finish: finishSpy,
      }),
      config: { SOURCE_OPERATION_TIMEOUT_MS: 5_000 },
      monitorFinishBatcher: { submit: async () => undefined },
      sourceRateLimiter: new HostRateLimiter(50),
      mayBorrowPrimaryForMonitor: () => false,
      p2SubordinationState: { subordinated: true, reason: 'P1_RUNNING' },
      persistStoredMappingMetadata: async () => undefined,
      queue: {
        hasPendingWorkChapterBacklog: async () => true,
        workPresentationReady: async () => true,
        enqueueMany: async (items: any[]) => {
          enqueuedBatches.push(items);
          return { insertedKeys: new Set(items.map((i) => i.idempotencyKey)) };
        },
        wakeCatalogBlocked: async () => 0,
        finish: finishSpy,
        recordSourceSuccess: async () => undefined,
        recordSourceFailure: async () => undefined,
        recordSourceMetadataEnrichment: async () => undefined,
      },
      getAvailablePool: () => ({
        query: async (sql: string) => {
          if (sql.includes('max(order_key)')) {
            return { rows: [{ order_key: 'n|000000000100.0000' }] };
          }
          return { rows: [] };
        },
      }),
      legacyPublishedChapterMap: async () => new Map([['c100', 'chap-uuid-100']]),
      legacyPublishedWholeNumberMap: async () => new Map(),
      upsertChapterSources: async () => undefined,
      upsertLegacyChapterMappings: async () => undefined,
      successfulMonitorCheckpoint: () => ({ lastCheckedAt: '2026-11-28T23:00:00Z', successfulChecksSinceTracking: 2 }),
      monitorIntervalMs: () => 30 * 60_000,
      dedupe: {
        resolveWork: async () => ({ workId, status: 'EXISTING_WORK' }),
      },
      logger: new Logger('TestCatalog'),
    });

    await runtime.catalog(
      {
        id: 'task-p0-watch',
        taskType: 'CATALOG',
        workId,
        workKey: `work:${workId}`,
        chapterKey: null,
        priority: 'P2',
        basePriority: 'P2',
        state: 'READY',
        idempotencyKey: 'lite:p0-monitor:src-live:sw-333',
        nextRunAt: new Date(),
        attempts: 0,
        maxAttempts: 32,
        leaseOwner: null,
        leaseUntil: null,
        reason: null,
        monitoring: true,
        payload: { source: 'src-live', sourceWorkId: 'sw-333' },
        checkpoint: {},
      },
      'test-monitor-worker',
    );

    expect(enqueuedBatches).toHaveLength(1);
    const byChap = new Map(enqueuedBatches[0].map((c) => [c.payload.displayNumber, c.priority]));
    expect(byChap.get('10')).toBe('P1'); // Historical gap stays P1
    expect(byChap.has('100')).toBe(false); // Already published legacy chapter not re-enqueued
    expect(byChap.get('101')).toBe('P0'); // Beyond frontier -> P0 even with P1 backlog!
    expect(byChap.get('102')).toBe('P0'); // Second release beyond frontier -> P0!
  });

  it('P2-1..P2-4: P2OnboardingPipeline respects P1 gate, enforces PT-BR/tags/cover/non-adult Yaoi, and enrolls immediately into P0+P1', async () => {
    const controller = new P1CohortAndP2GateController({ enableDiversity: true });
    controller.seedWorks([]);
    const scanner = new P0UniversalScanner([], [{ id: 'nexus', status: 'HEALTHY' }]);
    const persistence = new InMemoryP2OnboardingPersistence();
    const pipeline = new P2OnboardingPipeline(
      new P2MetadataConsolidator(),
      persistence,
      new MockStorageProvider(),
      controller,
      scanner,
    );

    const cover = makeValidWebpCover();
    const sourcesEvidence: P2MainSourceEvidence[] = [
      {
        sourceId: 'nexus',
        sourceWorkId: 'yaoi-non-explicit-1',
        status: 'OK',
        title: 'Primavera Entre Amigos',
        ptBrTitle: 'Primavera Entre Amigos',
        alternativeTitles: ['Haru no Tomodachi', 'Spring Between Friends'],
        synopsis: 'Dois colegas universitários aprendem a confiar um no outro durante o último ano de faculdade.',
        coverUrl: 'https://nexus.test/cover.webp',
        coverBytes: cover,
        coverHasPtBrTextHint: true,
        genres: ['Yaoi', 'Romance', 'Drama'],
      },
    ];

    const res = await pipeline.runControlledBatch([
      {
        candidateKey: 'cand-yaoi-safe',
        mainSources: sourcesEvidence,
        aliasSources: [],
        initialPendingChapters: 12,
      },
    ]);

    expect(res.admitted).toBe(true);
    expect(res.createdWorkIds).toHaveLength(1);
    expect(res.reports[0]?.selectedTitle?.title).toBe('Primavera Entre Amigos');
    const createdWork: any = (await persistence.listCatalogWorks())[0];
    expect(createdWork?.enrolledP0).toBe(true);
    expect(createdWork?.enrolledP1).toBe(true);
    expect(createdWork?.genres).toContain('Yaoi');
    expect(scanner.getImmediateQueueLength()).toBe(1);
  });
});
