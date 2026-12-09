import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';

function createBareRuntime() {
  const rt: any = Object.create(ImporterLiteRuntime.prototype);
  rt.isRuntimeLeader = true;
  rt.manualProtectiveStop = { active: false };
  rt.idleClaimUntil = 0;
  rt.lastP1FocusRefreshAt = Date.now();
  rt.p1ClaimCounter = 0;
  rt.fairDemandImportPriority = 2;
  rt.lastFreshP0ProbeAt = Date.now();
  rt.lastP2ChapterPacedAt = Date.now();
  rt.p2ChapterPacedInFlight = false;
  rt.inFlightClaimSourceByTaskId = new Map();
  rt.workerLiveness = new Map();
  rt.refreshP1FocusGroupNow = vi.fn().mockResolvedValue(undefined);
  rt.refreshSourceFairness = vi.fn().mockResolvedValue(false);
  rt.isDualCategoryBalancingEnabled = () => true;
  rt.getP2ChapterPacedIntervalMs = () => 0;
  rt.shouldPauseLowPriorityMetadata = () => false;
  rt.claimGate = { runExclusive: async (fn: any) => fn() };
  rt.chapterAdmissionGate = { available: 10 };
  rt.config = { QUEUE_LEASE_DURATION_SECONDS: 300 };
  return rt;
}

describe('Rodada D CLAIM contention & memoization regressions', () => {
  it('subset-aware emptyTierClaimMemo prevents redundant SQL calls when excludedSources grows, and invalidates when a source frees up', async () => {
    const rt = createBareRuntime();
    let saturated = ['src-a', 'src-b'];
    let hardSaturated = ['src-a'];
    rt.executor = {
      getSaturatedFairSources: () => saturated,
      getHardSaturatedSources: () => hardSaturated,
    };
    rt.getCategoryBalancer = () => ({
      choosePreferredCategory: () => 'ADULT_18',
      ratePerMin: () => 5,
    });

    const claimCalls: Array<{ cat?: string; requireP1A?: boolean; excluded?: string[] }> = [];
    let allowAdultP1AClaim = false;
    rt.queue = {
      claim: vi.fn().mockImplementation(async (_w: string, _l: number, opts: any) => {
        claimCalls.push({
          cat: opts.preferredCategory,
          requireP1A: opts.requireP1A,
          excluded: opts.excludedSources,
        });
        if (allowAdultP1AClaim && opts.preferredCategory === 'ADULT_18' && opts.requireP1A) {
          return {
            id: 't-adult-1',
            taskType: 'IMPORT_CHAPTER',
            priority: 'P1',
            workId: 'w-adult-1',
            workKey: 'work:adult-1',
            payload: { source: 'src-a' },
          };
        }
        return null;
      }),
      getP1FocusWorkKeys: () => ['work:adult-1', 'work:normal-1'],
      getP1CategoryFocusWorkKeys: (cat: string) => (cat === 'ADULT_18' ? ['work:adult-1'] : ['work:normal-1']),
      getP1TieredCategoryFocusWorkKeys: (_tier: string, cat: string) =>
        cat === 'ADULT_18' ? ['work:adult-1'] : ['work:normal-1'],
      recordP1TierClaim: vi.fn(),
    };

    // Call 1: excluded = ['src-a'], hard = [] -> all tiers empty, memoized
    const res1 = await rt.claimNext('w-1', true);
    expect(res1).toBeNull();
    const callsAfterFirst = claimCalls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // Call 2: excluded grows to ['src-a', 'src-b', 'src-c'] (superset) -> memo HIT, 0 new SQL calls!
    saturated = ['src-a', 'src-b', 'src-c'];
    rt.idleClaimUntil = 0;
    const res2 = await rt.claimNext('w-2', true);
    expect(res2).toBeNull();
    expect(claimCalls.length).toBe(callsAfterFirst);

    // Call 3: excluded shrinks to [] ('src-a' freed!) -> memo MISS, re-queries and claims!
    saturated = [];
    hardSaturated = [];
    allowAdultP1AClaim = true;
    rt.idleClaimUntil = 0;
    const res3 = await rt.claimNext('w-3', true);
    expect(res3?.id).toBe('t-adult-1');
    expect(claimCalls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('worker() reports IDLE while waiting on emptyClaimCooldownUntil or chapterAdmissionGate, and CLAIM only while actively claiming', async () => {
    const rt = createBareRuntime();
    rt.stopped = false;
    rt.metadataTurboMode = { enabled: false };
    rt.shouldPauseChapterAdmission = () => false;
    rt.emptyClaimCooldownUntil = Date.now() + 80;
    rt.chapterAdmissionGate = {
      available: 4,
      tryAcquire: () => true,
      release: vi.fn(),
    };
    const observedStages: string[] = [];
    let claimInvoked = false;
    rt.claimGate = {
      tryAcquire: () => true,
      release: vi.fn(),
    };
    rt.claimNext = vi.fn().mockImplementation(async () => {
      observedStages.push(rt.workerLiveness.get('w-test')?.stage);
      claimInvoked = true;
      rt.stopped = true;
      return null;
    });

    const origSetLiveness = ImporterLiteRuntime.prototype['setWorkerLiveness'];
    rt.setWorkerLiveness = function (workerId: string, stage: string, task?: any) {
      observedStages.push(stage);
      return origSetLiveness.call(this, workerId, stage, task);
    };

    await (rt as any).worker('w-test', 0);
    expect(claimInvoked).toBe(true);
    // First stage while waiting on emptyClaimCooldownUntil must be IDLE, then CLAIM only inside claimGate, then IDLE
    expect(observedStages[0]).toBe('IDLE');
    expect(observedStages).toContain('CLAIM');
    expect(observedStages[observedStages.length - 1]).toBe('IDLE');
  });

  it('migration 20261209040000 optimizes P0 urgent scan and adds P1 recovery partial index', () => {
    const sql = readFileSync(
      resolve(process.cwd(), 'migrations/20261209040000_v3_optimize_claim_focused_p0_and_recovery_idx.sql'),
      'utf8',
    );
    expect(sql).toContain('idx_importer_lite_tasks_p1_recovery_ready');
    expect(sql).toContain('v_p0_runnable_sources');
    expect(sql).toContain('LIMIT 96');
  });
});
