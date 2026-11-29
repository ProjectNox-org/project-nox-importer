import { describe, expect, it, vi } from 'vitest';
import {
  classifyPublicationCategory,
  DualCategoryThroughputBalancer,
} from '../src/lite/category-balancer.js';
import { LiteRepository } from '../src/lite/repository.js';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';
import { LiteExecutor } from '../src/lite/executor.js';

describe('Dual-Category 10+10 Balancer & Classification', () => {
  it('classifies works cleanly using content_rating = ADULT_18 or age_rating >= 18 without mutation', () => {
    expect(classifyPublicationCategory({ contentRating: 'ADULT_18', ageRating: 18 })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'ADULT_18', ageRating: 12 })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 18 })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 19 })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12 })).toBe('NORMAL');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 16 })).toBe('NORMAL');
    expect(classifyPublicationCategory({ contentRating: null, ageRating: null })).toBe('NORMAL');
  });

  it('maintains separate non-starved P1 NORMAL and ADULT_18 focus pools in LiteRepository', async () => {
    const mockDb = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('candidate_normal_works') && sql.includes('candidate_adult_works')) {
          const rows: any[] = [];
          const normalSources = ['mangaflix', 'taimumangas', 'brscans', 'montetai', 'pinkrosa'];
          for (let i = 0; i < 60; i++) {
            rows.push({
              work_key: `normal-work-${i}`,
              work_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
              source: normalSources[i % normalSources.length],
              title: `Normal Work ${i}`,
              work_type: 'MANGA',
              content_rating: 'GENERAL',
              age_rating: 12,
              tags: i % 2 === 0 ? ['Action', 'Fantasy'] : ['Romance', 'Comedy'],
              earliest_ready_at: new Date(Date.now() - (120 - i) * 60_000),
              ready_count: 25,
              chapter_count: 40,
              already_in_focus: false,
            });
          }
          const adultSources = ['hanamiheaven', 'instahentai', 'mangaflix', 'hipercool', 'hentaihome'];
          for (let i = 0; i < 30; i++) {
            rows.push({
              work_key: `adult-work-${i}`,
              work_id: `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
              source: adultSources[i % adultSources.length],
              title: `Adult Work ${i}`,
              work_type: 'MANGA',
              content_rating: 'ADULT_18',
              age_rating: 18,
              tags: i % 2 === 0 ? ['Romance', 'Adulto'] : ['Drama', 'Ecchi'],
              earliest_ready_at: new Date(Date.now() - (60 - i) * 60_000),
              ready_count: 20,
              chapter_count: 35,
              already_in_focus: false,
            });
          }
          return { rows };
        }
        return { rows: [] };
      }),
    } as any;

    const repo = new LiteRepository(mockDb);
    await repo.refreshP1FocusGroup(10);

    const normalPool = repo.getP1CategoryFocusWorkKeys('NORMAL');
    const adultPool = repo.getP1CategoryFocusWorkKeys('ADULT_18');
    const availability = repo.getP1CategoryAvailability();
    const snapshot = repo.getP1FocusGroupSnapshot();

    expect(normalPool.length).toBeGreaterThanOrEqual(8);
    expect(adultPool.length).toBeGreaterThanOrEqual(8);
    expect(normalPool.every((k) => k.startsWith('normal-work-'))).toBe(true);
    expect(adultPool.every((k) => k.startsWith('adult-work-'))).toBe(true);
    expect(availability).toEqual({ normal: true, adult: true });
    expect(snapshot.normalFocusPoolSize).toBe(normalPool.length);
    expect(snapshot.adultFocusPoolSize).toBe(adultPool.length);
    expect(repo.getWorkCategoryHint(adultPool[0])).toBe('ADULT_18');
    expect(repo.getWorkCategoryHint(normalPool[0])).toBe('NORMAL');
  });

  it('allocates lagging category during catch-up, removes caps above target, and spills over with 0 idle', () => {
    const balancer = new DualCategoryThroughputBalancer({ targetPerCategoryPerMin: 10 });
    const now = 1_000_000;

    // Normal is healthy (14/min over 5m = 70 pubs), Adult is starving (2/min = 10 pubs).
    for (let i = 0; i < 70; i++) balancer.recordPublished('NORMAL', now - i * 4_000);
    for (let i = 0; i < 10; i++) balancer.recordPublished('ADULT_18', now - i * 25_000);

    expect(balancer.choosePreferredCategory({ normal: true, adult: true }, now)).toBe('ADULT_18');

    // Work-conserving when Adult has no ready work: immediately flips to NORMAL.
    expect(balancer.choosePreferredCategory({ normal: true, adult: false }, now)).toBe('NORMAL');

    // Work-conserving when Normal has no ready work: immediately flips to ADULT_18.
    expect(balancer.choosePreferredCategory({ normal: false, adult: true }, now)).toBe('ADULT_18');

    // When both exceed 10/min (16/min each = 80 pubs), no artificial cap stops workers.
    for (let i = 0; i < 70; i++) balancer.recordPublished('ADULT_18', now - i * 3_500);
    for (let i = 0; i < 10; i++) balancer.recordPublished('NORMAL', now - i * 3_500);
    const snap = balancer.getSnapshot(now);
    expect(snap.normalRate5mPerMin).toBeGreaterThanOrEqual(15);
    expect(snap.adultRate5mPerMin).toBeGreaterThanOrEqual(15);
    expect(balancer.choosePreferredCategory({ normal: true, adult: true }, now)).not.toBeNull();
  });

  it('comparative 12-worker simulation: fixes baseline Adult starvation while handling all 6 demand scenarios cleanly', () => {
    type SimWork = { category: 'NORMAL' | 'ADULT_18'; durationMs: number; remaining: number };
    const runDiscreteSim = (opts: {
      mode: 'baseline' | 'balancer';
      workers: number;
      durationMin: number;
      initialNormal: number;
      initialAdult: number;
      normalStepMs?: number;
      adultStepMs?: number;
      p0EveryMs?: number;
    }) => {
      const balancer = new DualCategoryThroughputBalancer({ targetPerCategoryPerMin: 10 });
      let normalLeft = opts.initialNormal;
      let adultLeft = opts.initialAdult;
      let p0Pending = 0;
      let nextP0At = opts.p0EveryMs ?? Infinity;
      const normalMs = opts.normalStepMs ?? 24_000; // conservative 24s realistic chapter avg
      const adultMs = opts.adultStepMs ?? 24_000;

      const slotBusyUntil = new Array<number>(opts.workers).fill(0);
      const slotTask = new Array<SimWork | null>(opts.workers).fill(null);
      let normalPub = 0;
      let adultPub = 0;
      let p0Pub = 0;
      let idleWorkerMs = 0;
      const totalMs = opts.durationMin * 60_000;

      // Discrete event tick every 1000ms
      for (let t = 0; t < totalMs; t += 1_000) {
        if (t >= nextP0At) {
          p0Pending += 2;
          nextP0At += opts.p0EveryMs ?? Infinity;
        }
        for (let w = 0; w < opts.workers; w++) {
          const active = slotTask[w];
          if (active && t >= slotBusyUntil[w]) {
            balancer.releaseActive(active.category);
            balancer.recordPublished(active.category, t);
            if (active.category === 'ADULT_18') adultPub++;
            else normalPub++;
            slotTask[w] = null;
          }
          if (!slotTask[w]) {
            let chosen: 'NORMAL' | 'ADULT_18' | null = null;
            if (p0Pending > 0) {
              // P0 strictly preempts P1 regardless of category quota
              p0Pending--;
              p0Pub++;
              chosen = p0Pub % 2 === 0 ? 'NORMAL' : 'ADULT_18';
              slotTask[w] = { category: chosen, durationMs: 12_000, remaining: 1 };
              slotBusyUntil[w] = t + 12_000;
              balancer.acquireActive(chosen);
              continue;
            }
            if (opts.mode === 'baseline') {
              // Unbalanced FIFO proportional to 90% Normal / 10% Adult backlog
              if (normalLeft > 0 && adultLeft > 0) {
                chosen = (normalPub + adultPub) % 10 === 0 ? 'ADULT_18' : 'NORMAL';
              } else if (normalLeft > 0) {
                chosen = 'NORMAL';
              } else if (adultLeft > 0) {
                chosen = 'ADULT_18';
              }
            } else {
              chosen = balancer.choosePreferredCategory({
                normal: normalLeft > 0,
                adult: adultLeft > 0,
              }, t);
            }

            if (chosen === 'NORMAL' && normalLeft > 0) {
              normalLeft--;
              slotTask[w] = { category: 'NORMAL', durationMs: normalMs, remaining: 1 };
              slotBusyUntil[w] = t + normalMs;
              balancer.acquireActive('NORMAL');
            } else if (chosen === 'ADULT_18' && adultLeft > 0) {
              adultLeft--;
              slotTask[w] = { category: 'ADULT_18', durationMs: adultMs, remaining: 1 };
              slotBusyUntil[w] = t + adultMs;
              balancer.acquireActive('ADULT_18');
            } else if (normalLeft > 0 || adultLeft > 0) {
              idleWorkerMs += 1_000;
            } else {
              idleWorkerMs += 1_000;
            }
          }
        }
      }
      return {
        normalRate: normalPub / opts.durationMin,
        adultRate: adultPub / opts.durationMin,
        totalRate: (normalPub + adultPub) / opts.durationMin,
        normalPub,
        adultPub,
        p0Pub,
        normalLeft,
        adultLeft,
        idleWorkerMs,
      };
    };

    // Baseline fails Adult 10/min on 9:1 skewed backlog
    const baseline = runDiscreteSim({
      mode: 'baseline', workers: 12, durationMin: 12, initialNormal: 5000, initialAdult: 5000,
    });
    expect(baseline.adultRate).toBeLessThan(10);

    // Scenario 1: High Normal + High Adult => >= 10 Normal/min AND >= 10 Adult/min, >= 20 total
    const balanced = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 12, initialNormal: 5000, initialAdult: 5000,
    });
    expect(balanced.normalRate).toBeGreaterThanOrEqual(10);
    expect(balanced.adultRate).toBeGreaterThanOrEqual(10);
    expect(balanced.totalRate).toBeGreaterThanOrEqual(20);
    expect(balanced.idleWorkerMs).toBe(0);

    // Scenario 2: High Normal + Low Adult (exhausts after 24 chapters) => full reallocation to Normal, 0 idle
    const normalHighAdultLow = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 10, initialNormal: 5000, initialAdult: 24,
    });
    expect(normalHighAdultLow.adultLeft).toBe(0);
    expect(normalHighAdultLow.normalRate).toBeGreaterThan(22);
    expect(normalHighAdultLow.idleWorkerMs).toBe(0);

    // Scenario 3: Low Normal + High Adult => full reallocation to Adult, 0 idle
    const normalLowAdultHigh = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 10, initialNormal: 24, initialAdult: 5000,
    });
    expect(normalLowAdultHigh.normalLeft).toBe(0);
    expect(normalLowAdultHigh.adultRate).toBeGreaterThan(22);
    expect(normalLowAdultHigh.idleWorkerMs).toBe(0);

    // Scenario 4: Low Normal + Low Adult => drains all available work without holding slots
    const bothLow = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 5, initialNormal: 6, initialAdult: 6,
    });
    expect(bothLow.normalLeft).toBe(0);
    expect(bothLow.adultLeft).toBe(0);

    // Scenario 5: Intense P0 arrivals always get claimed immediately without being blocked by P1 quota
    const p0Stress = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 10, initialNormal: 5000, initialAdult: 5000, p0EveryMs: 15_000,
    });
    expect(p0Stress.p0Pub).toBeGreaterThanOrEqual(75);

    // Scenario 6: Asymmetric speed (fast Normal 8s vs slower Adult 18s) STILL achieves >=10 each via deficit feedback
    const asymmetric = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 12, initialNormal: 5000, initialAdult: 5000,
      normalStepMs: 8_000, adultStepMs: 18_000,
    });
    expect(asymmetric.normalRate).toBeGreaterThanOrEqual(10);
    expect(asymmetric.adultRate).toBeGreaterThanOrEqual(10);
  });

  it('runtime claimNext performs work-conserving fallback between Normal and Adult pools while respecting exclusions', async () => {
    const rt: any = Object.create(ImporterLiteRuntime.prototype);
    rt.isRuntimeLeader = true;
    rt.manualProtectiveStop = { active: false };
    rt.idleClaimUntil = 0;
    rt.p1ClaimCounter = 0;
    rt.fairDemandImportPriority = null;
    rt.lastClaimFilteredByExclusions = false;
    rt.refreshP1FocusGroupNow = vi.fn().mockResolvedValue(undefined);
    rt.refreshSourceFairness = vi.fn().mockResolvedValue(false);
    rt.claimGate = { runExclusive: async (fn: any) => fn() };
    rt.config = { QUEUE_LEASE_DURATION_SECONDS: 300 };

    const balancer = rt.getCategoryBalancer() as DualCategoryThroughputBalancer;
    // Normal well above 10/min, Adult at 0 -> preferred should be ADULT_18 first!
    const now = Date.now();
    for (let i = 0; i < 65; i++) balancer.recordPublished('NORMAL', now - i * 1_000);

    const claimMock = vi.fn()
      // First claim targets ADULT_18 pool -> simulate empty adult pool right now
      .mockResolvedValueOnce(null)
      // Spillover immediately targets NORMAL pool -> returns Normal task
      .mockResolvedValueOnce({
        id: 't-normal-spillover',
        taskType: 'IMPORT_CHAPTER',
        priority: 'P1',
        workId: 'w-norm',
        workKey: 'norm-key-1',
        payload: { source: 'mangaflix', contentRating: 'GENERAL' },
      });

    rt.queue = {
      claim: claimMock,
      getP1FocusWorkKeys: () => ['norm-key-1', 'adult-key-1'],
      getP1CategoryFocusWorkKeys: (cat: string) => cat === 'ADULT_18' ? ['adult-key-1'] : ['norm-key-1'],
      getP1CategoryAvailability: () => ({ normal: true, adult: true }),
    };
    rt.executor = {
      getSaturatedFairSources: () => ['manhastro'],
      getHardSaturatedSources: () => [],
    };

    const claimed = await rt.claimNext('worker-1', false);
    expect(claimed?.id).toBe('t-normal-spillover');
    expect(claimMock).toHaveBeenCalledTimes(2);
    expect(claimMock.mock.calls[0][2]).toMatchObject({
      focusWorkKeys: ['adult-key-1'],
      preferFocus: true,
      excludedSources: ['manhastro'],
    });
    expect(claimMock.mock.calls[1][2]).toMatchObject({
      focusWorkKeys: ['norm-key-1'],
      preferFocus: true,
      excludedSources: ['manhastro'],
    });
  });

  it('LiteExecutor invokes onChapterPublished only on real publish success (never on failure)', async () => {
    const publishedEvents: Array<{ id: string; outcome: string }> = [];
    const queue: any = {
      publish: vi.fn()
        .mockResolvedValueOnce(true)
        .mockRejectedValueOnce(new Error('TRANSIENT_FAIL')),
      finish: vi.fn().mockResolvedValue(undefined),
    };
    const exec = new LiteExecutor({} as any, queue, {} as any, {} as any, 'importer', {} as any);
    exec.setOnChapterPublished((task, outcome) => {
      publishedEvents.push({ id: task.id, outcome });
    });

    const okTask: any = {
      id: 'pub-1',
      taskType: 'PUBLISH',
      priority: 'P1',
      workId: 'w-1',
      workKey: 'wk-1',
      payload: { chapterId: 'ch-1', mediaIds: ['m-1'] },
    };
    const failTask: any = {
      id: 'pub-2',
      taskType: 'PUBLISH',
      priority: 'P1',
      workId: 'w-2',
      workKey: 'wk-2',
      payload: { chapterId: 'ch-2', mediaIds: ['m-2'] },
    };

    await exec.publish(okTask, 'w1');
    await exec.publish(failTask, 'w1');

    expect(publishedEvents).toEqual([{ id: 'pub-1', outcome: 'PUBLISHED' }]);
    expect(queue.finish).toHaveBeenCalledTimes(1);
  });
});
