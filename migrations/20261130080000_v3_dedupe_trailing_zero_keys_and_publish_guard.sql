-- Segment 01/24 Remediation (Attempt 3 -> 4):
-- 1) Prevent numeric trailing-zero duplicate chapter publications (e.g. pre-PR#1035 Britannia
--    keys `pt-br|default|chapter|142.10|-` vs canonical `142.1`) inside
--    public.importer_lite_complete_import_and_publish.
-- 2) Safely migrate/deduplicate existing pending trailing-zero Britannia-only tasks where the
--    canonical stripped key already exists in chapters or importer_lite_tasks, preserving
--    importer_lite_chapter_sources routes.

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
SET search_path TO 'public'
AS $function$
DECLARE
  v_work RECORD;
  v_chap RECORD;
  v_existing_pub RECORD;
  v_pub_at timestamptz;
  v_done int;
BEGIN
  -- 1. Verify task ownership & presentation
  SELECT w.cover_id, w.title, w.slug, m.storage_ready, m.bytes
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

  -- Guard against trailing-zero DECIMAL(8,2) formatting collisions in EITHER order (e.g. `142.10` vs `142.1`)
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
      RETURN 'SUCCESS';
    END IF;
  END IF;

  -- 2. Replace pages atomically
  PERFORM public.importer_replace_pages(p_chapter_id, p_pages);

  -- 3. Publish chapter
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

  -- 4. Publication event
  INSERT INTO importer_publication_events
    (chapter_id, transition_at, recorded_at, bucket_minute, is_fresh_release, source, work_id, priority)
  VALUES
    (p_chapter_id, v_pub_at, clock_timestamp(), date_trunc('minute', v_pub_at), p_fresh, p_source, p_work_id, p_priority_rank)
  ON CONFLICT(chapter_id) DO NOTHING;

  -- 5. Update work latest published
  UPDATE works
     SET published = true,
         latest_chapter_published_at = GREATEST(COALESCE(latest_chapter_published_at, v_pub_at), v_pub_at),
         updated_at = now()
   WHERE id = p_work_id;

  -- 6. Mark task DONE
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

  -- 7. Source health update
  UPDATE importer_lite_source_health
     SET health = 'HEALTHY',
         cooldown_until = NULL,
         consecutive_failures = 0,
         last_error = NULL,
         updated_at = now()
   WHERE source = p_source
     AND (
          health IS DISTINCT FROM 'HEALTHY'
       OR consecutive_failures > 0
       OR cooldown_until IS NOT NULL
     )
     AND NOT (
          health = 'RATE_LIMITED'
      AND cooldown_until > now()
     );

  -- 8. Refresh ready work projection
  PERFORM public.importer_lite_refresh_ready_work(p_work_key);

  RETURN 'SUCCESS';
END;
$function$;

DO $$
DECLARE
  v_rec RECORD;
  v_stripped_key text;
  v_has_canonical boolean;
  v_affected_work_keys text[] := '{}'::text[];
  v_wk text;
BEGIN
  FOR v_rec IN
    SELECT t.id, t.work_id, t.work_key, t.chapter_key
    FROM public.importer_lite_tasks t
    WHERE t.state IN ('READY', 'RETRY_WAIT')
      AND t.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
      AND t.chapter_key ~ '^[^|]+\|[^|]+\|chapter\|[0-9]+\.[0-9]*0\|-'
      AND EXISTS (
        SELECT 1 FROM public.importer_lite_chapter_sources cs
        WHERE cs.work_id = t.work_id
          AND cs.canonical_chapter_key = t.chapter_key
          AND cs.source = 'imperiodabritannia'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.importer_lite_chapter_sources cs2
        WHERE cs2.work_id = t.work_id
          AND cs2.canonical_chapter_key = t.chapter_key
          AND cs2.source <> 'imperiodabritannia'
      )
  LOOP
    v_stripped_key := regexp_replace(
      regexp_replace(v_rec.chapter_key, '^([^|]+\|[^|]+\|chapter\|[0-9]+)\.0+(\|-.*)$', '\1\2'),
      '^([^|]+\|[^|]+\|chapter\|[0-9]+\.[0-9]*[1-9])0+(\|-.*)$',
      '\1\2'
    );
    IF v_stripped_key = v_rec.chapter_key THEN
      CONTINUE;
    END IF;

    SELECT (
      EXISTS (SELECT 1 FROM public.chapters ch WHERE ch.work_id = v_rec.work_id AND ch.canonical_chapter_key = v_stripped_key AND ch.published_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM public.importer_lite_tasks t2 WHERE t2.work_id = v_rec.work_id AND t2.chapter_key = v_stripped_key AND t2.task_type IN ('IMPORT_CHAPTER', 'PUBLISH'))
    ) INTO v_has_canonical;

    IF v_has_canonical THEN
      UPDATE public.importer_lite_chapter_sources cs
         SET canonical_chapter_key = v_stripped_key,
             updated_at = now()
       WHERE cs.work_id = v_rec.work_id
         AND cs.canonical_chapter_key = v_rec.chapter_key
         AND NOT EXISTS (
           SELECT 1 FROM public.importer_lite_chapter_sources cs_ex
           WHERE cs_ex.work_id = cs.work_id
             AND cs_ex.canonical_chapter_key = v_stripped_key
             AND cs_ex.source = cs.source
             AND cs_ex.source_chapter_id = cs.source_chapter_id
         );

      UPDATE public.importer_lite_tasks
      SET state = 'DONE',
          lease_owner = NULL,
          lease_until = NULL,
          checkpoint = checkpoint || jsonb_build_object('dedupedPrePR1035TrailingZero', true, 'canonicalKey', v_stripped_key),
          updated_at = now()
      WHERE id = v_rec.id;

      IF NOT (v_rec.work_key = ANY(v_affected_work_keys)) THEN
        v_affected_work_keys := array_append(v_affected_work_keys, v_rec.work_key);
      END IF;
    END IF;
  END LOOP;

  FOREACH v_wk IN ARRAY v_affected_work_keys LOOP
    PERFORM public.importer_lite_refresh_ready_work(v_wk);
  END LOOP;
END;
$$;
