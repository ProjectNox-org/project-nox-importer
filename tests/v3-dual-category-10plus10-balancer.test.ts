import { describe, expect, it, vi } from 'vitest';
import {
  classifyPublicationCategory,
  classifyWorkAudience,
  DualCategoryThroughputBalancer,
} from '../src/lite/category-balancer.js';
import { LiteRepository } from '../src/lite/repository.js';
import { ImporterLiteRuntime } from '../src/lite/runtime.js';
import { LiteExecutor } from '../src/lite/executor.js';

describe('Dual-Category 10+10 Balancer & Canonical Classification (PR #1014 + PR #181 Parity)', () => {
  it('classifies inconsistent, ambiguous, missing, and adult-only source works identically to PR #181', () => {
    // Explicit DB ratings
    expect(classifyPublicationCategory({ contentRating: 'ADULT_18', ageRating: 18 })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'ADULT_18', ageRating: 12 })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 18 })).toBe('ADULT_18');

    // Inconsistent GENERAL (<18) works carrying explicit adult tags -> ADULT_18 (never counted as NORMAL)
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, tags: ['adulto-18', 'romance'] })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, tags: ['pornhwa'] })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, tags: ['hentai', 'acao'] })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, tags: ['doujinshi-hentai'] })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, tags: ['smut', 'futanari'] })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, tagNames: ['Adulto (+18)'] })).toBe('ADULT_18');

    // Inconsistent GENERAL (<18) works from ADULT_ONLY_SOURCES -> ADULT_18
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, source: 'zettahq' })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, source: 'hipercool' })).toBe('ADULT_18');
    expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, source: 'hentaihome' })).toBe('ADULT_18');

    // Ambiguous editorial tags must NOT be blindly promoted to ADULT_18
    for (const tag of ['seinen', 'yaoi', 'yuri', 'ecchi', 'harem', 'josei', 'maduro', 'doujinshi']) {
      expect(classifyPublicationCategory({ contentRating: 'GENERAL', ageRating: 12, tags: [tag] })).toBe('NORMAL');
      expect(classifyWorkAudience({ contentRating: 'GENERAL', ageRating: 12, tags: [tag] })).toBe('NORMAL');
    }

    // Missing / malformed metadata -> audience AMBIGUOUS, bucket NORMAL unless adult signal exists
    expect(classifyWorkAudience({ contentRating: null, ageRating: null })).toBe('AMBIGUOUS');
    expect(classifyWorkAudience({ contentRating: 'UNKNOWN_FLAG', ageRating: -5 })).toBe('AMBIGUOUS');
    expect(classifyPublicationCategory({ contentRating: null, ageRating: null })).toBe('NORMAL');
  });

  it('routes GENERAL works with explicit adult tags into ADULT_18 focus pool while keeping ambiguous GENERAL works in NORMAL', async () => {
    const mockDb = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('candidate_normal_works') && sql.includes('candidate_adult_works')) {
          const rows: any[] = [];
          const normalSources = ['mangaflix', 'taimumangas', 'brscans', 'montetai', 'pinkrosa'];
          for (let i = 0; i < 40; i++) {
            rows.push({
              work_key: `normal-work-${i}`,
              work_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
              runnable_sources: [normalSources[i % normalSources.length]],
              healthy_runnable_sources: [normalSources[i % normalSources.length]],
              has_recorded_routes: true,
              work_kind: 'MANGA',
              content_rating: 'GENERAL',
              age_rating: 12,
              genres: i % 2 === 0 ? ['acao', 'fantasia', 'seinen'] : ['romance', 'ecchi'],
              pub_chapter_count: 10,
              has_adult_only_source: false,
              remaining_chapters: 5,
              oldest_task_at: new Date(Date.now() - (120 - i) * 60_000),
            });
          }
          // Include inconsistent GENERAL/12 works with explicit adult tags (must route to ADULT_18!)
          rows.push({
            work_key: 'drift-general-adult-tag',
            work_id: '20000000-0000-4000-8000-000000000001',
            runnable_sources: ['manhastro'],
            healthy_runnable_sources: ['manhastro'],
            has_recorded_routes: true,
            work_kind: 'MANHWA',
            content_rating: 'GENERAL',
            age_rating: 12,
            genres: ['romance', 'adulto-18', 'pornhwa'],
            pub_chapter_count: 15,
            has_adult_only_source: false,
            remaining_chapters: 2,
            oldest_task_at: new Date(Date.now() - 3_600_000),
          });
          const adultSources = ['hanamiheaven', 'instahentai', 'mangaflix', 'hipercool', 'hentaihome'];
          for (let i = 0; i < 15; i++) {
            rows.push({
              work_key: `adult-work-${i}`,
              work_id: `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
              runnable_sources: [adultSources[i % adultSources.length]],
              healthy_runnable_sources: [adultSources[i % adultSources.length]],
              has_recorded_routes: true,
              work_kind: 'MANGA',
              content_rating: 'ADULT_18',
              age_rating: 18,
              genres: ['romance', 'hentai'],
              pub_chapter_count: 10,
              has_adult_only_source: false,
              remaining_chapters: 5,
              oldest_task_at: new Date(Date.now() - (60 - i) * 60_000),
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
    expect(normalPool.every((k) => k.startsWith('normal-work-'))).toBe(true);
    expect(normalPool).not.toContain('drift-general-adult-tag');
    expect(adultPool).toContain('drift-general-adult-tag');
    expect(repo.getWorkCategoryHint('drift-general-adult-tag')).toBe('ADULT_18');
  });

  it('resolveTaskCategory queries DB tags when payload only says GENERAL so inconsistent works are never counted NORMAL', async () => {
    const dbQuery = vi.fn().mockResolvedValueOnce({
      rows: [{
        content_rating: 'GENERAL',
        age_rating: 12,
        tag_slugs: ['romance', 'adulto-18'],
        tag_names: ['Romance', 'Adulto (+18)'],
        has_adult_only_source: false,
      }],
    });
    const repo = new LiteRepository({ query: dbQuery } as any);

    const cat = await repo.resolveTaskCategory({
      workId: '20000000-0000-4000-8000-000000000099',
      workKey: 'work:20000000-0000-4000-8000-000000000099',
      payload: { source: 'manhastro', contentRating: 'GENERAL', ageRating: 12 },
    });
    expect(cat).toBe('ADULT_18');
    expect(dbQuery).toHaveBeenCalledTimes(1);
    expect(repo.getWorkCategoryHint('work:20000000-0000-4000-8000-000000000099')).toBe('ADULT_18');
  });

  it('allocates lagging category during catch-up, removes caps above target, and spills over with 0 idle', () => {
    const balancer = new DualCategoryThroughputBalancer({ targetPerCategoryPerMin: 10 });
    const now = 1_000_000;

    for (let i = 0; i < 70; i++) balancer.recordPublished('NORMAL', now - i * 4_000);
    for (let i = 0; i < 10; i++) balancer.recordPublished('ADULT_18', now - i * 25_000);

    expect(balancer.choosePreferredCategory({ normal: true, adult: true }, now)).toBe('ADULT_18');
    expect(balancer.choosePreferredCategory({ normal: true, adult: false }, now)).toBe('NORMAL');
    expect(balancer.choosePreferredCategory({ normal: false, adult: true }, now)).toBe('ADULT_18');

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
      const normalMs = opts.normalStepMs ?? 24_000;
      const adultMs = opts.adultStepMs ?? 24_000;

      const slotBusyUntil = new Array<number>(opts.workers).fill(0);
      const slotTask = new Array<SimWork | null>(opts.workers).fill(null);
      let normalPub = 0;
      let adultPub = 0;
      let p0Pub = 0;
      let idleWorkerMs = 0;
      const totalMs = opts.durationMin * 60_000;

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
              p0Pending--;
              p0Pub++;
              chosen = p0Pub % 2 === 0 ? 'NORMAL' : 'ADULT_18';
              slotTask[w] = { category: chosen, durationMs: 12_000, remaining: 1 };
              slotBusyUntil[w] = t + 12_000;
              balancer.acquireActive(chosen);
              continue;
            }
            if (opts.mode === 'baseline') {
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

    const baseline = runDiscreteSim({
      mode: 'baseline', workers: 12, durationMin: 12, initialNormal: 5000, initialAdult: 5000,
    });
    expect(baseline.adultRate).toBeLessThan(10);

    const balanced = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 12, initialNormal: 5000, initialAdult: 5000,
    });
    expect(balanced.normalRate).toBeGreaterThanOrEqual(10);
    expect(balanced.adultRate).toBeGreaterThanOrEqual(10);
    expect(balanced.totalRate).toBeGreaterThanOrEqual(20);
    expect(balanced.idleWorkerMs).toBe(0);

    const normalHighAdultLow = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 10, initialNormal: 5000, initialAdult: 24,
    });
    expect(normalHighAdultLow.adultLeft).toBe(0);
    expect(normalHighAdultLow.normalRate).toBeGreaterThan(22);
    expect(normalHighAdultLow.idleWorkerMs).toBe(0);

    const normalLowAdultHigh = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 10, initialNormal: 24, initialAdult: 5000,
    });
    expect(normalLowAdultHigh.normalLeft).toBe(0);
    expect(normalLowAdultHigh.adultRate).toBeGreaterThan(22);
    expect(normalLowAdultHigh.idleWorkerMs).toBe(0);

    const bothLow = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 5, initialNormal: 6, initialAdult: 6,
    });
    expect(bothLow.normalLeft).toBe(0);
    expect(bothLow.adultLeft).toBe(0);

    const p0Stress = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 10, initialNormal: 5000, initialAdult: 5000, p0EveryMs: 15_000,
    });
    expect(p0Stress.p0Pub).toBeGreaterThanOrEqual(75);

    const asymmetric = runDiscreteSim({
      mode: 'balancer', workers: 12, durationMin: 12, initialNormal: 5000, initialAdult: 5000,
      normalStepMs: 8_000, adultStepMs: 18_000,
    });
    expect(asymmetric.normalRate).toBeGreaterThanOrEqual(10);
    expect(asymmetric.adultRate).toBeGreaterThanOrEqual(10);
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

  it('reacts immediately within 1m when one category dips below 1m floor even while 5m rate is still surplus', () => {
    const balancer = new DualCategoryThroughputBalancer({ targetPerCategoryPerMin: 10 });
    const now = 2_000_000;

    // 5m rate looks high for NORMAL (60 in prior minutes -> 12/min), while in the current 1m window NORMAL=3 and ADULT_18=14
    for (let i = 0; i < 60; i++) balancer.recordPublished('NORMAL', now - 90_000 - i * 3_000);
    for (let i = 0; i < 3; i++) balancer.recordPublished('NORMAL', now - 10_000 - i * 5_000);
    for (let i = 0; i < 14; i++) balancer.recordPublished('ADULT_18', now - 5_000 - i * 3_000);

    expect(balancer.choosePreferredCategory({ normal: true, adult: true }, now)).toBe('NORMAL');

    // Symmetric check: ADULT_18 dips in current 1m window (ADULT=4, NORMAL=15) -> immediate ADULT_18 preference
    const balancer2 = new DualCategoryThroughputBalancer({ targetPerCategoryPerMin: 10 });
    for (let i = 0; i < 55; i++) balancer2.recordPublished('ADULT_18', now - 95_000 - i * 3_000);
    for (let i = 0; i < 4; i++) balancer2.recordPublished('ADULT_18', now - 10_000 - i * 5_000);
    for (let i = 0; i < 15; i++) balancer2.recordPublished('NORMAL', now - 5_000 - i * 3_000);

    expect(balancer2.choosePreferredCategory({ normal: true, adult: true }, now)).toBe('ADULT_18');
  });

  it('prevents adult active worker share from collapsing below floor when 1m margin is tight', () => {
    const balancer = new DualCategoryThroughputBalancer({ targetPerCategoryPerMin: 10 });
    const now = 3_000_000;

    for (let i = 0; i < 16; i++) balancer.recordPublished('NORMAL', now - i * 3_000);
    for (let i = 0; i < 15; i++) balancer.recordPublished('ADULT_18', now - i * 3_500);
    for (let i = 0; i < 17; i++) balancer.acquireActive('NORMAL');
    for (let i = 0; i < 7; i++) balancer.acquireActive('ADULT_18');

    expect(balancer.choosePreferredCategory({ normal: true, adult: true }, now)).toBe('ADULT_18');
  });
});
