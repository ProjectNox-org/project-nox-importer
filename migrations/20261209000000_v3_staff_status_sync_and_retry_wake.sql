-- Rodada D: STAFF request lifecycle sync (QUEUED -> IMPORTING -> COMPLETED/BLOCKED)
-- and immediate RETRY_WAIT wake when STAFF prioritization is active.

CREATE OR REPLACE FUNCTION public.importer_lite_staff_priority_sync()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_work_id uuid;
  v_active boolean;
  v_key text;
BEGIN
  v_work_id := COALESCE(NEW.work_id, OLD.work_id);
  IF v_work_id IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.importer_staff_requests
    WHERE work_id = v_work_id AND status IN ('QUEUED', 'IMPORTING', 'RETRYING', 'ACTIVE', 'BLOCKED')
  ) INTO v_active;

  UPDATE public.importer_lite_tasks
  SET priority = CASE WHEN v_active THEN LEAST(base_priority, 1) ELSE base_priority END,
      state = CASE
        WHEN v_active AND monitoring THEN 'READY'
        WHEN v_active AND state = 'RETRY_WAIT' AND COALESCE(reason, '') <> 'SOURCE_RATE_LIMITED' THEN 'READY'
        ELSE state
      END,
      monitoring = CASE WHEN v_active AND monitoring THEN false ELSE monitoring END,
      next_run_at = CASE
        WHEN v_active AND monitoring THEN now()
        WHEN v_active AND state = 'RETRY_WAIT' AND COALESCE(reason, '') <> 'SOURCE_RATE_LIMITED' THEN LEAST(next_run_at, now())
        ELSE next_run_at
      END,
      updated_at = now()
  WHERE work_id = v_work_id AND state IN ('READY', 'RETRY_WAIT', 'BLOCKED');

  IF v_active THEN
    UPDATE public.importer_work_lifecycle
    SET p1_completed = false, updated_at = now()
    WHERE work_id = v_work_id AND p1_completed = true;
  END IF;

  FOR v_key IN SELECT DISTINCT work_key FROM public.importer_lite_tasks WHERE work_id = v_work_id LOOP
    PERFORM public.importer_lite_refresh_ready_work(v_key);
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

CREATE OR REPLACE FUNCTION public.importer_lite_sync_staff_request_status(p_work_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_has_open_request boolean;
  v_has_pending_tasks boolean;
  v_has_blocked boolean;
  v_has_done boolean;
  v_blocked_reason text;
BEGIN
  IF p_work_id IS NULL THEN RETURN; END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.importer_staff_requests
    WHERE work_id = p_work_id AND status IN ('QUEUED', 'IMPORTING', 'RETRYING', 'ACTIVE')
  ) INTO v_has_open_request;

  IF NOT v_has_open_request THEN RETURN; END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.importer_lite_tasks
    WHERE work_id = p_work_id
      AND monitoring = false
      AND state IN ('READY', 'RUNNING', 'RETRY_WAIT')
  ) INTO v_has_pending_tasks;

  IF v_has_pending_tasks THEN
    UPDATE public.importer_staff_requests
       SET status = 'IMPORTING',
           last_attempt_at = COALESCE(last_attempt_at, now()),
           updated_at = now()
     WHERE work_id = p_work_id
       AND status IN ('QUEUED', 'RETRYING');
    RETURN;
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.importer_lite_tasks
    WHERE work_id = p_work_id
      AND monitoring = false
      AND state = 'BLOCKED'
      AND task_type IN ('CATALOG', 'IMPORT_CHAPTER', 'PUBLISH')
  ) INTO v_has_blocked;

  SELECT EXISTS(
    SELECT 1 FROM public.importer_lite_tasks
    WHERE work_id = p_work_id
      AND monitoring = false
      AND state = 'DONE'
      AND task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
  ) INTO v_has_done;

  IF v_has_blocked AND NOT v_has_done THEN
    SELECT reason INTO v_blocked_reason
    FROM public.importer_lite_tasks
    WHERE work_id = p_work_id
      AND monitoring = false
      AND state = 'BLOCKED'
    ORDER BY updated_at DESC
    LIMIT 1;

    UPDATE public.importer_staff_requests
       SET status = 'BLOCKED',
           last_error = COALESCE(v_blocked_reason, last_error),
           updated_at = now()
     WHERE work_id = p_work_id
       AND status IN ('QUEUED', 'IMPORTING', 'RETRYING', 'ACTIVE');
  ELSE
    UPDATE public.importer_staff_requests
       SET status = 'COMPLETED',
           last_error = NULL,
           updated_at = now()
     WHERE work_id = p_work_id
       AND status IN ('QUEUED', 'IMPORTING', 'RETRYING', 'ACTIVE');
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.importer_lite_finish_task(p_task_id uuid, p_worker_id text, p_state text, p_reason text, p_next_run_at timestamp with time zone, p_checkpoint jsonb, p_priority smallint, p_monitoring boolean, p_work_id uuid, p_reset_attempts boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_work_key text;
  v_work_id uuid;
BEGIN
  UPDATE public.importer_lite_tasks
     SET state = p_state,
         reason = p_reason,
         next_run_at = COALESCE(p_next_run_at, next_run_at),
         base_priority = COALESCE(p_priority, base_priority),
         priority = CASE WHEN EXISTS (
           SELECT 1 FROM public.importer_staff_requests s
           WHERE s.work_id = COALESCE(p_work_id, importer_lite_tasks.work_id)
             AND s.status IN ('QUEUED', 'IMPORTING', 'RETRYING', 'ACTIVE')
         ) THEN LEAST(COALESCE(p_priority, base_priority), 1) ELSE COALESCE(p_priority, base_priority) END,
         checkpoint = checkpoint || COALESCE(p_checkpoint, '{}'::jsonb),
         monitoring = COALESCE(p_monitoring, monitoring),
         work_id = COALESCE(p_work_id, work_id),
         attempts = CASE WHEN COALESCE(p_reset_attempts, false) THEN 0 ELSE attempts END,
         lease_owner = NULL,
         lease_until = NULL,
         updated_at = now()
   WHERE id = p_task_id
     AND state = 'RUNNING'
     AND lease_owner = p_worker_id
     AND lease_until > now()
  RETURNING work_key, work_id INTO v_work_key, v_work_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM public.importer_lite_refresh_ready_work(v_work_key);
  IF v_work_id IS NOT NULL AND p_state IN ('DONE', 'BLOCKED') AND COALESCE(p_monitoring, false) = false THEN
    PERFORM public.importer_lite_sync_staff_request_status(v_work_id);
  END IF;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.importer_lite_complete_import_and_publish(p_task_id uuid, p_worker_id text, p_work_id uuid, p_chapter_id uuid, p_pages jsonb, p_fresh boolean, p_source text, p_priority_rank smallint, p_checkpoint jsonb, p_work_key text)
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
BEGIN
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

  UPDATE works
     SET published = true,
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

  PERFORM public.importer_lite_refresh_ready_work(p_work_key);
  PERFORM public.importer_lite_sync_staff_request_status(p_work_id);

  RETURN 'SUCCESS';
END;
$function$;
