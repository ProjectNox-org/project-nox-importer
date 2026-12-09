-- Migration: Prioritize fresh P0 (attempts=0) over retried P0 backlog and heal poisoned adaptive source limits.

DO $outer$
BEGIN
  IF to_regclass('public.importer_lite_tasks') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS importer_lite_tasks_p1_recovery_ready_idx
      ON public.importer_lite_tasks (work_key, updated_at ASC)
      WHERE state = 'READY'
        AND priority = 2
        AND monitoring = false
        AND (checkpoint ? 'manualRecoveryRunId' OR checkpoint ? 'recoveryAttempts');

    EXECUTE $claim_fn$
      CREATE OR REPLACE FUNCTION public.importer_lite_claim_task_focused(
        p_worker_id text,
        p_lease interval,
        p_focus_work_keys text[],
        p_prefer_focus boolean,
        p_excluded_sources text[],
        p_chapters_only boolean,
        p_strict_focus boolean DEFAULT false,
        p_require_p1a boolean DEFAULT false,
        p_preferred_category text DEFAULT NULL::text
      ) RETURNS SETOF public.importer_lite_tasks
          LANGUAGE plpgsql SECURITY DEFINER
          SET search_path TO 'public', 'pg_temp'
          AS $fn$
      DECLARE
        v_now timestamptz := now();
        v_retry_cutoff timestamptz := v_now - interval '15 minutes';
        v_refresh_budget int := 2;
        v_pass int;
        v_candidate_keys text[];
        v_work_key text;
        v_task_id uuid;
        v_task_type text;
        v_task_priority smallint;
        v_task_work_id uuid;
        v_task_chapter_key text;
        v_presentable boolean := false;
        v_has_focus boolean := p_focus_work_keys IS NOT NULL AND cardinality(p_focus_work_keys) > 0;
        v_has_excluded boolean := p_excluded_sources IS NOT NULL AND cardinality(p_excluded_sources) > 0;
        v_pref_cat text := CASE
          WHEN UPPER(NULLIF(BTRIM(COALESCE(p_preferred_category, '')), '')) IN ('NORMAL', 'ADULT_18')
            THEN UPPER(NULLIF(BTRIM(COALESCE(p_preferred_category, '')), ''))
          ELSE NULL
        END;
        v_pref_is_adult boolean := (
          CASE
            WHEN UPPER(NULLIF(BTRIM(COALESCE(p_preferred_category, '')), '')) = 'ADULT_18' THEN true
            ELSE false
          END
        );
        v_has_executable_p1 boolean := false;
        v_running_p0 int := 0;
        v_running_staff int := 0;
        v_staff_sort_priority smallint := 1;
        v_fallback_task_id uuid := NULL;
        v_fallback_work_key text := NULL;
        v_has_confirmed boolean := false;
        v_has_enabled_route boolean := false;
        v_has_runnable_route boolean := false;
        v_has_unexcluded_runnable_route boolean := false;
        v_excluded_skips int := 0;
        v_runnable_sources text[] := '{}'::text[];
      BEGIN
        SELECT EXISTS (
          SELECT 1
          FROM public.importer_lite_tasks p1
          WHERE p1.priority = 2
            AND p1.monitoring = false
            AND p1.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
            AND (
              (p1.state = 'READY' AND p1.next_run_at <= v_now)
              OR (p1.state = 'RUNNING' AND (p1.lease_until IS NULL OR p1.lease_until > v_now))
            )
        ) INTO v_has_executable_p1;

        SELECT
          count(*) FILTER (WHERE priority = 0)::int,
          count(*) FILTER (WHERE priority = 1)::int
        INTO v_running_p0, v_running_staff
        FROM public.importer_lite_tasks
        WHERE state = 'RUNNING'
          AND priority IN (0, 1)
          AND task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
          AND (lease_until IS NULL OR lease_until > v_now);

        v_staff_sort_priority := CASE
          WHEN v_running_staff = 0 AND v_running_p0 >= 1 THEN -1::smallint
          ELSE 1::smallint
        END;

        SELECT COALESCE(array_agg(src.id), '{}'::text[])
        INTO v_runnable_sources
        FROM public.importer_sources src
        LEFT JOIN public.importer_lite_source_health sh ON sh.source = src.id
        WHERE src.enabled = true
          AND COALESCE(src.status, 'ACTIVE') <> 'DISABLED'
          AND COALESCE(src.chapter_ingestion_enabled, true) = true
          AND (src.cooldown_until IS NULL OR src.cooldown_until <= v_now)
          AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
          AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
          AND (
            COALESCE(sh.consecutive_failures, 0) < 4
            OR (COALESCE(sh.consecutive_failures, 0) < 20 AND sh.cooldown_until IS NOT NULL AND sh.cooldown_until <= v_now)
          )
          AND (NOT v_has_excluded OR NOT (src.id = ANY(p_excluded_sources)));

        FOR v_pass IN 1..3 LOOP
          v_fallback_task_id := NULL;
          v_fallback_work_key := NULL;
          v_excluded_skips := 0;
          v_candidate_keys := NULL;

          IF v_pass = 1 THEN
            IF v_pref_cat IS NOT NULL THEN
              WITH staff_urgent AS MATERIALIZED (
                SELECT rw.work_key, v_staff_sort_priority AS priority, LEAST(rw.operation_rank, 1::smallint) AS operation_rank,
                  0 AS is_p1b, 0 AS focus_rank, 0 AS cat_rank, rw.last_claimed_at, rw.next_run_at
                FROM (
                  SELECT DISTINCT t_staff.work_key
                  FROM public.importer_lite_tasks t_staff
                  WHERE t_staff.state = 'READY'
                    AND t_staff.priority = 1
                    AND t_staff.monitoring = false
                    AND t_staff.next_run_at <= v_now
                    AND (NOT COALESCE(p_chapters_only, false) OR t_staff.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                ) std
                JOIN public.importer_lite_ready_works rw ON rw.work_key = std.work_key
                WHERE NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key
                      AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                      AND active_work.state = 'RUNNING'
                  )
                  AND (
                    rw.work_key NOT LIKE 'work:%'
                    OR EXISTS (
                      SELECT 1 FROM public.importer_lite_tasks stt
                      WHERE stt.work_key = rw.work_key
                        AND stt.state = 'READY'
                        AND stt.priority = 1
                        AND stt.monitoring = false
                        AND stt.next_run_at <= v_now
                        AND (NOT COALESCE(p_chapters_only, false) OR stt.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                        AND (
                          stt.task_type NOT IN ('IMPORT_CHAPTER')
                          OR EXISTS (
                            SELECT 1 FROM public.importer_lite_chapter_sources cs
                            JOIN public.importer_sources src ON src.id = cs.source
                            LEFT JOIN public.importer_lite_source_health sh ON sh.source = cs.source
                            WHERE cs.work_id = stt.work_id
                              AND cs.canonical_chapter_key = stt.chapter_key
                              AND cs.confirmed = true
                              AND COALESCE(cs.has_chapter, true) = true
                              AND src.enabled = true
                              AND COALESCE(src.status, 'ACTIVE') <> 'DISABLED'
                              AND COALESCE(src.chapter_ingestion_enabled, true) = true
                              AND (src.cooldown_until IS NULL OR src.cooldown_until <= v_now)
                              AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                              AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
                              AND (
                                COALESCE(sh.consecutive_failures, 0) < 4
                                OR (COALESCE(sh.consecutive_failures, 0) < 20 AND sh.cooldown_until IS NOT NULL AND sh.cooldown_until <= v_now)
                              )
                              AND (NOT v_has_excluded OR NOT (cs.source = ANY(p_excluded_sources)))
                          )
                        )
                    )
                  )
                ORDER BY (
                  SELECT COALESCE(MIN(t1.attempts), 0)
                  FROM public.importer_lite_tasks t1
                  WHERE t1.work_key = rw.work_key AND t1.state = 'READY' AND t1.priority = 1
                    AND (NOT COALESCE(p_chapters_only, false) OR t1.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                ) ASC, rw.operation_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 8
              ), p0_urgent AS MATERIALIZED (
                SELECT rw.work_key,
                  CASE WHEN p0d.has_fresh_p0 THEN 0::smallint ELSE 2::smallint END AS priority,
                  CASE WHEN p0d.has_fresh_p0 THEN LEAST(rw.operation_rank, 1::smallint) ELSE 1::smallint END AS operation_rank,
                  0 AS is_p1b,
                  CASE WHEN p0d.has_fresh_p0 THEN 0 ELSE 500 END AS focus_rank,
                  0 AS cat_rank, rw.last_claimed_at, rw.next_run_at
                FROM (
                  SELECT t_p0.work_key, bool_or(t_p0.attempts = 0) AS has_fresh_p0
                  FROM public.importer_lite_tasks t_p0
                  WHERE t_p0.state = 'READY'
                    AND t_p0.priority = 0
                    AND t_p0.monitoring = false
                    AND t_p0.next_run_at <= v_now
                    AND (NOT COALESCE(p_chapters_only, false) OR t_p0.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                  GROUP BY t_p0.work_key
                ) p0d
                JOIN public.importer_lite_ready_works rw ON rw.work_key = p0d.work_key
                WHERE NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key
                      AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                      AND active_work.state = 'RUNNING'
                  )
                  AND (
                    rw.work_key NOT LIKE 'work:%'
                    OR EXISTS (
                      SELECT 1 FROM public.importer_lite_tasks p0t
                      WHERE p0t.work_key = rw.work_key
                        AND p0t.state = 'READY'
                        AND p0t.priority = 0
                        AND p0t.monitoring = false
                        AND p0t.next_run_at <= v_now
                        AND (NOT COALESCE(p_chapters_only, false) OR p0t.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                        AND (
                          p0t.task_type NOT IN ('IMPORT_CHAPTER')
                          OR EXISTS (
                            SELECT 1 FROM public.importer_lite_chapter_sources cs
                            JOIN public.importer_sources src ON src.id = cs.source
                            LEFT JOIN public.importer_lite_source_health sh ON sh.source = cs.source
                            WHERE cs.work_id = p0t.work_id
                              AND cs.canonical_chapter_key = p0t.chapter_key
                              AND cs.confirmed = true
                              AND COALESCE(cs.has_chapter, true) = true
                              AND src.enabled = true
                              AND COALESCE(src.status, 'ACTIVE') <> 'DISABLED'
                              AND COALESCE(src.chapter_ingestion_enabled, true) = true
                              AND (src.cooldown_until IS NULL OR src.cooldown_until <= v_now)
                              AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                              AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
                              AND (
                                COALESCE(sh.consecutive_failures, 0) < 4
                                OR (COALESCE(sh.consecutive_failures, 0) < 20 AND sh.cooldown_until IS NOT NULL AND sh.cooldown_until <= v_now)
                              )
                              AND (NOT v_has_excluded OR NOT (cs.source = ANY(p_excluded_sources)))
                              AND (
                                SELECT count(*)
                                FROM public.importer_lite_tasks r0
                                JOIN public.importer_lite_chapter_sources cs0
                                  ON cs0.work_id = r0.work_id
                                 AND cs0.canonical_chapter_key = r0.chapter_key
                                 AND cs0.confirmed = true
                                WHERE r0.state = 'RUNNING'
                                  AND r0.priority < 2
                                  AND r0.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                                  AND cs0.source = cs.source
                              ) < (CASE WHEN cs.source IN ('mundohentai', 'hentaiteca', 'tiamanhwa', 'manhastro') THEN 1 ELSE 2 END)
                          )
                        )
                    )
                  )
                ORDER BY p0d.has_fresh_p0 DESC, (
                  SELECT COALESCE(MIN(t0.attempts), 0)
                  FROM public.importer_lite_tasks t0
                  WHERE t0.work_key = rw.work_key AND t0.state = 'READY' AND t0.priority = 0
                    AND (NOT COALESCE(p_chapters_only, false) OR t0.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                ) ASC, rw.operation_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 24
              ), p1_recovery_pref AS MATERIALIZED (
                SELECT rw.work_key, rw.priority, rw.operation_rank,
                  0 AS is_p1b,
                  -1 AS focus_rank,
                  CASE WHEN rw.is_adult = v_pref_is_adult THEN 0 ELSE 1 END AS cat_rank,
                  rw.last_claimed_at, rw.next_run_at
                FROM (
                  SELECT DISTINCT rec_t.work_key
                  FROM public.importer_lite_tasks rec_t
                  WHERE rec_t.state = 'READY'
                    AND rec_t.priority = 2
                    AND rec_t.monitoring = false
                    AND (rec_t.checkpoint ? 'manualRecoveryRunId' OR rec_t.checkpoint ? 'recoveryAttempts')
                    AND rec_t.next_run_at <= v_now
                    AND (NOT COALESCE(p_chapters_only, false) OR rec_t.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                ) rt_w
                JOIN public.importer_lite_ready_works rw ON rw.work_key = rt_w.work_key
                WHERE rw.priority = 2
                  AND rw.operation_rank <= 1
                  AND rw.work_key LIKE 'work:%'
                  AND rw.next_run_at <= v_now
                  AND EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks rt
                    LEFT JOIN public.importer_lite_chapter_sources rcs
                      ON rt.task_type = 'IMPORT_CHAPTER'
                     AND rcs.work_id = rt.work_id AND rcs.canonical_chapter_key = rt.chapter_key
                     AND rcs.confirmed = true AND COALESCE(rcs.has_chapter, true) = true
                    WHERE rt.work_key = rw.work_key
                      AND rt.state = 'READY' AND rt.priority = 2 AND rt.monitoring = false
                      AND rt.next_run_at <= v_now
                      AND (rt.checkpoint ? 'manualRecoveryRunId' OR rt.checkpoint ? 'recoveryAttempts')
                      AND (
                        rt.task_type <> 'IMPORT_CHAPTER'
                        OR (rcs.source = ANY(v_runnable_sources) AND (NOT v_has_excluded OR NOT (rcs.source = ANY(p_excluded_sources))))
                      )
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND active_work.state = 'RUNNING'
                  )
                ORDER BY rw.operation_rank ASC, cat_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 24
              ), p1_focus_pref AS MATERIALIZED (
                SELECT rw.work_key, rw.priority, rw.operation_rank,
                  CASE WHEN EXISTS (
                    SELECT 1 FROM public.chapters pub_c WHERE pub_c.work_id = NULLIF(substring(rw.work_key from 6), '')::uuid AND pub_c.published_at IS NOT NULL
                  ) THEN 0 ELSE 1 END AS is_p1b,
                  CASE
                    WHEN rw.operation_rank = 1 THEN
                      CASE WHEN COALESCE(p_prefer_focus, true) THEN COALESCE(array_position(p_focus_work_keys, rw.work_key), 9999) ELSE 9999 END
                    ELSE 0
                  END AS focus_rank,
                  0 AS cat_rank,
                  rw.last_claimed_at, rw.next_run_at
                FROM public.importer_lite_ready_works rw
                WHERE v_has_focus
                  AND rw.work_key = ANY(p_focus_work_keys)
                  AND rw.priority = 2
                  AND rw.operation_rank <= 1
                  AND (v_pref_cat IS NULL OR rw.is_adult = v_pref_is_adult)
                  AND rw.work_key LIKE 'work:%'
                  AND rw.next_run_at <= v_now
                  AND (
                    NOT EXISTS (SELECT 1 FROM public.importer_work_lifecycle lc WHERE lc.work_id = NULLIF(substring(rw.work_key from 6), '')::uuid AND lc.p1_completed = true)
                    OR EXISTS (
                      SELECT 1 FROM public.importer_lite_tasks rt_rec
                      WHERE rt_rec.work_key = rw.work_key AND rt_rec.state = 'READY'
                        AND (rt_rec.checkpoint ? 'autoRecoveryRounds' OR rt_rec.checkpoint ? 'manualRecoveryRunId' OR rt_rec.payload ? 'orphanRecovery')
                    )
                  )
                  AND (NOT COALESCE(p_require_p1a, false) OR EXISTS (SELECT 1 FROM public.chapters pub_c WHERE pub_c.work_id = NULLIF(substring(rw.work_key from 6), '')::uuid AND pub_c.published_at IS NOT NULL))
                  AND EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks rt
                    JOIN public.importer_lite_chapter_sources rcs
                      ON rcs.work_id = rt.work_id AND rcs.canonical_chapter_key = rt.chapter_key
                     AND rcs.confirmed = true AND COALESCE(rcs.has_chapter, true) = true
                    WHERE rt.work_key = rw.work_key
                      AND rt.state = 'READY' AND rt.priority = 2 AND rt.monitoring = false
                      AND rt.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                      AND (v_pref_cat IS NULL OR rcs.source = ANY(v_runnable_sources))
                      AND (NOT v_has_excluded OR NOT (rcs.source = ANY(p_excluded_sources)))
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND active_work.state = 'RUNNING'
                  )
                ORDER BY rw.operation_rank ASC, focus_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 48
              )
              SELECT array_agg(cand.work_key) INTO v_candidate_keys
              FROM (
                SELECT u.work_key
                FROM (
                  SELECT work_key, priority, operation_rank, is_p1b, focus_rank, cat_rank, last_claimed_at, next_run_at FROM staff_urgent
                  UNION ALL
                  SELECT work_key, priority, operation_rank, is_p1b, focus_rank, cat_rank, last_claimed_at, next_run_at FROM p0_urgent
                  UNION ALL
                  SELECT work_key, priority, operation_rank, is_p1b, focus_rank, cat_rank, last_claimed_at, next_run_at FROM (
                    SELECT DISTINCT ON (work_key) work_key, priority, operation_rank, is_p1b, focus_rank, cat_rank, last_claimed_at, next_run_at
                    FROM (
                      SELECT * FROM p1_recovery_pref
                      UNION ALL
                      SELECT * FROM p1_focus_pref
                    ) p1_pref_merged
                    ORDER BY work_key, focus_rank ASC, cat_rank ASC, last_claimed_at ASC NULLS FIRST
                  ) p1_pref_dedup
                ) u
                ORDER BY u.priority ASC, u.operation_rank ASC, u.is_p1b ASC, (CASE WHEN u.focus_rank < 0 THEN 0 ELSE 1 END) ASC, u.cat_rank ASC, u.focus_rank ASC, u.last_claimed_at ASC NULLS FIRST, u.next_run_at ASC, u.work_key ASC
                LIMIT 48
              ) cand;
            ELSE
              WITH staff_urgent AS MATERIALIZED (
                SELECT rw.work_key, v_staff_sort_priority AS priority, LEAST(rw.operation_rank, 1::smallint) AS operation_rank,
                  0 AS is_p1b, 0 AS focus_rank, 0 AS cat_rank, rw.last_claimed_at, rw.next_run_at
                FROM (
                  SELECT DISTINCT t_staff.work_key
                  FROM public.importer_lite_tasks t_staff
                  WHERE t_staff.state = 'READY'
                    AND t_staff.priority = 1
                    AND t_staff.monitoring = false
                    AND t_staff.next_run_at <= v_now
                    AND (NOT COALESCE(p_chapters_only, false) OR t_staff.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                ) std
                JOIN public.importer_lite_ready_works rw ON rw.work_key = std.work_key
                WHERE NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key
                      AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                      AND active_work.state = 'RUNNING'
                  )
                  AND (
                    rw.work_key NOT LIKE 'work:%'
                    OR EXISTS (
                      SELECT 1 FROM public.importer_lite_tasks stt
                      WHERE stt.work_key = rw.work_key
                        AND stt.state = 'READY'
                        AND stt.priority = 1
                        AND stt.monitoring = false
                        AND stt.next_run_at <= v_now
                        AND (NOT COALESCE(p_chapters_only, false) OR stt.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                        AND (
                          stt.task_type NOT IN ('IMPORT_CHAPTER')
                          OR EXISTS (
                            SELECT 1 FROM public.importer_lite_chapter_sources cs
                            JOIN public.importer_sources src ON src.id = cs.source
                            LEFT JOIN public.importer_lite_source_health sh ON sh.source = cs.source
                            WHERE cs.work_id = stt.work_id
                              AND cs.canonical_chapter_key = stt.chapter_key
                              AND cs.confirmed = true
                              AND COALESCE(cs.has_chapter, true) = true
                              AND src.enabled = true
                              AND COALESCE(src.status, 'ACTIVE') <> 'DISABLED'
                              AND COALESCE(src.chapter_ingestion_enabled, true) = true
                              AND (src.cooldown_until IS NULL OR src.cooldown_until <= v_now)
                              AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                              AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
                              AND (
                                COALESCE(sh.consecutive_failures, 0) < 4
                                OR (COALESCE(sh.consecutive_failures, 0) < 20 AND sh.cooldown_until IS NOT NULL AND sh.cooldown_until <= v_now)
                              )
                              AND (NOT v_has_excluded OR NOT (cs.source = ANY(p_excluded_sources)))
                          )
                        )
                    )
                  )
                ORDER BY (
                  SELECT COALESCE(MIN(t1.attempts), 0)
                  FROM public.importer_lite_tasks t1
                  WHERE t1.work_key = rw.work_key AND t1.state = 'READY' AND t1.priority = 1
                    AND (NOT COALESCE(p_chapters_only, false) OR t1.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                ) ASC, rw.operation_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 8
              ), p0_urgent AS MATERIALIZED (
                SELECT rw.work_key,
                  CASE WHEN p0d.has_fresh_p0 THEN 0::smallint ELSE 2::smallint END AS priority,
                  CASE WHEN p0d.has_fresh_p0 THEN LEAST(rw.operation_rank, 1::smallint) ELSE 1::smallint END AS operation_rank,
                  0 AS is_p1b,
                  CASE WHEN p0d.has_fresh_p0 THEN 0 ELSE 500 END AS focus_rank,
                  0 AS cat_rank, rw.last_claimed_at, rw.next_run_at
                FROM (
                  SELECT t_p0.work_key, bool_or(t_p0.attempts = 0) AS has_fresh_p0
                  FROM public.importer_lite_tasks t_p0
                  WHERE t_p0.state = 'READY'
                    AND t_p0.priority = 0
                    AND t_p0.monitoring = false
                    AND t_p0.next_run_at <= v_now
                    AND (NOT COALESCE(p_chapters_only, false) OR t_p0.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                  GROUP BY t_p0.work_key
                ) p0d
                JOIN public.importer_lite_ready_works rw ON rw.work_key = p0d.work_key
                WHERE NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key
                      AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                      AND active_work.state = 'RUNNING'
                  )
                  AND (
                    rw.work_key NOT LIKE 'work:%'
                    OR EXISTS (
                      SELECT 1 FROM public.importer_lite_tasks p0t
                      WHERE p0t.work_key = rw.work_key
                        AND p0t.state = 'READY'
                        AND p0t.priority = 0
                        AND p0t.monitoring = false
                        AND p0t.next_run_at <= v_now
                        AND (NOT COALESCE(p_chapters_only, false) OR p0t.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                        AND (
                          p0t.task_type NOT IN ('IMPORT_CHAPTER')
                          OR EXISTS (
                            SELECT 1 FROM public.importer_lite_chapter_sources cs
                            JOIN public.importer_sources src ON src.id = cs.source
                            LEFT JOIN public.importer_lite_source_health sh ON sh.source = cs.source
                            WHERE cs.work_id = p0t.work_id
                              AND cs.canonical_chapter_key = p0t.chapter_key
                              AND cs.confirmed = true
                              AND COALESCE(cs.has_chapter, true) = true
                              AND src.enabled = true
                              AND COALESCE(src.status, 'ACTIVE') <> 'DISABLED'
                              AND COALESCE(src.chapter_ingestion_enabled, true) = true
                              AND (src.cooldown_until IS NULL OR src.cooldown_until <= v_now)
                              AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                              AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
                              AND (
                                COALESCE(sh.consecutive_failures, 0) < 4
                                OR (COALESCE(sh.consecutive_failures, 0) < 20 AND sh.cooldown_until IS NOT NULL AND sh.cooldown_until <= v_now)
                              )
                              AND (NOT v_has_excluded OR NOT (cs.source = ANY(p_excluded_sources)))
                              AND (
                                SELECT count(*)
                                FROM public.importer_lite_tasks r0
                                JOIN public.importer_lite_chapter_sources cs0
                                  ON cs0.work_id = r0.work_id
                                 AND cs0.canonical_chapter_key = r0.chapter_key
                                 AND cs0.confirmed = true
                                WHERE r0.state = 'RUNNING'
                                  AND r0.priority < 2
                                  AND r0.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                                  AND cs0.source = cs.source
                              ) < (CASE WHEN cs.source IN ('mundohentai', 'hentaiteca', 'tiamanhwa', 'manhastro') THEN 1 ELSE 2 END)
                          )
                        )
                    )
                  )
                ORDER BY p0d.has_fresh_p0 DESC, (
                  SELECT COALESCE(MIN(t0.attempts), 0)
                  FROM public.importer_lite_tasks t0
                  WHERE t0.work_key = rw.work_key AND t0.state = 'READY' AND t0.priority = 0
                    AND (NOT COALESCE(p_chapters_only, false) OR t0.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                ) ASC, rw.operation_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 24
              ), p1_general_recovery_horizon AS MATERIALIZED (
                SELECT rw.work_key, rw.priority, rw.operation_rank, -1 AS focus_rank, rw.last_claimed_at, rw.next_run_at
                FROM (
                  SELECT DISTINCT rec_t.work_key
                  FROM public.importer_lite_tasks rec_t
                  WHERE rec_t.state = 'READY'
                    AND rec_t.priority = 2
                    AND rec_t.monitoring = false
                    AND (rec_t.checkpoint ? 'manualRecoveryRunId' OR rec_t.checkpoint ? 'recoveryAttempts')
                    AND rec_t.next_run_at <= v_now
                    AND (NOT COALESCE(p_chapters_only, false) OR rec_t.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
                ) rt_w
                JOIN public.importer_lite_ready_works rw ON rw.work_key = rt_w.work_key
                WHERE rw.priority = 2
                  AND rw.operation_rank <= 1
                  AND rw.next_run_at <= v_now
                  AND EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks rt
                    LEFT JOIN public.importer_lite_chapter_sources rcs
                      ON rt.task_type = 'IMPORT_CHAPTER'
                     AND rcs.work_id = rt.work_id AND rcs.canonical_chapter_key = rt.chapter_key
                     AND rcs.confirmed = true AND COALESCE(rcs.has_chapter, true) = true
                    WHERE rt.work_key = rw.work_key
                      AND rt.state = 'READY' AND rt.priority = 2 AND rt.monitoring = false
                      AND rt.next_run_at <= v_now
                      AND (rt.checkpoint ? 'manualRecoveryRunId' OR rt.checkpoint ? 'recoveryAttempts')
                      AND (
                        rt.task_type <> 'IMPORT_CHAPTER'
                        OR (rcs.source = ANY(v_runnable_sources) AND (NOT v_has_excluded OR NOT (rcs.source = ANY(p_excluded_sources))))
                      )
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND active_work.state = 'RUNNING'
                  )
                ORDER BY rw.operation_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 24
              ), p1_general_focus_horizon AS MATERIALIZED (
                SELECT rw.work_key, rw.priority, rw.operation_rank,
                  CASE
                    WHEN rw.operation_rank = 1 THEN
                      CASE WHEN COALESCE(p_prefer_focus, true) THEN COALESCE(array_position(p_focus_work_keys, rw.work_key), 9999) ELSE 9999 END
                    ELSE 0
                  END AS focus_rank,
                  rw.last_claimed_at, rw.next_run_at
                FROM public.importer_lite_ready_works rw
                WHERE v_has_focus
                  AND COALESCE(p_prefer_focus, true)
                  AND rw.work_key = ANY(p_focus_work_keys)
                  AND rw.priority = 2
                  AND rw.operation_rank <= 1
                  AND rw.next_run_at <= v_now
                  AND (
                    rw.work_key NOT LIKE 'work:%'
                    OR NOT EXISTS (SELECT 1 FROM public.importer_work_lifecycle lc WHERE lc.work_id = NULLIF(substring(rw.work_key from 6), '')::uuid AND lc.p1_completed = true)
                    OR EXISTS (
                      SELECT 1 FROM public.importer_lite_tasks rt_rec
                      WHERE rt_rec.work_key = rw.work_key AND rt_rec.state = 'READY'
                        AND (rt_rec.checkpoint ? 'autoRecoveryRounds' OR rt_rec.checkpoint ? 'manualRecoveryRunId' OR rt_rec.payload ? 'orphanRecovery')
                    )
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND active_work.state = 'RUNNING'
                  )
                ORDER BY rw.operation_rank ASC, focus_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 32
              ), p1_general_publish_horizon AS MATERIALIZED (
                SELECT rw.work_key, rw.priority, rw.operation_rank, 0 AS focus_rank, rw.last_claimed_at, rw.next_run_at
                FROM public.importer_lite_ready_works rw
                WHERE NOT (COALESCE(p_strict_focus, false) AND v_has_focus)
                  AND rw.priority = 2
                  AND rw.operation_rank = 0
                  AND rw.next_run_at <= v_now
                  AND NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND active_work.state = 'RUNNING'
                  )
                ORDER BY rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 16
              ), p1_general_tail_horizon AS MATERIALIZED (
                SELECT rw.work_key, rw.priority, rw.operation_rank,
                  CASE WHEN v_has_focus AND rw.work_key = ANY(p_focus_work_keys) THEN 9999 ELSE 999 END AS focus_rank,
                  rw.last_claimed_at, rw.next_run_at
                FROM public.importer_lite_ready_works rw
                WHERE NOT (COALESCE(p_strict_focus, false) AND v_has_focus)
                  AND rw.priority = 2
                  AND rw.operation_rank = 1
                  AND rw.next_run_at <= v_now
                  AND (
                    rw.work_key NOT LIKE 'work:%'
                    OR NOT EXISTS (SELECT 1 FROM public.importer_work_lifecycle lc WHERE lc.work_id = NULLIF(substring(rw.work_key from 6), '')::uuid AND lc.p1_completed = true)
                    OR EXISTS (
                      SELECT 1 FROM public.importer_lite_tasks rt_rec
                      WHERE rt_rec.work_key = rw.work_key AND rt_rec.state = 'READY'
                        AND (rt_rec.checkpoint ? 'autoRecoveryRounds' OR rt_rec.checkpoint ? 'manualRecoveryRunId' OR rt_rec.payload ? 'orphanRecovery')
                    )
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND active_work.state = 'RUNNING'
                  )
                ORDER BY rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 48
              ), p1_horizon AS MATERIALIZED (
                SELECT DISTINCT ON (work_key) work_key, priority, operation_rank, focus_rank, last_claimed_at, next_run_at
                FROM (
                  SELECT * FROM p1_general_recovery_horizon
                  UNION ALL
                  SELECT * FROM p1_general_focus_horizon
                  UNION ALL
                  SELECT * FROM p1_general_publish_horizon
                  UNION ALL
                  SELECT * FROM p1_general_tail_horizon
                ) merged_h
                ORDER BY work_key, focus_rank ASC, last_claimed_at ASC NULLS FIRST
              ), p1_raw AS MATERIALIZED (
                SELECT h.work_key, h.priority, h.operation_rank,
                  CASE
                    WHEN h.focus_rank = -1 THEN 0
                    WHEN h.work_key NOT LIKE 'work:%' THEN 0
                    WHEN EXISTS (SELECT 1 FROM public.chapters pub_c WHERE pub_c.work_id = NULLIF(substring(h.work_key from 6), '')::uuid AND pub_c.published_at IS NOT NULL) THEN 0
                    ELSE 1
                  END AS is_p1b,
                  h.focus_rank,
                  0 AS cat_rank,
                  h.last_claimed_at,
                  h.next_run_at
                FROM p1_horizon h
                WHERE h.focus_rank = -1
                  OR NOT COALESCE(p_require_p1a, false)
                  OR h.work_key NOT LIKE 'work:%'
                  OR EXISTS (SELECT 1 FROM public.chapters pub_c WHERE pub_c.work_id = NULLIF(substring(h.work_key from 6), '')::uuid AND pub_c.published_at IS NOT NULL)
                ORDER BY h.operation_rank ASC, is_p1b ASC, h.focus_rank ASC, h.last_claimed_at ASC NULLS FIRST, h.next_run_at ASC, h.work_key ASC
                LIMIT 28
              )
              SELECT array_agg(cand.work_key) INTO v_candidate_keys
              FROM (
                SELECT * FROM staff_urgent
                UNION ALL
                SELECT * FROM p0_urgent
                UNION ALL
                SELECT * FROM p1_raw
                ORDER BY priority ASC, operation_rank ASC, is_p1b ASC, cat_rank ASC, focus_rank ASC, last_claimed_at ASC NULLS FIRST, next_run_at ASC, work_key ASC
                LIMIT 36
              ) cand;
            END IF;
          ELSIF v_pass = 2 THEN
            IF v_pref_cat IS NULL OR COALESCE(p_strict_focus, false) THEN
              CONTINUE;
            END IF;
            SELECT array_agg(pc.work_key) INTO v_candidate_keys
            FROM (
              SELECT picked.work_key
              FROM (
                SELECT u.source
                FROM unnest(v_runnable_sources) AS u(source)
                WHERE (NOT v_has_excluded OR NOT (u.source = ANY(p_excluded_sources)))
                  AND EXISTS (
                    SELECT 1
                    FROM public.importer_work_mappings iwm_cat
                    JOIN public.importer_lite_ready_works rw_cat
                      ON rw_cat.work_key = ('work:' || iwm_cat.work_id::text)
                    WHERE iwm_cat.source = u.source
                      AND rw_cat.priority = 2
                      AND rw_cat.operation_rank = 1
                      AND rw_cat.is_adult = v_pref_is_adult
                      AND rw_cat.next_run_at <= v_now
                      AND (
                        NOT COALESCE(p_require_p1a, false)
                        OR EXISTS (SELECT 1 FROM public.chapters pub_c WHERE pub_c.work_id = iwm_cat.work_id AND pub_c.published_at IS NOT NULL)
                      )
                      AND (
                        NOT EXISTS (SELECT 1 FROM public.importer_work_lifecycle lc WHERE lc.work_id = iwm_cat.work_id AND lc.p1_completed = true)
                        OR EXISTS (
                          SELECT 1 FROM public.importer_lite_tasks rt_rec
                          WHERE rt_rec.work_key = rw_cat.work_key AND rt_rec.state = 'READY'
                            AND (rt_rec.checkpoint ? 'autoRecoveryRounds' OR rt_rec.checkpoint ? 'manualRecoveryRunId' OR rt_rec.payload ? 'orphanRecovery')
                        )
                      )
                      AND NOT EXISTS (
                        SELECT 1 FROM public.importer_lite_tasks active_work
                        WHERE active_work.work_key = rw_cat.work_key AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND active_work.state = 'RUNNING'
                      )
                      AND EXISTS (
                        SELECT 1 FROM public.importer_lite_tasks rt
                        JOIN public.importer_lite_chapter_sources rcs
                          ON rcs.work_id = rt.work_id AND rcs.canonical_chapter_key = rt.chapter_key
                         AND rcs.confirmed = true AND COALESCE(rcs.has_chapter, true) = true
                        WHERE rt.work_key = rw_cat.work_key
                          AND rt.state = 'READY' AND rt.priority = 2 AND rt.monitoring = false
                          AND rt.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                          AND rcs.source = u.source
                      )
                  )
                ORDER BY random()
                LIMIT 24
              ) rs
              CROSS JOIN LATERAL (
                SELECT rw.work_key, rw.last_claimed_at, rw.next_run_at
                FROM public.importer_work_mappings iwm2
                JOIN public.importer_lite_ready_works rw
                  ON rw.work_key = ('work:' || iwm2.work_id::text)
                WHERE iwm2.source = rs.source
                  AND rw.priority = 2
                  AND rw.operation_rank = 1
                  AND rw.is_adult = v_pref_is_adult
                  AND rw.next_run_at <= v_now
                  AND (NOT v_has_focus OR NOT (rw.work_key = ANY(p_focus_work_keys)))
                  AND (
                    NOT COALESCE(p_require_p1a, false)
                    OR EXISTS (SELECT 1 FROM public.chapters pub_c WHERE pub_c.work_id = iwm2.work_id AND pub_c.published_at IS NOT NULL)
                  )
                  AND (
                    NOT EXISTS (SELECT 1 FROM public.importer_work_lifecycle lc WHERE lc.work_id = iwm2.work_id AND lc.p1_completed = true)
                    OR EXISTS (
                      SELECT 1 FROM public.importer_lite_tasks rt_rec
                      WHERE rt_rec.work_key = rw.work_key AND rt_rec.state = 'READY'
                        AND (rt_rec.checkpoint ? 'autoRecoveryRounds' OR rt_rec.checkpoint ? 'manualRecoveryRunId' OR rt_rec.payload ? 'orphanRecovery')
                    )
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks active_work
                    WHERE active_work.work_key = rw.work_key AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND active_work.state = 'RUNNING'
                  )
                  AND EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks rt
                    JOIN public.importer_lite_chapter_sources rcs
                      ON rcs.work_id = rt.work_id AND rcs.canonical_chapter_key = rt.chapter_key
                     AND rcs.confirmed = true AND COALESCE(rcs.has_chapter, true) = true
                    WHERE rt.work_key = rw.work_key
                      AND rt.state = 'READY' AND rt.priority = 2 AND rt.monitoring = false
                      AND rt.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                      AND rcs.source = rs.source
                  )
                ORDER BY rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 2
              ) picked
              ORDER BY picked.last_claimed_at ASC NULLS FIRST, picked.next_run_at ASC, picked.work_key ASC
              LIMIT 16
            ) pc;
          ELSE
            IF v_has_executable_p1 AND COALESCE(p_chapters_only, false) THEN
              v_candidate_keys := NULL;
            ELSIF COALESCE(p_chapters_only, false) THEN
              WITH p2_horizon AS MATERIALIZED (
                SELECT rw.work_key, rw.priority, rw.operation_rank, last_claimed_at, next_run_at
                FROM public.importer_lite_ready_works rw
                WHERE rw.priority > 2
                  AND NOT v_has_executable_p1
                  AND rw.operation_rank <= 1
                  AND rw.next_run_at <= v_now
                ORDER BY rw.priority ASC, rw.operation_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 64
              )
              SELECT array_agg(cand2.work_key) INTO v_candidate_keys
              FROM (
                SELECT h.work_key
                FROM p2_horizon h
                WHERE NOT EXISTS (
                  SELECT 1 FROM public.importer_lite_tasks active_work
                  WHERE active_work.work_key = h.work_key AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH') AND active_work.state = 'RUNNING'
                )
                ORDER BY h.priority ASC, h.operation_rank ASC, h.last_claimed_at ASC NULLS FIRST, h.next_run_at ASC, h.work_key ASC
                LIMIT 8
              ) cand2;
            ELSE
              WITH p2_horizon AS MATERIALIZED (
                SELECT rw.work_key, rw.priority, rw.operation_rank, last_claimed_at, next_run_at
                FROM public.importer_lite_ready_works rw
                WHERE rw.next_run_at <= v_now
                  AND NOT (rw.priority <= 2 AND rw.operation_rank <= 1)
                  AND NOT (v_has_executable_p1 AND rw.priority > 2)
                ORDER BY rw.priority ASC, rw.operation_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
                LIMIT 64
              )
              SELECT array_agg(cand2.work_key) INTO v_candidate_keys
              FROM (
                SELECT h.work_key
                FROM p2_horizon h
                ORDER BY h.priority ASC, h.operation_rank ASC, h.last_claimed_at ASC NULLS FIRST, h.next_run_at ASC, h.work_key ASC
                LIMIT 8
              ) cand2;
            END IF;
          END IF;

          IF v_candidate_keys IS NULL OR cardinality(v_candidate_keys) = 0 THEN
            CONTINUE;
          END IF;

          FOREACH v_work_key IN ARRAY v_candidate_keys LOOP
            PERFORM 1 FROM public.importer_lite_ready_works
            WHERE work_key = v_work_key
            FOR UPDATE SKIP LOCKED;
            IF NOT FOUND THEN
              CONTINUE;
            END IF;

            v_presentable := false;
            v_task_id := NULL;
            v_task_type := NULL;
            v_task_priority := NULL;
            v_task_work_id := NULL;
            v_task_chapter_key := NULL;

            IF v_work_key LIKE 'work:%' THEN
              SELECT EXISTS (
                SELECT 1 FROM public.works work
                JOIN public.media cover ON cover.id = work.cover_id
                WHERE work.id = NULLIF(substring(v_work_key from 6), '')::uuid
                  AND NULLIF(btrim(work.title), '') IS NOT NULL
                  AND NULLIF(btrim(work.slug), '') IS NOT NULL
                  AND cover.storage_ready = true AND cover.bytes >= 1500
              ) INTO v_presentable;
            END IF;

            WITH raw_head AS MATERIALIZED (
              SELECT candidate.id, candidate.work_id, candidate.chapter_key, candidate.task_type,
                     candidate.priority, candidate.state, candidate.next_run_at, candidate.created_at,
                     candidate.monitoring, candidate.payload,
                     NULLIF(candidate.payload->>'orderKey', '') AS order_key,
                     (candidate.priority = 2 AND (candidate.checkpoint ? 'manualRecoveryRunId' OR candidate.checkpoint ? 'recoveryAttempts')) AS is_recovery
              FROM public.importer_lite_tasks candidate
              WHERE candidate.work_key = v_work_key
                AND candidate.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                AND candidate.state IN ('READY', 'RETRY_WAIT')
                AND NULLIF(candidate.payload->>'orderKey', '') IS NOT NULL
                AND (candidate.state = 'READY'
                  OR (candidate.state = 'RETRY_WAIT' AND candidate.attempts < candidate.max_attempts))
              ORDER BY (
                CASE
                  WHEN candidate.priority <= 1 THEN candidate.priority
                  WHEN candidate.priority = 2 AND (candidate.checkpoint ? 'manualRecoveryRunId' OR candidate.checkpoint ? 'recoveryAttempts') THEN 2
                  WHEN candidate.priority = 2 THEN 3
                  ELSE 4
                END
              ) ASC, NULLIF(candidate.payload->>'orderKey', ''), candidate.id
              LIMIT 12
            ), earliest_pending_chapter AS (
              SELECT rh.id, rh.task_type, rh.priority, rh.state,
                     rh.next_run_at, rh.created_at, rh.monitoring, rh.order_key, rh.is_recovery
              FROM raw_head rh
              WHERE NOT (
                rh.task_type = 'IMPORT_CHAPTER' AND rh.priority >= 2
                AND COALESCE(rh.payload->>'manifestP1Repair', 'false') = 'true'
                AND public.importer_lite_manifest_p1_route_deferred(rh.work_id, rh.chapter_key)
              )
              ORDER BY (
                CASE
                  WHEN rh.priority <= 1 THEN rh.priority
                  WHEN rh.is_recovery THEN 2
                  WHEN rh.priority = 2 THEN 3
                  ELSE 4
                END
              ) ASC, rh.order_key,
                CASE WHEN rh.task_type = 'PUBLISH' THEN 0 ELSE 1 END,
                rh.priority, rh.next_run_at, rh.created_at, rh.id
              LIMIT 1
            ), candidate_pool AS (
              SELECT pending.id, pending.task_type, pending.priority, pending.next_run_at,
                     pending.created_at, pending.order_key, false AS historical_p1, pending.is_recovery
              FROM earliest_pending_chapter pending
              WHERE pending.state = 'READY' AND pending.monitoring = false
                AND pending.next_run_at <= v_now AND v_presentable
                AND NOT (v_has_executable_p1 AND pending.priority > 2)
                AND NOT EXISTS (
                  SELECT 1 FROM public.importer_lite_tasks active_work
                  WHERE active_work.work_key = v_work_key
                    AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                    AND active_work.state = 'RUNNING'
                    AND active_work.id <> pending.id
                )
              UNION ALL
              SELECT candidate.id, candidate.task_type, candidate.priority, candidate.next_run_at,
                     candidate.created_at, NULLIF(candidate.payload->>'orderKey', ''), false,
                     (candidate.priority = 2 AND (candidate.checkpoint ? 'manualRecoveryRunId' OR candidate.checkpoint ? 'recoveryAttempts'))
              FROM public.importer_lite_tasks candidate
              WHERE candidate.work_key = v_work_key AND candidate.state = 'READY'
                AND candidate.monitoring = false AND candidate.next_run_at <= v_now
                AND candidate.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                AND NULLIF(candidate.payload->>'orderKey', '') IS NULL AND v_presentable
                AND NOT (v_has_executable_p1 AND candidate.priority > 2)
                AND NOT EXISTS (
                  SELECT 1 FROM public.importer_lite_tasks active_work
                  WHERE active_work.work_key = v_work_key
                    AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                    AND active_work.state = 'RUNNING'
                    AND active_work.id <> candidate.id
                )
              UNION ALL
              SELECT candidate.id, candidate.task_type, candidate.priority, candidate.next_run_at,
                     candidate.created_at, NULLIF(candidate.payload->>'orderKey', ''),
                     (candidate.task_type = 'CATALOG' AND candidate.priority = 2
                       AND candidate.payload ? 'historicalP1Backfill'
                       AND COALESCE(candidate.payload->>'deferBehindReadyImport', 'false') <> 'true'),
                     (candidate.priority = 2 AND (candidate.checkpoint ? 'manualRecoveryRunId' OR candidate.checkpoint ? 'recoveryAttempts'))
              FROM public.importer_lite_tasks candidate
              WHERE NOT COALESCE(p_chapters_only, false)
                AND candidate.work_key = v_work_key AND candidate.state = 'READY'
                AND candidate.monitoring = false AND candidate.next_run_at <= v_now
                AND NOT (v_has_executable_p1 AND candidate.priority > 2)
                AND NOT (candidate.task_type = 'CATALOG' AND candidate.payload ? 'metadataSourceRefresh')
                AND candidate.task_type NOT IN ('IMPORT_CHAPTER', 'PUBLISH')
            ), selected_candidate AS (
              SELECT id FROM candidate_pool
              ORDER BY
                priority ASC,
                is_recovery DESC,
                CASE
                  WHEN task_type = 'PUBLISH' THEN 0
                  WHEN task_type = 'IMPORT_CHAPTER' THEN 1
                  WHEN task_type = 'CATALOG' AND priority = 2 AND historical_p1 THEN 1
                  WHEN task_type = 'CATALOG' THEN 2
                  ELSE 3
                END ASC,
                CASE WHEN task_type IN ('PUBLISH', 'IMPORT_CHAPTER') THEN order_key END NULLS LAST,
                next_run_at ASC,
                created_at ASC,
                id ASC
              LIMIT 1
            )
            SELECT candidate.id, candidate.task_type, candidate.priority, candidate.work_id, candidate.chapter_key
            INTO v_task_id, v_task_type, v_task_priority, v_task_work_id, v_task_chapter_key
            FROM public.importer_lite_tasks candidate
            JOIN selected_candidate selected ON selected.id = candidate.id
            FOR UPDATE OF candidate SKIP LOCKED;

            IF v_task_id IS NOT NULL THEN
              IF v_task_type = 'IMPORT_CHAPTER'
                 AND v_task_work_id IS NOT NULL
                 AND v_task_chapter_key IS NOT NULL THEN
                SELECT
                  COALESCE(bool_or(true), false),
                  COALESCE(bool_or(
                    src.enabled = true
                    AND COALESCE(src.status, 'ACTIVE') <> 'DISABLED'
                    AND COALESCE(src.chapter_ingestion_enabled, true)
                  ), false),
                  COALESCE(bool_or(
                    src.enabled = true
                    AND COALESCE(src.status, 'ACTIVE') <> 'DISABLED'
                    AND COALESCE(src.chapter_ingestion_enabled, true)
                    AND (src.cooldown_until IS NULL OR src.cooldown_until <= v_now)
                    AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                    AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
                    AND (
                      COALESCE(sh.consecutive_failures, 0) < 4
                      OR (COALESCE(sh.consecutive_failures, 0) < 20 AND sh.cooldown_until IS NOT NULL AND sh.cooldown_until <= v_now)
                      OR (v_task_priority >= 2 AND COALESCE(sh.updated_at, v_now) <= v_now - interval '10 minutes')
                    )
                  ), false),
                  COALESCE(bool_or(
                    src.enabled = true
                    AND COALESCE(src.status, 'ACTIVE') <> 'DISABLED'
                    AND COALESCE(src.chapter_ingestion_enabled, true)
                    AND (src.cooldown_until IS NULL OR src.cooldown_until <= v_now)
                    AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                    AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
                    AND NOT (v_has_excluded AND cs.source = ANY(p_excluded_sources))
                    AND (
                      COALESCE(sh.consecutive_failures, 0) < 4
                      OR (
                        (
                          (COALESCE(sh.consecutive_failures, 0) < 20 AND sh.cooldown_until IS NOT NULL AND sh.cooldown_until <= v_now)
                          OR (v_task_priority >= 2 AND COALESCE(sh.updated_at, v_now) <= v_now - interval '10 minutes')
                        )
                        AND (
                          SELECT count(*) FROM public.importer_lite_tasks running_t
                          JOIN public.importer_lite_chapter_sources running_cs
                            ON running_cs.work_id = running_t.work_id
                           AND running_cs.canonical_chapter_key = running_t.chapter_key
                           AND running_cs.confirmed = true
                          WHERE running_t.state = 'RUNNING'
                            AND running_t.task_type = 'IMPORT_CHAPTER'
                            AND running_cs.source = cs.source
                        ) < 1
                      )
                    )
                  ), false)
                INTO
                  v_has_confirmed,
                  v_has_enabled_route,
                  v_has_runnable_route,
                  v_has_unexcluded_runnable_route
                FROM public.importer_lite_chapter_sources cs
                LEFT JOIN public.importer_sources src ON src.id = cs.source
                LEFT JOIN public.importer_lite_source_health sh ON sh.source = cs.source
                WHERE cs.work_id = v_task_work_id
                  AND cs.canonical_chapter_key = v_task_chapter_key
                  AND cs.confirmed = true
                  AND COALESCE(cs.has_chapter, true) = true;

                IF v_has_enabled_route AND NOT v_has_runnable_route THEN
                  IF v_refresh_budget > 0 THEN
                    v_refresh_budget := v_refresh_budget - 1;
                    PERFORM public.importer_lite_refresh_ready_work(v_work_key);
                  ELSE
                    UPDATE public.importer_lite_ready_works
                    SET last_claimed_at = v_now,
                        next_run_at = GREATEST(next_run_at, v_now + interval '15 seconds'),
                        updated_at = v_now
                    WHERE work_key = v_work_key;
                  END IF;
                  CONTINUE;
                END IF;

                IF v_has_confirmed AND NOT v_has_unexcluded_runnable_route THEN
                  IF NOT COALESCE(p_chapters_only, false) AND v_task_priority >= 1 AND v_fallback_task_id IS NULL THEN
                    v_fallback_task_id := v_task_id;
                    v_fallback_work_key := v_work_key;
                  END IF;
                  UPDATE public.importer_lite_ready_works
                  SET last_claimed_at = v_now
                  WHERE work_key = v_work_key;
                  IF v_task_priority >= 2 THEN
                    v_excluded_skips := v_excluded_skips + 1;
                    IF v_excluded_skips >= 28
                       AND NOT (v_has_focus AND COALESCE(p_prefer_focus, true) AND v_work_key = ANY(p_focus_work_keys)) THEN
                      EXIT;
                    END IF;
                  END IF;
                  CONTINUE;
                END IF;
              END IF;

              UPDATE public.importer_lite_ready_works
              SET last_claimed_at = v_now,
                  next_run_at = CASE
                    WHEN v_work_key LIKE 'work:%' AND v_task_type IN ('IMPORT_CHAPTER', 'PUBLISH') THEN v_now + interval '5 seconds'
                    ELSE v_now
                  END,
                  updated_at = v_now
              WHERE work_key = v_work_key;
              RETURN QUERY UPDATE public.importer_lite_tasks
              SET state = 'RUNNING', lease_owner = p_worker_id, lease_until = v_now + p_lease,
                  attempts = attempts + 1, updated_at = v_now
              WHERE id = v_task_id RETURNING *;
              IF v_task_type NOT IN ('IMPORT_CHAPTER', 'PUBLISH') THEN
                PERFORM public.importer_lite_refresh_ready_work(v_work_key);
              END IF;
              RETURN;
            END IF;

            IF v_refresh_budget > 0 THEN
              v_refresh_budget := v_refresh_budget - 1;
              PERFORM public.importer_lite_refresh_ready_work(v_work_key);
            END IF;
            UPDATE public.importer_lite_ready_works
            SET last_claimed_at = v_now,
                next_run_at = CASE
                  WHEN COALESCE(p_chapters_only, false) AND EXISTS (
                    SELECT 1 FROM public.importer_lite_tasks non_ch
                    WHERE non_ch.work_key = v_work_key
                      AND non_ch.state = 'READY'
                      AND non_ch.monitoring = false
                      AND non_ch.next_run_at <= v_now
                      AND non_ch.task_type NOT IN ('IMPORT_CHAPTER', 'PUBLISH')
                  ) THEN next_run_at
                  ELSE GREATEST(next_run_at, v_now + interval '10 seconds')
                END,
                updated_at = v_now
            WHERE work_key = v_work_key;
          END LOOP;

          IF v_fallback_task_id IS NOT NULL THEN
            UPDATE public.importer_lite_ready_works
            SET last_claimed_at = v_now,
                next_run_at = CASE WHEN v_fallback_work_key LIKE 'work:%' THEN v_now + interval '5 seconds' ELSE v_now END,
                updated_at = v_now
            WHERE work_key = v_fallback_work_key;
            RETURN QUERY UPDATE public.importer_lite_tasks
            SET state = 'RUNNING', lease_owner = p_worker_id, lease_until = v_now + p_lease,
                attempts = attempts + 1, updated_at = v_now
            WHERE id = v_fallback_task_id AND state = 'READY' RETURNING *;
            RETURN;
          END IF;
        END LOOP;

        RETURN;
      END;
      $fn$;
    $claim_fn$;
  END IF;
  IF to_regclass('public.importer_lite_source_health') IS NOT NULL THEN
    UPDATE public.importer_lite_source_health
       SET adaptive_rps = NULL,
           adaptive_concurrency = NULL,
           learned_safe_rps = NULL,
           learned_safe_concurrency = NULL,
           min_interval_ms = 0,
           batch_size_factor = 1.0,
           recovery_success_streak = 0,
           consecutive_failures = 0,
           updated_at = now()
     WHERE health = 'HEALTHY'
       AND COALESCE(recovery_stage, 'STEADY') = 'STEADY'
       AND (
         COALESCE(adaptive_rps, 2.0) <= 0.5
         OR COALESCE(adaptive_concurrency, 2) <= 1
         OR COALESCE(min_interval_ms, 0) > 500
         OR (learned_safe_rps IS NOT NULL AND learned_safe_rps <= 0.5)
         OR (learned_safe_concurrency IS NOT NULL AND learned_safe_concurrency <= 1)
       );
  END IF;

  IF to_regclass('public.importer_sources') IS NOT NULL THEN
    UPDATE public.importer_sources
       SET rate_limit_per_second = CASE id
             WHEN 'fleurblanche' THEN GREATEST(COALESCE(rate_limit_per_second, 3.0), 6.0)
             WHEN 'mangaflix' THEN GREATEST(COALESCE(rate_limit_per_second, 2.0), 6.0)
             WHEN 'nhentaibr' THEN GREATEST(COALESCE(rate_limit_per_second, 2.0), 5.0)
             WHEN 'mundohentai' THEN GREATEST(COALESCE(rate_limit_per_second, 2.0), 4.0)
             WHEN 'instahentai' THEN GREATEST(COALESCE(rate_limit_per_second, 2.0), 4.0)
             WHEN 'cerisescans' THEN GREATEST(COALESCE(rate_limit_per_second, 2.5), 4.0)
             WHEN 'hipercool' THEN GREATEST(COALESCE(rate_limit_per_second, 2.0), 4.0)
             WHEN 'tankouhentai' THEN GREATEST(COALESCE(rate_limit_per_second, 3.0), 4.0)
             WHEN 'hentaiteca' THEN GREATEST(COALESCE(rate_limit_per_second, 1.0), 3.0)
             ELSE rate_limit_per_second
           END,
           updated_at = now()
     WHERE id IN ('fleurblanche','mangaflix','nhentaibr','mundohentai','instahentai','cerisescans','hipercool','tankouhentai','hentaiteca');
  END IF;
END
$outer$;
