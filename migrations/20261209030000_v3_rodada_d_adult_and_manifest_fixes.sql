-- Migration: Fix adult tag-drift on inline publish, heal excessive min_interval_ms/0.25 RPS throttling,
-- unblock dead P0 404/403 tasks (attempts>=2), and terminate unrecoverable Incomplete stored page manifest PUBLISH tasks.

DO $outer$
BEGIN
  IF to_regclass('public.importer_lite_tasks') IS NOT NULL AND to_regclass('public.chapters') IS NOT NULL THEN
    EXECUTE $fn_def$
      CREATE OR REPLACE FUNCTION public.importer_lite_complete_import_and_publish(
        p_task_id uuid,
        p_worker_id text,
        p_work_id uuid,
        p_chapter_id uuid,
        p_pages jsonb,
        p_fresh boolean,
        p_source text,
        p_priority_rank smallint,
        p_checkpoint jsonb,
        p_work_key text
      )
       RETURNS text
       LANGUAGE plpgsql
       SECURITY DEFINER
       SET search_path TO 'public', 'pg_temp'
      AS $function$
      DECLARE
        v_work RECORD;
        v_chap RECORD;
        v_existing_pub RECORD;
        v_pub_at timestamptz;
        v_done int;
        v_is_adult_work boolean := false;
        v_is_adult_source boolean := false;
      BEGIN
        SELECT w.cover_id, w.title, w.slug, w.content_rating, w.age_rating, m.storage_ready, m.bytes
          INTO v_work
          FROM importer_lite_tasks t
          JOIN works w ON w.id = p_work_id
          LEFT JOIN media m ON m.id = w.cover_id
         WHERE t.id = p_task_id AND t.state = 'RUNNING' AND t.lease_owner = p_worker_id AND t.lease_until > now()
         FOR UPDATE OF t, w;

        IF NOT FOUND THEN
          RETURN 'LEASE_LOST';
        END IF;

        IF v_work.title IS NULL OR v_work.slug IS NULL OR v_work.cover_id IS NULL OR v_work.storage_ready IS NOT TRUE OR COALESCE(v_work.bytes, 0) < 1500 THEN
          RETURN 'FALLBACK_TWO_STEP';
        END IF;

        SELECT c.work_id, c.number, c.chapter_kind, c.canonical_chapter_key
          INTO v_chap
          FROM chapters c
         WHERE c.id = p_chapter_id;

        IF FOUND
           AND COALESCE(v_chap.chapter_kind, 'chapter') = 'chapter'
           AND v_chap.number IS NOT NULL THEN
          SELECT existing.id, existing.canonical_chapter_key, existing.published_at
            INTO v_existing_pub
            FROM chapters existing
           WHERE existing.work_id = p_work_id
             AND existing.id <> p_chapter_id
             AND existing.published_at IS NOT NULL
             AND COALESCE(existing.chapter_kind, 'chapter') = 'chapter'
             AND existing.number = v_chap.number
             AND (
               v_chap.canonical_chapter_key ~ '\|chapter\|[0-9]+\.[0-9]*0+\|-'
               OR existing.canonical_chapter_key ~ '\|chapter\|[0-9]+\.[0-9]*0+\|-'
             )
           LIMIT 1;

          IF FOUND THEN
            UPDATE public.importer_lite_chapter_sources cs
               SET canonical_chapter_key = v_existing_pub.canonical_chapter_key,
                   updated_at = now()
             WHERE cs.work_id = p_work_id
               AND cs.canonical_chapter_key = v_chap.canonical_chapter_key
               AND NOT EXISTS (
                 SELECT 1 FROM public.importer_lite_chapter_sources cs_ex
                 WHERE cs_ex.work_id = cs.work_id
                   AND cs_ex.canonical_chapter_key = v_existing_pub.canonical_chapter_key
                   AND cs_ex.source = cs.source
                   AND cs_ex.source_chapter_id = cs.source_chapter_id
               );

            UPDATE importer_lite_tasks
               SET state = 'DONE',
                   lease_owner = NULL,
                   lease_until = NULL,
                   checkpoint = checkpoint || p_checkpoint || jsonb_build_object(
                     'dedupedTrailingZeroDuplicate', true,
                     'canonicalChapterId', v_existing_pub.id::text,
                     'canonicalChapterKey', v_existing_pub.canonical_chapter_key,
                     'publishedAt', v_existing_pub.published_at::text
                   ),
                   updated_at = now()
             WHERE id = p_task_id AND state = 'RUNNING' AND lease_owner = p_worker_id AND lease_until > now();

            GET DIAGNOSTICS v_done = ROW_COUNT;
            IF v_done <> 1 THEN
              RETURN 'TASK_NOT_DONE';
            END IF;

            PERFORM public.importer_lite_refresh_ready_work(p_work_key);
            PERFORM public.importer_lite_sync_staff_request_status(p_work_id);
            RETURN 'SUCCESS';
          END IF;
        END IF;

        PERFORM public.importer_replace_pages(p_chapter_id, p_pages);

        UPDATE chapters
           SET published_at = COALESCE(
                 published_at,
                 GREATEST(
                   clock_timestamp(),
                   COALESCE(
                     (SELECT max(ch_prev.published_at) + interval '1 millisecond'
                        FROM chapters ch_prev
                       WHERE ch_prev.work_id = chapters.work_id
                         AND ch_prev.chapter_order_key < chapters.chapter_order_key
                         AND ch_prev.published_at IS NOT NULL),
                     clock_timestamp()
                   )
                 )
               ),
               is_fresh_release = CASE WHEN published_at IS NULL THEN p_fresh ELSE is_fresh_release END
         WHERE id = p_chapter_id
        RETURNING published_at INTO v_pub_at;

        IF v_pub_at IS NULL THEN
          RETURN 'PUBLISH_FAILED';
        END IF;

        INSERT INTO importer_publication_events
          (chapter_id, transition_at, recorded_at, bucket_minute, is_fresh_release, source, work_id, priority)
        VALUES
          (p_chapter_id, v_pub_at, clock_timestamp(), date_trunc('minute', v_pub_at), p_fresh, p_source, p_work_id, p_priority_rank)
        ON CONFLICT(chapter_id) DO NOTHING;

        v_is_adult_source := lower(COALESCE(p_source, '')) IN (
          'brasilhentai','hanamiheaven','hentaidatia','hentaifusion','hentaihome','hentaiseason',
          'hentaiteca','hentaitokyo','hipercool','horahentai','hqdesexo','instahentai','lapkzone',
          'megahentai','mundohentai','nhentaibr','quadrinhosdesexo','tankouhentai','universohentai','zettahq'
        );

        v_is_adult_work := v_is_adult_source
          OR UPPER(BTRIM(COALESCE(v_work.content_rating, ''))) = 'ADULT_18'
          OR COALESCE(v_work.age_rating, 0) >= 18
          OR EXISTS (
            SELECT 1 FROM work_tags wt JOIN tags tg ON tg.id = wt.tag_id
             WHERE wt.work_id = p_work_id
               AND (
                 lower(tg.slug) IN (
                   'adulto','adulto-18','18','plus-18','18-plus','mais-18','adult','hentai',
                   'manga-hentai','comics-hentai','pornhwa','nsfw','smut','erotica','erotico',
                   'futanari','incesto','incest','creampie','gozar-dentro-creampie','ahegao','bdsm',
                   'netorare','sex-toys','violencia-sexual','sem-censura','com-censura','orgia',
                   'orgy','gangbang','mindbreak','loli','lolicon','shotacon','shota','pedofilia',
                   'doujinshi-18','conteudo-adulto','sexo-explicito','pornografia','pornografico',
                   'porno','explicit','explicito'
                 )
                 OR lower(tg.slug) LIKE '%-hentai'
                 OR tg.name ILIKE '%+18%'
                 OR tg.name ILIKE '%18+%'
                 OR tg.name ILIKE '%hentai%'
                 OR tg.name ILIKE '%nsfw%'
               )
          );

        UPDATE works
           SET published = true,
               content_rating = CASE WHEN v_is_adult_work AND COALESCE(content_rating, 'GENERAL') <> 'ADULT_18' THEN 'ADULT_18' ELSE content_rating END,
               age_rating = CASE WHEN v_is_adult_work AND COALESCE(age_rating, 0) < 18 THEN 18 ELSE age_rating END,
               latest_chapter_published_at = GREATEST(COALESCE(latest_chapter_published_at, v_pub_at), v_pub_at),
               updated_at = now()
         WHERE id = p_work_id;

        UPDATE importer_lite_tasks
           SET state = 'DONE',
               lease_owner = NULL,
               lease_until = NULL,
               checkpoint = checkpoint || p_checkpoint || jsonb_build_object('publishedAt', v_pub_at::text),
               updated_at = now()
         WHERE id = p_task_id AND state = 'RUNNING' AND lease_owner = p_worker_id AND lease_until > now();

        GET DIAGNOSTICS v_done = ROW_COUNT;
        IF v_done <> 1 THEN
          RETURN 'TASK_NOT_DONE';
        END IF;

        PERFORM public.importer_lite_refresh_ready_work(p_work_key);
        PERFORM public.importer_lite_sync_staff_request_status(p_work_id);

        RETURN 'SUCCESS';
      END;
      $function$;
    $fn_def$;
  END IF;

  -- Heal non-rate-limited sources stuck with extreme min_interval_ms (>1500ms) or 0.25 RPS after cooldown expired
  IF to_regclass('public.importer_lite_source_health') IS NOT NULL THEN
    UPDATE public.importer_lite_source_health
       SET min_interval_ms = CASE WHEN min_interval_ms > 1500 THEN 1500 ELSE min_interval_ms END,
           adaptive_rps = CASE
             WHEN health <> 'RATE_LIMITED' AND (cooldown_until IS NULL OR cooldown_until <= now()) AND COALESCE(adaptive_rps, 2.0) <= 0.3 THEN NULL
             ELSE adaptive_rps
           END,
           learned_safe_rps = CASE
             WHEN health <> 'RATE_LIMITED' AND (cooldown_until IS NULL OR cooldown_until <= now()) AND COALESCE(learned_safe_rps, 2.0) <= 0.3 THEN NULL
             ELSE learned_safe_rps
           END,
           adaptive_concurrency = CASE
             WHEN health <> 'RATE_LIMITED' AND (cooldown_until IS NULL OR cooldown_until <= now()) AND COALESCE(adaptive_concurrency, 2) <= 1 THEN NULL
             ELSE adaptive_concurrency
           END,
           learned_safe_concurrency = CASE
             WHEN health <> 'RATE_LIMITED' AND (cooldown_until IS NULL OR cooldown_until <= now()) AND COALESCE(learned_safe_concurrency, 2) <= 1 THEN NULL
             ELSE learned_safe_concurrency
           END,
           updated_at = now()
     WHERE health <> 'RATE_LIMITED'
       AND (cooldown_until IS NULL OR cooldown_until <= now())
       AND (
         min_interval_ms > 1500
         OR COALESCE(adaptive_rps, 2.0) <= 0.3
         OR COALESCE(adaptive_concurrency, 2) <= 1
       );
  END IF;

  -- Unblock P0 dead 404/403/invalid-manifest backlog that already failed >=2 attempts
  IF to_regclass('public.importer_lite_tasks') IS NOT NULL THEN
    UPDATE public.importer_lite_tasks
       SET state = 'BLOCKED',
           lease_owner = NULL,
           lease_until = NULL,
           updated_at = now()
     WHERE priority = 0
       AND state = 'READY'
       AND task_type = 'IMPORT_CHAPTER'
       AND attempts >= 2
       AND reason ~ '^(?:PAGE_HTTP_404|PAGE_HTTP_403|INVALID_PAGE_MANIFEST|PAGE_NON_IMAGE_RESPONSE)';

    UPDATE public.importer_lite_tasks
       SET state = 'BLOCKED',
           lease_owner = NULL,
           lease_until = NULL,
           updated_at = now()
     WHERE task_type = 'PUBLISH'
       AND state IN ('READY', 'RETRY_WAIT')
       AND reason LIKE '%Incomplete stored page manifest%';
  END IF;

  -- Backfill ADULT_18 on GENERAL works that already carry explicit adult tags
  IF to_regclass('public.works') IS NOT NULL AND to_regclass('public.work_tags') IS NOT NULL AND to_regclass('public.tags') IS NOT NULL THEN
    UPDATE public.works w
       SET content_rating = 'ADULT_18',
           age_rating = GREATEST(COALESCE(w.age_rating, 0), 18),
           updated_at = now()
     WHERE COALESCE(w.content_rating, 'GENERAL') <> 'ADULT_18'
       AND EXISTS (
         SELECT 1 FROM public.work_tags wt JOIN public.tags tg ON tg.id = wt.tag_id
          WHERE wt.work_id = w.id
            AND (
              lower(tg.slug) IN (
                'adulto','adulto-18','18','plus-18','18-plus','mais-18','adult','hentai',
                'manga-hentai','comics-hentai','pornhwa','nsfw','smut','erotica','erotico',
                'futanari','incesto','incest','creampie','gozar-dentro-creampie','ahegao','bdsm',
                'netorare','sex-toys','violencia-sexual','sem-censura','com-censura','orgia',
                'orgy','gangbang','mindbreak','loli','lolicon','shotacon','shota','pedofilia',
                'doujinshi-18','conteudo-adulto','sexo-explicito','pornografia','pornografico',
                'porno','explicit','explicito'
              )
              OR lower(tg.slug) LIKE '%-hentai'
              OR tg.name ILIKE '%+18%'
              OR tg.name ILIKE '%18+%'
              OR tg.name ILIKE '%hentai%'
              OR tg.name ILIKE '%nsfw%'
            )
       );
  END IF;

  -- Re-open legacy fbsquadx.com fleurblanche tasks blocked on ownership check now that FleurBlancheAdapter maps fbsquadx.com -> squadxfbs.com
  IF to_regclass('public.importer_lite_tasks') IS NOT NULL AND to_regclass('public.importer_lite_chapter_sources') IS NOT NULL THEN
    UPDATE public.importer_lite_tasks t
       SET state = 'READY',
           reason = NULL,
           lease_owner = NULL,
           lease_until = NULL,
           attempts = 0,
           next_run_at = now(),
           updated_at = now()
     WHERE t.state = 'BLOCKED'
       AND t.reason = 'SOURCE_CHAPTER_OWNERSHIP_UNVERIFIED'
       AND EXISTS (
         SELECT 1 FROM public.importer_lite_chapter_sources cs
         WHERE cs.work_id = t.work_id
           AND cs.canonical_chapter_key = t.chapter_key
           AND cs.source = 'fleurblanche'
           AND cs.source_chapter_id ILIKE '%fbsquadx.com%'
       );
  END IF;

  IF to_regclass('public.importer_sources') IS NOT NULL THEN
    UPDATE public.importer_sources
       SET rate_limit_per_second = CASE id
             WHEN 'animy' THEN GREATEST(COALESCE(rate_limit_per_second, 2.0), 4.0)
             WHEN 'egotoons' THEN GREATEST(COALESCE(rate_limit_per_second, 1.5), 2.5)
             ELSE rate_limit_per_second
           END
     WHERE id IN ('animy', 'egotoons');
  END IF;
END
$outer$;
