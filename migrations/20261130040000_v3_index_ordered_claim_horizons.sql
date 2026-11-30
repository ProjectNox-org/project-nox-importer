-- Segment 01/24 Remediation (Attempt 2 -> Attempt 3):
-- Eliminate full-horizon scans in importer_lite_claim_task_focused by:
-- 1) Guarding p1_general_horizon so it does NOT materialize unconditionally when v_pref_cat matches focus/category works.
-- 2) Removing computed focus_rank from p1_pref_category_horizon and p1_general_tail_horizon ORDER BY so PostgreSQL
--    walks importer_lite_ready_works_fair_claim_v2_idx (priority, operation_rank, last_claimed_at NULLS FIRST, ...)
--    in strict index order and stops immediately at LIMIT.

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
)
RETURNS SETOF public.importer_lite_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
  v_has_executable_p1 boolean := false;
  v_fallback_task_id uuid := NULL;
  v_fallback_work_key text := NULL;
  v_has_confirmed boolean := false;
  v_has_enabled_route boolean := false;
  v_has_runnable_route boolean := false;
  v_has_unexcluded_runnable_route boolean := false;
  v_excluded_skips int := 0;
  v_adult_tag_ids uuid[] := '{}'::uuid[];
  v_runnable_sources text[] := '{}'::text[];
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.importer_lite_tasks p1
    WHERE p1.priority = 2
      AND p1.monitoring = false
      AND p1.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
      AND (
        p1.state = 'READY'
        OR (p1.state = 'RUNNING' AND (p1.lease_until IS NULL OR p1.lease_until > v_now))
      )
  ) INTO v_has_executable_p1;

  IF v_pref_cat IS NOT NULL THEN
    SELECT COALESCE(array_agg(tg.id), '{}'::uuid[])
    INTO v_adult_tag_ids
    FROM public.tags tg
    WHERE lower(tg.slug) LIKE '%-hentai'
       OR tg.name ILIKE '%+18%'
       OR tg.name ILIKE '%18+%'
       OR tg.name ILIKE '%hentai%'
       OR tg.name ILIKE '%nsfw%'
       OR lower(btrim(tg.slug)) IN ('hentai','adult','adulto','ecchi','smut','erotica','erotic','nsfw','18','+18','r18');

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
      AND (NOT v_has_excluded OR NOT (src.id = ANY(p_excluded_sources)));
  END IF;

  FOR v_pass IN 1..2 LOOP
    v_fallback_task_id := NULL;
    v_fallback_work_key := NULL;
    v_excluded_skips := 0;

    IF v_pass = 1 THEN
      WITH p0_urgent AS MATERIALIZED (
        SELECT rw.work_key, rw.priority, rw.operation_rank,
          0 AS is_p1b,
          0 AS focus_rank,
          0 AS cat_rank,
          rw.last_claimed_at, rw.next_run_at
        FROM public.importer_lite_ready_works rw
        WHERE rw.priority < 2
          AND rw.operation_rank <= 1
          AND rw.next_run_at <= v_now
          AND NOT EXISTS (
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
                AND p0t.priority < 2
                AND p0t.monitoring = false
                AND p0t.next_run_at <= v_now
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
                      AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
                      AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
                      AND COALESCE(sh.consecutive_failures, 0) < 3
                  )
                )
            )
          )
        ORDER BY
          rw.priority ASC,
          rw.operation_rank ASC,
          rw.last_claimed_at ASC NULLS FIRST,
          rw.next_run_at ASC,
          rw.work_key ASC
        LIMIT 24
      ), p1_focus_pref_horizon AS MATERIALIZED (
        SELECT rw.work_key, rw.priority, rw.operation_rank,
          CASE
            WHEN rw.operation_rank = 1 THEN
              CASE
                WHEN COALESCE(p_prefer_focus, true) THEN
                  COALESCE(array_position(p_focus_work_keys, rw.work_key), 9999)
                ELSE
                  CASE WHEN rw.work_key = ANY(p_focus_work_keys) THEN 9999 ELSE 0 END
              END
            ELSE 0
          END AS focus_rank,
          rw.last_claimed_at,
          rw.next_run_at
        FROM public.importer_lite_ready_works rw
        JOIN public.works w_cat ON w_cat.id = NULLIF(substring(rw.work_key from 6), '')::uuid
        WHERE v_pref_cat IS NOT NULL
          AND v_has_focus
          AND rw.work_key = ANY(p_focus_work_keys)
          AND rw.priority = 2
          AND rw.operation_rank <= 1
          AND rw.work_key LIKE 'work:%'
          AND rw.next_run_at <= v_now
          AND (
            (v_pref_cat = 'ADULT_18' AND (
              UPPER(BTRIM(COALESCE(w_cat.content_rating, ''))) IN ('ADULT','ADULT_18','EROTIC','HENTAI','PORN','R18','18+','NSFW','XXX')
              OR COALESCE(w_cat.age_rating, 0) >= 18
              OR EXISTS (
                SELECT 1 FROM public.work_tags wt
                WHERE wt.work_id = w_cat.id AND wt.tag_id = ANY(v_adult_tag_ids)
              )
              OR EXISTS (
                SELECT 1 FROM public.importer_work_mappings iwm
                WHERE iwm.work_id = w_cat.id
                  AND lower(iwm.source) IN ('brasilhentai','hanamiheaven','hentaidatia','hentaifusion','hentaihome','hentaiseason','hentaiteca','hentaitokyo','hipercool','horahentai','hqdesexo','instahentai','lapkzone','megahentai','mundohentai','nhentaibr','quadrinhosdesexo','tankouhentai','universohentai','zettahq')
              )
            ))
            OR (v_pref_cat = 'NORMAL' AND NOT (
              UPPER(BTRIM(COALESCE(w_cat.content_rating, ''))) IN ('ADULT','ADULT_18','EROTIC','HENTAI','PORN','R18','18+','NSFW','XXX')
              OR COALESCE(w_cat.age_rating, 0) >= 18
              OR EXISTS (
                SELECT 1 FROM public.work_tags wt
                WHERE wt.work_id = w_cat.id AND wt.tag_id = ANY(v_adult_tag_ids)
              )
              OR EXISTS (
                SELECT 1 FROM public.importer_work_mappings iwm
                WHERE iwm.work_id = w_cat.id
                  AND lower(iwm.source) IN ('brasilhentai','hanamiheaven','hentaidatia','hentaifusion','hentaihome','hentaiseason','hentaiteca','hentaitokyo','hipercool','horahentai','hqdesexo','instahentai','lapkzone','megahentai','mundohentai','nhentaibr','quadrinhosdesexo','tankouhentai','universohentai','zettahq')
              )
            ))
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.importer_work_lifecycle lc
            WHERE lc.work_id = w_cat.id
              AND lc.p1_completed = true
          )
          AND (
            NOT COALESCE(p_require_p1a, false)
            OR EXISTS (
              SELECT 1 FROM public.chapters pub_c
              WHERE pub_c.work_id = w_cat.id
                AND pub_c.published_at IS NOT NULL
            )
          )
          AND EXISTS (
            SELECT 1 FROM public.importer_lite_tasks rt
            JOIN public.importer_lite_chapter_sources rcs
              ON rcs.work_id = rt.work_id AND rcs.canonical_chapter_key = rt.chapter_key
             AND rcs.confirmed = true AND COALESCE(rcs.has_chapter, true) = true
            JOIN public.importer_sources rsrc ON rsrc.id = rcs.source
            LEFT JOIN public.importer_lite_source_health rsh ON rsh.source = rcs.source
            WHERE rt.work_key = rw.work_key
              AND rt.state = 'READY' AND rt.priority = 2 AND rt.monitoring = false
              AND rt.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
              AND rsrc.enabled = true AND COALESCE(rsrc.status, 'ACTIVE') <> 'DISABLED'
              AND COALESCE(rsrc.chapter_ingestion_enabled, true) = true
              AND (rsrc.cooldown_until IS NULL OR rsrc.cooldown_until <= v_now)
              AND COALESCE(rsh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
              AND (rsh.cooldown_until IS NULL OR rsh.cooldown_until <= v_now)
              AND (NOT v_has_excluded OR NOT (rcs.source = ANY(p_excluded_sources)))
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.importer_lite_tasks active_work
            WHERE active_work.work_key = rw.work_key
              AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
              AND active_work.state = 'RUNNING'
          )
        ORDER BY
          rw.operation_rank ASC,
          focus_rank ASC,
          rw.last_claimed_at ASC NULLS FIRST,
          rw.next_run_at ASC,
          rw.work_key ASC
        LIMIT 32
      ), p1_pref_category_pre AS MATERIALIZED (
        SELECT rw.work_key, rw.priority, rw.operation_rank,
          9999 AS focus_rank,
          rw.last_claimed_at,
          rw.next_run_at
        FROM public.importer_lite_ready_works rw
        JOIN public.works w_cat ON w_cat.id = NULLIF(substring(rw.work_key from 6), '')::uuid
        WHERE v_pref_cat IS NOT NULL
          AND NOT (COALESCE(p_strict_focus, false) AND v_has_focus)
          AND NOT EXISTS (SELECT 1 FROM p1_focus_pref_horizon)
          AND (NOT v_has_focus OR NOT (rw.work_key = ANY(p_focus_work_keys)))
          AND rw.priority = 2
          AND rw.operation_rank = 1
          AND rw.work_key LIKE 'work:%'
          AND rw.next_run_at <= v_now
          AND (
            (v_pref_cat = 'ADULT_18' AND (
              UPPER(BTRIM(COALESCE(w_cat.content_rating, ''))) IN ('ADULT','ADULT_18','EROTIC','HENTAI','PORN','R18','18+','NSFW','XXX')
              OR COALESCE(w_cat.age_rating, 0) >= 18
              OR EXISTS (
                SELECT 1 FROM public.work_tags wt
                WHERE wt.work_id = w_cat.id AND (COALESCE(wt.tag_id::text, '') <> '' AND wt.tag_id = ANY(v_adult_tag_ids))
              )
              OR EXISTS (
                SELECT 1 FROM public.importer_work_mappings iwm
                WHERE iwm.work_id = w_cat.id
                  AND lower(iwm.source) IN ('brasilhentai','hanamiheaven','hentaidatia','hentaifusion','hentaihome','hentaiseason','hentaiteca','hentaitokyo','hipercool','horahentai','hqdesexo','instahentai','lapkzone','megahentai','mundohentai','nhentaibr','quadrinhosdesexo','tankouhentai','universohentai','zettahq')
              )
            ))
            OR (v_pref_cat = 'NORMAL' AND NOT (
              UPPER(BTRIM(COALESCE(w_cat.content_rating, ''))) IN ('ADULT','ADULT_18','EROTIC','HENTAI','PORN','R18','18+','NSFW','XXX')
              OR COALESCE(w_cat.age_rating, 0) >= 18
              OR EXISTS (
                SELECT 1 FROM public.work_tags wt
                WHERE wt.work_id = w_cat.id AND (COALESCE(wt.tag_id::text, '') <> '' AND wt.tag_id = ANY(v_adult_tag_ids))
              )
              OR EXISTS (
                SELECT 1 FROM public.importer_work_mappings iwm
                WHERE iwm.work_id = w_cat.id
                  AND lower(iwm.source) IN ('brasilhentai','hanamiheaven','hentaidatia','hentaifusion','hentaihome','hentaiseason','hentaiteca','hentaitokyo','hipercool','horahentai','hqdesexo','instahentai','lapkzone','megahentai','mundohentai','nhentaibr','quadrinhosdesexo','tankouhentai','universohentai','zettahq')
              )
            ))
          )
          AND (
            NOT COALESCE(p_require_p1a, false)
            OR EXISTS (
              SELECT 1 FROM public.chapters pub_c
              WHERE pub_c.work_id = w_cat.id
                AND pub_c.published_at IS NOT NULL
            )
          )
          AND EXISTS (
            SELECT 1 FROM public.importer_work_mappings iwm2
            WHERE iwm2.work_id = w_cat.id
              AND iwm2.source = ANY(v_runnable_sources)
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.importer_work_lifecycle lc
            WHERE lc.work_id = w_cat.id
              AND lc.p1_completed = true
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.importer_lite_tasks active_work
            WHERE active_work.work_key = rw.work_key
              AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
              AND active_work.state = 'RUNNING'
          )
        ORDER BY
          rw.last_claimed_at ASC NULLS FIRST,
          rw.next_run_at ASC,
          rw.work_key ASC
        LIMIT 40
      ), p1_pref_category_horizon AS MATERIALIZED (
        SELECT pc.*
        FROM p1_pref_category_pre pc
        WHERE EXISTS (
          SELECT 1 FROM public.importer_lite_tasks rt
          JOIN public.importer_lite_chapter_sources rcs
            ON rcs.work_id = rt.work_id AND rcs.canonical_chapter_key = rt.chapter_key
           AND rcs.confirmed = true AND COALESCE(rcs.has_chapter, true) = true
          WHERE rt.work_key = pc.work_key
            AND rt.state = 'READY' AND rt.priority = 2 AND rt.monitoring = false
            AND rt.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
            AND rcs.source = ANY(v_runnable_sources)
        )
        LIMIT 24
      ), p1_general_focus_horizon AS MATERIALIZED (
        SELECT rw.work_key, rw.priority, rw.operation_rank,
          CASE
            WHEN rw.operation_rank = 1 THEN
              CASE
                WHEN COALESCE(p_prefer_focus, true) THEN
                  COALESCE(array_position(p_focus_work_keys, rw.work_key), 9999)
                ELSE 9999
              END
            ELSE 0
          END AS focus_rank,
          rw.last_claimed_at,
          rw.next_run_at
        FROM public.importer_lite_ready_works rw
        WHERE v_pref_cat IS NULL
          AND v_has_focus
          AND COALESCE(p_prefer_focus, true)
          AND rw.work_key = ANY(p_focus_work_keys)
          AND rw.priority = 2
          AND rw.operation_rank <= 1
          AND rw.next_run_at <= v_now
          AND (
            rw.work_key NOT LIKE 'work:%'
            OR NOT EXISTS (
              SELECT 1 FROM public.importer_work_lifecycle lc
              WHERE lc.work_id = NULLIF(substring(rw.work_key from 6), '')::uuid
                AND lc.p1_completed = true
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.importer_lite_tasks active_work
            WHERE active_work.work_key = rw.work_key
              AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
              AND active_work.state = 'RUNNING'
          )
        ORDER BY
          rw.operation_rank ASC,
          focus_rank ASC,
          rw.last_claimed_at ASC NULLS FIRST,
          rw.next_run_at ASC,
          rw.work_key ASC
        LIMIT 32
      ), p1_general_publish_horizon AS MATERIALIZED (
        SELECT rw.work_key, rw.priority, rw.operation_rank,
          0 AS focus_rank,
          rw.last_claimed_at,
          rw.next_run_at
        FROM public.importer_lite_ready_works rw
        WHERE (
            v_pref_cat IS NULL
            OR (NOT EXISTS (SELECT 1 FROM p1_focus_pref_horizon) AND NOT EXISTS (SELECT 1 FROM p1_pref_category_horizon))
          )
          AND NOT (COALESCE(p_strict_focus, false) AND v_has_focus)
          AND rw.priority = 2
          AND rw.operation_rank = 0
          AND rw.next_run_at <= v_now
          AND NOT EXISTS (
            SELECT 1 FROM public.importer_lite_tasks active_work
            WHERE active_work.work_key = rw.work_key
              AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
              AND active_work.state = 'RUNNING'
          )
        ORDER BY
          rw.last_claimed_at ASC NULLS FIRST,
          rw.next_run_at ASC,
          rw.work_key ASC
        LIMIT 16
      ), p1_general_tail_horizon AS MATERIALIZED (
        SELECT rw.work_key, rw.priority, rw.operation_rank,
          CASE
            WHEN v_has_focus AND rw.work_key = ANY(p_focus_work_keys) THEN 9999
            ELSE 999
          END AS focus_rank,
          rw.last_claimed_at,
          rw.next_run_at
        FROM public.importer_lite_ready_works rw
        WHERE (
            v_pref_cat IS NULL
            OR (NOT EXISTS (SELECT 1 FROM p1_focus_pref_horizon) AND NOT EXISTS (SELECT 1 FROM p1_pref_category_horizon))
          )
          AND NOT (COALESCE(p_strict_focus, false) AND v_has_focus)
          AND rw.priority = 2
          AND rw.operation_rank = 1
          AND rw.next_run_at <= v_now
          AND (
            rw.work_key NOT LIKE 'work:%'
            OR NOT EXISTS (
              SELECT 1 FROM public.importer_work_lifecycle lc
              WHERE lc.work_id = NULLIF(substring(rw.work_key from 6), '')::uuid
                AND lc.p1_completed = true
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.importer_lite_tasks active_work
            WHERE active_work.work_key = rw.work_key
              AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
              AND active_work.state = 'RUNNING'
          )
        ORDER BY
          rw.last_claimed_at ASC NULLS FIRST,
          rw.next_run_at ASC,
          rw.work_key ASC
        LIMIT 48
      ), p1_horizon AS MATERIALIZED (
        SELECT DISTINCT ON (work_key)
          work_key, priority, operation_rank, focus_rank, last_claimed_at, next_run_at
        FROM (
          SELECT * FROM p1_focus_pref_horizon
          UNION ALL
          SELECT * FROM p1_pref_category_horizon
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
            WHEN h.work_key NOT LIKE 'work:%' THEN 0
            WHEN EXISTS (
              SELECT 1 FROM public.chapters pub_c
              WHERE pub_c.work_id = NULLIF(substring(h.work_key from 6), '')::uuid
                AND pub_c.published_at IS NOT NULL
            ) THEN 0
            ELSE 1
          END AS is_p1b,
          h.focus_rank,
          CASE
            WHEN v_pref_cat IS NULL OR h.work_key NOT LIKE 'work:%' THEN 0
            WHEN v_pref_cat = 'ADULT_18' THEN
              CASE WHEN EXISTS (
                SELECT 1 FROM public.works w_cat
                WHERE w_cat.id = NULLIF(substring(h.work_key from 6), '')::uuid
                  AND (
                    UPPER(BTRIM(COALESCE(w_cat.content_rating, ''))) IN ('ADULT','ADULT_18','EROTIC','HENTAI','PORN','R18','18+','NSFW','XXX')
                    OR COALESCE(w_cat.age_rating, 0) >= 18
                    OR EXISTS (
                      SELECT 1 FROM public.work_tags wt
                      WHERE wt.work_id = w_cat.id AND wt.tag_id = ANY(v_adult_tag_ids)
                    )
                    OR EXISTS (
                      SELECT 1 FROM public.importer_work_mappings iwm
                      WHERE iwm.work_id = w_cat.id
                        AND lower(iwm.source) IN ('brasilhentai','hanamiheaven','hentaidatia','hentaifusion','hentaihome','hentaiseason','hentaiteca','hentaitokyo','hipercool','horahentai','hqdesexo','instahentai','lapkzone','megahentai','mundohentai','nhentaibr','quadrinhosdesexo','tankouhentai','universohentai','zettahq')
                    )
                  )
              ) THEN 0 ELSE 1 END
            WHEN v_pref_cat = 'NORMAL' THEN
              CASE WHEN NOT EXISTS (
                SELECT 1 FROM public.works w_cat
                WHERE w_cat.id = NULLIF(substring(h.work_key from 6), '')::uuid
                  AND (
                    UPPER(BTRIM(COALESCE(w_cat.content_rating, ''))) IN ('ADULT','ADULT_18','EROTIC','HENTAI','PORN','R18','18+','NSFW','XXX')
                    OR COALESCE(w_cat.age_rating, 0) >= 18
                    OR EXISTS (
                      SELECT 1 FROM public.work_tags wt
                      WHERE wt.work_id = w_cat.id AND wt.tag_id = ANY(v_adult_tag_ids)
                    )
                    OR EXISTS (
                      SELECT 1 FROM public.importer_work_mappings iwm
                      WHERE iwm.work_id = w_cat.id
                        AND lower(iwm.source) IN ('brasilhentai','hanamiheaven','hentaidatia','hentaifusion','hentaihome','hentaiseason','hentaiteca','hentaitokyo','hipercool','horahentai','hqdesexo','instahentai','lapkzone','megahentai','mundohentai','nhentaibr','quadrinhosdesexo','tankouhentai','universohentai','zettahq')
                    )
                  )
              ) THEN 0 ELSE 1 END
            ELSE 0
          END AS cat_rank,
          h.last_claimed_at,
          h.next_run_at
        FROM p1_horizon h
        WHERE NOT COALESCE(p_require_p1a, false)
          OR h.work_key NOT LIKE 'work:%'
          OR EXISTS (
            SELECT 1 FROM public.chapters pub_c
            WHERE pub_c.work_id = NULLIF(substring(h.work_key from 6), '')::uuid
              AND pub_c.published_at IS NOT NULL
          )
        ORDER BY
          h.operation_rank ASC,
          is_p1b ASC,
          cat_rank ASC,
          h.focus_rank ASC,
          h.last_claimed_at ASC NULLS FIRST,
          h.next_run_at ASC,
          h.work_key ASC
        LIMIT 28
      ), fast_candidates AS (
        SELECT u.work_key
        FROM (
          SELECT * FROM p0_urgent
          UNION ALL
          SELECT * FROM p1_raw
        ) u
        ORDER BY u.priority ASC, u.operation_rank ASC, u.is_p1b ASC, u.cat_rank ASC, u.focus_rank ASC, u.last_claimed_at ASC NULLS FIRST, u.next_run_at ASC, u.work_key ASC
        LIMIT 36
      )
      SELECT array_agg(cand.work_key)
      INTO v_candidate_keys
      FROM fast_candidates cand;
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
          ORDER BY
            rw.priority ASC,
            rw.operation_rank ASC,
            rw.last_claimed_at ASC NULLS FIRST,
            rw.next_run_at ASC,
            rw.work_key ASC
          LIMIT 64
        )
        SELECT array_agg(cand2.work_key)
        INTO v_candidate_keys
        FROM (
          SELECT h.work_key
          FROM p2_horizon h
          WHERE NOT EXISTS (
            SELECT 1 FROM public.importer_lite_tasks active_work
            WHERE active_work.work_key = h.work_key
              AND active_work.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
              AND active_work.state = 'RUNNING'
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
          ORDER BY
            rw.priority ASC,
            rw.operation_rank ASC,
            rw.last_claimed_at ASC NULLS FIRST,
            rw.next_run_at ASC,
            rw.work_key ASC
          LIMIT 64
        )
        SELECT array_agg(cand2.work_key)
        INTO v_candidate_keys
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
               NULLIF(candidate.payload->>'orderKey', '') AS order_key
        FROM public.importer_lite_tasks candidate
        WHERE candidate.work_key = v_work_key
          AND candidate.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
          AND candidate.state IN ('READY', 'RETRY_WAIT')
          AND NULLIF(candidate.payload->>'orderKey', '') IS NOT NULL
          AND (candidate.state = 'READY'
            OR (candidate.state = 'RETRY_WAIT' AND candidate.attempts < candidate.max_attempts
                AND candidate.updated_at > v_retry_cutoff))
        ORDER BY (CASE WHEN candidate.priority <= 1 THEN candidate.priority ELSE 2 END) ASC, NULLIF(candidate.payload->>'orderKey', ''), candidate.id
        LIMIT 12
      ), earliest_pending_chapter AS (
        SELECT rh.id, rh.task_type, rh.priority, rh.state,
               rh.next_run_at, rh.created_at, rh.monitoring, rh.order_key
        FROM raw_head rh
        WHERE NOT (
          rh.task_type = 'IMPORT_CHAPTER' AND rh.priority >= 2
          AND COALESCE(rh.payload->>'manifestP1Repair', 'false') = 'true'
          AND public.importer_lite_manifest_p1_route_deferred(rh.work_id, rh.chapter_key)
        )
        ORDER BY (CASE WHEN rh.priority <= 1 THEN rh.priority ELSE 2 END) ASC, rh.order_key,
          CASE WHEN rh.task_type = 'PUBLISH' THEN 0 ELSE 1 END,
          rh.priority, rh.next_run_at, rh.created_at, rh.id
        LIMIT 1
      ), candidate_pool AS (
        SELECT pending.id, pending.task_type, pending.priority, pending.next_run_at,
               pending.created_at, pending.order_key, false AS historical_p1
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
               candidate.created_at, NULLIF(candidate.payload->>'orderKey', ''), false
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
                 AND COALESCE(candidate.payload->>'deferBehindReadyImport', 'false') <> 'true')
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
              AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
              AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
            ), false),
            COALESCE(bool_or(
              src.enabled = true
              AND COALESCE(src.status, 'ACTIVE') <> 'DISABLED'
              AND COALESCE(src.chapter_ingestion_enabled, true)
              AND COALESCE(sh.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
              AND (sh.cooldown_until IS NULL OR sh.cooldown_until <= v_now)
              AND NOT (v_has_excluded AND cs.source = ANY(p_excluded_sources))
              AND (
                COALESCE(sh.consecutive_failures, 0) < 3
                OR (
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
            IF NOT COALESCE(p_chapters_only, false) AND v_task_priority >= 2 AND v_fallback_task_id IS NULL THEN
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
          next_run_at = GREATEST(next_run_at, v_now + interval '10 seconds'),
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
$function$;
