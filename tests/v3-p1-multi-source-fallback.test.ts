import { describe, expect, it, vi } from 'vitest';
import { canonicalChapterKey } from '../src/lite/chapter-identity.js';
import { selectChapterSource, selectableChapterSources } from '../src/lite/source-selector.js';
import { LiteExecutor } from '../src/lite/executor.js';
import { LiteRepository } from '../src/lite/repository.js';
import { AsyncSemaphore } from '../src/core/concurrency.js';
import { PageByteBudget } from '../src/lite/page-byte-budget.js';
import type { ChapterSourceRoute, LiteTask } from '../src/lite/types.js';

const route = (patch: Partial<ChapterSourceRoute>): ChapterSourceRoute => ({
  source: 'nexus',
  sourceWorkId: 'sw-1',
  sourceChapterId: 'sc-1',
  canonicalChapterKey: 'pt-br|default|chapter|10|-',
  workId: '11111111-1111-4111-8111-111111111111',
  language: 'pt-BR',
  edition: 'default',
  sourceRank: 10,
  confirmed: true,
  hasChapter: true,
  health: 'HEALTHY',
  cooldownUntil: null,
  ...patch,
});

function buildExecutor(params: {
  routes: ChapterSourceRoute[];
  adapters: Record<string, { fetchChapterPages: (id: string) => Promise<string[]> }>;
  persistedUploadReceipts?: Map<number, any>;
  onClearPartial?: ReturnType<typeof vi.fn>;
  onRecordFailure?: ReturnType<typeof vi.fn>;
  onComplete?: ReturnType<typeof vi.fn>;
  onFinish?: ReturnType<typeof vi.fn>;
}) {
  const onClearPartial = params.onClearPartial || vi.fn().mockResolvedValue(undefined);
  const onRecordFailure = params.onRecordFailure || vi.fn().mockResolvedValue(undefined);
  const onComplete = params.onComplete || vi.fn().mockResolvedValue(true);
  const onFinish = params.onFinish || vi.fn().mockResolvedValue(undefined);
  const receipts = params.persistedUploadReceipts || new Map<number, any>();

  const queue: any = {
    uploadReceipts: vi.fn().mockImplementation(async () => receipts),
    recordSourceFailure: onRecordFailure,
    clearPartialUploadForFallback: async (taskId: string, src: string, reason: string) => {
      receipts.clear();
      await onClearPartial(taskId, src, reason);
    },
    checkpoint: vi.fn().mockResolvedValue(true),
    finish: onFinish,
    completeImportAndEnqueuePublish: onComplete,
    completeImportAndPublish: vi.fn().mockResolvedValue(true),
    reserveUploads: vi.fn().mockImplementation(async (items: any[]) =>
      items.map((it, idx) => ({ taskId: it.taskId, pagePosition: it.pagePosition, mediaId: `media-${idx + 1}`, state: 'INTENT' })),
    ),
    recordUploadReceipts: vi.fn().mockResolvedValue(undefined),
    markUploadPersisted: vi.fn().mockResolvedValue(undefined),
    markUploadUnknown: vi.fn().mockResolvedValue(undefined),
    markUploadRetryable: vi.fn().mockResolvedValue(undefined),
  };

  const registry: any = {
    get: (id: string) => params.adapters[id] || null,
  };
  const dbQuery = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM importer_lite_chapter_sources s')) {
        return {
          rows: params.routes.map((r) => ({
            source: r.source,
            source_work_id: r.sourceWorkId,
            source_chapter_id: r.sourceChapterId,
            canonical_chapter_key: r.canonicalChapterKey,
            work_id: r.workId,
            language: r.language,
            edition: r.edition,
            source_rank: r.sourceRank,
            confirmed: r.confirmed,
            has_chapter: r.hasChapter,
            created_at: new Date('2026-11-29T00:00:00Z'),
            health: r.health,
            cooldown_until: r.cooldownUntil,
            enabled: true,
            status: 'ACTIVE',
            source_cooldown: null,
            chapter_ingestion_enabled: true,
            legacy_chapter_id: null,
            legacy_published_at: null,
            has_upload_receipts: receipts.size > 0,
          })),
        };
      }
      if (sql.includes('INSERT INTO importer_lite_chapters')) {
        return { rows: [{ chapter_id: '22222222-2222-4222-8222-222222222222' }] };
      }
      if (sql.includes('INSERT INTO chapters')) {
        return { rows: [{ id: '22222222-2222-4222-8222-222222222222' }] };
      }
      return { rows: [] };
    });
  const db: any = {
    query: dbQuery,
    connect: vi.fn().mockResolvedValue({
      query: dbQuery,
      release: vi.fn(),
    }),
  };
  const storage: any = {
    upload: vi.fn().mockResolvedValue('tg:key:1'),
    getLastBotReference: () => null,
    getLastShardId: () => null,
    getLastChannelId: () => null,
    getLastMessageId: () => null,
  };
  const exec = new LiteExecutor(
    db,
    queue,
    registry,
    storage,
    'importer-user-1',
    new AsyncSemaphore(8, 'dl'),
    10,
    new AsyncSemaphore(64, 'buf'),
    undefined,
    12,
  );
  return { exec, onClearPartial, onRecordFailure, onComplete, onFinish, storage };
}

const samplePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAlgAAAMgAQMAAADFro6HAAAAA1BMVEXw8PC7v12rAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAUklEQVR42u3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAFwPtgAABoaX5zQAAAABJRU5ErkJggg==',
  'base64',
);

describe('P1 multi-source automatic fallback & equivalent P1 -> P0 completion', () => {
  it('canonicalizes cosmetic leading zeroes (09 -> 9, 04.2 -> 4.2) while preserving 0, 0.5 and 12.10 vs 12.1', () => {
    expect(canonicalChapterKey({ displayNumber: '09', language: 'pt-BR' })).toBe(
      canonicalChapterKey({ displayNumber: '9', language: 'pt-BR' }),
    );
    expect(canonicalChapterKey({ displayNumber: '04.2', language: 'pt-BR' })).toBe(
      canonicalChapterKey({ displayNumber: '4.2', language: 'pt-BR' }),
    );
    expect(canonicalChapterKey({ displayNumber: '0', language: 'pt-BR' })).toBe('pt-br|default|chapter|0|-');
    expect(canonicalChapterKey({ displayNumber: '0.5', language: 'pt-BR' })).toBe('pt-br|default|chapter|0.5|-');
    expect(canonicalChapterKey({ displayNumber: '12.10', language: 'pt-BR' })).not.toBe(
      canonicalChapterKey({ displayNumber: '12.1', language: 'pt-BR' }),
    );
  });

  it('ranks HEALTHY sources ahead of DEGRADED ones for the same language/edition', () => {
    const sel = selectableChapterSources(
      [
        route({ source: 'nexus', sourceRank: 1, health: 'DEGRADED' }),
        route({ source: 'mangotoons', sourceRank: 20, health: 'HEALTHY' }),
      ],
      { language: 'pt-BR', edition: 'default' },
    );
    expect(sel.routes.map((r) => r.source)).toEqual(['mangotoons', 'nexus']);
    expect(selectChapterSource(sel.routes, { language: 'pt-BR', edition: 'default' }).route?.source).toBe('mangotoons');
  });

  it('wipes abandoned partial receipts cleanly and switches to healthy alternative B when pinned source A cools down or changes manifest', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(samplePng, { status: 200, headers: { 'content-type': 'image/png' } }),
    ) as any;

    try {
      const receipts = new Map<number, any>([
        [1, { pagePosition: 1, state: 'PERSISTED', mediaId: 'old-media-1', storageReady: true, bytes: 99, mime: 'image/png', sha256: 'a', mediaSha256: 'a' }],
      ]);
      const { exec, onClearPartial, onComplete, onFinish } = buildExecutor({
        routes: [
          route({ source: 'nexus', cooldownUntil: new Date(Date.now() + 60_000), sourceRank: 1 }),
          route({ source: 'manhastro', sourceChapterId: 'mh-10', sourceRank: 10, health: 'HEALTHY' }),
        ],
        adapters: {
          nexus: { fetchChapterPages: async () => { throw new Error('HTTP 403'); } },
          manhastro: { fetchChapterPages: async () => ['https://cdn.example.com/p1.png'] },
        },
        persistedUploadReceipts: receipts,
      });

      const task: LiteTask = {
        id: '33333333-3333-4333-8333-333333333333',
        taskType: 'IMPORT_CHAPTER',
        workId: '11111111-1111-4111-8111-111111111111',
        workKey: 'work:11111111-1111-4111-8111-111111111111',
        chapterKey: 'pt-br|default|chapter|10|-',
        priority: 'P1',
        basePriority: 2,
        state: 'RUNNING',
        attempts: 1,
        maxAttempts: 8,
        nextRunAt: new Date(),
        payload: { displayNumber: '10', orderKey: 'n|00010', language: 'pt-BR', edition: 'default' },
        checkpoint: { selectedSource: 'nexus', pageManifestHash: 'old-hash', plannedPageCount: 2 },
        monitoring: false,
      };

      await exec.importChapter(task, 'w1');
      expect(onClearPartial).toHaveBeenCalledWith(task.id, 'nexus', 'PINNED_SOURCE_UNAVAILABLE_FALLBACK');
      expect(onFinish).not.toHaveBeenCalled();
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(onComplete.mock.calls[0][2].selectedSource).toBe('manhastro');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('cools down source A on INVALID_PAGE_MANIFEST/403 and fails over A -> B -> C within the same claim', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(samplePng, { status: 200, headers: { 'content-type': 'image/png' } }),
    ) as any;

    try {
      const { exec, onRecordFailure, onComplete } = buildExecutor({
        routes: [
          route({ source: 'nexus', sourceRank: 1, health: 'HEALTHY' }),
          route({ source: 'maidscan', sourceRank: 2, health: 'HEALTHY' }),
          route({ source: 'hipercool', sourceChapterId: 'hc-10', sourceRank: 3, health: 'HEALTHY' }),
        ],
        adapters: {
          nexus: { fetchChapterPages: async () => { throw new Error('HTTP 403 Forbidden'); } },
          maidscan: { fetchChapterPages: async () => [] }, // INVALID_PAGE_MANIFEST
          hipercool: { fetchChapterPages: async () => ['https://cdn.example.com/hc1.png'] },
        },
      });

      const task: LiteTask = {
        id: '44444444-4444-4444-8444-444444444444',
        taskType: 'IMPORT_CHAPTER',
        workId: '11111111-1111-4111-8111-111111111111',
        workKey: 'work:11111111-1111-4111-8111-111111111111',
        chapterKey: 'pt-br|default|chapter|10|-',
        priority: 'P1',
        basePriority: 2,
        state: 'RUNNING',
        attempts: 0,
        maxAttempts: 8,
        nextRunAt: new Date(),
        payload: { displayNumber: '10', orderKey: 'n|00010', language: 'pt-BR', edition: 'default' },
        checkpoint: {},
        monitoring: false,
      };

      await exec.importChapter(task, 'w1');
      // B-097: INVALID_PAGE_MANIFEST is a content defect and no longer cools the source; only nexus' 403 does (43ee5629).
      expect(onRecordFailure.mock.calls.map((c) => c[0])).toEqual(['nexus']);
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(onComplete.mock.calls[0][2].selectedSource).toBe('hipercool');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('graduates work to P1_COMPLETED -> P0_ACTIVE when healthy equivalent sources cover everything while broken sources stay in deferredSources, and blocks when an unavailable source has exclusive missing chapters', async () => {
    const lifecycleWrites: Array<{ sql: string; params: any[] }> = [];
    let probeRow: any = {
      active_p1_cnt: 0,
      blocked_p1_cnt: 0,
      pub_cnt: 25,
      missing_pages_cnt: 0,
      max_disp: '25',
      enabled_sources_cnt: 43,
      mapped_sources: ['nexus', 'fleurblanche'],
      verified_available_sources: ['nexus'],
      exclusive_missing_chapters: [],
      cs_state: 'DONE',
      cs_checkpoint: {
        coverage: 'CROSS_SOURCE_PARTIAL_EXTERNAL_DEFERRED',
        checkedSources: Array(43).fill('s'),
        matchedSources: [{ source: 'nexus' }],
        deferredSources: ['fleurblanche', 'nocturnesummer'],
      },
    };
    const repo = new LiteRepository({
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes('importer_work_lifecycle')) {
          lifecycleWrites.push({ sql, params });
        }
        if (sql.includes('active_p1_cnt') && sql.includes('blocked_p1_cnt')) {
          return { rows: [probeRow] };
        }
        return { rows: [] };
      }),
    } as any);

    const wId = '55555555-5555-4555-8555-555555555555';
    expect(await repo.reconcileP1CohortWorkLifecycle(wId)).toBe('P1_COMPLETED');
    const p0Write = lifecycleWrites.find((w) => w.sql.includes("'P0_ACTIVE'"));
    expect(p0Write).toBeTruthy();
    const coverage = JSON.parse(String(p0Write!.params[2]));
    expect(coverage.verifiedAvailableSources).toEqual(['nexus']);
    expect(coverage.unavailableSources).toEqual(['fleurblanche', 'nocturnesummer']);
    expect(coverage.equivalentCoverageComplete).toBe(true);

    // Exclusive chapter missing from unavailable source MUST keep work blocked honestly
    probeRow = {
      ...probeRow,
      exclusive_missing_chapters: ['pt-br|default|chapter|26|-'],
    };
    expect(await repo.reconcileP1CohortWorkLifecycle(wId)).toBe('P1_BLOCKED');
    expect(lifecycleWrites.at(-1)?.params[1]).toBe('EXCLUSIVE_CHAPTERS_UNAVAILABLE_SOURCE');
  });

  it('unblocks P1 graduation queue by selecting cs.state = DONE works instead of stalling behind pending READY cross-source checks', async () => {
    const gradQueries: Array<{ sql: string; params: any[] }> = [];
    const repo = new LiteRepository({
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes('pending_graduation') || sql.includes('p1_cohort_pinned_at IS NULL')) {
          gradQueries.push({ sql, params });
          return { rows: [{ work_id: '66666666-6666-4666-8666-666666666666' }] };
        }
        return { rows: [] };
      }),
    } as any);
    const reconcileSpy = vi.spyOn(repo, 'reconcileP1CohortWorkLifecycle').mockResolvedValue('P1_COMPLETED');

    await (repo as any).persistPinnedCohortAndCrossSourceChecks([]);
    expect(gradQueries).toHaveLength(1);
    expect(gradQueries[0].sql).toContain("cs.state = 'DONE'");
    expect(gradQueries[0].sql).toContain('LIMIT 24');
    expect(gradQueries[0].params[0]).toContain('lite:metadata:cross-source:v7:');
    expect(reconcileSpy).toHaveBeenCalledWith('66666666-6666-4666-8666-666666666666');
  });
});
