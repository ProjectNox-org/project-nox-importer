-- Gerado por scripts/gen-test-schema.sh a partir de nox_prodclone. Não editar à mão.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='nox_app') THEN CREATE ROLE nox_app; END IF; IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='notification_email_relay') THEN CREATE ROLE notification_email_relay; END IF; END $$;
CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY); CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
SET check_function_bodies = false;
--
-- PostgreSQL database dump
--


-- Dumped from database version 18.7
-- Dumped by pg_dump version 18.7


--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--



--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--



--
-- Name: ach_eval_comment_like(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ach_eval_comment_like() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  v_author uuid;
BEGIN
  SELECT user_id INTO v_author FROM public.comments WHERE id = NEW.comment_id;
  IF v_author IS NOT NULL AND v_author <> NEW.user_id THEN
    PERFORM public.evaluate_achievements(v_author, 'COMMENTS');
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: ach_eval_follow(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ach_eval_follow() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  PERFORM public.evaluate_achievements(NEW.follower_id, 'SOCIAL');
  PERFORM public.evaluate_achievements(NEW.following_id, 'SOCIAL');
  RETURN NEW;
END;
$$;


--
-- Name: ach_eval_member(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ach_eval_member() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  v_keys text[] := ARRAY[]::text[];
BEGIN
  IF NEW.bio IS DISTINCT FROM OLD.bio THEN
    v_keys := array_append(v_keys, 'PROFILE_UPDATED');
  END IF;
  IF NEW.avatar_id IS DISTINCT FROM OLD.avatar_id THEN
    v_keys := array_append(v_keys, 'AVATAR_UPLOADED');
  END IF;
  IF NEW.banner_id IS DISTINCT FROM OLD.banner_id THEN
    v_keys := array_append(v_keys, 'BANNER_UPLOADED');
  END IF;
  IF (NEW.avatar_id IS DISTINCT FROM OLD.avatar_id)
     OR (NEW.banner_id IS DISTINCT FROM OLD.banner_id)
     OR (NEW.bio IS DISTINCT FROM OLD.bio) THEN
    v_keys := array_append(v_keys, 'PROFILE_COMPLETED');
  END IF;
  IF (NEW.equipped_banner_id IS DISTINCT FROM OLD.equipped_banner_id)
     OR (NEW.equipped_comment_banner_id IS DISTINCT FROM OLD.equipped_comment_banner_id) THEN
    v_keys := array_append(v_keys, 'BANNER_EQUIPPED');
  END IF;
  IF NEW.equipped_title_id IS DISTINCT FROM OLD.equipped_title_id THEN
    v_keys := array_append(v_keys, 'TITLE_EQUIPPED');
  END IF;
  IF NEW.avatar_frame_id IS DISTINCT FROM OLD.avatar_frame_id THEN
    v_keys := array_append(v_keys, 'FRAME_EQUIPPED');
  END IF;
  IF NEW.name_color IS DISTINCT FROM OLD.name_color THEN
    v_keys := array_append(v_keys, 'NAME_COLOR_EQUIPPED');
  END IF;

  IF array_length(v_keys, 1) IS NOT NULL THEN
    PERFORM public.evaluate_achievements(NEW.id, 'PROFILE', v_keys);
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: ach_eval_member_insert(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ach_eval_member_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  PERFORM public.evaluate_achievements(NEW.id, 'ACCOUNT', ARRAY['ACCOUNT_CREATED']);
  RETURN NEW;
END;
$$;


--
-- Name: ach_eval_member_xp(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ach_eval_member_xp() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  IF current_setting('nox.in_ach_eval', true) = '1' THEN
    RETURN NEW;
  END IF;
  PERFORM public.evaluate_achievements(NEW.id, 'PROGRESSION');
  RETURN NEW;
END;
$$;


--
-- Name: ach_eval_reaction(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ach_eval_reaction() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $_$
DECLARE
  v_uid uuid;
BEGIN
  IF NEW.visitor_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    v_uid := NEW.visitor_id::uuid;
    IF EXISTS (SELECT 1 FROM public.members WHERE id = v_uid) THEN
      PERFORM public.evaluate_achievements(v_uid, 'SOCIAL');
    END IF;
  END IF;
  RETURN NEW;
END;
$_$;


--
-- Name: ach_eval_row(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ach_eval_row() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  g text := CASE TG_TABLE_NAME
    WHEN 'reading' THEN 'READING'
    WHEN 'library' THEN 'LIBRARY'
    WHEN 'comments' THEN 'COMMENTS'
    WHEN 'member_inventory' THEN 'SHOP'
    WHEN 'member_achievement_activities' THEN 'ACTIVITY'
    ELSE 'ALL'
  END;
BEGIN
  IF TG_TABLE_NAME = 'reading' THEN
    IF TG_OP = 'INSERT'
       OR (NEW.completed_at IS NOT NULL AND OLD.completed_at IS NULL)
       OR (coalesce(NEW.active_read_seconds, 0) >= 1800 AND coalesce(OLD.active_read_seconds, 0) < 1800) THEN
      PERFORM public.evaluate_achievements(NEW.user_id, 'READING');
    END IF;
    RETURN NEW;
  END IF;
  PERFORM public.evaluate_achievements(NEW.user_id, g);
  RETURN NEW;
END;
$$;


--
-- Name: achievement_condition_group(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.achievement_condition_group(ct text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT CASE upper(coalesce(ct, ''))
    WHEN 'ACCOUNT_CREATED' THEN 'ACCOUNT'
    WHEN 'PROFILE_UPDATED' THEN 'PROFILE'
    WHEN 'PROFILE_COMPLETED' THEN 'PROFILE'
    WHEN 'AVATAR_UPLOADED' THEN 'PROFILE'
    WHEN 'BANNER_UPLOADED' THEN 'PROFILE'
    WHEN 'BANNER_EQUIPPED' THEN 'PROFILE'
    WHEN 'TITLE_EQUIPPED' THEN 'PROFILE'
    WHEN 'FRAME_EQUIPPED' THEN 'PROFILE'
    WHEN 'NAME_COLOR_EQUIPPED' THEN 'PROFILE'
    WHEN 'ITEMS_PURCHASED' THEN 'SHOP'
    WHEN 'MYTHIC_PURCHASED' THEN 'SHOP'
    WHEN 'LIBRARY_COUNT' THEN 'LIBRARY'
    WHEN 'FAVORITES_COUNT' THEN 'LIBRARY'
    WHEN 'COMMENTS_POSTED' THEN 'COMMENTS'
    WHEN 'COMMENTS_COUNT' THEN 'COMMENTS'
    WHEN 'LIKES_RECEIVED' THEN 'COMMENTS'
    WHEN 'REACTIONS_COUNT' THEN 'SOCIAL'
    WHEN 'FOLLOWING_COUNT' THEN 'SOCIAL'
    WHEN 'FOLLOWERS_COUNT' THEN 'SOCIAL'
    WHEN 'LEVEL_REACHED' THEN 'PROGRESSION'
    WHEN 'SEARCH_USED' THEN 'ACTIVITY'
    WHEN 'TAG_FILTER_USED' THEN 'ACTIVITY'
    WHEN 'MOST_READ_CHECKED' THEN 'ACTIVITY'
    WHEN 'RANKING_VISITED' THEN 'ACTIVITY'
    WHEN 'SCAN_PAGE_VIEW' THEN 'ACTIVITY'
    WHEN 'OFFLINE_DOWNLOADS' THEN 'ACTIVITY'
    WHEN 'OFFLINE_BATCH' THEN 'ACTIVITY'
    WHEN 'EASTER_EGG' THEN 'ACTIVITY'
    WHEN 'CHAPTERS_READ' THEN 'READING'
    WHEN 'WORKS_STARTED' THEN 'READING'
    WHEN 'WORKS_COMPLETED' THEN 'READING'
    WHEN 'PERFECT_READ_RATIO' THEN 'READING'
    WHEN 'DISTANT_SKY_CHAPTERS' THEN 'READING'
    WHEN 'MANGA_READ' THEN 'READING'
    WHEN 'MANHUA_READ' THEN 'READING'
    WHEN 'MANHWA_READ' THEN 'READING'
    WHEN 'WEBTOON_READ' THEN 'READING'
    WHEN 'GENRE_ADULT' THEN 'READING'
    WHEN 'GENRE_ACTION' THEN 'READING'
    WHEN 'GENRE_COMEDY' THEN 'READING'
    WHEN 'GENRE_FANTASY' THEN 'READING'
    WHEN 'GENRE_HORROR' THEN 'READING'
    WHEN 'GENRE_ROMANCE' THEN 'READING'
    WHEN 'GENRE_SCIFI' THEN 'READING'
    WHEN 'GENRE_DRAMA' THEN 'READING'
    WHEN 'GENRE_ISEKAI' THEN 'READING'
    WHEN 'GENRE_MURIM' THEN 'READING'
    WHEN 'OFFICIAL_SCAN_READ' THEN 'READING'
    WHEN 'PARTNER_SCAN_READ' THEN 'READING'
    WHEN 'MARATHON_CHAPTERS' THEN 'READING'
    WHEN 'STREAK_SAME_WORK' THEN 'READING'
    WHEN 'DAILY_MARATHON' THEN 'READING'
    WHEN 'MIDNIGHT_READING' THEN 'READING'
    WHEN 'SPEED_READING' THEN 'READING'
    WHEN 'PROLONGED_CHAPTER' THEN 'READING'
    ELSE 'OTHER'
  END;
$$;


--
-- Name: achievement_metrics(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.achievement_metrics(p_user uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE m jsonb;
BEGIN
  SELECT jsonb_build_object(
    'ACCOUNT_CREATED', 1,
    'PROFILE_UPDATED', CASE WHEN coalesce(bio,'') <> '' THEN 1 ELSE 0 END,
    'AVATAR_UPLOADED', CASE WHEN avatar_id IS NOT NULL THEN 1 ELSE 0 END,
    'BANNER_UPLOADED', CASE WHEN banner_id IS NOT NULL THEN 1 ELSE 0 END,
    'BANNER_EQUIPPED', CASE WHEN equipped_banner_id IS NOT NULL THEN 1 ELSE 0 END,
    'TITLE_EQUIPPED', CASE WHEN equipped_title_id IS NOT NULL THEN 1 ELSE 0 END,
    'FRAME_EQUIPPED', CASE WHEN avatar_frame_id IS NOT NULL THEN 1 ELSE 0 END,
    'NAME_COLOR_EQUIPPED', CASE WHEN name_color IS NOT NULL AND name_color <> '' THEN 1 ELSE 0 END,
    'CHAPTERS_READ', (SELECT count(DISTINCT r.chapter_id) FROM reading r WHERE r.user_id = p_user AND r.completed_at IS NOT NULL),
    'WORKS_STARTED', (SELECT count(DISTINCT c.work_id) FROM reading r JOIN chapters c ON c.id=r.chapter_id WHERE r.user_id=p_user),
    'COMMENTS_POSTED', (SELECT count(*) FROM comments c WHERE c.user_id=p_user),
    'LIKES_RECEIVED', (SELECT count(*) FROM comment_likes cl JOIN comments c ON c.id=cl.comment_id WHERE c.user_id=p_user),
    'FAVORITES_COUNT', (SELECT count(*) FROM library l WHERE l.user_id=p_user AND l.favorite=true),
    'LIBRARY_COUNT', (SELECT count(*) FROM library l WHERE l.user_id=p_user),
    'ITEMS_PURCHASED', (SELECT count(*) FROM member_inventory mi WHERE mi.user_id=p_user),
    'DISTANT_SKY_CHAPTERS', (SELECT count(DISTINCT r.chapter_id) FROM reading r JOIN chapters c ON c.id=r.chapter_id JOIN works w ON w.id=c.work_id WHERE r.user_id=p_user AND r.completed_at IS NOT NULL AND w.slug='distant-sky')
  ) INTO m FROM members WHERE id=p_user;
  RETURN coalesce(m,'{}'::jsonb);
END $$;


--
-- Name: achievement_metrics(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.achievement_metrics(p_user uuid, p_since timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  v_member record;
  v_reading jsonb;
  v_social jsonb;
  v_activity jsonb;
BEGIN
  SELECT
    id, bio, avatar_id, banner_id, equipped_banner_id, equipped_comment_banner_id,
    equipped_title_id, avatar_frame_id, name_color, xp, season_xp, lifetime_xp
  INTO v_member
  FROM public.members
  WHERE id = p_user;

  IF NOT FOUND THEN
    RETURN '{}'::jsonb;
  END IF;

  -- Reading, genre, format, scan, completion and temporal metrics
  WITH completed_reads AS (
    SELECT
      r.chapter_id,
      r.completed_at,
      r.started_at,
      r.active_read_seconds,
      c.work_id,
      upper(coalesce(w.kind::text, '')) AS work_kind,
      upper(coalesce(w.content_rating::text, '')) AS content_rating,
      w.slug AS work_slug
    FROM public.reading r
    JOIN public.chapters c ON c.id = r.chapter_id
    JOIN public.works w ON w.id = c.work_id
    WHERE r.user_id = p_user
      AND r.completed_at IS NOT NULL
      AND (p_since IS NULL OR r.completed_at > p_since)
  ),
  all_user_completed_by_work AS (
    SELECT
      c.work_id,
      count(DISTINCT r.chapter_id)::int AS user_done,
      max(r.completed_at) AS last_completed_at
    FROM public.reading r
    JOIN public.chapters c ON c.id = r.chapter_id
    WHERE r.user_id = p_user
      AND r.completed_at IS NOT NULL
      AND c.published_at IS NOT NULL
    GROUP BY c.work_id
  ),
  started_works AS (
    SELECT DISTINCT c.work_id
    FROM public.reading r
    JOIN public.chapters c ON c.id = r.chapter_id
    WHERE r.user_id = p_user
      AND (p_since IS NULL OR r.started_at > p_since OR r.completed_at > p_since)
  ),
  work_totals AS (
    SELECT c.work_id, count(*)::int AS total_pub
    FROM public.chapters c
    JOIN public.works w ON w.id = c.work_id
    WHERE c.published_at IS NOT NULL
      AND w.published IS NOT FALSE
      AND c.work_id IN (
        SELECT work_id FROM started_works
        UNION
        SELECT work_id FROM all_user_completed_by_work
      )
    GROUP BY c.work_id
  ),
  completed_works AS (
    SELECT
      auc.work_id,
      auc.last_completed_at
    FROM all_user_completed_by_work auc
    JOIN work_totals wt ON wt.work_id = auc.work_id
    WHERE wt.total_pub > 0
      AND auc.user_done >= wt.total_pub
      AND (p_since IS NULL OR auc.last_completed_at > p_since)
  ),
  perfect_ratio AS (
    SELECT
      CASE
        WHEN (SELECT count(*) FROM started_works) >= 1
         AND NOT EXISTS (
           SELECT 1
           FROM started_works sw
           LEFT JOIN work_totals wt ON wt.work_id = sw.work_id
           LEFT JOIN all_user_completed_by_work auc ON auc.work_id = sw.work_id
           WHERE wt.total_pub IS NULL OR wt.total_pub = 0 OR coalesce(auc.user_done, 0) < wt.total_pub
         )
        THEN 1 ELSE 0
      END AS val
  ),
  ordered_reads AS (
    SELECT
      chapter_id,
      work_id,
      completed_at,
      lag(work_id) OVER (ORDER BY completed_at ASC, chapter_id ASC) AS prev_work_id,
      lag(completed_at) OVER (ORDER BY completed_at ASC, chapter_id ASC) AS prev_completed_at,
      lag(completed_at, 9) OVER (ORDER BY completed_at ASC, chapter_id ASC) AS tenth_prev_at
    FROM completed_reads
  ),
  streak_islands AS (
    SELECT
      work_id,
      sum(
        CASE
          WHEN prev_work_id IS DISTINCT FROM work_id
            OR (completed_at - prev_completed_at) > interval '60 minutes'
          THEN 1 ELSE 0
        END
      ) OVER (ORDER BY completed_at ASC, chapter_id ASC) AS grp
    FROM ordered_reads
  ),
  streak_max AS (
    SELECT coalesce(max(cnt), 0)::int AS max_streak
    FROM (
      SELECT grp, count(*)::int AS cnt
      FROM streak_islands
      GROUP BY grp
    ) s
  ),
  daily_max AS (
    SELECT coalesce(max(day_cnt), 0)::int AS max_day
    FROM (
      SELECT (completed_at AT TIME ZONE 'America/Sao_Paulo')::date AS d, count(DISTINCT chapter_id)::int AS day_cnt
      FROM completed_reads
      GROUP BY 1
    ) d
  ),
  speed_chk AS (
    SELECT CASE WHEN EXISTS (
      SELECT 1 FROM ordered_reads
      WHERE tenth_prev_at IS NOT NULL
        AND (completed_at - tenth_prev_at) <= interval '15 minutes'
        AND (completed_at - tenth_prev_at) >= interval '60 seconds'
    ) THEN 1 ELSE 0 END AS val
  ),
  midnight_chk AS (
    SELECT CASE WHEN EXISTS (
      SELECT 1 FROM completed_reads
      WHERE EXTRACT(HOUR FROM (completed_at AT TIME ZONE 'America/Sao_Paulo')) IN (3, 4)
    ) THEN 1 ELSE 0 END AS val
  ),
  prolonged_chk AS (
    SELECT CASE
      WHEN p_since IS NULL THEN (
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM public.reading r
          WHERE r.user_id = p_user AND r.active_read_seconds >= 1800
        ) THEN 1 ELSE 0 END
      )
      ELSE (
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM public.reading_time_sessions s
          WHERE s.user_id = p_user AND s.started_at > p_since
          GROUP BY s.chapter_id
          HAVING sum(s.active_seconds) >= 1800
        ) THEN 1 ELSE 0 END
      )
    END AS val
  ),
  work_tag_slugs AS (
    SELECT wt.work_id, array_agg(DISTINCT lower(t.slug)) AS slugs
    FROM public.work_tags wt
    JOIN public.tags t ON t.id = wt.tag_id
    WHERE wt.work_id IN (SELECT DISTINCT work_id FROM completed_reads)
    GROUP BY wt.work_id
  ),
  scan_flags AS (
    SELECT
      cr.chapter_id,
      EXISTS (
        SELECT 1 FROM public.chapter_scans cs JOIN public.scans s ON s.id = cs.scan_id
        WHERE cs.chapter_id = cr.chapter_id AND s.is_official = true AND s.status = 'ACTIVE'
      ) OR EXISTS (
        SELECT 1 FROM public.work_scans ws JOIN public.scans s ON s.id = ws.scan_id
        WHERE ws.work_id = cr.work_id AND s.is_official = true AND s.status = 'ACTIVE'
      ) AS is_official_scan,
      EXISTS (
        SELECT 1 FROM public.chapter_scans cs JOIN public.scans s ON s.id = cs.scan_id
        WHERE cs.chapter_id = cr.chapter_id AND s.is_official = false AND s.status = 'ACTIVE'
      ) OR EXISTS (
        SELECT 1 FROM public.work_scans ws JOIN public.scans s ON s.id = ws.scan_id
        WHERE ws.work_id = cr.work_id AND s.is_official = false AND s.status = 'ACTIVE'
      ) AS is_partner_scan
    FROM (SELECT DISTINCT chapter_id, work_id FROM completed_reads) cr
  )
  SELECT jsonb_build_object(
    'CHAPTERS_READ', (SELECT count(DISTINCT chapter_id)::int FROM completed_reads),
    'WORKS_STARTED', (SELECT count(*)::int FROM started_works),
    'WORKS_COMPLETED', (SELECT count(*)::int FROM completed_works),
    'PERFECT_READ_RATIO', (SELECT val FROM perfect_ratio),
    'DISTANT_SKY_CHAPTERS', (SELECT count(DISTINCT chapter_id)::int FROM completed_reads WHERE work_slug = 'distant-sky'),
    'MANGA_READ', (SELECT count(DISTINCT chapter_id)::int FROM completed_reads WHERE work_kind = 'MANGA'),
    'MANHUA_READ', (SELECT count(DISTINCT chapter_id)::int FROM completed_reads WHERE work_kind = 'MANHUA'),
    'MANHWA_READ', (SELECT count(DISTINCT chapter_id)::int FROM completed_reads WHERE work_kind = 'MANHWA'),
    'WEBTOON_READ', (SELECT count(DISTINCT chapter_id)::int FROM completed_reads WHERE work_kind = 'WEBTOON'),
    'GENRE_ADULT', (SELECT count(DISTINCT chapter_id)::int FROM completed_reads WHERE content_rating = 'ADULT_18'),
    'GENRE_ACTION', (SELECT count(DISTINCT cr.chapter_id)::int FROM completed_reads cr JOIN work_tag_slugs wts ON wts.work_id = cr.work_id WHERE wts.slugs && ARRAY['acao','action']),
    'GENRE_COMEDY', (SELECT count(DISTINCT cr.chapter_id)::int FROM completed_reads cr JOIN work_tag_slugs wts ON wts.work_id = cr.work_id WHERE wts.slugs && ARRAY['comedia','comedy','vida-escolar','school-life','escolar']),
    'GENRE_FANTASY', (SELECT count(DISTINCT cr.chapter_id)::int FROM completed_reads cr JOIN work_tag_slugs wts ON wts.work_id = cr.work_id WHERE wts.slugs && ARRAY['fantasia','fantasy','magia','magic']),
    'GENRE_HORROR', (SELECT count(DISTINCT cr.chapter_id)::int FROM completed_reads cr JOIN work_tag_slugs wts ON wts.work_id = cr.work_id WHERE wts.slugs && ARRAY['terror','horror','sobrenatural','supernatural','suspense','thriller']),
    'GENRE_ROMANCE', (SELECT count(DISTINCT cr.chapter_id)::int FROM completed_reads cr JOIN work_tag_slugs wts ON wts.work_id = cr.work_id WHERE wts.slugs && ARRAY['romance']),
    'GENRE_SCIFI', (SELECT count(DISTINCT cr.chapter_id)::int FROM completed_reads cr JOIN work_tag_slugs wts ON wts.work_id = cr.work_id WHERE wts.slugs && ARRAY['ficcao-cientifica','sci-fi','scifi','cyberpunk']),
    'GENRE_DRAMA', (SELECT count(DISTINCT cr.work_id)::int FROM completed_reads cr JOIN work_tag_slugs wts ON wts.work_id = cr.work_id WHERE wts.slugs && ARRAY['drama']),
    'GENRE_ISEKAI', (SELECT count(DISTINCT cr.work_id)::int FROM completed_reads cr JOIN work_tag_slugs wts ON wts.work_id = cr.work_id WHERE wts.slugs && ARRAY['isekai']),
    'GENRE_MURIM', (SELECT count(DISTINCT cr.work_id)::int FROM completed_reads cr JOIN work_tag_slugs wts ON wts.work_id = cr.work_id WHERE wts.slugs && ARRAY['murim','artes-marciais','martial-arts']),
    'OFFICIAL_SCAN_READ', (SELECT count(*)::int FROM scan_flags WHERE is_official_scan),
    'PARTNER_SCAN_READ', (SELECT count(*)::int FROM scan_flags WHERE is_partner_scan),
    'MARATHON_CHAPTERS', (SELECT max_streak FROM streak_max),
    'STREAK_SAME_WORK', (SELECT max_streak FROM streak_max),
    'DAILY_MARATHON', (SELECT max_day FROM daily_max),
    'SPEED_READING', (SELECT val FROM speed_chk),
    'MIDNIGHT_READING', (SELECT val FROM midnight_chk),
    'PROLONGED_CHAPTER', (SELECT val FROM prolonged_chk)
  ) INTO v_reading;

  -- Social, comments, library, shop and progression metrics
  SELECT jsonb_build_object(
    'ACCOUNT_CREATED', 1,
    'PROFILE_UPDATED', CASE WHEN length(btrim(coalesce(v_member.bio, ''))) > 0 THEN 1 ELSE 0 END,
    'AVATAR_UPLOADED', CASE WHEN v_member.avatar_id IS NOT NULL THEN 1 ELSE 0 END,
    'BANNER_UPLOADED', CASE WHEN v_member.banner_id IS NOT NULL THEN 1 ELSE 0 END,
    'PROFILE_COMPLETED', CASE WHEN v_member.avatar_id IS NOT NULL AND v_member.banner_id IS NOT NULL AND length(btrim(coalesce(v_member.bio, ''))) > 0 THEN 1 ELSE 0 END,
    'BANNER_EQUIPPED', CASE WHEN coalesce(nullif(v_member.equipped_banner_id, ''), nullif(v_member.equipped_comment_banner_id, '')) IS NOT NULL THEN 1 ELSE 0 END,
    'TITLE_EQUIPPED', CASE WHEN nullif(v_member.equipped_title_id, '') IS NOT NULL AND v_member.equipped_title_id <> 'iniciado-nox' THEN 1 ELSE 0 END,
    'FRAME_EQUIPPED', CASE WHEN nullif(v_member.avatar_frame_id, '') IS NOT NULL THEN 1 ELSE 0 END,
    'NAME_COLOR_EQUIPPED', CASE WHEN nullif(v_member.name_color, '') IS NOT NULL THEN 1 ELSE 0 END,
    'LEVEL_REACHED', LEAST(100, GREATEST(1, floor(sqrt(1 + GREATEST(0, coalesce(v_member.xp, 0), coalesce(v_member.season_xp, 0))::numeric / 50.0))::int)),
    'COMMENTS_POSTED', (SELECT count(*)::int FROM public.comments c WHERE c.user_id = p_user AND c.removed = false AND (p_since IS NULL OR c.created_at > p_since)),
    'COMMENTS_COUNT', (SELECT count(*)::int FROM public.comments c WHERE c.user_id = p_user AND c.removed = false AND (p_since IS NULL OR c.created_at > p_since)),
    'LIKES_RECEIVED', (SELECT count(*)::int FROM public.comment_likes cl JOIN public.comments c ON c.id = cl.comment_id WHERE c.user_id = p_user AND cl.user_id <> p_user AND c.removed = false),
    'REACTIONS_COUNT', (SELECT count(*)::int FROM public.chapter_reactions cr WHERE cr.visitor_id = p_user::text AND (p_since IS NULL OR cr.created_at > p_since)),
    'FOLLOWING_COUNT', (SELECT count(*)::int FROM public.user_follows uf WHERE uf.follower_id = p_user AND (p_since IS NULL OR uf.created_at > p_since)),
    'FOLLOWERS_COUNT', (SELECT count(*)::int FROM public.user_follows uf WHERE uf.following_id = p_user AND (p_since IS NULL OR uf.created_at > p_since)),
    'FAVORITES_COUNT', (SELECT count(*)::int FROM public.library l WHERE l.user_id = p_user AND l.favorite = true AND (p_since IS NULL OR l.updated_at > p_since)),
    'LIBRARY_COUNT', (SELECT count(*)::int FROM public.library l WHERE l.user_id = p_user AND (p_since IS NULL OR l.updated_at > p_since)),
    'ITEMS_PURCHASED', (SELECT count(DISTINCT mi.item_id)::int FROM public.member_inventory mi WHERE mi.user_id = p_user AND (p_since IS NULL OR mi.acquired_at > p_since)),
    'MYTHIC_PURCHASED', (SELECT count(DISTINCT mi.item_id)::int FROM public.member_inventory mi JOIN public.shop_items si ON si.id = mi.item_id WHERE mi.user_id = p_user AND upper(si.rarity) IN ('MITICA', 'MYTHIC') AND (p_since IS NULL OR mi.acquired_at > p_since))
  ) INTO v_social;

  -- Tracked site activities (exploration, offline, easter egg)
  SELECT jsonb_build_object(
    'SEARCH_USED', (SELECT count(*)::int FROM public.member_achievement_activities a WHERE a.user_id = p_user AND a.activity_type = 'SEARCH_USED' AND (p_since IS NULL OR a.created_at > p_since)),
    'TAG_FILTER_USED', (SELECT count(*)::int FROM public.member_achievement_activities a WHERE a.user_id = p_user AND a.activity_type = 'TAG_FILTER_USED' AND (p_since IS NULL OR a.created_at > p_since)),
    'MOST_READ_CHECKED', (SELECT count(*)::int FROM public.member_achievement_activities a WHERE a.user_id = p_user AND a.activity_type = 'MOST_READ_CHECKED' AND (p_since IS NULL OR a.created_at > p_since)),
    'RANKING_VISITED', (SELECT count(*)::int FROM public.member_achievement_activities a WHERE a.user_id = p_user AND a.activity_type = 'RANKING_VISITED' AND (p_since IS NULL OR a.created_at > p_since)),
    'SCAN_PAGE_VIEW', (SELECT count(*)::int FROM public.member_achievement_activities a WHERE a.user_id = p_user AND a.activity_type = 'SCAN_PAGE_VIEW' AND (p_since IS NULL OR a.created_at > p_since)),
    'OFFLINE_DOWNLOADS', (SELECT count(*)::int FROM public.member_achievement_activities a WHERE a.user_id = p_user AND a.activity_type = 'OFFLINE_DOWNLOAD' AND (p_since IS NULL OR a.created_at > p_since)),
    'OFFLINE_BATCH', (SELECT count(*)::int FROM public.member_achievement_activities a WHERE a.user_id = p_user AND a.activity_type = 'OFFLINE_BATCH' AND (p_since IS NULL OR a.created_at > p_since)),
    'EASTER_EGG', (SELECT count(*)::int FROM public.member_achievement_activities a WHERE a.user_id = p_user AND a.activity_type = 'EASTER_EGG' AND (p_since IS NULL OR a.created_at > p_since))
  ) INTO v_activity;

  RETURN v_social || v_reading || v_activity;
END;
$$;




--
-- Name: chapters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapters (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    work_id uuid NOT NULL,
    number numeric(8,2),
    title text DEFAULT ''::text NOT NULL,
    published_at timestamp with time zone,
    source_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    origin text DEFAULT 'MANUAL'::text NOT NULL,
    views_total bigint DEFAULT 0 NOT NULL,
    is_fresh_release boolean DEFAULT true NOT NULL,
    canonical_chapter_key text NOT NULL,
    display_number text NOT NULL,
    chapter_order_key text NOT NULL,
    chapter_kind text NOT NULL,
    edition text NOT NULL,
    language text NOT NULL
);


--
-- Name: COLUMN chapters.canonical_chapter_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.chapters.canonical_chapter_key IS 'Stable textual identity: language|edition|kind|source-independent chapter label|special discriminator. Never derive from numeric number.';


--
-- Name: COLUMN chapters.display_number; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.chapters.display_number IS 'Reader-facing chapter label. Preserves textual distinctions such as 12.10.';


--
-- Name: COLUMN chapters.chapter_order_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.chapters.chapter_order_key IS 'Precomputed opaque sortable key. Reader orders this then canonical_chapter_key; it never sorts chapter labels as floats.';


--
-- Name: admin_chapter_key(public.chapters); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_chapter_key(p_chapter public.chapters) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT COALESCE(p_chapter.canonical_chapter_key, p_chapter.work_id::text || ':' || COALESCE(p_chapter.display_number, p_chapter.number::text, p_chapter.id::text))
$$;


--
-- Name: admin_delete_chapter(uuid, uuid, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_delete_chapter(p_chapter uuid, p_actor uuid, p_reason text, p_is_global boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  ch public.chapters%ROWTYPE;
  pc public.scan_production_chapters%ROWTYPE;
  prev jsonb;
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'ACTOR_REQUIRED'; END IF;
  SELECT * INTO ch FROM public.chapters WHERE id = p_chapter FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAPTER_NOT_FOUND'; END IF;
  IF NOT COALESCE(p_is_global,false) AND NOT public.admin_scan_may_manage(p_actor, p_chapter) THEN
    RAISE EXCEPTION 'FORBIDDEN_SCAN_SCOPE';
  END IF;
  SELECT * INTO pc FROM public.scan_production_chapters WHERE target_chapter_id = p_chapter ORDER BY updated_at DESC LIMIT 1 FOR UPDATE;
  prev := jsonb_build_object('chapter', to_jsonb(ch), 'production', to_jsonb(pc));
  UPDATE public.chapters SET published_at = NULL WHERE id = p_chapter;
  IF pc.id IS NOT NULL THEN
    DELETE FROM public.scan_chapter_stages WHERE production_chapter_id = pc.id;
    DELETE FROM public.scan_production_files WHERE production_chapter_id = pc.id;
    DELETE FROM public.scan_chapter_timeline WHERE production_chapter_id = pc.id;
    DELETE FROM public.scan_production_chapters WHERE id = pc.id;
  END IF;
  INSERT INTO public.chapter_publication_blocks (canonical_key, work_id, chapter_id, mode, reason, blocked_by)
  VALUES (public.admin_chapter_key(ch), ch.work_id, p_chapter, 'DELETED_ADMIN', COALESCE(p_reason,''), p_actor)
  ON CONFLICT (canonical_key) DO UPDATE SET mode='DELETED_ADMIN', reason=COALESCE(p_reason,''), blocked_by=p_actor, blocked_at=now();
  INSERT INTO public.admin_chapter_actions (action, chapter_id, production_chapter_id, work_id, scan_id, actor_id, reason, previous_state, result)
  VALUES ('DELETE', p_chapter, pc.id, ch.work_id, pc.scan_id, p_actor, p_reason, prev,
          jsonb_build_object('unpublished', true, 'production_removed', pc.id IS NOT NULL));
  RETURN jsonb_build_object('ok', true, 'action','DELETE','chapter_id',p_chapter,'production_removed', pc.id IS NOT NULL);
END $$;


--
-- Name: admin_override_scan_stage_ysql(uuid, uuid, boolean, text, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_override_scan_stage_ysql(p_chapter_stage_id uuid, p_actor_id uuid, p_is_global_admin boolean, p_action text, p_reason text, p_target_user_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_stage public.scan_chapter_stages;
  v_workflow_stage public.scan_workflow_stages;
  v_member_role text;
  v_target_is_member boolean := false;
  v_actor_name text := 'Membro';
  v_chapter_id uuid;
  v_action text := upper(trim(COALESCE(p_action, '')));
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'OVERRIDE_REASON_REQUIRED'; END IF;
  IF v_action NOT IN ('FORCE_COMPLETE', 'FORCE_SKIP', 'REOPEN', 'RECLAIM', 'TRANSFER') THEN
    RAISE EXCEPTION 'OVERRIDE_ACTION_INVALID';
  END IF;

  SELECT * INTO v_stage
  FROM public.scan_chapter_stages
  WHERE id = p_chapter_stage_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAPTER_STAGE_NOT_FOUND'; END IF;

  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_stage.scan_id AND user_id = p_actor_id;
  IF v_member_role NOT IN ('OWNER', 'ADMIN') AND NOT p_is_global_admin THEN
    RAISE EXCEPTION 'STAGE_OVERRIDE_FORBIDDEN';
  END IF;

  SELECT * INTO v_workflow_stage
  FROM public.scan_workflow_stages
  WHERE id = v_stage.stage_id AND scan_id = v_stage.scan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'WORKFLOW_STAGE_NOT_FOUND'; END IF;

  IF v_action = 'TRANSFER' THEN
    IF p_target_user_id IS NULL THEN RAISE EXCEPTION 'OVERRIDE_TRANSFER_TARGET_REQUIRED'; END IF;
    SELECT EXISTS (
      SELECT 1 FROM public.scan_members
      WHERE scan_id = v_stage.scan_id AND user_id = p_target_user_id
    ) INTO v_target_is_member;
    IF NOT v_target_is_member THEN RAISE EXCEPTION 'OVERRIDE_TRANSFER_TARGET_NOT_MEMBER'; END IF;
  END IF;

  IF v_action = 'FORCE_COMPLETE' THEN
    UPDATE public.scan_chapter_stages
    SET status = 'DONE', completed_at = now(), completed_by = p_actor_id,
        is_override = true, override_action = v_action, override_reason = trim(p_reason),
        override_by = p_actor_id, rejection_reason = NULL,
        last_activity_at = now(), updated_at = now()
    WHERE id = v_stage.id;
  ELSIF v_action = 'FORCE_SKIP' THEN
    UPDATE public.scan_chapter_stages
    SET status = 'SKIPPED', skip_reason = trim(p_reason), skipped_by = p_actor_id,
        is_override = true, override_action = v_action, override_reason = trim(p_reason),
        override_by = p_actor_id, last_activity_at = now(), updated_at = now()
    WHERE id = v_stage.id;
  ELSIF v_action = 'REOPEN' THEN
    UPDATE public.scan_chapter_stages
    SET status = 'AVAILABLE', previous_assigned_to = assigned_to, assigned_to = NULL,
        claimed_at = NULL, completed_at = NULL, completed_by = NULL,
        is_override = true, override_action = v_action, override_reason = trim(p_reason),
        override_by = p_actor_id, availability_version = COALESCE(availability_version, 1) + 1,
        availability_reason = 'admin_reopen', notified_available = false,
        last_activity_at = now(), updated_at = now()
    WHERE id = v_stage.id;
  ELSIF v_action = 'RECLAIM' THEN
    UPDATE public.scan_chapter_stages
    SET status = 'AVAILABLE', previous_assigned_to = assigned_to, assigned_to = NULL,
        claimed_at = NULL, is_override = true, override_action = v_action,
        override_reason = trim(p_reason), override_by = p_actor_id,
        availability_version = COALESCE(availability_version, 1) + 1,
        availability_reason = 'admin_reclaim', notified_available = false,
        last_activity_at = now(), updated_at = now()
    WHERE id = v_stage.id;
  ELSE
    UPDATE public.scan_chapter_stages
    SET status = 'IN_PROGRESS', previous_assigned_to = assigned_to,
        assigned_to = p_target_user_id, claimed_at = now(), is_override = true,
        override_action = v_action, override_reason = trim(p_reason), override_by = p_actor_id,
        last_activity_at = now(), updated_at = now()
    WHERE id = v_stage.id;
  END IF;

  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name
  FROM public.members WHERE id = p_actor_id;
  v_chapter_id := COALESCE(v_stage.production_chapter_id, v_stage.chapter_id);
  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, stage_slug, event_type,
    user_id, user_name, details
  ) VALUES (
    v_stage.scan_id, v_chapter_id, v_stage.stage_id, v_workflow_stage.slug,
    'ADMIN_OVERRIDE', p_actor_id, COALESCE(v_actor_name, 'Membro'),
    jsonb_build_object('action', v_action, 'reason', trim(p_reason),
      'target_user_id', p_target_user_id)
  );

  PERFORM public.reconcile_scan_chapter_dependencies_ysql(v_chapter_id);
  RETURN jsonb_build_object('success', true, 'action', v_action);
END;
$$;


--
-- Name: admin_scan_may_manage(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_scan_may_manage(p_actor uuid, p_chapter uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.scan_production_chapters pc
    JOIN public.scan_members sm ON sm.scan_id = pc.scan_id
    WHERE pc.target_chapter_id = p_chapter AND sm.user_id = p_actor
      AND sm.role IN ('OWNER','ADMIN')
  )
$$;


--
-- Name: admin_unpublish_chapter(uuid, uuid, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_unpublish_chapter(p_chapter uuid, p_actor uuid, p_reason text, p_is_global boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  ch public.chapters%ROWTYPE;
  pc public.scan_production_chapters%ROWTYPE;
  st public.scan_workflow_stages%ROWTYPE;
  prev jsonb;
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'ACTOR_REQUIRED'; END IF;
  SELECT * INTO ch FROM public.chapters WHERE id = p_chapter FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAPTER_NOT_FOUND'; END IF;
  IF ch.published_at IS NULL THEN RAISE EXCEPTION 'CHAPTER_NOT_PUBLISHED'; END IF;
  IF NOT COALESCE(p_is_global,false) AND NOT public.admin_scan_may_manage(p_actor, p_chapter) THEN
    RAISE EXCEPTION 'FORBIDDEN_SCAN_SCOPE';
  END IF;
  SELECT * INTO pc FROM public.scan_production_chapters WHERE target_chapter_id = p_chapter ORDER BY updated_at DESC LIMIT 1 FOR UPDATE;
  prev := jsonb_build_object('chapter', to_jsonb(ch), 'production', to_jsonb(pc));
  UPDATE public.chapters SET published_at = NULL WHERE id = p_chapter;
  IF pc.id IS NOT NULL THEN
    UPDATE public.scan_production_chapters
       SET status = 'IN_PRODUCTION', current_stage_slug = 'pre_aprovado',
           publication_version = COALESCE(publication_version,1) + 1,
           updated_at = now()
     WHERE id = pc.id;
    SELECT * INTO st FROM public.scan_workflow_stages WHERE scan_id = pc.scan_id AND slug = 'pre_aprovado' LIMIT 1;
    IF st.id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.scan_chapter_stages s
      WHERE s.production_chapter_id = pc.id AND s.stage_id = st.id AND s.status IN ('PENDING','IN_PROGRESS')
    ) THEN
      INSERT INTO public.scan_chapter_stages (scan_id, chapter_id, stage_id, status, production_chapter_id)
      VALUES (pc.scan_id, p_chapter, st.id, 'PENDING', pc.id);
    END IF;
  END IF;
  INSERT INTO public.chapter_publication_blocks (canonical_key, work_id, chapter_id, mode, reason, blocked_by)
  VALUES (public.admin_chapter_key(ch), ch.work_id, p_chapter, 'UNPUBLISHED_FOR_REVISION', COALESCE(p_reason,''), p_actor)
  ON CONFLICT (canonical_key) DO UPDATE SET mode='UNPUBLISHED_FOR_REVISION', reason=COALESCE(p_reason,''), blocked_by=p_actor, blocked_at=now();
  INSERT INTO public.admin_chapter_actions (action, chapter_id, production_chapter_id, work_id, scan_id, actor_id, reason, previous_state, result)
  VALUES ('UNPUBLISH', p_chapter, pc.id, ch.work_id, pc.scan_id, p_actor, p_reason, prev,
          jsonb_build_object('published_at', NULL, 'stage','pre_aprovado'));
  RETURN jsonb_build_object('ok', true, 'action','UNPUBLISH','chapter_id',p_chapter,'production_chapter_id',pc.id,'stage','pre_aprovado');
END $$;


--
-- Name: apply_for_scan_opening_ysql(uuid, uuid, text, text, text, text, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.apply_for_scan_opening_ysql(p_opening_id uuid, p_actor_id uuid, p_experience text, p_availability text, p_presentation text, p_portfolio_url text DEFAULT NULL::text, p_contact_info text DEFAULT ''::text, p_answers jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    AS $_$
DECLARE
  v_opening public.scan_recruitment_openings;
  v_scan_name text;
  v_scan_status text;
  v_position_name text;
  v_application_id uuid;
  v_clean_url text := NULL;
  v_applicant_name text := 'Membro';
  v_leader_ids jsonb := '[]'::jsonb;
  v_missing_required integer := 0;
  v_invalid_answers integer := 0;
  v_answer_count integer := 0;
  v_distinct_answer_count integer := 0;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  IF p_opening_id IS NULL THEN RAISE EXCEPTION 'OPENING_REQUIRED'; END IF;
  IF jsonb_typeof(COALESCE(p_answers, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'APPLICATION_ANSWERS_INVALID';
  END IF;

  -- Serializes a candidate's submission for an opening without taking a
  -- coarse scan-wide lock.  The duplicate check below is therefore reliable.
  PERFORM pg_advisory_xact_lock(hashtext(p_opening_id::text || ':' || p_actor_id::text));

  SELECT o.* INTO v_opening
  FROM public.scan_recruitment_openings o
  WHERE o.id = p_opening_id
  FOR UPDATE OF o;

  IF NOT FOUND THEN RAISE EXCEPTION 'OPENING_NOT_FOUND'; END IF;
  SELECT s.name, s.status, p.name
  INTO v_scan_name, v_scan_status, v_position_name
  FROM public.scans s
  JOIN public.scan_positions p ON p.id = v_opening.position_id
  WHERE s.id = v_opening.scan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'OPENING_RELATION_INVALID'; END IF;
  IF v_scan_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'SCAN_RECRUITMENT_INACTIVE';
  END IF;
  IF v_opening.status <> 'OPEN' THEN RAISE EXCEPTION 'OPENING_NOT_OPEN'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.scan_applications
    WHERE opening_id = p_opening_id
      AND user_id = p_actor_id
      AND status IN ('PENDING', 'UNDER_REVIEW')
  ) THEN RAISE EXCEPTION 'APPLICATION_ALREADY_ACTIVE'; END IF;

  IF (SELECT count(*) FROM public.scan_applications
      WHERE user_id = p_actor_id AND created_at > now() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'APPLICATION_RATE_LIMITED';
  END IF;

  IF NULLIF(trim(COALESCE(p_portfolio_url, '')), '') IS NOT NULL THEN
    v_clean_url := trim(p_portfolio_url);
    IF v_clean_url !~* '^https?://[^[:space:]]+$' THEN
      RAISE EXCEPTION 'PORTFOLIO_URL_INVALID';
    END IF;
  END IF;

  SELECT count(*), count(DISTINCT question_id)
  INTO v_answer_count, v_distinct_answer_count
  FROM jsonb_to_recordset(COALESCE(p_answers, '[]'::jsonb)) AS answer(question_id uuid, answer text);
  IF v_answer_count <> v_distinct_answer_count THEN RAISE EXCEPTION 'APPLICATION_ANSWER_DUPLICATE'; END IF;

  SELECT count(*) INTO v_invalid_answers
  FROM jsonb_to_recordset(COALESCE(p_answers, '[]'::jsonb)) AS answer(question_id uuid, answer text)
  LEFT JOIN public.scan_recruitment_questions q
    ON q.id = answer.question_id AND q.opening_id = p_opening_id
  WHERE q.id IS NULL OR NULLIF(trim(answer.answer), '') IS NULL;
  IF v_invalid_answers > 0 THEN RAISE EXCEPTION 'APPLICATION_ANSWER_INVALID'; END IF;

  SELECT count(*) INTO v_missing_required
  FROM public.scan_recruitment_questions q
  WHERE q.opening_id = p_opening_id
    AND q.required
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_to_recordset(COALESCE(p_answers, '[]'::jsonb)) AS answer(question_id uuid, answer text)
      WHERE answer.question_id = q.id AND NULLIF(trim(answer.answer), '') IS NOT NULL
    );
  IF v_missing_required > 0 THEN RAISE EXCEPTION 'APPLICATION_REQUIRED_ANSWER_MISSING'; END IF;

  INSERT INTO public.scan_applications (
    scan_id, opening_id, position_id, user_id, experience, availability,
    presentation, portfolio_url, contact_info, status
  ) VALUES (
    v_opening.scan_id, p_opening_id, v_opening.position_id, p_actor_id,
    COALESCE(trim(p_experience), ''), COALESCE(trim(p_availability), ''),
    COALESCE(trim(p_presentation), ''), v_clean_url, COALESCE(trim(p_contact_info), ''), 'PENDING'
  ) RETURNING id INTO v_application_id;

  INSERT INTO public.scan_application_answers (application_id, question_id, answer)
  SELECT v_application_id, answer.question_id, trim(answer.answer)
  FROM jsonb_to_recordset(COALESCE(p_answers, '[]'::jsonb)) AS answer(question_id uuid, answer text);

  SELECT COALESCE(display_name, username, 'Membro') INTO v_applicant_name
  FROM public.members WHERE id = p_actor_id;
  INSERT INTO public.scan_activity (scan_id, user_id, action, details)
  VALUES (v_opening.scan_id, p_actor_id, 'APPLICATION_RECEIVED', jsonb_build_object(
    'application_id', v_application_id, 'opening_id', p_opening_id,
    'position_name', v_position_name, 'applicant_name', v_applicant_name
  ));

  SELECT COALESCE(jsonb_agg(user_id), '[]'::jsonb) INTO v_leader_ids
  FROM public.scan_members
  WHERE scan_id = v_opening.scan_id AND role IN ('OWNER', 'ADMIN') AND user_id <> p_actor_id;

  RETURN jsonb_build_object(
    'success', true, 'application_id', v_application_id, 'scan_id', v_opening.scan_id,
    'scan_name', v_scan_name, 'opening_title', v_opening.title,
    'position_name', v_position_name, 'leader_ids', v_leader_ids
  );
END;
$_$;


--
-- Name: award_xp(uuid, text, integer, uuid, uuid, uuid, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.award_xp(p_user uuid, p_source text, p_amount integer, p_work uuid DEFAULT NULL::uuid, p_chapter uuid DEFAULT NULL::uuid, p_ref uuid DEFAULT NULL::uuid, p_cooldown_seconds integer DEFAULT 0, p_daily_limit integer DEFAULT 0) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  v_recent integer;
  v_today integer;
  v_inserted uuid;
  v_xp integer;
  v_today_sao date;
BEGIN
  IF p_user IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_source IS NULL THEN
    RETURN jsonb_build_object('awarded', false, 'reason', 'invalid');
  END IF;

  IF p_cooldown_seconds > 0 THEN
    SELECT count(*) INTO v_recent
    FROM public.xp_awards
    WHERE user_id = p_user
      AND source = p_source
      AND created_at > now() - make_interval(secs => p_cooldown_seconds);
    IF v_recent > 0 THEN
      RETURN jsonb_build_object('awarded', false, 'reason', 'cooldown');
    END IF;
  END IF;

  v_today_sao := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  IF p_daily_limit > 0 THEN
    SELECT count(*) INTO v_today
    FROM public.xp_awards
    WHERE user_id = p_user
      AND source = p_source
      AND (created_at AT TIME ZONE 'America/Sao_Paulo')::date = v_today_sao;
    IF v_today >= p_daily_limit THEN
      RETURN jsonb_build_object('awarded', false, 'reason', 'daily_limit');
    END IF;
  END IF;

  INSERT INTO public.xp_awards (id, user_id, chapter_id, work_id, ref_id, amount, source, created_at)
  VALUES (gen_random_uuid(), p_user, p_chapter, p_work, p_ref, p_amount, p_source, now())
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_inserted;

  IF v_inserted IS NULL THEN
    RETURN jsonb_build_object('awarded', false, 'reason', 'duplicate');
  END IF;

  UPDATE public.members m
  SET xp = COALESCE(m.xp, 0) + p_amount,
      season_xp = COALESCE(m.season_xp, 0) + p_amount,
      lifetime_xp = COALESCE(m.lifetime_xp, 0) + p_amount
  WHERE m.id = p_user
  RETURNING m.xp INTO v_xp;

  IF v_xp IS NULL THEN
    RAISE EXCEPTION 'member_not_found_%', p_user;
  END IF;

  RETURN jsonb_build_object(
    'awarded', true,
    'amount', p_amount,
    'xp', v_xp,
    'total_xp', v_xp,
    'source', p_source
  );
END;
$$;


--
-- Name: backfill_reader_canonical_chapter_identity(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.backfill_reader_canonical_chapter_identity(p_limit integer DEFAULT 500) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  v_updated integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5000 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 5000';
  END IF;

  WITH candidates AS (
    SELECT id
    FROM public.chapters
    WHERE canonical_chapter_key IS NULL OR display_number IS NULL
       OR chapter_order_key IS NULL OR chapter_kind IS NULL
       OR edition IS NULL OR language IS NULL
    ORDER BY created_at, id
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.chapters c
  SET canonical_chapter_key = coalesce(c.canonical_chapter_key, 'legacy:' || c.id::text),
      display_number = coalesce(nullif(btrim(c.display_number), ''), nullif(trim(c.number::text), ''), nullif(trim(c.title), ''), 'Especial'),
      chapter_order_key = coalesce(nullif(btrim(c.chapter_order_key), ''), public.chapter_legacy_order_key(c.number, c.title)),
      chapter_kind = coalesce(nullif(btrim(c.chapter_kind), ''), 'chapter'),
      edition = coalesce(nullif(btrim(c.edition), ''), 'default'),
      language = coalesce(nullif(btrim(c.language), ''), 'und')
  FROM candidates
  WHERE c.id = candidates.id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;


--
-- Name: bulk_create_scan_production_chapters_ysql(uuid, uuid, numeric, numeric, text, text, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bulk_create_scan_production_chapters_ysql(p_scan_id uuid, p_work_id uuid, p_from_number numeric, p_to_number numeric, p_template text, p_priority text, p_actor_id uuid, p_is_global_admin boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE n numeric; created_count integer := 0; skipped_count integer := 0;
BEGIN
  IF p_to_number < p_from_number OR p_to_number - p_from_number > 200 THEN RAISE EXCEPTION 'BULK_RANGE_INVALID'; END IF;
  FOR n IN SELECT generate_series(p_from_number::int, p_to_number::int) LOOP
    IF EXISTS (SELECT 1 FROM public.scan_production_chapters WHERE scan_id = p_scan_id AND work_id = p_work_id AND chapter_number = n AND status <> 'CANCELLED') THEN
      skipped_count := skipped_count + 1;
    ELSE
      PERFORM public.create_scan_production_chapter_ysql(p_scan_id, p_work_id, n, NULL, 'NUMBER', p_template, p_priority, p_actor_id, p_is_global_admin, false);
      created_count := created_count + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('success', true, 'created', created_count, 'skipped', skipped_count);
END;
$$;


--
-- Name: can_manage_scan_recruitment_ysql(uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_manage_scan_recruitment_ysql(p_scan_id uuid, p_actor_id uuid, p_is_global_editor boolean DEFAULT false) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT COALESCE(p_is_global_editor, false) OR EXISTS (
    SELECT 1
    FROM public.scan_members
    WHERE scan_id = p_scan_id
      AND user_id = p_actor_id
      AND role IN ('OWNER', 'ADMIN')
  );
$$;


--
-- Name: can_upload_to_scan_work(uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_upload_to_scan_work(p_scan_id uuid, p_work_id uuid, p_user_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE
    AS $$
      DECLARE
        v_status text;
        v_pause boolean;
        v_emergency boolean;
        v_role text;
        v_is_global_admin boolean := false;
      BEGIN
        SELECT EXISTS (
          SELECT 1 FROM public.access_roles WHERE user_id = p_user_id AND role = 'ADMIN' AND suspended = false
        ) INTO v_is_global_admin;

        IF v_is_global_admin THEN
          RETURN true;
        END IF;

        SELECT status, pause_uploads, emergency_mode INTO v_status, v_pause, v_emergency
        FROM public.scans WHERE id = p_scan_id;

        IF v_status != 'ACTIVE' OR v_pause = true OR v_emergency = true THEN
          RETURN false;
        END IF;

        SELECT role INTO v_role FROM public.scan_members WHERE scan_id = p_scan_id AND user_id = p_user_id;

        IF v_role IN ('OWNER', 'ADMIN') THEN
          RETURN true;
        END IF;

        IF v_role = 'UPLOADER' THEN
          IF EXISTS (SELECT 1 FROM public.scan_work_uploaders WHERE scan_id = p_scan_id AND work_id = p_work_id AND user_id = p_user_id) THEN
            RETURN true;
          END IF;
          IF NOT EXISTS (SELECT 1 FROM public.scan_work_uploaders WHERE scan_id = p_scan_id AND work_id = p_work_id) THEN
            RETURN true;
          END IF;
        END IF;

        RETURN false;
      END;
      $$;


--
-- Name: chapter_apply_identity_defaults(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chapter_apply_identity_defaults() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  v_legacy_key text;
BEGIN
  v_legacy_key := 'legacy:' || NEW.id::text;

  IF nullif(btrim(coalesce(NEW.canonical_chapter_key, '')), '') IS NULL THEN
    NEW.canonical_chapter_key := v_legacy_key;
  END IF;
  IF nullif(btrim(coalesce(NEW.display_number, '')), '') IS NULL THEN
    NEW.display_number := coalesce(nullif(trim(NEW.number::text), ''), nullif(trim(NEW.title), ''), 'Especial');
  END IF;
  IF nullif(btrim(coalesce(NEW.chapter_order_key, '')), '') IS NULL THEN
    NEW.chapter_order_key := public.chapter_legacy_order_key(NEW.number, NEW.title);
  END IF;
  NEW.chapter_kind := coalesce(nullif(btrim(NEW.chapter_kind), ''), 'chapter');
  NEW.edition := coalesce(nullif(btrim(NEW.edition), ''), 'default');
  NEW.language := coalesce(nullif(btrim(NEW.language), ''), 'und');

  -- An editor changing an untouched legacy number should get an updated
  -- presentation/order value. Canonical Lite identities remain immutable.
  IF TG_OP = 'UPDATE'
     AND OLD.canonical_chapter_key = 'legacy:' || OLD.id::text
     AND NEW.number IS DISTINCT FROM OLD.number THEN
    IF NEW.display_number IS NOT DISTINCT FROM OLD.display_number THEN
      NEW.display_number := coalesce(nullif(trim(NEW.number::text), ''), nullif(trim(NEW.title), ''), 'Especial');
    END IF;
    IF NEW.chapter_order_key IS NOT DISTINCT FROM OLD.chapter_order_key THEN
      NEW.chapter_order_key := public.chapter_legacy_order_key(NEW.number, NEW.title);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: chapter_email_relay_health(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chapter_email_relay_health() RETURNS TABLE(ok boolean, last_sqlstate text, since timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT h.last_sqlstate IS NULL, h.last_sqlstate,
         COALESCE(h.last_failed_at, h.last_ok_at)
    FROM public.notification_email_relay_health h
   WHERE h.id = 1;
$$;


--
-- Name: chapter_legacy_order_key(numeric, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chapter_legacy_order_key(p_number numeric, p_title text DEFAULT NULL::text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_value text;
  v_whole text;
  v_fraction text;
  v_title text;
BEGIN
  v_title := lower(regexp_replace(trim(coalesce(p_title, '')), '\\s+', ' ', 'g'));
  IF p_number IS NULL THEN
    RETURN 'z|' || v_title;
  END IF;

  v_value := trim(p_number::text);
  v_whole := coalesce(substring(v_value FROM '^([0-9]+)'), '0');
  v_fraction := coalesce(substring(v_value FROM '^[0-9]+\\.([0-9]+)'), '');
  RETURN 'n|' || lpad(v_whole, 12, '0') || '|' || rpad(left(v_fraction, 12), 12, '0')
    || '|' || v_fraction || '||' || v_title;
END;
$$;


--
-- Name: chapters_block_autopublish(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chapters_block_autopublish() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  IF NEW.published_at IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.chapter_publication_blocks b
      WHERE b.canonical_key = public.admin_chapter_key(NEW)
    ) THEN
      NEW.published_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END $$;


--
-- Name: check_and_send_deadline_warnings_ysql(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.check_and_send_deadline_warnings_ysql(p_scan_id uuid DEFAULT NULL::uuid, p_only_test_chapters boolean DEFAULT false) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  r RECORD;
  v_count integer := 0;
  v_sp_due text;
BEGIN
  FOR r IN
    SELECT 
      cs.id as stage_id,
      cs.scan_id,
      cs.assigned_to,
      cs.due_at,
      ws.name as stage_name,
      pc.chapter_number,
      w.title as work_title
    FROM public.scan_chapter_stages cs
    JOIN public.scan_workflow_stages ws ON ws.id = cs.stage_id
    JOIN public.scan_production_chapters pc ON pc.id = COALESCE(cs.production_chapter_id, cs.chapter_id)
    JOIN public.works w ON w.id = pc.work_id
    WHERE cs.status = 'IN_PROGRESS'
      AND cs.assigned_to IS NOT NULL
      AND cs.due_at IS NOT NULL
      AND cs.due_at > now()
      AND cs.due_at - now() <= interval '24 hours'
      AND (cs.due_warning_sent_at IS NULL OR (cs.extended_at IS NOT NULL AND cs.due_warning_sent_at < cs.extended_at))
      AND (p_scan_id IS NULL OR cs.scan_id = p_scan_id)
      AND (
        NOT p_only_test_chapters 
        OR (COALESCE(pc.checklist_state->>'is_synthetic_fixture', 'false'))::boolean IS TRUE
      )
    LIMIT 100
  LOOP
    v_sp_due := to_char(r.due_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY às 23:59');

    -- Only send notification to real users if NOT in preview/test mode
    IF NOT p_only_test_chapters THEN
      INSERT INTO public.notifications (
        user_id, scan_id, title, body, href, type, kind, priority, dedupe_key, created_at
      ) VALUES (
        r.assigned_to, r.scan_id,
        'Seu prazo está chegando ao fim!',
        'Você tem uma entrega próxima: ' || r.work_title || ', capítulo #' || r.chapter_number || ', etapa ' || r.stage_name || '. Prazo até ' || v_sp_due || '. Se precisar, você pode prorrogar por mais dois dias.',
        '/scan?tab=calendario',
        'DEADLINE_WARNING', 'deadline_warning', 'HIGH',
        'deadline_warning:' || r.stage_id || ':' || r.assigned_to || ':' || to_char(r.due_at, 'YYYY-MM-DD-HH24'),
        now()
      );
    END IF;

    UPDATE public.scan_chapter_stages
    SET due_warning_sent_at = now()
    WHERE id = r.stage_id;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;


--
-- Name: claim_account_email_outbox(integer, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_account_email_outbox(p_limit integer, p_worker_id text, p_lease_seconds integer DEFAULT 120) RETURNS TABLE(id uuid, recipient_email text, subject text, html_body text, text_body text, attempts integer, lease_version bigint)
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- Output parameters share their names with columns, so every column is
  -- qualified with the table alias.
  -- 5 = ACCOUNT_EMAIL_MAX_ATTEMPTS (src/lib/server/account-email-outbox.ts).
  UPDATE public.account_email_outbox o
     SET status = 'FAILED',
         terminal_at = now(),
         lease_expires_at = NULL,
         worker_id = NULL,
         last_error = COALESCE(o.last_error, 'lease_expired_attempts_exhausted')
   WHERE o.id IN (
     SELECT x.id
       FROM public.account_email_outbox x
      WHERE x.status = 'PROCESSING'
        AND x.lease_expires_at < now()
        AND x.attempts >= 5
      ORDER BY x.lease_expires_at
      LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50))
      FOR UPDATE SKIP LOCKED
   );

  RETURN QUERY
  WITH picked AS (
    SELECT o.id
      FROM public.account_email_outbox o
     WHERE (o.status = 'PENDING' AND o.scheduled_at <= now())
        OR (o.status = 'PROCESSING' AND o.lease_expires_at < now() AND o.attempts < 5)
     ORDER BY o.scheduled_at, o.created_at
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50))
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.account_email_outbox t
     SET status = 'PROCESSING',
         attempts = t.attempts + 1,
         worker_id = p_worker_id,
         lease_version = t.lease_version + 1,
         send_started_at = now(),
         lease_expires_at = now()
           + ((GREATEST(30, LEAST(COALESCE(p_lease_seconds, 120), 900)) || ' seconds')::interval)
    FROM picked
   WHERE t.id = picked.id
  RETURNING t.id, t.recipient_email, t.subject, t.html_body, t.text_body, t.attempts, t.lease_version;
END;
$$;


--
-- Name: claim_scan_chapter_stage_ysql(uuid, uuid, boolean, timestamp with time zone, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_scan_chapter_stage_ysql(p_chapter_stage_id uuid, p_actor_id uuid, p_is_global_admin boolean DEFAULT false, p_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_notes text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_stage public.scan_chapter_stages;
  v_workflow_stage public.scan_workflow_stages;
  v_member_role text;
  v_actor_name text := 'Membro';
  v_has_required_position boolean := false;
  v_admin_intervention boolean := false;
  v_rows_updated integer;
  v_sp_today date;
  v_chosen_sp_date date;
  v_normalized_due_at timestamptz := NULL;
  v_is_deadline_required boolean := false;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_stage FROM public.scan_chapter_stages WHERE id = p_chapter_stage_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CHAPTER_STAGE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_stage.status = 'IN_PROGRESS' AND v_stage.assigned_to = p_actor_id THEN
    RETURN jsonb_build_object('success', true, 'status', 'IN_PROGRESS', 'idempotent', true, 'due_at', v_stage.due_at);
  END IF;

  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_stage.scan_id
    AND user_id = p_actor_id
    AND COALESCE(hidden_by_admin, false) = false;

  IF v_member_role IS NULL AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_workflow_stage
  FROM public.scan_workflow_stages
  WHERE id = v_stage.stage_id AND scan_id = v_stage.scan_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WORKFLOW_STAGE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_workflow_stage.slug = 'publicado' THEN
    RAISE EXCEPTION 'FINAL_STAGE_NOT_CLAIMABLE' USING ERRCODE = '22023';
  END IF;

  IF v_workflow_stage.slug = 'pre_aprovado' THEN
    IF COALESCE(v_member_role, '') NOT IN ('OWNER', 'ADMIN') AND NOT COALESCE(p_is_global_admin, false) THEN
      RAISE EXCEPTION 'LEADERSHIP_CLAIM_REQUIRED' USING ERRCODE = '42501';
    END IF;
    v_admin_intervention := true;
  ELSIF v_workflow_stage.allowed_position_ids IS NOT NULL
      AND array_length(v_workflow_stage.allowed_position_ids, 1) > 0 THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.scan_member_positions smp
      JOIN public.scan_positions sp ON sp.id = smp.position_id
      WHERE smp.scan_id = v_stage.scan_id
        AND smp.user_id = p_actor_id
        AND COALESCE(smp.hidden_by_admin, false) = false
        AND COALESCE(sp.is_active, true) = true
        AND smp.position_id = ANY(v_workflow_stage.allowed_position_ids)
    ) INTO v_has_required_position;

    IF NOT v_has_required_position THEN
      IF COALESCE(v_member_role, '') IN ('OWNER', 'ADMIN') OR COALESCE(p_is_global_admin, false) THEN
        v_admin_intervention := true;
      ELSE
        RAISE EXCEPTION 'STAGE_POSITION_REQUIRED' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  v_is_deadline_required := v_workflow_stage.slug IN (
    'traducao', 'clean_redraw', 'clean', 'typeset', 'revisor_qc', 'qc', 'revisao'
  );

  v_sp_today := (now() AT TIME ZONE 'America/Sao_Paulo')::date;

  IF v_is_deadline_required THEN
    IF p_due_at IS NULL THEN
      RAISE EXCEPTION 'DEADLINE_SELECTION_REQUIRED' USING ERRCODE = '22023';
    END IF;
    v_chosen_sp_date := (p_due_at AT TIME ZONE 'America/Sao_Paulo')::date;
    IF v_chosen_sp_date < v_sp_today THEN
      RAISE EXCEPTION 'DEADLINE_CANNOT_BE_IN_PAST' USING ERRCODE = '22023';
    END IF;
    IF v_chosen_sp_date > v_sp_today + 3 THEN
      RAISE EXCEPTION 'DEADLINE_EXCEEDS_MAX_THREE_DAYS' USING ERRCODE = '22023';
    END IF;
    v_normalized_due_at := ((v_chosen_sp_date + interval '23 hours 59 minutes 59.999 seconds') AT TIME ZONE 'America/Sao_Paulo');
  ELSIF p_due_at IS NOT NULL THEN
    v_chosen_sp_date := (p_due_at AT TIME ZONE 'America/Sao_Paulo')::date;
    IF v_chosen_sp_date < v_sp_today THEN
      RAISE EXCEPTION 'DEADLINE_CANNOT_BE_IN_PAST' USING ERRCODE = '22023';
    END IF;
    IF v_chosen_sp_date > v_sp_today + 3 THEN
      RAISE EXCEPTION 'DEADLINE_EXCEEDS_MAX_THREE_DAYS' USING ERRCODE = '22023';
    END IF;
    v_normalized_due_at := ((v_chosen_sp_date + interval '23 hours 59 minutes 59.999 seconds') AT TIME ZONE 'America/Sao_Paulo');
  END IF;

  UPDATE public.scan_chapter_stages
  SET status = 'IN_PROGRESS',
      assigned_to = p_actor_id,
      claimed_at = now(),
      due_at = COALESCE(v_normalized_due_at, due_at),
      original_due_at = COALESCE(v_normalized_due_at, original_due_at, due_at),
      notes = COALESCE(NULLIF(trim(p_notes), ''), notes),
      extension_count = 0,
      extended_at = NULL,
      due_warning_sent_at = NULL,
      last_activity_at = now(),
      updated_at = now()
  WHERE id = v_stage.id
    AND status IN ('AVAILABLE', 'REWORK')
    AND (assigned_to IS NULL OR assigned_to = p_actor_id);

  GET DIAGNOSTICS v_rows_updated = ROW_COUNT;
  IF v_rows_updated = 0 THEN
    RAISE EXCEPTION 'STAGE_ALREADY_CLAIMED' USING ERRCODE = '23505';
  END IF;

  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name
  FROM public.members WHERE id = p_actor_id;

  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, stage_slug, event_type, user_id, user_name, details
  ) VALUES (
    v_stage.scan_id,
    COALESCE(v_stage.production_chapter_id, v_stage.chapter_id),
    v_stage.stage_id,
    v_workflow_stage.slug,
    'CLAIMED',
    p_actor_id,
    COALESCE(v_actor_name, 'Membro'),
    jsonb_build_object(
      'stage_name', v_workflow_stage.name,
      'is_admin_intervention', v_admin_intervention,
      'due_at', v_normalized_due_at,
      'notes', NULLIF(trim(p_notes), '')
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'status', 'IN_PROGRESS',
    'due_at', v_normalized_due_at,
    'is_admin_intervention', v_admin_intervention
  );
END;
$$;


--
-- Name: scan_email_outbox_ysql; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_email_outbox_ysql (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid,
    recipient_user_id uuid NOT NULL,
    recipient_email text NOT NULL,
    subject text NOT NULL,
    html_body text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    delivery_status text DEFAULT 'QUEUED'::text NOT NULL,
    priority text DEFAULT 'NORMAL'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    idempotency_key text NOT NULL,
    scheduled_at timestamp with time zone DEFAULT now() NOT NULL,
    send_started_at timestamp with time zone,
    provider_request_key text,
    provider_message_id text,
    lease_expires_at timestamp with time zone,
    worker_id text,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    text_body text
);


--
-- Name: claim_scan_email_outbox_ysql(integer, uuid, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_scan_email_outbox_ysql(p_limit integer DEFAULT 20, p_specific_id uuid DEFAULT NULL::uuid, p_lease_seconds integer DEFAULT 300, p_worker_id text DEFAULT 'scan-mailer'::text) RETURNS SETOF public.scan_email_outbox_ysql
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM public.enqueue_pending_chapter_emails_ysql(p_limit);

  RETURN QUERY
  WITH candidates AS (
    SELECT id
    FROM public.scan_email_outbox_ysql
    WHERE (p_specific_id IS NULL AND status = 'PENDING'
      AND scheduled_at <= now() AND (lease_expires_at IS NULL OR lease_expires_at < now()))
       OR (p_specific_id IS NOT NULL AND id = p_specific_id AND status IN ('PENDING', 'PROCESSING'))
    ORDER BY CASE priority WHEN 'HIGH' THEN 0 WHEN 'NORMAL' THEN 1 ELSE 2 END,
      scheduled_at, created_at
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 20), 100))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.scan_email_outbox_ysql o
  SET status = 'PROCESSING', attempts = o.attempts + 1,
      worker_id = p_worker_id,
      lease_expires_at = now() + make_interval(secs => GREATEST(30, p_lease_seconds))
  WHERE o.id IN (SELECT id FROM candidates)
  RETURNING o.*;
END;
$$;


--
-- Name: claim_scan_task_ysql(uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_scan_task_ysql(p_task_id uuid, p_actor_id uuid, p_is_global_admin boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_task public.scan_tasks;
  v_stage public.scan_workflow_stages;
  v_member_role text;
  v_has_position boolean := false;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;

  SELECT * INTO v_task FROM public.scan_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TASK_NOT_FOUND'; END IF;

  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_task.scan_id AND user_id = p_actor_id;
  IF v_member_role IS NULL AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED';
  END IF;

  IF v_task.status IN ('DONE', 'CANCELLED', 'BLOCKED') THEN
    RAISE EXCEPTION 'TASK_NOT_CLAIMABLE';
  END IF;
  IF v_task.assigned_to IS NOT NULL AND v_task.assigned_to <> p_actor_id THEN
    RAISE EXCEPTION 'TASK_ALREADY_CLAIMED';
  END IF;
  IF v_task.assigned_to = p_actor_id AND v_task.status = 'IN_PROGRESS' THEN
    RETURN jsonb_build_object('success', true, 'task_id', v_task.id,
      'assigned_to', p_actor_id, 'idempotent', true);
  END IF;

  IF v_member_role NOT IN ('OWNER', 'ADMIN') AND NOT COALESCE(p_is_global_admin, false)
     AND v_task.stage_id IS NOT NULL THEN
    SELECT * INTO v_stage
    FROM public.scan_workflow_stages
    WHERE id = v_task.stage_id AND scan_id = v_task.scan_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'TASK_WORKFLOW_STAGE_NOT_FOUND'; END IF;

    IF COALESCE(array_length(v_stage.allowed_position_ids, 1), 0) > 0 THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.scan_member_positions
        WHERE scan_id = v_task.scan_id
          AND user_id = p_actor_id
          AND position_id = ANY(v_stage.allowed_position_ids)
      ) INTO v_has_position;
      IF NOT v_has_position THEN RAISE EXCEPTION 'TASK_POSITION_REQUIRED'; END IF;
    END IF;
  END IF;

  UPDATE public.scan_tasks
  SET assigned_to = p_actor_id, status = 'IN_PROGRESS', updated_at = now()
  WHERE id = v_task.id;

  INSERT INTO public.scan_activity (scan_id, user_id, action, details)
  VALUES (v_task.scan_id, p_actor_id, 'TASK_CLAIMED', jsonb_build_object(
    'task_id', v_task.id, 'title', v_task.title
  ));

  RETURN jsonb_build_object('success', true, 'task_id', v_task.id,
    'assigned_to', p_actor_id, 'idempotent', false);
END;
$$;


--
-- Name: claim_uncertain_scan_email_outbox_ysql(integer, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_uncertain_scan_email_outbox_ysql(p_limit integer DEFAULT 10, p_worker_id text DEFAULT 'scan-mail-reconciler'::text, p_lease_seconds integer DEFAULT 300) RETURNS SETOF public.scan_email_outbox_ysql
    LANGUAGE plpgsql
    AS $$
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT id
    FROM public.scan_email_outbox_ysql
    WHERE status = 'PROCESSING' AND send_started_at IS NOT NULL
      AND send_started_at < now() - interval '5 minutes'
      AND (lease_expires_at IS NULL OR lease_expires_at < now())
    ORDER BY send_started_at
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 100))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.scan_email_outbox_ysql o
  SET lease_expires_at = now() + make_interval(secs => GREATEST(30, p_lease_seconds)),
      worker_id = p_worker_id
  WHERE o.id IN (SELECT id FROM candidates)
  RETURNING o.*;
END;
$$;


--
-- Name: commit_media_record(uuid, uuid, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.commit_media_record(p_id uuid, p_shard_id uuid, p_provider_key text, p_message_id text DEFAULT NULL::text, p_unique_file_id text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  v_pool_id uuid;
  v_bot_ref text;
  v_chan_id text;
  v_scan_id uuid;
  v_bytes integer;
BEGIN
  SELECT pool_id, bot_reference, channel_id INTO v_pool_id, v_bot_ref, v_chan_id
  FROM public.storage_shards
  WHERE id = p_shard_id;

  -- Update media table
  UPDATE public.media
  SET provider = 'telegram',
      provider_key = p_provider_key,
      storage_ready = true,
      storage_pool_id = v_pool_id,
      storage_shard_id = p_shard_id,
      bot_reference = v_bot_ref
  WHERE id = p_id
  RETURNING scan_id, bytes INTO v_scan_id, v_bytes;

  -- Upsert media_records
  INSERT INTO public.media_records (
    id, purpose, storage_pool_id, storage_shard_id, backend,
    bot_reference, channel_id, message_id, file_id, unique_file_id,
    checksum, size, mime_type, scan_id, work_id, chapter_id,
    uploaded_by, access_class, status
  )
  SELECT
    m.id, m.purpose, v_pool_id, p_shard_id, 'TELEGRAM',
    v_bot_ref, v_chan_id, p_message_id, p_provider_key, p_unique_file_id,
    m.sha256, m.bytes, m.mime, m.scan_id, NULL, m.chapter_id,
    m.created_by, m.access_class, 'ACTIVE'
  FROM public.media m
  WHERE m.id = p_id
  ON CONFLICT (id) DO UPDATE SET
    storage_pool_id = EXCLUDED.storage_pool_id,
    storage_shard_id = EXCLUDED.storage_shard_id,
    bot_reference = EXCLUDED.bot_reference,
    channel_id = EXCLUDED.channel_id,
    message_id = EXCLUDED.message_id,
    file_id = EXCLUDED.file_id,
    status = 'ACTIVE';

  -- Primary location entry
  INSERT INTO public.media_locations (
    media_id, storage_shard_id, role, bot_reference, channel_id, message_id, file_id, status
  ) VALUES (
    p_id, p_shard_id, 'PRIMARY', v_bot_ref, v_chan_id, p_message_id, p_provider_key, 'HEALTHY'
  )
  ON CONFLICT DO NOTHING;

  -- Update scan usage if scan_id is present
  IF v_scan_id IS NOT NULL THEN
    INSERT INTO public.scan_storage_usage (scan_id, pages, bytes, uploads)
    VALUES (v_scan_id, 1, COALESCE(v_bytes, 0), 1)
    ON CONFLICT (scan_id) DO UPDATE SET
      pages = public.scan_storage_usage.pages + 1,
      bytes = public.scan_storage_usage.bytes + COALESCE(v_bytes, 0),
      uploads = public.scan_storage_usage.uploads + 1,
      updated_at = now();
  END IF;
END;
$$;


--
-- Name: complete_scan_chapter_stage_ysql(uuid, uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_scan_chapter_stage_ysql(p_chapter_stage_id uuid, p_actor_id uuid, p_is_global_admin boolean, p_notes text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_stage public.scan_chapter_stages;
  v_workflow_stage public.scan_workflow_stages;
  v_member_role text;
  v_actor_name text;
  v_open_uploads integer;
  v_has_file boolean;
  v_upstream_inputs jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_stage FROM public.scan_chapter_stages WHERE id = p_chapter_stage_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAPTER_STAGE_NOT_FOUND'; END IF;
  IF v_stage.status = 'DONE' THEN RETURN jsonb_build_object('success', true, 'status', 'DONE', 'idempotent', true); END IF;

  SELECT role INTO v_member_role FROM public.scan_members WHERE scan_id = v_stage.scan_id AND user_id = p_actor_id;
  IF v_member_role IS NULL AND NOT p_is_global_admin THEN RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED'; END IF;
  IF NOT p_is_global_admin AND v_member_role NOT IN ('OWNER', 'ADMIN') AND v_stage.assigned_to IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'STAGE_COMPLETION_NOT_ALLOWED';
  END IF;

  SELECT * INTO v_workflow_stage FROM public.scan_workflow_stages WHERE id = v_stage.stage_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'WORKFLOW_STAGE_NOT_FOUND'; END IF;

  SELECT count(*) INTO v_open_uploads
  FROM public.scan_pipeline_upload_attempts
  WHERE production_chapter_id = COALESCE(v_stage.production_chapter_id, v_stage.chapter_id)
    AND stage_id = v_stage.stage_id
    AND status IN ('UPLOADING', 'FAILED')
    AND expires_at > now();
  IF v_open_uploads > 0 THEN RAISE EXCEPTION 'UPLOADS_PENDING'; END IF;

  IF COALESCE(v_workflow_stage.requires_output, true) THEN
    SELECT EXISTS (
      SELECT 1 FROM public.scan_production_files
      WHERE production_chapter_id = COALESCE(v_stage.production_chapter_id, v_stage.chapter_id)
        AND stage_id = v_stage.stage_id AND is_current = true
    ) INTO v_has_file;
    IF NOT v_has_file THEN RAISE EXCEPTION 'STAGE_OUTPUT_REQUIRED'; END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'stage_slug', production_file.stage_slug, 'file_id', production_file.id,
    'file_name', production_file.file_name, 'delivery_key', production_file.delivery_key,
    'version', production_file.version
  ) ORDER BY production_file.file_name, production_file.version), '[]'::jsonb)
  INTO v_upstream_inputs
  FROM public.scan_production_files production_file
  WHERE production_file.production_chapter_id = COALESCE(v_stage.production_chapter_id, v_stage.chapter_id)
    AND production_file.is_current = true
    AND production_file.stage_slug = ANY(COALESCE(v_workflow_stage.dependencies, ARRAY[]::text[]));

  UPDATE public.scan_production_files
  SET input_files = v_upstream_inputs,
      is_stale = false,
      stale_reason = NULL
  WHERE production_chapter_id = COALESCE(v_stage.production_chapter_id, v_stage.chapter_id)
    AND stage_id = v_stage.stage_id AND is_current = true;

  UPDATE public.scan_chapter_stages
  SET status = 'DONE', completed_at = now(), completed_by = p_actor_id,
      notes = COALESCE(p_notes, notes), rejection_reason = NULL,
      return_to_stage_id = NULL, last_activity_at = now(), updated_at = now()
  WHERE id = v_stage.id;

  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name
  FROM public.members WHERE id = p_actor_id;
  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, stage_slug, event_type, user_id, user_name, details
  ) VALUES (
    v_stage.scan_id, COALESCE(v_stage.production_chapter_id, v_stage.chapter_id), v_stage.stage_id,
    v_workflow_stage.slug, 'COMPLETED', p_actor_id, COALESCE(v_actor_name, 'Membro'),
    jsonb_build_object('notes', p_notes, 'lineage', v_upstream_inputs)
  );

  PERFORM public.reconcile_scan_chapter_dependencies_ysql(COALESCE(v_stage.production_chapter_id, v_stage.chapter_id));
  RETURN jsonb_build_object('success', true, 'status', 'DONE', 'input_file_count', jsonb_array_length(v_upstream_inputs));
END;
$$;


--
-- Name: complete_scan_task_ysql(uuid, uuid, boolean, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_scan_task_ysql(p_task_id uuid, p_actor_id uuid, p_is_global_admin boolean DEFAULT false, p_note text DEFAULT NULL::text, p_file_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_task public.scan_tasks;
  v_member_role text;
  v_current_stage public.scan_workflow_stages;
  v_next_stage public.scan_workflow_stages;
  v_next_task public.scan_tasks;
  v_next_task_id uuid;
  v_target_user record;
  v_lock_key text;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;

  SELECT * INTO v_task FROM public.scan_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TASK_NOT_FOUND'; END IF;
  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_task.scan_id AND user_id = p_actor_id;
  IF v_member_role IS NULL AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED';
  END IF;
  IF v_task.status = 'DONE' THEN
    RETURN jsonb_build_object('success', true, 'task_id', v_task.id, 'idempotent', true);
  END IF;
  IF v_task.status IN ('CANCELLED', 'BLOCKED') THEN RAISE EXCEPTION 'TASK_NOT_COMPLETABLE'; END IF;
  IF v_task.assigned_to IS DISTINCT FROM p_actor_id
     AND v_member_role NOT IN ('OWNER', 'ADMIN')
     AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'TASK_COMPLETION_FORBIDDEN';
  END IF;

  UPDATE public.scan_tasks
  SET status = 'DONE', completed_at = now(), updated_at = now()
  WHERE id = v_task.id;
  INSERT INTO public.scan_activity (scan_id, user_id, action, details)
  VALUES (v_task.scan_id, p_actor_id, 'TASK_COMPLETED', jsonb_build_object(
    'task_id', v_task.id, 'title', v_task.title,
    'note', NULLIF(trim(COALESCE(p_note, '')), ''), 'file_id', p_file_id
  ));

  IF v_task.stage_id IS NULL THEN
    RETURN jsonb_build_object('success', true, 'task_id', v_task.id, 'idempotent', false);
  END IF;

  SELECT * INTO v_current_stage
  FROM public.scan_workflow_stages
  WHERE id = v_task.stage_id AND scan_id = v_task.scan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'TASK_WORKFLOW_STAGE_NOT_FOUND'; END IF;
  SELECT * INTO v_next_stage
  FROM public.scan_workflow_stages
  WHERE scan_id = v_task.scan_id
    AND display_order > v_current_stage.display_order
    AND is_active = true
  ORDER BY display_order ASC LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', true, 'task_id', v_task.id,
      'idempotent', false, 'next_stage_slug', NULL);
  END IF;

  IF v_task.chapter_id IS NOT NULL THEN
    UPDATE public.scan_production_chapters
    SET current_stage_slug = v_next_stage.slug, updated_at = now()
    WHERE scan_id = v_task.scan_id
      AND (id = v_task.chapter_id OR target_chapter_id = v_task.chapter_id);
  END IF;

  -- Multiple upstream tasks may unlock the same downstream task. This
  -- narrow advisory lock gives that context one creator without a scan-wide
  -- bottleneck or a duplicate task race.
  v_lock_key := v_task.scan_id::text || ':' || COALESCE(v_task.chapter_id::text, '-')
    || ':' || COALESCE(v_task.work_id::text, '-') || ':' || v_next_stage.id::text;
  PERFORM pg_advisory_xact_lock(hashtext(v_lock_key));
  SELECT * INTO v_next_task
  FROM public.scan_tasks
  WHERE scan_id = v_task.scan_id
    AND chapter_id IS NOT DISTINCT FROM v_task.chapter_id
    AND work_id IS NOT DISTINCT FROM v_task.work_id
    AND stage_id = v_next_stage.id
  ORDER BY created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.scan_tasks (
      scan_id, work_id, chapter_id, stage_id, title, description,
      priority, status, created_by
    ) VALUES (
      v_task.scan_id, v_task.work_id, v_task.chapter_id, v_next_stage.id,
      'Etapa: ' || v_next_stage.name || COALESCE(' - ' || v_task.title, ''),
      'Capítulo liberado da etapa anterior (' || v_current_stage.name || '). Pronto para execução.',
      v_task.priority, 'TODO', p_actor_id
    ) RETURNING id INTO v_next_task_id;
  ELSE
    v_next_task_id := v_next_task.id;
    IF v_next_task.status = 'BLOCKED' THEN
      UPDATE public.scan_tasks SET status = 'TODO', updated_at = now()
      WHERE id = v_next_task.id;
    END IF;
  END IF;

  IF COALESCE(array_length(v_next_stage.allowed_position_ids, 1), 0) > 0 THEN
    FOR v_target_user IN
      SELECT DISTINCT user_id
      FROM public.scan_member_positions
      WHERE scan_id = v_task.scan_id
        AND position_id = ANY(v_next_stage.allowed_position_ids)
    LOOP
      INSERT INTO public.scan_notifications (scan_id, user_id, type, title, body, deep_link)
      VALUES (
        v_task.scan_id, v_target_user.user_id, 'STAGE_READY',
        'Nova tarefa disponível: ' || v_next_stage.name,
        'Uma nova tarefa está pronta na fila de ' || v_next_stage.name || '.',
        '/scan?id=' || v_task.scan_id || '&tab=minha_fila&taskId=' || v_next_task_id
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'success', true, 'task_id', v_task.id, 'idempotent', false,
    'next_task_id', v_next_task_id, 'next_stage_slug', v_next_stage.slug,
    'next_stage_name', v_next_stage.name
  );
END;
$$;


--
-- Name: count_chapter_email_states_ysql(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.count_chapter_email_states_ysql() RETURNS TABLE(failed integer, no_address integer, pending integer, oldest_pending_seconds integer)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT count(*) FILTER (WHERE n.email_state = 'FAILED')::int,
         count(*) FILTER (WHERE n.email_state = 'NO_ADDRESS')::int,
         count(*) FILTER (WHERE n.email_state = 'PENDING')::int,
         COALESCE(EXTRACT(EPOCH FROM now() - min(n.created_at) FILTER (WHERE n.email_state = 'PENDING'))::int, 0)
    FROM public.notifications n;
$$;


--
-- Name: create_scan_chapter_note_ysql(uuid, uuid, uuid, boolean, uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_scan_chapter_note_ysql(p_scan_id uuid, p_production_chapter_id uuid, p_actor_id uuid, p_is_global_admin boolean, p_stage_id uuid, p_body text, p_kind text DEFAULT 'NORMAL'::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_role text;
  v_note_id uuid;
  v_actor_name text := 'Membro';
  v_kind text := upper(trim(COALESCE(p_kind, 'NORMAL')));
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  IF length(trim(COALESCE(p_body, ''))) NOT BETWEEN 1 AND 3000 THEN
    RAISE EXCEPTION 'CHAPTER_NOTE_BODY_INVALID';
  END IF;
  IF v_kind NOT IN ('NORMAL', 'IMPORTANT', 'PENDING') THEN RAISE EXCEPTION 'CHAPTER_NOTE_KIND_INVALID'; END IF;

  PERFORM 1 FROM public.scan_production_chapters
  WHERE id = p_production_chapter_id AND scan_id = p_scan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTION_CHAPTER_NOT_FOUND'; END IF;
  SELECT role INTO v_role FROM public.scan_members
  WHERE scan_id = p_scan_id AND user_id = p_actor_id;
  IF v_role IS NULL AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED';
  END IF;
  IF p_stage_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.scan_workflow_stages WHERE id = p_stage_id AND scan_id = p_scan_id
  ) THEN RAISE EXCEPTION 'CHAPTER_NOTE_STAGE_INVALID'; END IF;

  INSERT INTO public.scan_chapter_notes (
    scan_id, production_chapter_id, stage_id, author_id, body, kind
  ) VALUES (
    p_scan_id, p_production_chapter_id, p_stage_id, p_actor_id, trim(p_body), v_kind
  ) RETURNING id INTO v_note_id;

  INSERT INTO public.scan_chapter_note_events (
    scan_id, production_chapter_id, note_id, actor_id, event_type, details
  ) VALUES (
    p_scan_id, p_production_chapter_id, v_note_id, p_actor_id, 'CREATED',
    jsonb_build_object('kind', v_kind, 'stage_id', p_stage_id)
  );
  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name FROM public.members WHERE id = p_actor_id;
  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, event_type, user_id, user_name, details
  ) VALUES (
    p_scan_id, p_production_chapter_id, p_stage_id, 'NOTE_ADDED', p_actor_id,
    COALESCE(v_actor_name, 'Membro'), jsonb_build_object('note_id', v_note_id, 'kind', v_kind)
  );
  RETURN jsonb_build_object('success', true, 'note_id', v_note_id);
END;
$$;


--
-- Name: create_scan_invite_ysql(uuid, uuid, text, integer, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_scan_invite_ysql(p_scan_id uuid, p_actor_id uuid, p_role text DEFAULT 'MEMBER'::text, p_hours integer DEFAULT 24, p_position_ids uuid[] DEFAULT '{}'::uuid[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_code text;
  v_invite_id uuid;
  v_expires timestamptz;
  v_actor_role text;
  v_clean_positions uuid[] := '{}'::uuid[];
BEGIN
  IF p_scan_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'INVITE_ARGUMENT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_actor_role
  FROM public.scan_members
  WHERE scan_id = p_scan_id AND user_id = p_actor_id AND COALESCE(hidden_by_admin, false) = false;

  IF COALESCE(v_actor_role, '') NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'INVITE_MANAGEMENT_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_role = 'OWNER' THEN
    RAISE EXCEPTION 'INVITE_OWNER_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_role NOT IN ('ADMIN', 'MEMBER') THEN
    RAISE EXCEPTION 'INVITE_ROLE_INVALID' USING ERRCODE = '22023';
  END IF;

  IF p_role = 'ADMIN' AND v_actor_role <> 'OWNER' THEN
    RAISE EXCEPTION 'INVITE_ADMIN_REQUIRES_OWNER' USING ERRCODE = '42501';
  END IF;

  IF p_hours IS NULL OR p_hours < 1 OR p_hours > 720 THEN
    RAISE EXCEPTION 'INVITE_EXPIRY_INVALID' USING ERRCODE = '22023';
  END IF;

  IF p_position_ids IS NOT NULL AND array_length(p_position_ids, 1) > 0 THEN
    SELECT COALESCE(array_agg(DISTINCT sp.id), '{}'::uuid[]) INTO v_clean_positions
    FROM public.scan_positions sp
    WHERE sp.scan_id = p_scan_id
      AND sp.id = ANY(p_position_ids)
      AND COALESCE(sp.is_active, true) = true;
  END IF;

  v_code := replace(gen_random_uuid()::text, '-', '');
  v_expires := now() + make_interval(hours => p_hours);

  INSERT INTO public.scan_invites (scan_id, code, role, position_id, position_ids, created_by, expires_at, status)
  VALUES (
    p_scan_id,
    v_code,
    p_role,
    CASE WHEN array_length(v_clean_positions, 1) > 0 THEN v_clean_positions[1] ELSE NULL END,
    v_clean_positions,
    p_actor_id,
    v_expires,
    'PENDING'
  )
  RETURNING id INTO v_invite_id;

  RETURN jsonb_build_object(
    'id', v_invite_id,
    'code', v_code,
    'role', p_role,
    'position_ids', v_clean_positions,
    'expires_at', v_expires
  );
END;
$$;


--
-- Name: create_scan_notification_ysql(uuid, uuid, uuid, text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_scan_notification_ysql(p_scan_id uuid, p_recipient_id uuid, p_actor_id uuid, p_type text, p_title text, p_body text, p_deep_link text, p_dedupe_key text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_scan_id IS NULL OR p_recipient_id IS NULL OR NULLIF(trim(p_dedupe_key), '') IS NULL THEN
    RAISE EXCEPTION 'SCAN_NOTIFICATION_ARGUMENT_INVALID';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.members WHERE id = p_recipient_id) THEN
    RAISE EXCEPTION 'SCAN_NOTIFICATION_RECIPIENT_NOT_FOUND';
  END IF;

  INSERT INTO public.scan_notification_dedupe(scan_id, user_id, dedupe_key)
  VALUES (p_scan_id, p_recipient_id, p_dedupe_key)
  ON CONFLICT (scan_id, user_id, dedupe_key) DO NOTHING;
  IF NOT FOUND THEN
    SELECT notification_id INTO v_id
    FROM public.scan_notification_dedupe
    WHERE scan_id = p_scan_id AND user_id = p_recipient_id AND dedupe_key = p_dedupe_key;
    RETURN jsonb_build_object('success', true, 'idempotent', true, 'notification_id', v_id);
  END IF;

  INSERT INTO public.scan_notifications(scan_id, user_id, type, title, body, deep_link)
  VALUES (p_scan_id, p_recipient_id, p_type, p_title, p_body, p_deep_link)
  RETURNING id INTO v_id;
  UPDATE public.scan_notification_dedupe
  SET notification_id = v_id
  WHERE scan_id = p_scan_id AND user_id = p_recipient_id AND dedupe_key = p_dedupe_key;
  RETURN jsonb_build_object('success', true, 'idempotent', false, 'notification_id', v_id);
END;
$$;


--
-- Name: create_scan_production_chapter_ysql(uuid, uuid, numeric, text, text, text, text, uuid, boolean, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_scan_production_chapter_ysql(p_scan_id uuid, p_work_id uuid, p_chapter_number numeric, p_chapter_label text, p_chapter_type text, p_template text, p_priority text, p_actor_id uuid, p_is_global_admin boolean DEFAULT false, p_auto_claim boolean DEFAULT false) RETURNS uuid
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_role text; v_name text; v_id uuid; v_stage record; v_raw uuid;
  v_inserted_stage uuid; v_has_raw boolean := false;
  v_public_chapter_id uuid; v_chapter_nullable boolean := true;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  SELECT role INTO v_role FROM public.scan_members
   WHERE scan_id = p_scan_id AND user_id = p_actor_id AND COALESCE(hidden_by_admin, false) = false;
  IF v_role IS NULL AND NOT COALESCE(p_is_global_admin, false) THEN RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED'; END IF;
  IF v_role = 'MEMBER' AND NOT COALESCE(p_is_global_admin, false) THEN
    SELECT EXISTS (
      SELECT 1 FROM public.scan_member_positions smp JOIN public.scan_positions sp ON sp.id = smp.position_id
      WHERE smp.scan_id = p_scan_id AND smp.user_id = p_actor_id
        AND (lower(sp.name) LIKE '%raw%' OR lower(COALESCE(sp.description, '')) LIKE '%raw%')
    ) INTO v_has_raw;
    IF NOT v_has_raw THEN RAISE EXCEPTION 'RAW_PROVIDER_REQUIRED'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.scan_production_chapters
    WHERE scan_id = p_scan_id AND work_id = p_work_id AND chapter_number = p_chapter_number
      AND status <> 'CANCELLED') THEN RAISE EXCEPTION 'CHAPTER_ALREADY_EXISTS'; END IF;

  SELECT COALESCE(display_name, username, 'Membro') INTO v_name FROM public.members WHERE id = p_actor_id;
  INSERT INTO public.scan_production_chapters
    (scan_id, work_id, chapter_number, chapter_label, chapter_type, chapter_sort_key,
     template, priority, status, created_by)
  VALUES (p_scan_id, p_work_id, p_chapter_number, p_chapter_label,
    COALESCE(p_chapter_type, 'NUMBER'), p_chapter_number * 10000,
    COALESCE(p_template, 'MANHWA'), COALESCE(p_priority, 'NORMAL'), 'IN_PRODUCTION', p_actor_id)
  RETURNING id INTO v_id;

  SELECT NOT attnotnull INTO v_chapter_nullable
  FROM pg_attribute
  WHERE attrelid = 'public.scan_chapter_stages'::regclass AND attname = 'chapter_id' AND NOT attisdropped;
  IF NOT COALESCE(v_chapter_nullable, true) THEN
    SELECT id INTO v_public_chapter_id FROM public.chapters
    WHERE work_id = p_work_id AND number = p_chapter_number LIMIT 1;
    IF v_public_chapter_id IS NULL THEN
      INSERT INTO public.chapters (work_id, number, title, published_at)
      VALUES (p_work_id, p_chapter_number, COALESCE(p_chapter_label, 'Capítulo ' || p_chapter_number), NULL)
      RETURNING id INTO v_public_chapter_id;
    END IF;
  END IF;

  FOR v_stage IN SELECT * FROM public.scan_workflow_stages
    WHERE scan_id = p_scan_id AND is_active = true ORDER BY display_order LOOP
    INSERT INTO public.scan_chapter_stages
      (scan_id, production_chapter_id, chapter_id, stage_id, status, availability_version, availability_reason)
    VALUES (p_scan_id, v_id, v_public_chapter_id, v_stage.id,
      CASE WHEN COALESCE(array_length(v_stage.dependencies, 1), 0) = 0 THEN 'AVAILABLE' ELSE 'BLOCKED' END,
      1, 'initial')
    RETURNING id INTO v_inserted_stage;
    IF v_stage.slug = 'raw' THEN v_raw := v_inserted_stage; END IF;
  END LOOP;

  INSERT INTO public.scan_chapter_timeline
    (scan_id, production_chapter_id, event_type, user_id, user_name, details)
  VALUES (p_scan_id, v_id, 'CREATED', p_actor_id, COALESCE(v_name, 'Membro'),
    jsonb_build_object('chapter_number', p_chapter_number, 'chapter_label', p_chapter_label,
      'chapter_type', p_chapter_type, 'priority', p_priority));
  IF p_auto_claim AND v_raw IS NOT NULL THEN
    PERFORM public.claim_scan_chapter_stage_ysql(v_raw, p_actor_id, p_is_global_admin);
  END IF;
  RETURN v_id;
END;
$$;


--
-- Name: delete_scan_chapter_note_ysql(uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_scan_chapter_note_ysql(p_note_id uuid, p_actor_id uuid, p_is_global_admin boolean) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_note public.scan_chapter_notes;
  v_role text;
  v_actor_name text := 'Membro';
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  SELECT * INTO v_note FROM public.scan_chapter_notes WHERE id = p_note_id FOR UPDATE;
  IF NOT FOUND OR v_note.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'CHAPTER_NOTE_NOT_FOUND'; END IF;
  SELECT role INTO v_role FROM public.scan_members WHERE scan_id = v_note.scan_id AND user_id = p_actor_id;
  IF v_role IS NULL AND NOT COALESCE(p_is_global_admin, false) THEN RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED'; END IF;
  IF v_note.author_id <> p_actor_id AND v_role NOT IN ('OWNER', 'ADMIN') AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'CHAPTER_NOTE_DELETE_FORBIDDEN';
  END IF;
  UPDATE public.scan_chapter_notes SET deleted_at = now(), deleted_by = p_actor_id, is_pinned = false, updated_at = now() WHERE id = v_note.id;
  INSERT INTO public.scan_chapter_note_events (scan_id, production_chapter_id, note_id, actor_id, event_type)
  VALUES (v_note.scan_id, v_note.production_chapter_id, v_note.id, p_actor_id, 'DELETED');
  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name FROM public.members WHERE id = p_actor_id;
  INSERT INTO public.scan_chapter_timeline (scan_id, production_chapter_id, stage_id, event_type, user_id, user_name, details)
  VALUES (v_note.scan_id, v_note.production_chapter_id, v_note.stage_id, 'NOTE_DELETED', p_actor_id, COALESCE(v_actor_name, 'Membro'), jsonb_build_object('note_id', v_note.id));
  RETURN jsonb_build_object('success', true, 'note_id', v_note.id);
END;
$$;


--
-- Name: delete_scan_production_chapter_ysql(uuid, text, text, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_scan_production_chapter_ysql(p_production_chapter_id uuid, p_confirmation text, p_reason text, p_actor_id uuid, p_is_global_admin boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  c public.scan_production_chapters;
  r text;
  expected text;
  v_was_published boolean;
  v_vault_keys jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO c FROM public.scan_production_chapters WHERE id = p_production_chapter_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTION_CHAPTER_NOT_FOUND'; END IF;

  SELECT role INTO r FROM public.scan_members WHERE scan_id = c.scan_id AND user_id = p_actor_id AND COALESCE(hidden_by_admin, false) = false;
  IF COALESCE(r, '') NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION 'DELETE_FORBIDDEN';
  END IF;

  expected := COALESCE(c.chapter_label, c.chapter_number::text);
  IF trim(COALESCE(p_confirmation, '')) NOT IN (c.chapter_number::text, expected, 'CONFIRMAR', trim(COALESCE(c.chapter_label, ''))) THEN
    RAISE EXCEPTION 'CONFIRMATION_INVALID';
  END IF;

  v_was_published := (c.status = 'PUBLISHED');

  SELECT COALESCE(jsonb_agg(file_key), '[]'::jsonb)
    INTO v_vault_keys
  FROM public.scan_production_files
  WHERE production_chapter_id = c.id
    AND provider = 'PRIVATE_VAULT'
    AND file_key IS NOT NULL;

  -- Delete ONLY internal pipeline rows; NEVER touch public.chapters, public.pages, or public.chapter_scans
  DELETE FROM public.scan_notifications WHERE scan_id = c.scan_id AND deep_link LIKE '%' || c.id::text || '%';
  DELETE FROM public.scan_chapter_qc_issues WHERE production_chapter_id = c.id;
  DELETE FROM public.scan_chapter_notes WHERE production_chapter_id = c.id;
  DELETE FROM public.scan_production_files WHERE production_chapter_id = c.id;
  DELETE FROM public.scan_chapter_stages WHERE production_chapter_id = c.id;
  DELETE FROM public.scan_chapter_timeline WHERE production_chapter_id = c.id;
  DELETE FROM public.scan_production_chapters WHERE id = c.id;

  INSERT INTO public.scan_activity (scan_id, user_id, action, details)
  VALUES (
    c.scan_id,
    p_actor_id,
    'PRODUCTION_CHAPTER_DELETED',
    jsonb_build_object(
      'production_chapter_id', c.id,
      'work_id', c.work_id,
      'chapter_number', c.chapter_number,
      'was_published_pipeline_record', v_was_published,
      'public_chapter_preserved', true,
      'reason', COALESCE(NULLIF(trim(p_reason), ''), 'Registro removido da pipeline interna')
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'chapter_number', c.chapter_number,
    'was_published_pipeline_record', v_was_published,
    'public_chapter_preserved', true,
    'deleted_vault_keys', v_vault_keys
  );
END;
$$;


--
-- Name: delete_taxonomy_term(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_taxonomy_term(p_tag_id uuid, p_confirm_unassign boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_tag public.tags%rowtype;
  v_work_count integer;
  v_removed integer := 0;
begin
  if not public.is_owner() then
    raise exception 'Somente administradores podem excluir gêneros e tags' using errcode = '42501';
  end if;

  select * into v_tag from public.tags where id = p_tag_id for update;
  if not found then
    raise exception 'Gênero ou tag não encontrado';
  end if;

  if v_tag.slug = 'adulto-18' then
    raise exception 'A classificação canônica Adulto (+18) é protegida';
  end if;

  select count(*) into v_work_count from public.work_tags where tag_id = p_tag_id;
  if v_work_count > 0 and not coalesce(p_confirm_unassign, false) then
    raise exception 'Este termo está associado a % obra(s). Confirme a remoção das associações para excluí-lo.', v_work_count;
  end if;

  delete from public.work_tags where tag_id = p_tag_id;
  get diagnostics v_removed = row_count;
  delete from public.tags where id = p_tag_id;

  insert into public.audit_log(actor_id, action, target_id, metadata)
  values (
    auth.uid(),
    'delete_taxonomy_term',
    p_tag_id,
    jsonb_build_object('name', v_tag.name, 'kind', v_tag.kind, 'removed_work_associations', v_removed)
  );

  return jsonb_build_object('ok', true, 'id', p_tag_id, 'removed_work_associations', v_removed);
end
$$;


--
-- Name: edit_scan_chapter_note_ysql(uuid, uuid, boolean, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.edit_scan_chapter_note_ysql(p_note_id uuid, p_actor_id uuid, p_is_global_admin boolean, p_body text, p_kind text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_note public.scan_chapter_notes;
  v_role text;
  v_kind text;
  v_actor_name text := 'Membro';
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  IF length(trim(COALESCE(p_body, ''))) NOT BETWEEN 1 AND 3000 THEN RAISE EXCEPTION 'CHAPTER_NOTE_BODY_INVALID'; END IF;
  SELECT * INTO v_note FROM public.scan_chapter_notes WHERE id = p_note_id FOR UPDATE;
  IF NOT FOUND OR v_note.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'CHAPTER_NOTE_NOT_FOUND'; END IF;
  SELECT role INTO v_role FROM public.scan_members WHERE scan_id = v_note.scan_id AND user_id = p_actor_id;
  IF v_role IS NULL AND NOT COALESCE(p_is_global_admin, false) THEN RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED'; END IF;
  IF v_note.author_id <> p_actor_id AND v_role NOT IN ('OWNER', 'ADMIN') AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'CHAPTER_NOTE_EDIT_FORBIDDEN';
  END IF;
  v_kind := COALESCE(upper(trim(NULLIF(p_kind, ''))), v_note.kind);
  IF v_kind NOT IN ('NORMAL', 'IMPORTANT', 'PENDING') THEN RAISE EXCEPTION 'CHAPTER_NOTE_KIND_INVALID'; END IF;
  UPDATE public.scan_chapter_notes SET body = trim(p_body), kind = v_kind, updated_at = now() WHERE id = v_note.id;
  INSERT INTO public.scan_chapter_note_events (scan_id, production_chapter_id, note_id, actor_id, event_type, details)
  VALUES (v_note.scan_id, v_note.production_chapter_id, v_note.id, p_actor_id, 'EDITED', jsonb_build_object('kind', v_kind));
  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name FROM public.members WHERE id = p_actor_id;
  INSERT INTO public.scan_chapter_timeline (scan_id, production_chapter_id, stage_id, event_type, user_id, user_name, details)
  VALUES (v_note.scan_id, v_note.production_chapter_id, v_note.stage_id, 'NOTE_EDITED', p_actor_id, COALESCE(v_actor_name, 'Membro'), jsonb_build_object('note_id', v_note.id));
  RETURN jsonb_build_object('success', true, 'note_id', v_note.id);
END;
$$;


--
-- Name: editor_chapter_identity_action(jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.editor_chapter_identity_action(p_data jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
  v_id uuid;
  v_work_id uuid;
  v_display_number text;
  v_canonical_key text;
  v_order_key text;
  v_kind text;
  v_edition text;
  v_language text;
  v_number numeric;
BEGIN
  IF NOT public.is_editor() THEN
    RAISE EXCEPTION 'Acesso editorial negado' USING errcode = '42501';
  END IF;

  v_id := coalesce(nullif(p_data->>'id', '')::uuid, gen_random_uuid());
  v_work_id := (p_data->>'work_id')::uuid;
  v_display_number := coalesce(nullif(btrim(p_data->>'display_number'), ''), nullif(btrim(p_data->>'title'), ''));
  v_canonical_key := nullif(btrim(p_data->>'canonical_chapter_key'), '');
  v_order_key := nullif(btrim(p_data->>'chapter_order_key'), '');
  v_kind := coalesce(nullif(lower(btrim(p_data->>'chapter_kind')), ''), 'chapter');
  v_edition := coalesce(nullif(btrim(p_data->>'edition'), ''), 'default');
  v_language := coalesce(nullif(btrim(p_data->>'language'), ''), 'und');

  IF v_display_number IS NULL OR v_canonical_key IS NULL OR v_order_key IS NULL THEN
    RAISE EXCEPTION 'Identidade canônica do capítulo incompleta';
  END IF;
  IF v_kind NOT IN ('chapter', 'special') THEN
    RAISE EXCEPTION 'Tipo de capítulo inválido';
  END IF;
  IF nullif(btrim(p_data->>'number'), '') IS NOT NULL THEN
    IF btrim(p_data->>'number') !~ '^([0-9]+)([.][0-9]+)?$' THEN
      RAISE EXCEPTION 'Número legado inválido';
    END IF;
    v_number := (p_data->>'number')::numeric;
  END IF;

  PERFORM 1 FROM public.chapters WHERE id = v_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.chapters WHERE id = v_id AND published_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Despublique o capítulo antes de editar suas páginas';
  END IF;

  INSERT INTO public.chapters(
    id, work_id, number, display_number, canonical_chapter_key, chapter_order_key,
    chapter_kind, edition, language, title
  ) VALUES (
    v_id, v_work_id, v_number, v_display_number, v_canonical_key, v_order_key,
    v_kind, v_edition, v_language, coalesce(p_data->>'title', '')
  )
  ON CONFLICT (id) DO UPDATE SET
    number = EXCLUDED.number,
    display_number = EXCLUDED.display_number,
    canonical_chapter_key = EXCLUDED.canonical_chapter_key,
    chapter_order_key = EXCLUDED.chapter_order_key,
    chapter_kind = EXCLUDED.chapter_kind,
    edition = EXCLUDED.edition,
    language = EXCLUDED.language,
    title = EXCLUDED.title;

  IF p_data ? 'pages' THEN
    IF jsonb_array_length(p_data->'pages') NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'Selecione de 1 a 500 páginas';
    END IF;
    DELETE FROM public.pages WHERE chapter_id = v_id;
    INSERT INTO public.pages(chapter_id, position, media_id, width, height)
    SELECT v_id, ordinality::integer, m.id, m.width, m.height
    FROM jsonb_array_elements_text(p_data->'pages') WITH ORDINALITY p(value, ordinality)
    JOIN public.media m ON m.id = p.value::uuid;
    IF (SELECT count(*) FROM public.pages WHERE chapter_id = v_id) <> jsonb_array_length(p_data->'pages') THEN
      RAISE EXCEPTION 'Upload incompleto';
    END IF;
  END IF;

  IF p_data ? 'scans' THEN
    DELETE FROM public.chapter_scans WHERE chapter_id = v_id;
    INSERT INTO public.chapter_scans(chapter_id, scan_id)
    SELECT v_id, value::uuid
    FROM jsonb_array_elements_text(p_data->'scans')
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO public.chapter_scans(chapter_id, scan_id)
    SELECT v_id, scan_id FROM public.work_scans WHERE work_id = v_work_id
    ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO public.audit_log(actor_id, action, target_id, metadata)
  VALUES (auth.uid(), 'chapter', v_id, p_data);
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$_$;


--
-- Name: enqueue_pending_chapter_emails_ysql(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enqueue_pending_chapter_emails_ysql(p_limit integer DEFAULT 50) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_drained integer := 0;
BEGIN
  WITH drained AS (
    UPDATE public.notifications n
       SET email_state = 'NONE',
           email_last_error = NULL
     WHERE n.id IN (
       SELECT sub.id
         FROM public.notifications sub
        WHERE sub.email_state = 'PENDING'
          AND sub.type IN ('NEW_CHAPTER', 'CHAPTER_PUBLISHED', 'BULK_CHAPTERS', 'NEW_WORK', 'WORK_UPDATED')
        ORDER BY sub.email_next_attempt_at NULLS FIRST, sub.id
        LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 500))
        FOR UPDATE SKIP LOCKED
     )
    RETURNING n.id
  )
  SELECT count(*)::int INTO v_drained FROM drained;

  IF to_regclass('public.notification_email_relay_health') IS NOT NULL THEN
    UPDATE public.notification_email_relay_health
       SET last_sqlstate = NULL,
           last_failed_at = NULL,
           last_ok_at = COALESCE(last_ok_at, now())
     WHERE id = 1
       AND last_sqlstate IS NOT NULL;
  END IF;

  -- Zero rows enqueued to scan_email_outbox_ysql.
  RETURN 0;
END;
$$;


--
-- Name: evaluate_achievements(uuid, text, text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.evaluate_achievements(p_user uuid, p_reason text DEFAULT 'ALL'::text, p_changed_keys text[] DEFAULT NULL::text[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  v_reset_rec record;
  v_has_reset boolean := false;
  v_since timestamptz := NULL;
  v_metrics jsonb;
  v_a record;
  v_val integer;
  v_base_lvl integer;
  v_ins integer;
  v_xp_id uuid;
  v_out jsonb := '[]'::jsonb;
  v_gained_xp integer := 0;
  v_pass integer := 0;
  v_pass_unlocked integer := 0;
  v_ct_upper text;
  v_group text;
BEGIN
  IF p_user IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  -- Serialize concurrent evaluations for the same user
  PERFORM pg_advisory_xact_lock(hashtext('ach_eval:' || p_user::text));
  PERFORM set_config('nox.in_ach_eval', '1', true);

  SELECT user_id, reset_at, baseline
  INTO v_reset_rec
  FROM public.achievement_user_resets
  WHERE user_id = p_user;

  IF FOUND THEN
    v_has_reset := true;
    v_since := v_reset_rec.reset_at;
    IF upper(coalesce(p_reason, 'ALL')) = 'RECONCILE' THEN
      RETURN '[]'::jsonb;
    END IF;
  END IF;

  LOOP
    v_pass := v_pass + 1;
    v_pass_unlocked := 0;
    v_metrics := public.achievement_metrics(p_user, v_since);
    IF v_metrics = '{}'::jsonb THEN
      EXIT;
    END IF;

    FOR v_a IN
      SELECT id, title, condition_type, condition_value, xp_reward
      FROM public.achievements
      WHERE retired_at IS NULL
      ORDER BY order_index ASC, id ASC
    LOOP
      v_ct_upper := upper(v_a.condition_type);
      v_group := public.achievement_condition_group(v_a.condition_type);

      -- If caller scoped to a specific group (or re-evaluating progression after XP award)
      IF v_pass > 1 THEN
        CONTINUE WHEN v_group <> 'PROGRESSION';
      ELSIF upper(coalesce(p_reason, 'ALL')) NOT IN ('ALL', 'RECONCILE') THEN
        CONTINUE WHEN v_group <> upper(p_reason) AND NOT (upper(p_reason) = 'SHOP' AND v_group = 'PROGRESSION');
      END IF;

      -- For reset users, profile/account state achievements only fire for fields that actually changed
      IF v_has_reset THEN
        IF v_ct_upper = 'ACCOUNT_CREATED' THEN
          CONTINUE WHEN p_changed_keys IS NULL OR NOT ('ACCOUNT_CREATED' = ANY(p_changed_keys));
        ELSIF v_group = 'PROFILE' THEN
          CONTINUE WHEN p_changed_keys IS NULL OR NOT (v_ct_upper = ANY(p_changed_keys));
        ELSIF v_ct_upper = 'LEVEL_REACHED' THEN
          v_base_lvl := coalesce((v_reset_rec.baseline->>'LEVEL_REACHED')::int, 0);
          CONTINUE WHEN v_a.condition_value <= v_base_lvl;
        END IF;
      END IF;

      v_val := coalesce((v_metrics->>v_ct_upper)::int, (v_metrics->>v_a.condition_type)::int, NULL);
      IF v_has_reset AND v_val IS NOT NULL AND v_ct_upper = 'LIKES_RECEIVED' THEN
        v_val := GREATEST(0, v_val - coalesce((v_reset_rec.baseline->>'LIKES_RECEIVED')::int, 0));
      END IF;
      CONTINUE WHEN v_val IS NULL OR v_val < v_a.condition_value;

      INSERT INTO public.member_achievements (user_id, achievement_id, unlocked_at)
      VALUES (p_user, v_a.id, now())
      ON CONFLICT DO NOTHING;

      GET DIAGNOSTICS v_ins = ROW_COUNT;
      CONTINUE WHEN v_ins = 0;

      v_pass_unlocked := v_pass_unlocked + 1;

      INSERT INTO public.achievement_unlock_events (user_id, achievement_id, xp)
      VALUES (p_user, v_a.id, v_a.xp_reward)
      ON CONFLICT (user_id, achievement_id) DO NOTHING;

      IF v_a.xp_reward > 0 THEN
        INSERT INTO public.xp_awards (id, user_id, source, amount, meta, created_at)
        VALUES (
          gen_random_uuid(),
          p_user,
          'ACHIEVEMENT',
          v_a.xp_reward,
          jsonb_build_object('achievement_id', v_a.id),
          now()
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_xp_id;

        IF v_xp_id IS NOT NULL THEN
          UPDATE public.members
          SET xp = coalesce(xp, 0) + v_a.xp_reward,
              season_xp = coalesce(season_xp, 0) + v_a.xp_reward,
              lifetime_xp = coalesce(lifetime_xp, 0) + v_a.xp_reward
          WHERE id = p_user;
          v_gained_xp := v_gained_xp + v_a.xp_reward;
        END IF;
      END IF;

      v_out := v_out || jsonb_build_array(
        jsonb_build_object('id', v_a.id, 'title', v_a.title, 'xp', v_a.xp_reward)
      );
    END LOOP;

    -- Re-check LEVEL_REACHED if achievement XP caused a level up, max 3 passes
    EXIT WHEN v_pass_unlocked = 0 OR v_gained_xp = 0 OR v_pass >= 3;
    v_gained_xp := 0;
  END LOOP;

  RETURN v_out;
END;
$$;


--
-- Name: extend_scan_chapter_stage_ysql(uuid, uuid, boolean, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.extend_scan_chapter_stage_ysql(p_chapter_stage_id uuid, p_actor_id uuid, p_is_global_admin boolean DEFAULT false, p_new_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_stage public.scan_chapter_stages;
  v_workflow_stage public.scan_workflow_stages;
  v_actor_name text := 'Membro';
  v_old_due_at timestamptz;
  v_anchor_sp_date date;
  v_max_sp_date date;
  v_old_sp_date date;
  v_new_sp_date date;
  v_new_due_at timestamptz;
  v_member_role text;
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATION_REQUIRED' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_stage
  FROM public.scan_chapter_stages
  WHERE id = p_chapter_stage_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CHAPTER_STAGE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_stage.status <> 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'STAGE_NOT_IN_PROGRESS' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_stage.scan_id AND user_id = p_actor_id AND COALESCE(hidden_by_admin, false) = false;

  IF v_stage.assigned_to IS DISTINCT FROM p_actor_id THEN
    IF NOT COALESCE(p_is_global_admin, false) AND COALESCE(v_member_role, '') NOT IN ('OWNER', 'ADMIN') THEN
      RAISE EXCEPTION 'STAGE_NOT_ASSIGNED_TO_ACTOR' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_stage.due_at IS NULL THEN
    RAISE EXCEPTION 'NO_DEADLINE_REGISTERED' USING ERRCODE = '22023';
  END IF;

  v_old_due_at := v_stage.due_at;
  IF v_old_due_at <= now() THEN
    RAISE EXCEPTION 'DEADLINE_ALREADY_EXPIRED' USING ERRCODE = '22023';
  END IF;

  v_anchor_sp_date := (COALESCE(v_stage.claimed_at, v_stage.created_at, now()) AT TIME ZONE 'America/Sao_Paulo')::date;
  v_max_sp_date := v_anchor_sp_date + 3;
  v_old_sp_date := (v_old_due_at AT TIME ZONE 'America/Sao_Paulo')::date;

  IF p_new_due_at IS NULL THEN
    IF v_old_sp_date >= v_max_sp_date THEN
      RAISE EXCEPTION 'DEADLINE_EXCEEDS_MAX_THREE_DAYS' USING ERRCODE = '22023';
    END IF;
    v_new_sp_date := LEAST(v_old_sp_date + 1, v_max_sp_date);
  ELSE
    v_new_sp_date := (p_new_due_at AT TIME ZONE 'America/Sao_Paulo')::date;
    IF v_new_sp_date <= v_old_sp_date THEN
      RAISE EXCEPTION 'DEADLINE_EXTENSION_MUST_ADVANCE' USING ERRCODE = '22023';
    END IF;
    IF v_new_sp_date > v_max_sp_date THEN
      RAISE EXCEPTION 'DEADLINE_EXCEEDS_MAX_THREE_DAYS' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_new_due_at := ((v_new_sp_date + interval '23 hours 59 minutes 59.999 seconds') AT TIME ZONE 'America/Sao_Paulo');

  UPDATE public.scan_chapter_stages
  SET due_at = v_new_due_at,
      extension_count = COALESCE(extension_count, 0) + 1,
      extended_at = now(),
      due_warning_sent_at = NULL,
      last_activity_at = now(),
      updated_at = now()
  WHERE id = v_stage.id;

  SELECT * INTO v_workflow_stage FROM public.scan_workflow_stages WHERE id = v_stage.stage_id;
  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name FROM public.members WHERE id = p_actor_id;

  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, stage_slug, event_type, user_id, user_name, details
  ) VALUES (
    v_stage.scan_id,
    COALESCE(v_stage.production_chapter_id, v_stage.chapter_id),
    v_stage.stage_id,
    COALESCE(v_workflow_stage.slug, 'etapa'),
    'EXTENDED',
    p_actor_id,
    COALESCE(v_actor_name, 'Membro'),
    jsonb_build_object(
      'previous_due_at', v_old_due_at,
      'new_due_at', v_new_due_at,
      'max_allowed_sp_date', v_max_sp_date,
      'stage_name', COALESCE(v_workflow_stage.name, 'Etapa')
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'new_due_at', v_new_due_at,
    'previous_due_at', v_old_due_at,
    'extension_count', COALESCE(v_stage.extension_count, 0) + 1,
    'max_due_date', v_max_sp_date
  );
END;
$$;


--
-- Name: scan_production_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_production_files (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    work_id uuid,
    production_chapter_id uuid,
    stage_id uuid,
    file_name text NOT NULL,
    byte_size bigint DEFAULT 0 NOT NULL,
    mime_type text,
    file_key text NOT NULL,
    provider text DEFAULT 'TELEGRAM'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    uploaded_by uuid,
    is_current boolean DEFAULT true NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    stage_slug text,
    input_files jsonb DEFAULT '[]'::jsonb NOT NULL,
    is_stale boolean DEFAULT false NOT NULL,
    stale_reason text,
    storage_pool_id uuid,
    storage_shard_id uuid,
    bot_reference text,
    telegram_file_id text,
    sha256 text,
    delivery_key uuid DEFAULT gen_random_uuid()
);


--
-- Name: finalize_scan_pipeline_file_ysql(uuid, uuid, uuid, boolean, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finalize_scan_pipeline_file_ysql(p_upload_id uuid, p_replace_file_id uuid, p_actor_id uuid, p_is_global_admin boolean, p_actor_name text, p_payload jsonb) RETURNS public.scan_production_files
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_attempt public.scan_pipeline_upload_attempts;
  v_chapter public.scan_production_chapters;
  v_stage public.scan_chapter_stages;
  v_workflow_stage public.scan_workflow_stages;
  v_replaced public.scan_production_files;
  v_file public.scan_production_files;
  v_member_role text;
  v_delivery_key uuid := NULLIF(p_payload->>'delivery_key', '')::uuid;
  v_next_version integer;
BEGIN
  SELECT * INTO v_attempt
  FROM public.scan_pipeline_upload_attempts
  WHERE id = p_upload_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'UPLOAD_ATTEMPT_NOT_FOUND'; END IF;
  IF v_attempt.user_id <> p_actor_id
     OR v_attempt.scan_id <> NULLIF(p_payload->>'scan_id', '')::uuid
     OR v_attempt.production_chapter_id <> NULLIF(p_payload->>'production_chapter_id', '')::uuid
     OR v_attempt.stage_id <> NULLIF(p_payload->>'stage_id', '')::uuid THEN
    RAISE EXCEPTION 'UPLOAD_ATTEMPT_DESTINATION_MISMATCH';
  END IF;
  IF v_attempt.status = 'SUCCEEDED' AND v_attempt.file_id IS NOT NULL THEN
    SELECT * INTO v_file FROM public.scan_production_files WHERE id = v_attempt.file_id;
    IF FOUND THEN RETURN v_file; END IF;
  END IF;
  IF v_attempt.status NOT IN ('UPLOADING', 'FAILED') OR v_attempt.expires_at <= now() THEN
    RAISE EXCEPTION 'UPLOAD_ATTEMPT_NOT_FINALIZABLE';
  END IF;

  SELECT * INTO v_chapter
  FROM public.scan_production_chapters
  WHERE id = v_attempt.production_chapter_id
    AND scan_id = v_attempt.scan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTION_CHAPTER_NOT_FOUND'; END IF;

  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_attempt.scan_id AND user_id = p_actor_id;
  IF v_member_role IS NULL AND NOT p_is_global_admin THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED';
  END IF;

  SELECT * INTO v_stage
  FROM public.scan_chapter_stages
  WHERE scan_id = v_attempt.scan_id
    AND stage_id = v_attempt.stage_id
    AND (production_chapter_id = v_attempt.production_chapter_id OR chapter_id = v_attempt.production_chapter_id)
  ORDER BY CASE WHEN production_chapter_id = v_attempt.production_chapter_id THEN 0 ELSE 1 END
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAPTER_STAGE_NOT_FOUND'; END IF;
  IF v_stage.status IN ('DONE', 'SKIPPED', 'CANCELLED') THEN
    RAISE EXCEPTION 'STAGE_NO_LONGER_ACCEPTS_UPLOAD';
  END IF;
  IF NOT p_is_global_admin
     AND v_member_role NOT IN ('OWNER', 'ADMIN')
     AND (v_stage.assigned_to IS DISTINCT FROM p_actor_id OR v_stage.status NOT IN ('IN_PROGRESS', 'REWORK')) THEN
    RAISE EXCEPTION 'STAGE_ASSIGNMENT_CHANGED';
  END IF;

  SELECT * INTO v_workflow_stage
  FROM public.scan_workflow_stages
  WHERE id = v_attempt.stage_id AND scan_id = v_attempt.scan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'WORKFLOW_STAGE_NOT_FOUND'; END IF;

  IF p_replace_file_id IS NOT NULL THEN
    SELECT * INTO v_replaced
    FROM public.scan_production_files
    WHERE id = p_replace_file_id
      AND scan_id = v_attempt.scan_id
      AND production_chapter_id = v_attempt.production_chapter_id
      AND stage_id = v_attempt.stage_id
      AND is_current = true
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'REPLACEMENT_NOT_CURRENT'; END IF;
    v_delivery_key := v_replaced.delivery_key;
  END IF;
  IF v_delivery_key IS NULL THEN RAISE EXCEPTION 'DELIVERY_KEY_REQUIRED'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext(
    v_attempt.production_chapter_id::text || ':' || v_attempt.stage_id::text || ':' || v_delivery_key::text
  ));

  SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_version
  FROM public.scan_production_files
  WHERE production_chapter_id = v_attempt.production_chapter_id
    AND stage_id = v_attempt.stage_id
    AND delivery_key = v_delivery_key;

  IF p_replace_file_id IS NOT NULL THEN
    UPDATE public.scan_production_files
    SET is_current = false,
        is_stale = true,
        stale_reason = 'Substituído por uma versão mais recente desta entrega.'
    WHERE production_chapter_id = v_attempt.production_chapter_id
      AND stage_id = v_attempt.stage_id
      AND delivery_key = v_delivery_key
      AND is_current = true;
  END IF;

  INSERT INTO public.scan_production_files (
    scan_id, work_id, production_chapter_id, stage_id, stage_slug, delivery_key,
    file_name, byte_size, mime_type, file_key, storage_pool_id, storage_shard_id,
    bot_reference, telegram_file_id, sha256, provider, version, uploaded_by,
    is_current, note
  ) VALUES (
    v_attempt.scan_id, v_chapter.work_id, v_attempt.production_chapter_id,
    v_attempt.stage_id, v_workflow_stage.slug, v_delivery_key,
    p_payload->>'file_name', NULLIF(p_payload->>'byte_size', '')::bigint,
    NULLIF(p_payload->>'mime_type', ''), p_payload->>'file_key',
    NULLIF(p_payload->>'storage_pool_id', '')::uuid,
    NULLIF(p_payload->>'storage_shard_id', '')::uuid,
    NULLIF(p_payload->>'bot_reference', ''), NULLIF(p_payload->>'telegram_file_id', ''),
    NULLIF(p_payload->>'sha256', ''), COALESCE(NULLIF(p_payload->>'provider', ''), 'TELEGRAM'),
    v_next_version, p_actor_id, true, NULLIF(p_payload->>'note', '')
  ) RETURNING * INTO v_file;

  UPDATE public.scan_pipeline_upload_attempts
  SET status = 'SUCCEEDED', file_id = v_file.id, error_code = NULL, updated_at = now()
  WHERE id = p_upload_id;

  UPDATE public.scan_chapter_stages
  SET last_activity_at = now(), updated_at = now()
  WHERE id = v_stage.id;

  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, stage_slug, event_type, user_id, user_name, details
  ) VALUES (
    v_attempt.scan_id, v_attempt.production_chapter_id, v_attempt.stage_id, v_workflow_stage.slug,
    'FILE_UPLOADED', p_actor_id, COALESCE(NULLIF(p_actor_name, ''), 'Membro'),
    jsonb_build_object('file_id', v_file.id, 'file_name', v_file.file_name,
      'delivery_key', v_file.delivery_key, 'version', v_file.version, 'byte_size', v_file.byte_size)
  );

  PERFORM public.reconcile_scan_chapter_dependencies_ysql(v_attempt.production_chapter_id);
  RETURN v_file;
END;
$$;


--
-- Name: fn_html_escape(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fn_html_escape(p_str text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT replace(replace(replace(replace(replace(COALESCE(p_str, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;'), '''', '&#039;');
$$;


--
-- Name: get_recent_releases(integer, integer, timestamp with time zone, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_recent_releases(p_limit integer DEFAULT 16, p_chapters_per_work integer DEFAULT 3, p_cursor_time timestamp with time zone DEFAULT NULL::timestamp with time zone, p_cursor_id uuid DEFAULT NULL::uuid, p_kind text DEFAULT NULL::text) RETURNS TABLE(work_id uuid, work_slug text, work_title text, work_kind text, work_cover_id uuid, work_content_rating text, latest_published_at timestamp with time zone, chapter_id uuid, chapter_number numeric, chapter_title text, chapter_published_at timestamp with time zone)
    LANGUAGE sql STABLE
    AS $$
      WITH recent_works AS (
        SELECT
          w.id AS work_id,
          w.latest_chapter_published_at
        FROM public.works w
        WHERE w.published = true
          AND w.latest_chapter_published_at IS NOT NULL
          AND (p_kind IS NULL OR p_kind = 'ALL' OR w.kind = p_kind)
          AND (
            p_cursor_time IS NULL
            OR w.latest_chapter_published_at < p_cursor_time
            OR (w.latest_chapter_published_at = p_cursor_time AND w.id < p_cursor_id)
          )
        ORDER BY w.latest_chapter_published_at DESC, w.id DESC
        LIMIT p_limit
      ),
      ranked_chapters AS (
        SELECT
          c.id AS chapter_id,
          c.work_id,
          c.number AS chapter_number,
          c.title AS chapter_title,
          c.published_at AS chapter_published_at,
          ROW_NUMBER() OVER (PARTITION BY c.work_id ORDER BY c.published_at DESC, c.number DESC) AS rn
        FROM public.chapters c
        INNER JOIN recent_works rw ON rw.work_id = c.work_id
        WHERE c.published_at IS NOT NULL
      )
      SELECT
        rw.work_id,
        w.slug AS work_slug,
        w.title AS work_title,
        w.kind AS work_kind,
        w.cover_id AS work_cover_id,
        w.content_rating AS work_content_rating,
        rw.latest_chapter_published_at,
        rc.chapter_id,
        rc.chapter_number,
        rc.chapter_title,
        rc.chapter_published_at
      FROM recent_works rw
      INNER JOIN public.works w ON w.id = rw.work_id
      INNER JOIN ranked_chapters rc ON rc.work_id = rw.work_id AND rc.rn <= p_chapters_per_work
      ORDER BY rw.latest_chapter_published_at DESC, rw.work_id, rc.chapter_published_at DESC, rc.chapter_number DESC;
    $$;


--
-- Name: guard_notification_email_state(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_notification_email_state() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_table_owner text;
  v_owner_is_app boolean;
BEGIN
  -- Explicit allow-list, checked by exact identity (never membership, never a
  -- forgeable GUC): only the notifications table owner (migrations/ops) and the
  -- dedicated relay owner may change internal e-mail state. If the table was
  -- ever re-owned by an API role, fail closed even for that owner: no app role
  -- may gain the internal-state path through ownership.
  SELECT r.rolname INTO v_table_owner
    FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
   WHERE c.oid = 'public.notifications'::regclass;
  v_owner_is_app := v_table_owner IN ('nox_app', 'anon', 'authenticated', 'service_role');

  IF (v_owner_is_app
      OR current_user::text NOT IN (COALESCE(v_table_owner, ''), 'notification_email_relay'))
     AND (NEW.email_state        IS DISTINCT FROM OLD.email_state
       OR NEW.email_attempts     IS DISTINCT FROM OLD.email_attempts
       OR NEW.email_last_error   IS DISTINCT FROM OLD.email_last_error
       OR NEW.email_next_attempt_at IS DISTINCT FROM OLD.email_next_attempt_at) THEN
    RAISE EXCEPTION 'NOTIFICATION_EMAIL_STATE_PROTECTED' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: importer_active_connections_count(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_active_connections_count() RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
    SELECT count(*)::int FROM pg_stat_activity;
  $$;


--
-- Name: importer_lite_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_lite_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    task_type text NOT NULL,
    work_id uuid,
    work_key text NOT NULL,
    chapter_key text,
    priority smallint NOT NULL,
    base_priority smallint NOT NULL,
    state text DEFAULT 'READY'::text NOT NULL,
    idempotency_key text NOT NULL,
    next_run_at timestamp with time zone DEFAULT now() NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 8 NOT NULL,
    lease_owner text,
    lease_until timestamp with time zone,
    reason text,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    checkpoint jsonb DEFAULT '{}'::jsonb NOT NULL,
    monitoring boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT importer_lite_tasks_attempts_check CHECK ((attempts >= 0)),
    CONSTRAINT importer_lite_tasks_base_priority_check CHECK (((base_priority >= 0) AND (base_priority <= 3))),
    CONSTRAINT importer_lite_tasks_check CHECK (((state = 'RUNNING'::text) = ((lease_owner IS NOT NULL) AND (lease_until IS NOT NULL)))),
    CONSTRAINT importer_lite_tasks_max_attempts_check CHECK (((max_attempts >= 1) AND (max_attempts <= 32))),
    CONSTRAINT importer_lite_tasks_priority_check CHECK (((priority >= 0) AND (priority <= 3))),
    CONSTRAINT importer_lite_tasks_state_check CHECK ((state = ANY (ARRAY['READY'::text, 'RUNNING'::text, 'RETRY_WAIT'::text, 'BLOCKED'::text, 'DONE'::text]))),
    CONSTRAINT importer_lite_tasks_task_type_check CHECK ((task_type = ANY (ARRAY['DISCOVER'::text, 'CATALOG'::text, 'IMPORT_CHAPTER'::text, 'PUBLISH'::text])))
);


--
-- Name: importer_lite_claim_monitor_task(text, interval); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_claim_monitor_task(p_worker_id text, p_lease interval DEFAULT '00:10:00'::interval) RETURNS SETOF public.importer_lite_tasks
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_task_id uuid;
BEGIN
  SELECT id INTO v_task_id
  FROM public.importer_lite_tasks
  WHERE state='READY' AND task_type='CATALOG' AND monitoring=true
    -- A STAFF request can remain active after a catalog pass. Its recurring
    -- observation is still a monitor (not a chapter admission), so it must
    -- remain recoverable in this one-slot lane rather than becoming invisible.
    AND next_run_at<=now()
  ORDER BY next_run_at,created_at
  LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY UPDATE public.importer_lite_tasks
  SET state='RUNNING',lease_owner=p_worker_id,lease_until=now()+p_lease,
      attempts=attempts+1,updated_at=now()
  WHERE id=v_task_id RETURNING *;
END;
$$;


--
-- Name: importer_lite_claim_new_work_catalog(text, interval); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_claim_new_work_catalog(p_worker_id text, p_lease interval DEFAULT '00:01:30'::interval) RETURNS SETOF public.importer_lite_tasks
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_task_id uuid;
BEGIN
  SELECT task.id INTO v_task_id
  FROM public.importer_lite_tasks task
  WHERE task.task_type='CATALOG'
    AND task.work_id IS NULL
    AND task.state='READY'
    AND task.monitoring=false
    AND task.next_run_at<=now()
    -- These shapes have their own bounded metadata lanes.  This lane is only
    -- a first real catalog pass discovered from an upstream source.
    AND NOT (task.payload ? 'metadataEnrichment')
    AND NOT (task.payload ? 'metadataSourceRefresh')
  ORDER BY task.created_at,task.id
  LIMIT 1 FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN RETURN; END IF;

  RETURN QUERY UPDATE public.importer_lite_tasks
    SET state='RUNNING',lease_owner=p_worker_id,lease_until=now()+p_lease,
      attempts=attempts+1,updated_at=now()
    WHERE id=v_task_id
    RETURNING *;
END;
$$;


--
-- Name: importer_lite_claim_source_metadata_task(text, interval); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_claim_source_metadata_task(p_worker_id text, p_lease interval DEFAULT '00:02:00'::interval) RETURNS SETOF public.importer_lite_tasks
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    DECLARE v_task_id uuid; v_work_key text;
    BEGIN
      SELECT id,work_key INTO v_task_id,v_work_key FROM public.importer_lite_tasks
      WHERE task_type='CATALOG' AND monitoring=false AND payload ? 'metadataSourceRefresh'
        AND ((state IN ('READY','RETRY_WAIT') AND next_run_at<=now()) OR (state='RUNNING' AND lease_until<now()))
      ORDER BY next_run_at,created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN RETURN; END IF;
      RETURN QUERY UPDATE public.importer_lite_tasks
        SET state='RUNNING',lease_owner=p_worker_id,lease_until=now()+p_lease,attempts=attempts+1,updated_at=now()
        WHERE id=v_task_id RETURNING *;
      PERFORM public.importer_lite_refresh_ready_work(v_work_key);
    END;
    $$;


--
-- Name: importer_lite_claim_task(text, interval); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_claim_task(p_worker_id text, p_lease interval DEFAULT '00:10:00'::interval) RETURNS SETOF public.importer_lite_tasks
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT * FROM public.importer_lite_claim_task_focused(
    p_worker_id,
    p_lease,
    NULL,
    true,
    NULL,
    false
  );
$$;


--
-- Name: importer_lite_claim_task_focused(text, interval, text[], boolean, text[], boolean, boolean, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_claim_task_focused(p_worker_id text, p_lease interval, p_focus_work_keys text[], p_prefer_focus boolean, p_excluded_sources text[], p_chapters_only boolean, p_strict_focus boolean DEFAULT false, p_require_p1a boolean DEFAULT false, p_preferred_category text DEFAULT NULL::text) RETURNS SETOF public.importer_lite_tasks
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
        p1.state = 'READY'
        OR (p1.state = 'RUNNING' AND (p1.lease_until IS NULL OR p1.lease_until > v_now))
      )
  ) INTO v_has_executable_p1;

  IF v_pref_cat IS NOT NULL THEN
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
  END IF;

  FOR v_pass IN 1..3 LOOP
    v_fallback_task_id := NULL;
    v_fallback_work_key := NULL;
    v_excluded_skips := 0;
    v_candidate_keys := NULL;

    IF v_pass = 1 THEN
      IF v_pref_cat IS NOT NULL THEN
        IF v_has_focus THEN
          WITH p0_urgent AS MATERIALIZED (
            SELECT rw.work_key, 0::smallint AS priority, LEAST(rw.operation_rank, 1::smallint) AS operation_rank,
              0 AS is_p1b,
              0 AS focus_rank,
              0 AS cat_rank,
              rw.last_claimed_at, rw.next_run_at
            FROM (
              SELECT DISTINCT t_p0.work_key
              FROM public.importer_lite_tasks t_p0
              WHERE t_p0.state = 'READY'
                AND t_p0.priority < 2
                AND t_p0.monitoring = false
                AND t_p0.next_run_at <= v_now
            ) p0d
            JOIN public.importer_lite_ready_works rw ON rw.work_key = p0d.work_key
            WHERE (rw.work_key NOT LIKE 'work:%' OR rw.is_adult = v_pref_is_adult)
              AND (
                NOT v_has_executable_p1
                OR rw.work_key NOT LIKE 'work:%'
                OR (
                  SELECT count(*)
                  FROM public.importer_lite_tasks r_p0
                  JOIN public.importer_lite_ready_works rw_p0 ON rw_p0.work_key = r_p0.work_key
                  WHERE r_p0.state = 'RUNNING'
                    AND r_p0.priority < 2
                    AND r_p0.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                    AND rw_p0.is_adult = v_pref_is_adult
                ) < 3
              )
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
            ORDER BY (
              SELECT COALESCE(MIN(t0.attempts), 0)
              FROM public.importer_lite_tasks t0
              WHERE t0.work_key = rw.work_key AND t0.state = 'READY' AND t0.priority < 2
            ) ASC, rw.priority ASC, rw.operation_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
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
            WHERE rw.work_key = ANY(p_focus_work_keys)
              AND rw.priority = 2
              AND rw.operation_rank <= 1
              AND rw.is_adult = v_pref_is_adult
              AND rw.work_key LIKE 'work:%'
              AND rw.next_run_at <= v_now
              AND NOT EXISTS (SELECT 1 FROM public.importer_work_lifecycle lc WHERE lc.work_id = NULLIF(substring(rw.work_key from 6), '')::uuid AND lc.p1_completed = true)
              AND (NOT COALESCE(p_require_p1a, false) OR EXISTS (SELECT 1 FROM public.chapters pub_c WHERE pub_c.work_id = NULLIF(substring(rw.work_key from 6), '')::uuid AND pub_c.published_at IS NOT NULL))
              AND EXISTS (
                SELECT 1 FROM public.importer_lite_tasks rt
                JOIN public.importer_lite_chapter_sources rcs
                  ON rcs.work_id = rt.work_id AND rcs.canonical_chapter_key = rt.chapter_key
                 AND rcs.confirmed = true AND COALESCE(rcs.has_chapter, true) = true
                WHERE rt.work_key = rw.work_key
                  AND rt.state = 'READY' AND rt.priority = 2 AND rt.monitoring = false
                  AND rt.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
                  AND rcs.source = ANY(v_runnable_sources)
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
            SELECT work_key, priority, operation_rank, is_p1b, focus_rank, cat_rank, last_claimed_at, next_run_at FROM p0_urgent
            UNION ALL
            SELECT work_key, priority, operation_rank, is_p1b, focus_rank, cat_rank, last_claimed_at, next_run_at FROM p1_focus_pref
            ORDER BY priority ASC, operation_rank ASC, is_p1b ASC, cat_rank ASC, focus_rank ASC, last_claimed_at ASC NULLS FIRST, next_run_at ASC, work_key ASC
            LIMIT 48
          ) cand;
        END IF;
      ELSE
        WITH p0_urgent AS MATERIALIZED (
          SELECT rw.work_key, 0::smallint AS priority, LEAST(rw.operation_rank, 1::smallint) AS operation_rank,
            0 AS is_p1b, 0 AS focus_rank, 0 AS cat_rank, rw.last_claimed_at, rw.next_run_at
          FROM (
            SELECT DISTINCT t_p0.work_key
            FROM public.importer_lite_tasks t_p0
            WHERE t_p0.state = 'READY'
              AND t_p0.priority < 2
              AND t_p0.monitoring = false
              AND t_p0.next_run_at <= v_now
          ) p0d
          JOIN public.importer_lite_ready_works rw ON rw.work_key = p0d.work_key
          WHERE true
            AND (
              NOT v_has_executable_p1
              OR rw.work_key NOT LIKE 'work:%'
              OR (
                SELECT count(*)
                FROM public.importer_lite_tasks r_p0
                WHERE r_p0.state = 'RUNNING'
                  AND r_p0.priority < 2
                  AND r_p0.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
              ) < 5
            )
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
          ORDER BY (
            SELECT COALESCE(MIN(t0.attempts), 0)
            FROM public.importer_lite_tasks t0
            WHERE t0.work_key = rw.work_key AND t0.state = 'READY' AND t0.priority < 2
          ) ASC, rw.priority ASC, rw.operation_rank ASC, rw.last_claimed_at ASC NULLS FIRST, rw.next_run_at ASC, rw.work_key ASC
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
              WHEN EXISTS (SELECT 1 FROM public.chapters pub_c WHERE pub_c.work_id = NULLIF(substring(h.work_key from 6), '')::uuid AND pub_c.published_at IS NOT NULL) THEN 0
              ELSE 1
            END AS is_p1b,
            h.focus_rank,
            0 AS cat_rank,
            h.last_claimed_at,
            h.next_run_at
          FROM p1_horizon h
          WHERE NOT COALESCE(p_require_p1a, false)
            OR h.work_key NOT LIKE 'work:%'
            OR EXISTS (SELECT 1 FROM public.chapters pub_c WHERE pub_c.work_id = NULLIF(substring(h.work_key from 6), '')::uuid AND pub_c.published_at IS NOT NULL)
          ORDER BY h.operation_rank ASC, is_p1b ASC, h.focus_rank ASC, h.last_claimed_at ASC NULLS FIRST, h.next_run_at ASC, h.work_key ASC
          LIMIT 28
        )
        SELECT array_agg(cand.work_key) INTO v_candidate_keys
        FROM (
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
                AND NOT EXISTS (SELECT 1 FROM public.importer_work_lifecycle lc WHERE lc.work_id = iwm_cat.work_id AND lc.p1_completed = true)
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
            AND NOT EXISTS (SELECT 1 FROM public.importer_work_lifecycle lc WHERE lc.work_id = iwm2.work_id AND lc.p1_completed = true)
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
               NULLIF(candidate.payload->>'orderKey', '') AS order_key
        FROM public.importer_lite_tasks candidate
        WHERE candidate.work_key = v_work_key
          AND candidate.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
          AND candidate.state IN ('READY', 'RETRY_WAIT')
          AND NULLIF(candidate.payload->>'orderKey', '') IS NOT NULL
          AND (candidate.state = 'READY'
            OR (candidate.state = 'RETRY_WAIT' AND candidate.attempts < candidate.max_attempts))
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
$$;


--
-- Name: importer_lite_complete_import_and_publish(uuid, text, uuid, uuid, jsonb, boolean, text, smallint, jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_complete_import_and_publish(p_task_id uuid, p_worker_id text, p_work_id uuid, p_chapter_id uuid, p_pages jsonb, p_fresh boolean, p_source text, p_priority_rank smallint, p_checkpoint jsonb, p_work_key text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
$$;


--
-- Name: importer_lite_compute_work_is_adult(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_compute_work_is_adult(p_work_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT CASE
    WHEN p_work_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.works w
      WHERE w.id = p_work_id
        AND (
          UPPER(BTRIM(COALESCE(w.content_rating, ''))) IN (
            'ADULT_18','ADULT','+18','18+','NSFW','HENTAI','EXPLICIT','R18','MATURE_18','EROTIC','PORN','XXX'
          )
          OR COALESCE(w.age_rating, 0) >= 18
          OR EXISTS (
            SELECT 1
            FROM public.work_tags wt
            JOIN public.tags tg ON tg.id = wt.tag_id
            WHERE wt.work_id = w.id
              AND (
                lower(btrim(tg.slug)) IN (
                  'adulto','adulto-18','18','plus-18','18-plus','mais-18','adult','hentai',
                  'manga-hentai','comics-hentai','pornhwa','nsfw','smut','erotica','erotico',
                  'erotic','futanari','incesto','incest','creampie','gozar-dentro-creampie',
                  'ahegao','bdsm','netorare','sex-toys','violencia-sexual','sem-censura',
                  'com-censura','orgia','orgy','gangbang','mindbreak','loli','lolicon',
                  'shotacon','shota','pedofilia','doujinshi-18','conteudo-adulto',
                  'sexo-explicito','pornografia','pornografico','porno','explicit','explicito'
                )
                OR lower(tg.slug) LIKE '%-hentai'
                OR tg.name ILIKE '%+18%'
                OR tg.name ILIKE '%18+%'
                OR tg.name ILIKE '%hentai%'
                OR tg.name ILIKE '%nsfw%'
                OR lower(btrim(tg.name)) IN (
                  'adulto','adulto (+18)','adult','pornhwa','manga hentai','comics hentai',
                  'ahegao','netorare','bdsm','futanari','gozar dentro (creampie)','creampie',
                  'incesto','incest','sex toys','violência sexual','violencia sexual',
                  'sem censura','com censura','smut','erotica','erótico','erotico',
                  'pornográfico','pornografico','conteúdo adulto','conteudo adulto',
                  'sexo explícito','sexo explicito'
                )
              )
          )
          OR EXISTS (
            SELECT 1
            FROM public.importer_work_mappings iwm
            WHERE iwm.work_id = w.id
              AND lower(iwm.source) IN (
                'brasilhentai','hanamiheaven','hentaidatia','hentaifusion','hentaihome',
                'hentaiseason','hentaiteca','hentaitokyo','hipercool','horahentai',
                'hqdesexo','instahentai','lapkzone','megahentai','mundohentai',
                'nhentaibr','quadrinhosdesexo','tankouhentai','universohentai','zettahq'
              )
          )
        )
    )
  END;
$$;


--
-- Name: importer_lite_finish_task(uuid, text, text, text, timestamp with time zone, jsonb, smallint, boolean, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_finish_task(p_task_id uuid, p_worker_id text, p_state text, p_reason text, p_next_run_at timestamp with time zone, p_checkpoint jsonb, p_priority smallint, p_monitoring boolean, p_work_id uuid, p_reset_attempts boolean) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_work_key text;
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
         ) THEN 0 ELSE COALESCE(p_priority, base_priority) END,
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
  RETURNING work_key INTO v_work_key;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM public.importer_lite_refresh_ready_work(v_work_key);
  RETURN true;
END;
$$;


--
-- Name: importer_lite_manifest_p1_route_deferred(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_manifest_p1_route_deferred(p_work_id uuid, p_chapter_key text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH recorded_route AS (
    SELECT route.source AS provider_id
    FROM public.importer_lite_chapter_sources route
    WHERE route.work_id = p_work_id
      AND route.canonical_chapter_key = p_chapter_key
      AND route.confirmed = true
      AND COALESCE(route.has_chapter, true) = true
  ), runnable_route AS (
    SELECT 1
    FROM recorded_route route
    JOIN public.importer_sources provider ON provider.id = route.provider_id
    LEFT JOIN public.importer_lite_source_health health ON health.source = provider.id
    WHERE provider.enabled = true
      AND (COALESCE(provider.status, 'ACTIVE') IN ('ACTIVE', 'DEGRADED', 'RECOVERING')
        OR (provider.status = 'COOLDOWN' AND provider.cooldown_until IS NOT NULL
            AND provider.cooldown_until <= now()))
      AND COALESCE(provider.chapter_ingestion_enabled, true) = true
      AND COALESCE(health.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
      AND (provider.blocked_reason IS NULL
        OR provider.blocked_details->>'probe_success' = 'true'
        OR provider.blocked_details->>'recovered_at' IS NOT NULL)
  )
  SELECT EXISTS(SELECT 1 FROM recorded_route)
     AND NOT EXISTS(SELECT 1 FROM runnable_route)
$$;


--
-- Name: importer_lite_ready_works_sync_is_adult(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_ready_works_sync_is_adult() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.work_key LIKE 'work:%' THEN
    NEW.is_adult := public.importer_lite_compute_work_is_adult(NULLIF(substring(NEW.work_key from 6), '')::uuid);
  ELSE
    NEW.is_adult := false;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: importer_lite_record_alias_activation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_record_alias_activation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_activated boolean := false;
BEGIN
  IF cardinality(COALESCE(NEW.aliases, ARRAY[]::text[])) > 0 THEN
    IF TG_OP = 'INSERT' THEN
      v_activated := true;
    ELSIF cardinality(COALESCE(OLD.aliases, ARRAY[]::text[])) = 0 THEN
      v_activated := true;
    END IF;
  END IF;
  IF v_activated THEN
    INSERT INTO public.importer_lite_metadata_product_metrics(work_id,aliases_activated_at,updated_at)
    VALUES(NEW.id,now(),now())
    ON CONFLICT(work_id) DO UPDATE SET
      aliases_activated_at=COALESCE(importer_lite_metadata_product_metrics.aliases_activated_at,excluded.aliases_activated_at),
      updated_at=now();
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: importer_lite_record_tag_activation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_record_tag_activation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- The importer writes explicit upstream taxonomy with system_generated=true.
  -- A staff association never contributes to this importer product metric.
  IF NEW.system_generated
    AND NOT EXISTS (
      SELECT 1 FROM public.work_tags existing
      WHERE existing.work_id=NEW.work_id AND existing.tag_id<>NEW.tag_id
    ) THEN
    INSERT INTO public.importer_lite_metadata_product_metrics(work_id,tags_activated_at,updated_at)
    VALUES(NEW.work_id,now(),now())
    ON CONFLICT(work_id) DO UPDATE SET
      tags_activated_at=COALESCE(importer_lite_metadata_product_metrics.tags_activated_at,excluded.tags_activated_at),
      updated_at=now();
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: importer_lite_refresh_ready_work(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_refresh_ready_work(p_work_key text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_now timestamptz := now();
  v_retry_cutoff timestamptz := v_now - interval '15 minutes';
  v_frontier_work_id uuid;
  v_frontier_chapter_key text;
  v_frontier_task_type text;
  v_frontier_state text;
  v_frontier_priority smallint;
  v_frontier_next timestamptz;
  v_frontier_op_rank smallint;
  v_has_frontier boolean := false;
  v_has_candidate boolean := false;
  v_has_null_order_ready boolean := false;
  v_null_priority smallint;
  v_null_next timestamptz;
  v_null_op_rank smallint;
  v_priority smallint;
  v_next timestamptz;
  v_operation_rank smallint;
  v_presentable boolean := false;
  v_has_operational_route boolean := false;
  v_has_due_route boolean := false;
  v_min_route_cooldown timestamptz;
BEGIN
  IF p_work_key LIKE 'work:%' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.works work
      JOIN public.media cover ON cover.id = work.cover_id
      WHERE work.id = NULLIF(substring(p_work_key from 6), '')::uuid
        AND NULLIF(btrim(work.title), '') IS NOT NULL
        AND NULLIF(btrim(work.slug), '') IS NOT NULL
        AND cover.storage_ready = true AND cover.bytes >= 1500
    ) INTO v_presentable;
  END IF;

  IF v_presentable THEN
    WITH raw_head AS MATERIALIZED (
      SELECT
        task.id,
        task.work_id,
        task.chapter_key,
        task.task_type,
        task.state,
        task.priority,
        task.next_run_at,
        task.created_at,
        task.payload,
        NULLIF(task.payload->>'orderKey', '') AS order_key
      FROM public.importer_lite_tasks task
      WHERE task.work_key = p_work_key
        AND task.monitoring = false
        AND task.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
        AND task.state IN ('READY', 'RETRY_WAIT')
        AND NULLIF(task.payload->>'orderKey', '') IS NOT NULL
        AND (
          task.state = 'READY'
          OR (task.state = 'RETRY_WAIT' AND task.attempts < task.max_attempts
              AND task.updated_at > v_retry_cutoff)
        )
      ORDER BY
        (CASE WHEN task.priority <= 1 THEN task.priority ELSE 2 END) ASC,
        NULLIF(task.payload->>'orderKey', ''),
        task.id
      LIMIT 12
    )
    SELECT
      rh.work_id,
      rh.chapter_key,
      rh.task_type,
      rh.state,
      rh.priority,
      rh.next_run_at,
      (CASE WHEN rh.task_type = 'PUBLISH' THEN 0 ELSE 1 END)::smallint
    INTO
      v_frontier_work_id,
      v_frontier_chapter_key,
      v_frontier_task_type,
      v_frontier_state,
      v_frontier_priority,
      v_frontier_next,
      v_frontier_op_rank
    FROM raw_head rh
    WHERE NOT (
      rh.task_type = 'IMPORT_CHAPTER' AND rh.priority >= 2
      AND COALESCE(rh.payload->>'manifestP1Repair', 'false') = 'true'
      AND public.importer_lite_manifest_p1_route_deferred(rh.work_id, rh.chapter_key)
    )
    ORDER BY
      (CASE WHEN rh.priority <= 1 THEN rh.priority ELSE 2 END) ASC,
      rh.order_key,
      CASE WHEN rh.task_type = 'PUBLISH' THEN 0 ELSE 1 END,
      rh.priority, rh.next_run_at, rh.created_at, rh.id
    LIMIT 1;

    v_has_frontier := FOUND;

    SELECT
      task.priority,
      task.next_run_at,
      (CASE WHEN task.task_type = 'PUBLISH' THEN 0 ELSE 1 END)::smallint
    INTO v_null_priority, v_null_next, v_null_op_rank
    FROM public.importer_lite_tasks task
    WHERE task.work_key = p_work_key
      AND task.state = 'READY'
      AND task.monitoring = false
      AND task.task_type IN ('IMPORT_CHAPTER', 'PUBLISH')
      AND NULLIF(task.payload->>'orderKey', '') IS NULL
    ORDER BY task.priority ASC,
      CASE WHEN task.task_type = 'PUBLISH' THEN 0 ELSE 1 END ASC,
      task.next_run_at ASC,
      task.created_at ASC,
      task.id ASC
    LIMIT 1;

    v_has_null_order_ready := FOUND;
  END IF;

  IF v_has_frontier AND v_frontier_state = 'READY' THEN
    v_has_candidate := true;
    v_priority := v_frontier_priority;
    v_next := v_frontier_next;
    v_operation_rank := v_frontier_op_rank;

    IF v_frontier_task_type = 'IMPORT_CHAPTER'
       AND v_frontier_work_id IS NOT NULL
       AND v_frontier_chapter_key IS NOT NULL THEN
      SELECT
        count(*)::int > 0,
        COALESCE(bool_or(
          (provider.cooldown_until IS NULL OR provider.cooldown_until <= v_now)
          AND (health.cooldown_until IS NULL OR health.cooldown_until <= v_now)
        ), false),
        min(GREATEST(
          COALESCE(provider.cooldown_until, '-infinity'::timestamptz),
          COALESCE(health.cooldown_until, '-infinity'::timestamptz)
        ))
      INTO v_has_operational_route, v_has_due_route, v_min_route_cooldown
      FROM public.importer_lite_chapter_sources route
      JOIN public.importer_sources provider ON provider.id = route.source
      LEFT JOIN public.importer_lite_source_health health ON health.source = provider.id
      WHERE route.work_id = v_frontier_work_id
        AND route.canonical_chapter_key = v_frontier_chapter_key
        AND route.confirmed = true
        AND COALESCE(route.has_chapter, true) = true
        AND provider.enabled = true
        AND COALESCE(provider.status, 'ACTIVE') <> 'DISABLED'
        AND COALESCE(provider.chapter_ingestion_enabled, true) = true
        AND COALESCE(health.health, 'HEALTHY') NOT IN ('BROKEN', 'DISABLED')
        AND (provider.blocked_reason IS NULL
          OR provider.blocked_details->>'probe_success' = 'true'
          OR provider.blocked_details->>'recovered_at' IS NOT NULL);

      IF v_has_operational_route AND NOT v_has_due_route
         AND v_min_route_cooldown IS NOT NULL AND v_min_route_cooldown > v_now THEN
        v_next := GREATEST(v_next, v_min_route_cooldown);
      END IF;
    END IF;
  ELSIF v_has_frontier AND v_frontier_next > v_now THEN
    v_has_candidate := true;
    v_priority := v_frontier_priority;
    v_next := v_frontier_next;
    v_operation_rank := v_frontier_op_rank;
  ELSIF v_has_frontier THEN
    SELECT
      task.priority,
      task.next_run_at,
      (CASE
        WHEN task.task_type = 'CATALOG' AND task.priority = 2
          AND task.payload ? 'historicalP1Backfill'
          AND COALESCE(task.payload->>'deferBehindReadyImport', 'false') <> 'true' THEN 1
        WHEN task.task_type = 'CATALOG' THEN 2
        ELSE 3
      END)::smallint
    INTO v_priority, v_next, v_operation_rank
    FROM public.importer_lite_tasks task
    WHERE task.work_key = p_work_key
      AND task.state = 'READY'
      AND task.monitoring = false
      AND NOT (task.task_type = 'CATALOG' AND task.payload ? 'metadataSourceRefresh')
      AND task.task_type NOT IN ('IMPORT_CHAPTER', 'PUBLISH')
    ORDER BY task.priority,
      CASE
        WHEN task.task_type = 'CATALOG' AND task.priority = 2
          AND task.payload ? 'historicalP1Backfill'
          AND COALESCE(task.payload->>'deferBehindReadyImport', 'false') <> 'true' THEN 1
        WHEN task.task_type = 'CATALOG' THEN 2
        ELSE 3
      END,
      task.next_run_at, task.created_at, task.id
    LIMIT 1;

    v_has_candidate := FOUND;
  ELSE
    SELECT
      task.priority,
      task.next_run_at,
      (CASE
        WHEN task.task_type = 'PUBLISH' THEN 0
        WHEN task.task_type = 'IMPORT_CHAPTER' THEN 1
        WHEN task.task_type = 'CATALOG' AND task.priority = 2
          AND task.payload ? 'historicalP1Backfill'
          AND COALESCE(task.payload->>'deferBehindReadyImport', 'false') <> 'true' THEN 1
        WHEN task.task_type = 'CATALOG' THEN 2
        ELSE 3
      END)::smallint
    INTO v_priority, v_next, v_operation_rank
    FROM public.importer_lite_tasks task
    WHERE task.work_key = p_work_key
      AND task.state = 'READY'
      AND task.monitoring = false
      AND NOT (task.task_type = 'CATALOG' AND task.payload ? 'metadataSourceRefresh')
      AND (
        task.task_type NOT IN ('IMPORT_CHAPTER', 'PUBLISH')
        OR (v_presentable AND NULLIF(task.payload->>'orderKey', '') IS NULL)
      )
    ORDER BY task.priority,
      CASE
        WHEN task.task_type = 'PUBLISH' THEN 0
        WHEN task.task_type = 'IMPORT_CHAPTER' THEN 1
        WHEN task.task_type = 'CATALOG' AND task.priority = 2
          AND task.payload ? 'historicalP1Backfill'
          AND COALESCE(task.payload->>'deferBehindReadyImport', 'false') <> 'true' THEN 1
        WHEN task.task_type = 'CATALOG' THEN 2
        ELSE 3
      END,
      task.next_run_at, task.created_at, task.id
    LIMIT 1;

    v_has_candidate := FOUND;
  END IF;

  IF v_has_null_order_ready THEN
    IF NOT v_has_candidate
       OR (v_has_frontier AND v_frontier_state <> 'READY')
       OR v_null_priority < v_priority
       OR (v_null_priority = v_priority AND v_null_op_rank < v_operation_rank)
       OR (v_null_priority = v_priority AND v_null_op_rank = v_operation_rank AND v_null_next < v_next) THEN
      v_has_candidate := true;
      v_priority := v_null_priority;
      v_operation_rank := v_null_op_rank;
      v_next := v_null_next;
    END IF;
  END IF;

  IF NOT v_has_candidate THEN
    DELETE FROM public.importer_lite_ready_works WHERE work_key = p_work_key;
    RETURN;
  END IF;

  INSERT INTO public.importer_lite_ready_works(work_key, priority, operation_rank, next_run_at, updated_at)
  VALUES(p_work_key, v_priority, v_operation_rank, v_next, v_now)
  ON CONFLICT(work_key) DO UPDATE
    SET priority = excluded.priority,
        operation_rank = excluded.operation_rank,
        next_run_at = excluded.next_run_at,
        updated_at = v_now
    WHERE (public.importer_lite_ready_works.priority,
           public.importer_lite_ready_works.operation_rank,
           public.importer_lite_ready_works.next_run_at)
          IS DISTINCT FROM
          (excluded.priority, excluded.operation_rank, excluded.next_run_at);
END;
$$;


--
-- Name: importer_lite_staff_priority_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_staff_priority_sync() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_work_id uuid;
  v_active boolean;
  v_key text;
BEGIN
  v_work_id := COALESCE(NEW.work_id, OLD.work_id);
  IF v_work_id IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.importer_staff_requests
    WHERE work_id = v_work_id AND status IN ('QUEUED', 'IMPORTING', 'RETRYING', 'ACTIVE')
  ) INTO v_active;

  UPDATE public.importer_lite_tasks
  SET priority = CASE WHEN v_active THEN LEAST(base_priority, 1) ELSE base_priority END,
      state = CASE WHEN v_active AND monitoring THEN 'READY' ELSE state END,
      monitoring = CASE WHEN v_active AND monitoring THEN false ELSE monitoring END,
      next_run_at = CASE WHEN v_active AND monitoring THEN now() ELSE next_run_at END,
      updated_at = now()
  WHERE work_id = v_work_id AND state IN ('READY', 'RETRY_WAIT', 'BLOCKED');

  FOR v_key IN SELECT DISTINCT work_key FROM public.importer_lite_tasks WHERE work_id = v_work_id LOOP
    PERFORM public.importer_lite_refresh_ready_work(v_key);
  END LOOP;
  RETURN COALESCE(NEW, OLD);
END;
$$;


--
-- Name: importer_lite_sync_ready_work_is_adult_from_mappings(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_sync_ready_work_is_adult_from_mappings() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_adult boolean;
BEGIN
  IF NEW.work_id IS NOT NULL THEN
    v_adult := public.importer_lite_compute_work_is_adult(NEW.work_id);
    UPDATE public.importer_lite_ready_works rw
    SET is_adult = v_adult
    WHERE rw.work_key = ('work:' || NEW.work_id::text)
      AND rw.is_adult IS DISTINCT FROM v_adult;
  END IF;
  RETURN NULL;
END;
$$;


--
-- Name: importer_lite_sync_ready_work_is_adult_from_work_tags(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_sync_ready_work_is_adult_from_work_tags() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_work_id uuid := COALESCE(NEW.work_id, OLD.work_id);
  v_adult boolean;
BEGIN
  IF v_work_id IS NOT NULL THEN
    v_adult := public.importer_lite_compute_work_is_adult(v_work_id);
    UPDATE public.importer_lite_ready_works rw
    SET is_adult = v_adult
    WHERE rw.work_key = ('work:' || v_work_id::text)
      AND rw.is_adult IS DISTINCT FROM v_adult;
  END IF;
  RETURN NULL;
END;
$$;


--
-- Name: importer_lite_sync_ready_work_is_adult_from_works(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_sync_ready_work_is_adult_from_works() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_adult boolean;
BEGIN
  v_adult := public.importer_lite_compute_work_is_adult(NEW.id);
  UPDATE public.importer_lite_ready_works rw
  SET is_adult = v_adult
  WHERE rw.work_key = ('work:' || NEW.id::text)
    AND rw.is_adult IS DISTINCT FROM v_adult;
  RETURN NULL;
END;
$$;


--
-- Name: importer_lite_yield_task(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_lite_yield_task(p_task_id uuid, p_worker_id text, p_delay_ms integer) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_work_key text;
BEGIN
  UPDATE public.importer_lite_tasks
     SET state = 'READY',
         attempts = GREATEST(attempts - 1, 0),
         lease_owner = NULL,
         lease_until = NULL,
         next_run_at = GREATEST(next_run_at, now() + (p_delay_ms * interval '1 millisecond')),
         updated_at = now()
   WHERE id = p_task_id
     AND state = 'RUNNING'
     AND lease_owner = p_worker_id
  RETURNING work_key INTO v_work_key;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM public.importer_lite_refresh_ready_work(v_work_key);
  RETURN true;
END;
$$;


--
-- Name: importer_queue_staff_forced_sync(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_queue_staff_forced_sync() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    DECLARE
      v_work_id TEXT;
      v_has_active_staff_request BOOLEAN := FALSE;
    BEGIN
      -- Extract workId from payload
      IF NEW.payload IS NOT NULL THEN
        BEGIN
          v_work_id := NEW.payload::jsonb->>'workId';
        EXCEPTION WHEN OTHERS THEN
          v_work_id := NULL;
        END;
      END IF;

      IF v_work_id IS NOT NULL AND v_work_id <> '' THEN
        SELECT EXISTS (
          SELECT 1 FROM importer_staff_requests
          WHERE work_id::text = v_work_id
            AND status = 'ACTIVE'
        ) INTO v_has_active_staff_request;

        IF v_has_active_staff_request THEN
          -- If incoming priority is not yet STAFF_FORCED (< 1000), save as originalPriority
          IF NEW.priority < 1000 THEN
            NEW.payload := jsonb_set(
              COALESCE(NEW.payload::jsonb, '{}'::jsonb),
              '{originalPriority}',
              to_jsonb(NEW.priority)
            );
          END IF;
          NEW.priority := 1000;
          NEW.payload := jsonb_set(
            COALESCE(NEW.payload::jsonb, '{}'::jsonb),
            '{staffForced}',
            'true'::jsonb
          );
        END IF;
      END IF;

      RETURN NEW;
    END;
    $$;


--
-- Name: importer_replace_pages(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_replace_pages(p_chapter_id uuid, p_pages jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE expected integer; valid integer;
BEGIN
 IF jsonb_typeof(p_pages) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid page manifest'; END IF;
 expected := jsonb_array_length(p_pages);
 IF expected<1 OR expected>1000 THEN RAISE EXCEPTION 'Invalid page count'; END IF;
 PERFORM 1 FROM chapters WHERE id=p_chapter_id AND UPPER(origin)='IMPORTER' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Importer chapter not found'; END IF;
 SELECT count(*) INTO valid FROM jsonb_array_elements(p_pages) x
 JOIN media m ON m.id=(x->>'media_id')::uuid
 WHERE m.storage_ready IS TRUE AND (m.status IS NULL OR m.status IS DISTINCT FROM 'DELETED')
 AND m.bytes>0 AND m.mime LIKE 'image/%' AND m.width>0 AND m.height>0;
 IF valid<>expected THEN RAISE EXCEPTION 'Incomplete stored page manifest'; END IF;
 INSERT INTO pages(chapter_id,position,media_id,width,height)
 SELECT p_chapter_id,ordinality::integer,m.id,m.width,m.height
 FROM jsonb_array_elements(p_pages) WITH ORDINALITY x(item,ordinality)
 JOIN media m ON m.id=(x.item->>'media_id')::uuid
 ON CONFLICT(chapter_id,position) DO UPDATE SET media_id=excluded.media_id,width=excluded.width,height=excluded.height;
 DELETE FROM pages WHERE chapter_id=p_chapter_id AND position>expected;
 RETURN expected;
END;
$$;


--
-- Name: importer_v3_acquire_work_metadata_lock(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.importer_v3_acquire_work_metadata_lock(p_work_id uuid) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT pg_try_advisory_xact_lock(hashtext('nox:work_meta:' || p_work_id::text));
$$;


--
-- Name: index_work_search(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.index_work_search() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
    DECLARE
      v_base text;
      v_folded text;
    BEGIN
      v_base := COALESCE(NEW.title, '') || ' ' ||
        array_to_string(COALESCE(NEW.aliases, ARRAY[]::text[]), ' ');
      v_folded := translate(lower(v_base), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn');
      IF v_folded <> lower(v_base) THEN
        NEW.search_text := v_base || ' ' || v_folded;
      ELSE
        NEW.search_text := v_base;
      END IF;
      RETURN NEW;
    END;
    $$;


--
-- Name: manage_scan_member_position_ysql(text, uuid, uuid, boolean, uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.manage_scan_member_position_ysql(p_action text, p_scan_id uuid, p_actor_id uuid, p_is_global_editor boolean, p_target_user_id uuid, p_position_id uuid, p_is_primary boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_target_role text;
  v_position_name text;
  v_was_primary boolean := false;
  v_promoted_position_id uuid;
  v_can_manage boolean := false;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  IF p_action NOT IN ('ASSIGN', 'REMOVE', 'SET_PRIMARY') THEN
    RAISE EXCEPTION 'MEMBER_POSITION_ACTION_INVALID';
  END IF;
  IF p_scan_id IS NULL OR p_target_user_id IS NULL OR p_position_id IS NULL THEN
    RAISE EXCEPTION 'MEMBER_POSITION_ARGUMENT_INVALID';
  END IF;

  -- Serialize all position changes for this member without blocking other
  -- members of the same Scan.
  PERFORM pg_advisory_xact_lock(hashtext(p_scan_id::text || ':' || p_target_user_id::text));

  SELECT role INTO v_target_role
  FROM public.scan_members
  WHERE scan_id = p_scan_id AND user_id = p_target_user_id
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_POSITION_TARGET_NOT_MEMBER'; END IF;

  SELECT name INTO v_position_name
  FROM public.scan_positions
  WHERE id = p_position_id AND scan_id = p_scan_id
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_POSITION_NOT_FOUND'; END IF;

  v_can_manage := public.can_manage_scan_recruitment_ysql(p_scan_id, p_actor_id, p_is_global_editor);
  IF NOT v_can_manage AND NOT (p_action = 'SET_PRIMARY' AND p_actor_id = p_target_user_id) THEN
    RAISE EXCEPTION 'MEMBER_POSITION_FORBIDDEN';
  END IF;

  IF p_action = 'ASSIGN' THEN
    IF p_is_primary THEN
      UPDATE public.scan_member_positions
      SET is_primary = false
      WHERE scan_id = p_scan_id AND user_id = p_target_user_id;
    END IF;
    INSERT INTO public.scan_member_positions (scan_id, user_id, position_id, is_primary)
    VALUES (p_scan_id, p_target_user_id, p_position_id, p_is_primary)
    ON CONFLICT (scan_id, user_id, position_id) DO UPDATE
      SET is_primary = CASE WHEN p_is_primary THEN true ELSE public.scan_member_positions.is_primary END;
  ELSIF p_action = 'SET_PRIMARY' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.scan_member_positions
      WHERE scan_id = p_scan_id AND user_id = p_target_user_id AND position_id = p_position_id
    ) THEN RAISE EXCEPTION 'MEMBER_POSITION_NOT_ASSIGNED'; END IF;
    UPDATE public.scan_member_positions
    SET is_primary = false
    WHERE scan_id = p_scan_id AND user_id = p_target_user_id;
    UPDATE public.scan_member_positions
    SET is_primary = true
    WHERE scan_id = p_scan_id AND user_id = p_target_user_id AND position_id = p_position_id;
  ELSE
    SELECT is_primary INTO v_was_primary
    FROM public.scan_member_positions
    WHERE scan_id = p_scan_id AND user_id = p_target_user_id AND position_id = p_position_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_POSITION_NOT_ASSIGNED'; END IF;
    DELETE FROM public.scan_member_positions
    WHERE scan_id = p_scan_id AND user_id = p_target_user_id AND position_id = p_position_id;
    IF v_was_primary THEN
      SELECT position_id INTO v_promoted_position_id
      FROM public.scan_member_positions
      WHERE scan_id = p_scan_id AND user_id = p_target_user_id
      ORDER BY position_id
      LIMIT 1;
      IF v_promoted_position_id IS NOT NULL THEN
        UPDATE public.scan_member_positions
        SET is_primary = true
        WHERE scan_id = p_scan_id AND user_id = p_target_user_id AND position_id = v_promoted_position_id;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.scan_activity (scan_id, user_id, action, details)
  VALUES (p_scan_id, p_actor_id, 'MEMBER_POSITION_' || p_action, jsonb_build_object(
    'target_user_id', p_target_user_id, 'position_id', p_position_id,
    'position_name', v_position_name, 'is_primary', p_is_primary,
    'promoted_position_id', v_promoted_position_id
  ));
  RETURN jsonb_build_object(
    'success', true, 'action', p_action, 'position_name', v_position_name,
    'promoted_position_id', v_promoted_position_id
  );
END;
$$;


--
-- Name: manage_scan_opening_ysql(uuid, uuid, boolean, uuid, uuid, text, text, text, text, text, text, integer, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.manage_scan_opening_ysql(p_scan_id uuid, p_actor_id uuid, p_is_global_editor boolean, p_opening_id uuid, p_position_id uuid, p_title text DEFAULT ''::text, p_description text DEFAULT ''::text, p_requirements text DEFAULT ''::text, p_language text DEFAULT 'pt-BR'::text, p_experience_level text DEFAULT 'QUALQUER'::text, p_availability text DEFAULT ''::text, p_slots integer DEFAULT NULL::integer, p_notes text DEFAULT ''::text, p_status text DEFAULT 'OPEN'::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_opening_id uuid;
  v_position_name text;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  IF p_scan_id IS NULL OR p_position_id IS NULL THEN RAISE EXCEPTION 'OPENING_ARGUMENT_INVALID'; END IF;
  IF NOT public.can_manage_scan_recruitment_ysql(p_scan_id, p_actor_id, p_is_global_editor) THEN
    RAISE EXCEPTION 'RECRUITMENT_MANAGEMENT_FORBIDDEN';
  END IF;
  IF p_status NOT IN ('OPEN', 'PAUSED', 'CLOSED') THEN RAISE EXCEPTION 'OPENING_STATUS_INVALID'; END IF;
  IF p_slots IS NOT NULL AND p_slots < 1 THEN RAISE EXCEPTION 'OPENING_SLOTS_INVALID'; END IF;

  SELECT name INTO v_position_name
  FROM public.scan_positions
  WHERE id = p_position_id AND scan_id = p_scan_id
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OPENING_POSITION_NOT_FOUND'; END IF;

  IF p_opening_id IS NULL THEN
    INSERT INTO public.scan_recruitment_openings (
      scan_id, position_id, title, description, requirements, language,
      experience_level, availability, slots, notes, status
    ) VALUES (
      p_scan_id, p_position_id, COALESCE(NULLIF(trim(p_title), ''), v_position_name),
      COALESCE(trim(p_description), ''), COALESCE(trim(p_requirements), ''),
      COALESCE(NULLIF(trim(p_language), ''), 'pt-BR'),
      COALESCE(NULLIF(trim(p_experience_level), ''), 'QUALQUER'),
      COALESCE(trim(p_availability), ''), p_slots, COALESCE(trim(p_notes), ''), p_status
    ) RETURNING id INTO v_opening_id;
    INSERT INTO public.scan_activity (scan_id, user_id, action, details)
    VALUES (p_scan_id, p_actor_id, 'OPENING_CREATED', jsonb_build_object(
      'opening_id', v_opening_id, 'position_name', v_position_name, 'title', p_title
    ));
  ELSE
    UPDATE public.scan_recruitment_openings
    SET position_id = p_position_id,
        title = COALESCE(NULLIF(trim(p_title), ''), v_position_name),
        description = COALESCE(trim(p_description), ''),
        requirements = COALESCE(trim(p_requirements), ''),
        language = COALESCE(NULLIF(trim(p_language), ''), 'pt-BR'),
        experience_level = COALESCE(NULLIF(trim(p_experience_level), ''), 'QUALQUER'),
        availability = COALESCE(trim(p_availability), ''), slots = p_slots,
        notes = COALESCE(trim(p_notes), ''), status = p_status, updated_at = now()
    WHERE id = p_opening_id AND scan_id = p_scan_id
    RETURNING id INTO v_opening_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'OPENING_NOT_FOUND'; END IF;
    INSERT INTO public.scan_activity (scan_id, user_id, action, details)
    VALUES (p_scan_id, p_actor_id, 'OPENING_UPDATED', jsonb_build_object(
      'opening_id', v_opening_id, 'status', p_status
    ));
  END IF;

  RETURN jsonb_build_object('success', true, 'opening_id', v_opening_id, 'status', p_status);
END;
$$;


--
-- Name: mark_notification_email_pending(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_notification_email_pending() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF NEW.type IN ('NEW_CHAPTER', 'CHAPTER_PUBLISHED', 'BULK_CHAPTERS', 'NEW_WORK', 'WORK_UPDATED') THEN
    NEW.email_state := 'NONE';
    NEW.email_attempts := 0;
    NEW.email_last_error := NULL;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: mark_pipeline_stage_seen_ysql(uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_pipeline_stage_seen_ysql(p_chapter_stage_id uuid, p_actor_id uuid, p_is_global_admin boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE s public.scan_chapter_stages; slug text; member_exists boolean;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  SELECT * INTO s FROM public.scan_chapter_stages WHERE id = p_chapter_stage_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Etapa não encontrada'); END IF;
  SELECT EXISTS (SELECT 1 FROM public.scan_members WHERE scan_id = s.scan_id AND user_id = p_actor_id AND COALESCE(hidden_by_admin, false) = false) INTO member_exists;
  IF NOT member_exists AND NOT COALESCE(p_is_global_admin, false) THEN RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED'; END IF;
  SELECT slug INTO slug FROM public.scan_workflow_stages WHERE id = s.stage_id;
  INSERT INTO public.scan_pipeline_stage_seen
    (user_id, scan_id, chapter_stage_id, production_chapter_id, stage_slug, availability_version)
  VALUES (p_actor_id, s.scan_id, s.id, COALESCE(s.production_chapter_id, s.chapter_id),
    COALESCE(slug, 'stage'), COALESCE(s.availability_version, 1))
  ON CONFLICT (user_id, chapter_stage_id, availability_version) DO NOTHING;
  RETURN jsonb_build_object('success', true, 'chapter_stage_id', s.id, 'availability_version', COALESCE(s.availability_version, 1), 'stage_slug', COALESCE(slug, 'stage'));
END;
$$;


--
-- Name: mark_scan_notification_read_ysql(uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_scan_notification_read_ysql(p_scan_id uuid, p_user_id uuid, p_notification_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_updated integer := 0;
  v_unread integer := 0;
BEGIN
  IF p_scan_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'NOTIFICATION_ARGUMENT_INVALID' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.scan_members
    WHERE scan_id = p_scan_id AND user_id = p_user_id AND COALESCE(hidden_by_admin, false) = false
  ) THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF p_notification_id IS NOT NULL THEN
    UPDATE public.scan_notifications
    SET is_read = true,
        read_at = COALESCE(read_at, now())
    WHERE id = p_notification_id
      AND scan_id = p_scan_id
      AND user_id = p_user_id
      AND is_read = false;
    GET DIAGNOSTICS v_updated = ROW_COUNT;
  ELSE
    UPDATE public.scan_notifications
    SET is_read = true,
        read_at = COALESCE(read_at, now())
    WHERE scan_id = p_scan_id
      AND user_id = p_user_id
      AND is_read = false;
    GET DIAGNOSTICS v_updated = ROW_COUNT;
  END IF;

  SELECT count(*)::int INTO v_unread
  FROM public.scan_notifications
  WHERE scan_id = p_scan_id
    AND user_id = p_user_id
    AND is_read = false;

  RETURN jsonb_build_object(
    'success', true,
    'updated_count', v_updated,
    'unread_count', v_unread
  );
END;
$$;


--
-- Name: moderate_scan_comment_ysql(uuid, uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.moderate_scan_comment_ysql(p_comment_id uuid, p_actor_id uuid, p_is_global_editor boolean, p_action text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_comment public.scan_comments;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  SELECT * INTO v_comment FROM public.scan_comments WHERE id = p_comment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMMENT_NOT_FOUND'; END IF;
  IF NOT public.can_manage_scan_recruitment_ysql(v_comment.scan_id, p_actor_id, p_is_global_editor) THEN
    RAISE EXCEPTION 'COMMENT_MODERATION_FORBIDDEN';
  END IF;
  IF p_action = 'REMOVE' THEN
    UPDATE public.scan_comments SET removed = true, updated_at = now() WHERE id = v_comment.id;
  ELSIF p_action = 'RESTORE' THEN
    UPDATE public.scan_comments SET removed = false, updated_at = now() WHERE id = v_comment.id;
  ELSIF p_action = 'PIN' THEN
    UPDATE public.scan_comments SET pinned = true, updated_at = now() WHERE id = v_comment.id;
  ELSIF p_action = 'UNPIN' THEN
    UPDATE public.scan_comments SET pinned = false, updated_at = now() WHERE id = v_comment.id;
  ELSE
    RAISE EXCEPTION 'COMMENT_MODERATION_ACTION_INVALID';
  END IF;
  RETURN jsonb_build_object('success', true, 'action', p_action);
END;
$$;


--
-- Name: new_member(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.new_member() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
  v_username text := lower(trim(coalesce(new.raw_user_meta_data->>'username', '')));
  v_display_name text := trim(coalesce(new.raw_user_meta_data->>'display_name', ''));
  v_at timestamptz;
BEGIN
  -- Same global writer lock as the application protocol, taken before any read.
  PERFORM pg_advisory_xact_lock(794212345);
  v_at := clock_timestamp();

  IF v_username = '' OR v_username !~ '^[a-z0-9_]{3,30}$' THEN
    RAISE EXCEPTION 'AUTH_HANDLE_REQUIRED' USING ERRCODE = '23514';
  END IF;

  IF v_username = ANY(ARRAY[
    'admin','administrator','administrador','root','staff','editor','mod',
    'moderador','project-nox','projectnox','nox','sistema','system',
    'suporte','support','ajuda','help','api','auth','login','cadastrar',
    'entrar','sair','recuperar','redefinir','scans','scan','catalogo',
    'ranking','loja','shop','me','u','obra','ler','media','termos',
    'privacidade','sobre'
  ]) THEN
    RAISE EXCEPTION 'AUTH_HANDLE_RESERVED' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (SELECT 1 FROM public.members WHERE lower(username) = v_username) THEN
    RAISE EXCEPTION 'AUTH_HANDLE_TAKEN' USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.member_username_history
     WHERE old_username = v_username
       AND reserved_until > v_at
       AND reclaimed_at IS NULL
       AND superseded_at IS NULL
  ) THEN
    RAISE EXCEPTION 'AUTH_HANDLE_RESERVED_WINDOW' USING ERRCODE = '23505';
  END IF;

  IF v_display_name = '' THEN v_display_name := 'Leitor Nox'; END IF;

  INSERT INTO public.members(id, username, display_name)
  VALUES (new.id, v_username, v_display_name)
  ON CONFLICT (id) DO UPDATE SET
    display_name = EXCLUDED.display_name;

  INSERT INTO public.access_roles(user_id) VALUES (new.id)
  ON CONFLICT (user_id) DO NOTHING;
  RETURN new;
END;
$_$;


--
-- Name: normalize_taxonomy_term(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.normalize_taxonomy_term() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_normalized_name text;
  v_is_adult_alias boolean;
begin
  new.name := regexp_replace(btrim(coalesce(new.name, '')), '\\s+', ' ', 'g');
  if new.name = '' then
    raise exception 'O nome do termo é obrigatório';
  end if;

  v_normalized_name := lower(new.name);
  v_is_adult_alias := v_normalized_name in (
    'adulto', '+18', '18+', 'adult', 'adulto +18', 'adulto (+18)'
  );

  if v_is_adult_alias then
    new.name := 'Adulto (+18)';
    new.slug := 'adulto-18';
    new.kind := 'GENRE';
  else
    new.slug := lower(btrim(coalesce(new.slug, '')));
  end if;

  if coalesce(new.slug, '') = '' then
    raise exception 'O slug do termo é obrigatório';
  end if;

  if exists (
    select 1
      from public.tags t
     where t.id <> new.id
       and lower(regexp_replace(btrim(t.name), '\\s+', ' ', 'g')) = lower(new.name)
  ) then
    raise exception 'Já existe um gênero ou tag com esse nome';
  end if;

  return new;
end
$$;


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    kind text DEFAULT 'generic'::text NOT NULL,
    body text NOT NULL,
    href text NOT NULL,
    dedupe_key text NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    actor_user_id uuid,
    title text,
    type text DEFAULT 'SYSTEM'::text NOT NULL,
    entity_type text,
    entity_id text,
    priority text DEFAULT 'NORMAL'::text NOT NULL,
    scan_id uuid,
    context text,
    email_state text DEFAULT 'NONE'::text NOT NULL,
    email_attempts integer DEFAULT 0 NOT NULL,
    email_last_error text,
    email_next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notifications_email_state_chk CHECK ((email_state = ANY (ARRAY['NONE'::text, 'PENDING'::text, 'QUEUED'::text, 'NO_ADDRESS'::text, 'FAILED'::text])))
);


--
-- Name: notification_email_payload(public.notifications); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.notification_email_payload(p public.notifications) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_email text;
  v_username text;
  v_subject text;
  v_html text;
  v_text text;
  v_badge_color text := '#b59af5';
  v_badge_bg text := 'rgba(181, 154, 245, 0.14)';
  v_badge_border text := 'rgba(181, 154, 245, 0.4)';
  v_badge_text text := 'NOTIFICAÇÃO';
  v_cta_label text := 'Acessar no Project Nox';
  v_url text;
  v_priority text := 'NORMAL';
  v_base_url text := 'https://projectnox.org';
  v_prefs_url text := 'https://projectnox.org/me?tab=notifications#preferencias';
  v_logo_url text := 'https://projectnox.org/brand/nox-logo-email.png';
BEGIN
  SELECT email INTO v_email
    FROM auth.users
   WHERE id = p.user_id;

  IF v_email IS NULL OR length(trim(v_email)) = 0 THEN
    RETURN NULL::jsonb;
  END IF;

  SELECT COALESCE(display_name, username, 'Membro') INTO v_username
    FROM public.members
   WHERE id = p.user_id;

  v_username := COALESCE(v_username, 'Membro');
  v_subject := '[Project Nox] ' || COALESCE(NULLIF(p.title, ''), 'Nova notificação');

  IF p.type IN ('BULK_CHAPTERS', 'TEST') THEN
    v_priority := 'LOW';
  ELSIF p.type IN ('TASK_ASSIGNED', 'STAGE_READY', 'QC_ISSUE', 'REWORK', 'MENTION', 'ROLE_MENTION', 'TICKET_SCAN_APPLICATION', 'TICKET_MODERATION') THEN
    v_priority := 'HIGH';
  ELSE
    v_priority := COALESCE(p.priority, 'NORMAL');
    IF v_priority NOT IN ('HIGH', 'NORMAL', 'LOW') THEN
      v_priority := 'NORMAL';
    END IF;
  END IF;

  IF p.type IN ('NEW_CHAPTER', 'CHAPTER_PUBLISHED', 'BULK_CHAPTERS') THEN
    v_badge_color := '#10b981';
    v_badge_bg := 'rgba(16, 185, 129, 0.14)';
    v_badge_border := 'rgba(16, 185, 129, 0.4)';
    v_badge_text := CASE WHEN p.type = 'BULK_CHAPTERS' THEN 'NOVOS CAPÍTULOS' ELSE 'NOVO CAPÍTULO' END;
    v_subject := CASE WHEN p.type = 'BULK_CHAPTERS' THEN 'Novos capítulos disponíveis: ' ELSE 'Novo capítulo disponível: ' END || COALESCE(NULLIF(p.title, ''), 'Novo capítulo');
    v_cta_label := 'Ler Capítulo Agora';
  END IF;

  v_url := v_base_url || COALESCE(NULLIF(p.href, ''), '/notificacoes');

  v_html := '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">'
    || '<meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light"></head>'
    || '<body style="margin:0;padding:0;background-color:#07080d;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#f8fafc;-webkit-font-smoothing:antialiased;">'
    || '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#07080d" style="background-color:#07080d;min-height:100vh;padding:32px 12px;"><tr><td align="center" style="padding:0;">'
    || '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#111422" style="max-width:580px;background-color:#111422;border:1px solid #262b42;border-radius:16px;overflow:hidden;box-shadow:0 20px 48px rgba(0,0,0,0.65);">'
    || '<tr><td bgcolor="#121526" style="padding:28px 24px 22px 24px;background:linear-gradient(180deg,rgba(139,92,246,0.16) 0%,#121526 100%);border-bottom:1px solid #23283d;text-align:center;">'
    || '<table role="presentation" cellspacing="0" cellpadding="0" align="center" style="margin:0 auto;text-align:center;"><tr><td align="center" style="text-align:center;">'
    || '<img src="' || v_logo_url || '" alt="Project Nox" width="56" height="56" style="display:block;width:56px;height:56px;margin:0 auto 10px auto;border:0;outline:none;text-decoration:none;border-radius:12px;" />'
    || '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;font-size:12px;font-weight:800;letter-spacing:0.28em;color:#dfc28d;text-transform:uppercase;line-height:1.1;margin:0 auto;padding-left:0.28em;text-align:center;">PROJECT</div>'
    || '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;font-size:24px;font-weight:900;letter-spacing:0.22em;color:#b59af5;text-transform:uppercase;line-height:1.1;margin:4px auto 0 auto;padding-left:0.22em;text-align:center;">NOX</div>'
    || '</td></tr></table>'
    || '<table role="presentation" cellspacing="0" cellpadding="0" align="center" style="margin:14px auto 0 auto;text-align:center;"><tr>'
    || '<td align="center" style="background-color:' || v_badge_bg || ';border:1px solid ' || v_badge_border || ';border-radius:9999px;padding:6px 16px;text-align:center;">'
    || '<span style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;font-size:11px;font-weight:800;color:' || v_badge_color || ';text-transform:uppercase;letter-spacing:0.08em;display:inline-block;line-height:1.2;">' || v_badge_text || '</span>'
    || '</td></tr></table>'
    || '</td></tr>'
    || '<tr><td style="padding:30px 28px 32px 28px;">'
    || '<p style="margin:0 0 14px 0;font-size:15px;color:#cbd5e1;line-height:1.5;">Olá, <strong style="color:#ffffff;">' || public.fn_html_escape(v_username) || '</strong>,</p>'
    || '<h1 style="margin:0 0 16px 0;font-size:21px;font-weight:800;color:#ffffff;line-height:1.35;letter-spacing:-0.01em;overflow-wrap:anywhere;word-break:break-word;">' || public.fn_html_escape(COALESCE(p.title, 'Notificação')) || '</h1>'
    || CASE WHEN p.context IS NOT NULL AND length(trim(p.context)) > 0 THEN '<div style="margin:0 0 18px 0;display:inline-block;background:#1b2038;border:1px solid rgba(181,154,245,0.35);padding:6px 12px;border-radius:6px;font-size:12px;color:#e2d9fb;font-weight:700;">' || public.fn_html_escape(p.context) || '</div>' ELSE '' END
    || '<div style="background-color:#171b2e;border:1px solid #29304a;border-left:3px solid ' || v_badge_color || ';border-radius:8px;padding:18px 20px;margin:16px 0 24px 0;color:#e2e8f0;font-size:14.5px;line-height:1.65;overflow-wrap:anywhere;word-break:break-word;">'
    || replace(public.fn_html_escape(COALESCE(p.body, 'Você possui uma nova atualização.')), E'\n', '<br>')
    || '</div>'
    || '<table role="presentation" cellspacing="0" cellpadding="0" align="center" style="margin:26px auto 8px auto;"><tr>'
    || '<td align="center" style="border-radius:10px;background-color:#7c3aed;">'
    || '<a href="' || public.fn_html_escape(v_url) || '" target="_blank" style="display:inline-block;padding:14px 32px;font-size:14.5px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;background:linear-gradient(135deg,#8b5cf6 0%,#6d28d9 100%);border:1px solid #9061f9;letter-spacing:0.02em;text-align:center;box-shadow:0 4px 14px rgba(124,58,237,0.35);">'
    || v_cta_label || ' →</a>'
    || '</td></tr></table>'
    || '<div style="margin:26px 0 0 0;padding-top:20px;border-top:1px solid #23283d;">'
    || '<p style="margin:0 0 8px 0;font-size:12px;color:#94a3b8;line-height:1.5;text-align:center;">Se o botão acima não abrir, copie e cole o link no seu navegador:</p>'
    || '<div style="background:#090b13;border:1px solid #23283d;border-radius:6px;padding:10px 14px;font-size:11px;color:#c4b5fd;font-family:monospace;word-break:break-all;overflow-wrap:anywhere;text-align:center;line-height:1.45;">' || public.fn_html_escape(v_url) || '</div>'
    || '</div>'
    || '</td></tr>'
    || '<tr><td bgcolor="#0b0d17" style="padding:22px 28px;background-color:#0b0d17;border-top:1px solid #23283d;font-size:12px;color:#94a3b8;text-align:center;line-height:1.6;">'
    || '<p style="margin:0 0 6px 0;">Você recebeu esta notificação conforme suas preferências no <strong>Project Nox</strong>.</p>'
    || '<p style="margin:0 0 10px 0;font-size:11.5px;"><a href="' || v_prefs_url || '" style="color:#b59af5;text-decoration:underline;">Gerenciar preferências de notificação</a></p>'
    || '<p style="margin:0 0 8px 0;">Histórias que nascem nas sombras e conquistam a noite.</p>'
    || '<p style="margin:0;font-size:11px;">Project Nox &bull; <a href="' || v_base_url || '" style="color:#b59af5;text-decoration:none;">projectnox.org</a></p>'
    || '</td></tr></table></td></tr></table></body></html>';

  v_text := v_badge_text || E' — PROJECT NOX\n\nOlá, ' || v_username || E',\n\n'
    || COALESCE(NULLIF(p.title, ''), 'Notificação') || E'\n\n'
    || CASE WHEN p.context IS NOT NULL AND length(trim(p.context)) > 0 THEN '[' || p.context || E']\n\n' ELSE '' END
    || COALESCE(p.body, 'Você possui uma nova atualização.') || E'\n\nAcessar: ' || v_url
    || E'\n\nGerenciar preferências: ' || v_prefs_url
    || E'\n\nProject Nox — projectnox.org';

  RETURN jsonb_build_object(
    'email', v_email,
    'username', v_username,
    'subject', v_subject,
    'html', v_html,
    'text', v_text,
    'priority', v_priority
  );
END;
$$;


--
-- Name: pin_scan_chapter_note_ysql(uuid, uuid, boolean, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.pin_scan_chapter_note_ysql(p_note_id uuid, p_actor_id uuid, p_is_global_admin boolean, p_pinned boolean) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_note public.scan_chapter_notes;
  v_role text;
  v_actor_name text := 'Membro';
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  SELECT * INTO v_note FROM public.scan_chapter_notes WHERE id = p_note_id FOR UPDATE;
  IF NOT FOUND OR v_note.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'CHAPTER_NOTE_NOT_FOUND'; END IF;
  SELECT role INTO v_role FROM public.scan_members WHERE scan_id = v_note.scan_id AND user_id = p_actor_id;
  IF v_role NOT IN ('OWNER', 'ADMIN') AND NOT COALESCE(p_is_global_admin, false) THEN RAISE EXCEPTION 'CHAPTER_NOTE_PIN_FORBIDDEN'; END IF;
  UPDATE public.scan_chapter_notes SET is_pinned = COALESCE(p_pinned, false), updated_at = now() WHERE id = v_note.id;
  INSERT INTO public.scan_chapter_note_events (scan_id, production_chapter_id, note_id, actor_id, event_type)
  VALUES (v_note.scan_id, v_note.production_chapter_id, v_note.id, p_actor_id,
    CASE WHEN p_pinned THEN 'PINNED' ELSE 'UNPINNED' END);
  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name FROM public.members WHERE id = p_actor_id;
  INSERT INTO public.scan_chapter_timeline (scan_id, production_chapter_id, stage_id, event_type, user_id, user_name, details)
  VALUES (v_note.scan_id, v_note.production_chapter_id, v_note.stage_id,
    CASE WHEN p_pinned THEN 'NOTE_PINNED' ELSE 'NOTE_UNPINNED' END,
    p_actor_id, COALESCE(v_actor_name, 'Membro'), jsonb_build_object('note_id', v_note.id));
  RETURN jsonb_build_object('success', true, 'note_id', v_note.id, 'is_pinned', COALESCE(p_pinned, false));
END;
$$;


--
-- Name: post_scan_comment_ysql(uuid, uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.post_scan_comment_ysql(p_scan_id uuid, p_actor_id uuid, p_body text, p_parent_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_comment_id uuid;
  v_parent_author_id uuid;
  v_clean_body text := trim(COALESCE(p_body, ''));
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  IF length(v_clean_body) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'COMMENT_BODY_INVALID'; END IF;
  PERFORM 1 FROM public.scans WHERE id = p_scan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCAN_NOT_FOUND'; END IF;
  IF p_parent_id IS NOT NULL THEN
    SELECT user_id INTO v_parent_author_id
    FROM public.scan_comments
    WHERE id = p_parent_id AND scan_id = p_scan_id
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'COMMENT_PARENT_NOT_FOUND'; END IF;
  END IF;
  INSERT INTO public.scan_comments (scan_id, user_id, parent_id, body)
  VALUES (p_scan_id, p_actor_id, p_parent_id, v_clean_body)
  RETURNING id INTO v_comment_id;
  RETURN jsonb_build_object('success', true, 'comment_id', v_comment_id, 'parent_author_id', v_parent_author_id);
END;
$$;


--
-- Name: process_expired_scan_stages_ysql(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.process_expired_scan_stages_ysql(p_scan_id uuid DEFAULT NULL::uuid, p_only_test_chapters boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  r RECORD;
  v_devolved_count integer := 0;
  v_availability_version integer;
  v_devolved_ids uuid[] := '{}';
  v_events jsonb := '[]'::jsonb;
BEGIN
  FOR r IN
    SELECT
      cs.id AS stage_id,
      cs.scan_id,
      cs.assigned_to,
      cs.due_at,
      cs.extension_count,
      cs.availability_version,
      cs.production_chapter_id,
      cs.chapter_id,
      cs.notes,
      ws.id AS workflow_stage_id,
      ws.name AS stage_name,
      ws.slug AS stage_slug,
      pc.chapter_number,
      pc.chapter_title,
      pc.checklist_state,
      w.title AS work_title
    FROM public.scan_chapter_stages cs
    JOIN public.scan_workflow_stages ws ON ws.id = cs.stage_id
    JOIN public.scan_production_chapters pc ON pc.id = COALESCE(cs.production_chapter_id, cs.chapter_id)
    JOIN public.works w ON w.id = pc.work_id
    WHERE cs.status = 'IN_PROGRESS'
      AND cs.assigned_to IS NOT NULL
      AND cs.due_at IS NOT NULL
      AND cs.due_at < now()
      AND cs.due_at >= '2026-12-01T00:00:00Z'::timestamptz
      AND (p_scan_id IS NULL OR cs.scan_id = p_scan_id)
      AND (
        NOT p_only_test_chapters
        OR (COALESCE(pc.checklist_state->>'is_synthetic_fixture', 'false'))::boolean IS TRUE
      )
    FOR UPDATE OF cs
  LOOP
    v_availability_version := COALESCE(r.availability_version, 1) + 1;

    UPDATE public.scan_chapter_stages
    SET status = 'AVAILABLE',
        previous_assigned_to = r.assigned_to,
        assigned_to = NULL,
        claimed_at = NULL,
        due_at = NULL,
        original_due_at = NULL,
        availability_version = v_availability_version,
        availability_reason = 'expired_returned_to_queue',
        notified_available = false,
        notes = CASE
          WHEN notes IS NULL OR notes = '' THEN '[Devolução Automática - Prazo Expirado]'
          ELSE notes || ' | [Devolução Automática - Prazo Expirado]'
        END,
        last_activity_at = now(),
        updated_at = now()
    WHERE id = r.stage_id;

    INSERT INTO public.scan_chapter_timeline (
      scan_id, production_chapter_id, stage_id, stage_slug, event_type,
      user_id, user_name, details
    ) VALUES (
      r.scan_id,
      COALESCE(r.production_chapter_id, r.chapter_id),
      r.workflow_stage_id,
      r.stage_slug,
      'EXPIRED_DEVOLUTION',
      r.assigned_to,
      'Sistema (Expiração de Prazo)',
      jsonb_build_object(
        'reason', 'Prazo de entrega expirado sem conclusão da etapa',
        'previous_assignee', r.assigned_to,
        'due_at', r.due_at,
        'extension_count', r.extension_count,
        'availability_version', v_availability_version,
        'preview_isolated_mode', p_only_test_chapters
      )
    );

    v_events := v_events || jsonb_build_array(jsonb_build_object(
      'stage_id', r.stage_id,
      'scan_id', r.scan_id,
      'production_chapter_id', COALESCE(r.production_chapter_id, r.chapter_id),
      'workflow_stage_id', r.workflow_stage_id,
      'stage_slug', r.stage_slug,
      'stage_name', r.stage_name,
      'chapter_number', r.chapter_number,
      'work_title', r.work_title,
      'previous_assignee', r.assigned_to,
      'due_at', r.due_at,
      'availability_version', v_availability_version
    ));

    v_devolved_ids := array_append(v_devolved_ids, r.stage_id);
    v_devolved_count := v_devolved_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'devolved_count', v_devolved_count,
    'devolved_stage_ids', v_devolved_ids,
    'events', v_events,
    'only_test_chapters', p_only_test_chapters
  );
END;
$$;


--
-- Name: public_settings(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.public_settings() RETURNS TABLE(key text, value text)
    LANGUAGE sql STABLE
    AS $$
      select key, value from public.settings where key in ('site_name', 'description', 'contact', 'maintenance', 'registration_open');
    $$;


--
-- Name: publish_scan_production_chapter_ysql(uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.publish_scan_production_chapter_ysql(p_production_chapter_id uuid, p_actor_id uuid, p_is_global_admin boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE c public.scan_production_chapters; r text; pub_id uuid; name text; ver integer;
BEGIN
  SELECT * INTO c FROM public.scan_production_chapters WHERE id = p_production_chapter_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTION_CHAPTER_NOT_FOUND'; END IF;
  IF c.status = 'PUBLISHED' THEN RETURN jsonb_build_object('success', true, 'idempotent', true, 'chapter_id', c.target_chapter_id); END IF;
  SELECT role INTO r FROM public.scan_members WHERE scan_id = c.scan_id AND user_id = p_actor_id;
  IF NOT COALESCE(p_is_global_admin, false) AND r NOT IN ('OWNER','ADMIN','UPLOADER') THEN RAISE EXCEPTION 'PUBLISH_FORBIDDEN'; END IF;
  SELECT COALESCE(display_name, username, 'Membro') INTO name FROM public.members WHERE id = p_actor_id;
  pub_id := c.target_chapter_id;
  IF pub_id IS NULL THEN
    SELECT id INTO pub_id FROM public.chapters WHERE work_id = c.work_id AND number = c.chapter_number LIMIT 1;
    IF pub_id IS NULL THEN
      INSERT INTO public.chapters (work_id, number, title, published_at)
      VALUES (c.work_id, c.chapter_number, COALESCE(c.chapter_label, c.chapter_title, 'Capítulo ' || c.chapter_number), now())
      RETURNING id INTO pub_id;
    ELSE UPDATE public.chapters SET published_at = COALESCE(published_at, now()) WHERE id = pub_id;
    END IF;
  ELSE UPDATE public.chapters SET published_at = COALESCE(published_at, now()) WHERE id = pub_id;
  END IF;
  INSERT INTO public.chapter_scans (chapter_id, scan_id) VALUES (pub_id, c.scan_id) ON CONFLICT (chapter_id, scan_id) DO NOTHING;
  ver := COALESCE(c.publication_version, 1);
  UPDATE public.scan_production_chapters SET status = 'PUBLISHED', target_chapter_id = pub_id,
    publication_version = ver, updated_at = now() WHERE id = c.id;
  INSERT INTO public.scan_chapter_timeline
    (scan_id, production_chapter_id, event_type, user_id, user_name, details)
  VALUES (c.scan_id, c.id, 'CHAPTER_PUBLISHED', p_actor_id, COALESCE(name, 'Membro'),
    jsonb_build_object('chapter_id', pub_id, 'chapter_number', c.chapter_number, 'version', ver));
  RETURN jsonb_build_object('success', true, 'chapter_id', pub_id, 'publication_version', ver);
END;
$$;


--
-- Name: purge_account_email_outbox(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.purge_account_email_outbox(p_limit integer DEFAULT 200) RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
  removed integer;
BEGIN
  DELETE FROM public.account_email_outbox
   WHERE id IN (
     SELECT id
       FROM public.account_email_outbox
      WHERE status = 'SENT'
        AND terminal_at IS NOT NULL
        AND terminal_at < now() - interval '7 days'
      ORDER BY terminal_at
      LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 200), 1000))
   );
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;


--
-- Name: reconcile_scan_chapter_dependencies_ysql(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reconcile_scan_chapter_dependencies_ysql(p_production_chapter_id uuid) RETURNS void
    LANGUAGE plpgsql
    AS $_$
DECLARE
  v_output record;
  v_stage record;
  v_dependency text;
  v_dependencies_satisfied boolean;
  v_dependency_stage record;
  v_dependency_has_output boolean;
  v_dep_satisfied_one boolean;
BEGIN
  FOR v_output IN
    SELECT id, stage_slug, input_files
    FROM public.scan_production_files
    WHERE production_chapter_id = p_production_chapter_id
      AND is_current = true
      AND jsonb_array_length(COALESCE(input_files, '[]'::jsonb)) > 0
  LOOP
    IF EXISTS (
      SELECT 1
      FROM jsonb_array_elements(v_output.input_files) AS input_file
      WHERE COALESCE(input_file->>'file_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        AND NOT EXISTS (
          SELECT 1
          FROM public.scan_production_files captured
          WHERE captured.id = (input_file->>'file_id')::uuid
            AND captured.is_current = true
        )
    ) THEN
      UPDATE public.scan_production_files
      SET is_stale = true,
          stale_reason = 'Um insumo usado nesta entrega foi removido ou atualizado.'
      WHERE id = v_output.id;

      UPDATE public.scan_chapter_stages chapter_stage
      SET status = 'REWORK',
          rejection_reason = 'Um insumo usado nesta entrega foi removido ou atualizado. Revalidação necessária.',
          completed_at = NULL,
          completed_by = NULL,
          last_activity_at = now(),
          updated_at = now()
      FROM public.scan_workflow_stages workflow_stage
      WHERE chapter_stage.production_chapter_id = p_production_chapter_id
        AND workflow_stage.id = chapter_stage.stage_id
        AND workflow_stage.slug = v_output.stage_slug
        AND chapter_stage.status IN ('DONE', 'AVAILABLE', 'IN_PROGRESS');
    END IF;
  END LOOP;

  -- Check if any downstream stage currently has unmet dependencies -> move back to BLOCKED
  FOR v_stage IN
    SELECT chapter_stage.id, chapter_stage.status, workflow_stage.dependencies,
           workflow_stage.requires_output, workflow_stage.slug
    FROM public.scan_chapter_stages chapter_stage
    JOIN public.scan_workflow_stages workflow_stage ON workflow_stage.id = chapter_stage.stage_id
    WHERE chapter_stage.production_chapter_id = p_production_chapter_id
      AND COALESCE(array_length(workflow_stage.dependencies, 1), 0) > 0
      AND chapter_stage.status IN ('PENDING', 'BLOCKED', 'AVAILABLE', 'IN_PROGRESS', 'DONE')
    ORDER BY workflow_stage.display_order ASC
  LOOP
    v_dependencies_satisfied := true;
    FOREACH v_dependency IN ARRAY COALESCE(v_stage.dependencies, ARRAY[]::text[]) LOOP
      SELECT chapter_stage.status, workflow_stage.requires_output, workflow_stage.id
      INTO v_dependency_stage
      FROM public.scan_chapter_stages chapter_stage
      JOIN public.scan_workflow_stages workflow_stage ON workflow_stage.id = chapter_stage.stage_id
      WHERE chapter_stage.production_chapter_id = p_production_chapter_id
        AND (
          workflow_stage.slug = v_dependency
          OR (v_dependency = 'clean' AND workflow_stage.slug = 'clean_redraw')
          OR (v_dependency = 'clean_redraw' AND workflow_stage.slug = 'clean')
          OR (v_dependency = 'revisao' AND workflow_stage.slug = 'revisor_qc')
          OR (v_dependency = 'revisor_qc' AND workflow_stage.slug = 'revisao')
        )
      LIMIT 1;

      v_dep_satisfied_one := true;
      IF NOT FOUND OR v_dependency_stage.status NOT IN ('DONE', 'SKIPPED') THEN
        v_dep_satisfied_one := false;
      ELSIF v_dependency_stage.status = 'DONE' AND COALESCE(v_dependency_stage.requires_output, true) THEN
        SELECT EXISTS (
          SELECT 1
          FROM public.scan_production_files
          WHERE production_chapter_id = p_production_chapter_id
            AND stage_id = v_dependency_stage.id
            AND is_current = true
            AND COALESCE(is_stale, false) = false
        ) INTO v_dependency_has_output;
        IF NOT v_dependency_has_output THEN
          v_dep_satisfied_one := false;
        END IF;
      END IF;

      IF NOT v_dep_satisfied_one THEN
        v_dependencies_satisfied := false;
        EXIT;
      END IF;
    END LOOP;

    IF v_dependencies_satisfied AND v_stage.status IN ('PENDING', 'BLOCKED') THEN
      UPDATE public.scan_chapter_stages
      SET status = 'AVAILABLE',
          availability_version = COALESCE(availability_version, 1) + 1,
          availability_reason = 'dependencies_satisfied',
          notified_available = false,
          last_activity_at = now(),
          updated_at = now()
      WHERE id = v_stage.id
        AND status IN ('PENDING', 'BLOCKED');
    ELSIF NOT v_dependencies_satisfied AND v_stage.status IN ('AVAILABLE', 'IN_PROGRESS', 'DONE') THEN
      UPDATE public.scan_chapter_stages
      SET status = 'BLOCKED',
          assigned_to = NULL,
          claimed_at = NULL,
          due_at = NULL,
          original_due_at = NULL,
          completed_at = NULL,
          completed_by = NULL,
          availability_reason = 'upstream_reopened',
          last_activity_at = now(),
          updated_at = now()
      WHERE id = v_stage.id;

      UPDATE public.scan_production_files
      SET is_stale = true,
          stale_reason = 'Etapa a montante reaberta para correção.'
      WHERE production_chapter_id = p_production_chapter_id
        AND stage_slug = v_stage.slug
        AND is_current = true;
    END IF;
  END LOOP;
END;
$_$;


--
-- Name: record_reading_heartbeat(uuid, uuid, text, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_reading_heartbeat(p_user uuid, p_chapter uuid, p_session_token text, p_page integer DEFAULT 1, p_client_source text DEFAULT 'web'::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  RETURN public.record_reading_heartbeat_at(p_user, p_chapter, p_session_token, p_page, p_client_source, now());
END;
$$;


--
-- Name: record_reading_heartbeat_at(uuid, uuid, text, integer, text, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_reading_heartbeat_at(p_user uuid, p_chapter uuid, p_session_token text, p_page integer DEFAULT 1, p_client_source text DEFAULT 'web'::text, p_now timestamp with time zone DEFAULT now()) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE
  v_now timestamptz := coalesce(p_now, now());
  v_token text := left(coalesce(nullif(btrim(p_session_token), ''), 'default'), 120);
  v_source text := CASE WHEN lower(coalesce(p_client_source, 'web')) = 'mihon' THEN 'mihon' ELSE 'web' END;
  v_page integer := GREATEST(1, coalesce(p_page, 1));
  v_chapter_exists boolean := false;
  v_other_recent boolean := false;
  v_sess record;
  v_global_last_hb timestamptz;
  v_global_delta integer;
  v_delta integer := 0;
  v_credit integer := 0;
  v_total_chapter_secs integer := 0;
  v_unlocked jsonb := '[]'::jsonb;
BEGIN
  IF p_user IS NULL OR p_chapter IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_args', 'credited_seconds', 0);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('read_hb:' || p_user::text));

  SELECT EXISTS (
    SELECT 1 FROM public.chapters c
    WHERE c.id = p_chapter AND c.published_at IS NOT NULL
  ) INTO v_chapter_exists;

  IF NOT v_chapter_exists THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'chapter_not_found', 'credited_seconds', 0);
  END IF;

  -- Prevent multi-tab / multi-device parallel time farming (15s concurrent throttle + 1x global wall-clock cap)
  SELECT max(s.last_heartbeat_at) INTO v_global_last_hb
  FROM public.reading_time_sessions s
  WHERE s.user_id = p_user AND s.last_heartbeat_at <= v_now;

  SELECT EXISTS (
    SELECT 1 FROM public.reading_time_sessions s
    WHERE s.user_id = p_user
      AND (s.chapter_id <> p_chapter OR s.session_token <> v_token)
      AND s.last_heartbeat_at > v_now - interval '15 seconds'
      AND s.last_heartbeat_at <= v_now
  ) INTO v_other_recent;

  IF v_other_recent THEN
    SELECT coalesce(active_read_seconds, 0) INTO v_total_chapter_secs
    FROM public.reading WHERE user_id = p_user AND chapter_id = p_chapter;
    RETURN jsonb_build_object(
      'ok', true,
      'credited_seconds', 0,
      'reason', 'concurrent_throttle',
      'chapter_seconds', coalesce(v_total_chapter_secs, 0)
    );
  END IF;

  -- Ensure base reading row exists
  INSERT INTO public.reading (user_id, chapter_id, page, max_page, started_at, updated_at, active_read_seconds)
  VALUES (p_user, p_chapter, v_page, v_page, v_now, v_now, 0)
  ON CONFLICT (user_id, chapter_id) DO UPDATE
  SET page = GREATEST(public.reading.page, EXCLUDED.page),
      max_page = GREATEST(public.reading.max_page, EXCLUDED.max_page),
      updated_at = v_now;

  SELECT id, last_heartbeat_at, active_seconds
  INTO v_sess
  FROM public.reading_time_sessions
  WHERE user_id = p_user AND chapter_id = p_chapter AND session_token = v_token
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.reading_time_sessions (
      user_id, chapter_id, session_token, client_source, started_at, last_heartbeat_at, last_page, active_seconds
    ) VALUES (
      p_user, p_chapter, v_token, v_source, v_now, v_now, v_page, 0
    );

    SELECT coalesce(active_read_seconds, 0) INTO v_total_chapter_secs
    FROM public.reading WHERE user_id = p_user AND chapter_id = p_chapter;

    RETURN jsonb_build_object(
      'ok', true,
      'credited_seconds', 0,
      'reason', 'session_started',
      'chapter_seconds', coalesce(v_total_chapter_secs, 0)
    );
  END IF;

  v_delta := floor(extract(epoch FROM (v_now - v_sess.last_heartbeat_at)))::int;

  IF v_delta < 10 THEN
    SELECT coalesce(active_read_seconds, 0) INTO v_total_chapter_secs
    FROM public.reading WHERE user_id = p_user AND chapter_id = p_chapter;

    RETURN jsonb_build_object(
      'ok', true,
      'credited_seconds', 0,
      'reason', 'too_fast',
      'chapter_seconds', coalesce(v_total_chapter_secs, 0)
    );
  END IF;

  -- Cap single-interval credit at 45s AND never exceed elapsed global wall-clock time across tabs
  v_global_delta := CASE
    WHEN v_global_last_hb IS NULL THEN v_delta
    ELSE GREATEST(0, floor(extract(epoch FROM (v_now - v_global_last_hb)))::int)
  END;
  v_credit := LEAST(v_delta, v_global_delta, 45);

  UPDATE public.reading_time_sessions
  SET last_heartbeat_at = v_now,
      last_page = GREATEST(last_page, v_page),
      active_seconds = active_seconds + v_credit
  WHERE id = v_sess.id;

  UPDATE public.reading
  SET active_read_seconds = coalesce(active_read_seconds, 0) + v_credit,
      updated_at = v_now
  WHERE user_id = p_user AND chapter_id = p_chapter
  RETURNING active_read_seconds INTO v_total_chapter_secs;

  IF v_total_chapter_secs >= 1800 THEN
    v_unlocked := public.evaluate_achievements(p_user, 'READING');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'credited_seconds', v_credit,
    'chapter_seconds', coalesce(v_total_chapter_secs, 0),
    'unlocked', v_unlocked
  );
END;
$$;


--
-- Name: record_shard_upload_result(uuid, boolean, integer, bigint, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_shard_upload_result(p_shard_id uuid, p_success boolean, p_latency_ms integer DEFAULT 0, p_bytes bigint DEFAULT 0, p_error_code integer DEFAULT NULL::integer, p_retry_after integer DEFAULT NULL::integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  IF p_success THEN
    UPDATE public.storage_shards
    SET active_uploads = GREATEST(0, active_uploads - 1),
        recent_writes = recent_writes + 1,
        recent_bytes = recent_bytes + p_bytes,
        recent_successes = recent_successes + 1,
        latency_ms = CASE WHEN latency_ms = 0 THEN p_latency_ms ELSE (latency_ms * 4 + p_latency_ms) / 5 END,
        last_write_at = now(),
        last_success_at = now(),
        write_status = 'HEALTHY',
        cooldown_until = NULL,
        recent_failures = 0,
        updated_at = now()
    WHERE id = p_shard_id;
  ELSE
    UPDATE public.storage_shards
    SET active_uploads = GREATEST(0, active_uploads - 1),
        recent_failures = recent_failures + 1,
        last_failure_at = now(),
        write_status = CASE
          WHEN p_error_code = 429 THEN 'COOLDOWN'
          WHEN recent_failures >= 3 THEN 'DEGRADED'
          ELSE write_status
        END,
        cooldown_until = CASE
          WHEN p_error_code = 429 THEN now() + (COALESCE(p_retry_after, 15) || ' seconds')::interval
          ELSE cooldown_until
        END,
        updated_at = now()
    WHERE id = p_shard_id;
  END IF;
END;
$$;


--
-- Name: record_shard_upload_start(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_shard_upload_start(p_shard_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.storage_shards
  SET active_uploads = active_uploads + 1,
      last_selected_at = now()
  WHERE id = p_shard_id;
END;
$$;


--
-- Name: release_scan_chapter_stage_ysql(uuid, uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.release_scan_chapter_stage_ysql(p_chapter_stage_id uuid, p_actor_id uuid, p_is_global_admin boolean DEFAULT false, p_reason text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_stage public.scan_chapter_stages;
  v_workflow_stage public.scan_workflow_stages;
  v_member_role text;
  v_actor_name text := 'Membro';
  v_availability_version integer;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;

  SELECT * INTO v_stage
  FROM public.scan_chapter_stages
  WHERE id = p_chapter_stage_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAPTER_STAGE_NOT_FOUND'; END IF;

  -- A retry after the first release must not emit a second audit event or
  -- bump the availability version again.
  IF v_stage.status = 'AVAILABLE' OR v_stage.assigned_to IS NULL THEN
    RETURN jsonb_build_object(
      'success', true, 'status', v_stage.status, 'idempotent', true,
      'availability_version', v_stage.availability_version
    );
  END IF;

  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_stage.scan_id AND user_id = p_actor_id;
  IF v_member_role IS NULL AND NOT p_is_global_admin THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED';
  END IF;
  IF v_stage.assigned_to IS DISTINCT FROM p_actor_id
     AND v_member_role NOT IN ('OWNER', 'ADMIN')
     AND NOT p_is_global_admin THEN
    RAISE EXCEPTION 'STAGE_RELEASE_FORBIDDEN';
  END IF;

  SELECT * INTO v_workflow_stage
  FROM public.scan_workflow_stages
  WHERE id = v_stage.stage_id AND scan_id = v_stage.scan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'WORKFLOW_STAGE_NOT_FOUND'; END IF;

  v_availability_version := COALESCE(v_stage.availability_version, 1) + 1;
  UPDATE public.scan_chapter_stages
  SET status = 'AVAILABLE',
      previous_assigned_to = assigned_to,
      assigned_to = NULL,
      claimed_at = NULL,
      availability_version = v_availability_version,
      availability_reason = 'returned_to_queue',
      notified_available = false,
      last_activity_at = now(),
      updated_at = now()
  WHERE id = v_stage.id;

  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name
  FROM public.members WHERE id = p_actor_id;
  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, stage_slug, event_type,
    user_id, user_name, details
  ) VALUES (
    v_stage.scan_id, COALESCE(v_stage.production_chapter_id, v_stage.chapter_id),
    v_stage.stage_id, v_workflow_stage.slug, 'RELEASED', p_actor_id,
    COALESCE(v_actor_name, 'Membro'),
    jsonb_build_object('reason', NULLIF(trim(COALESCE(p_reason, '')), ''),
      'previous_assignee', v_stage.assigned_to,
      'availability_version', v_availability_version)
  );

  RETURN jsonb_build_object(
    'success', true, 'status', 'AVAILABLE',
    'availability_version', v_availability_version
  );
END;
$$;


--
-- Name: release_scan_task_ysql(uuid, uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.release_scan_task_ysql(p_task_id uuid, p_actor_id uuid, p_is_global_admin boolean DEFAULT false, p_reason text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_task public.scan_tasks;
  v_member_role text;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;

  SELECT * INTO v_task FROM public.scan_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TASK_NOT_FOUND'; END IF;

  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_task.scan_id AND user_id = p_actor_id;
  IF v_member_role IS NULL AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED';
  END IF;
  IF v_task.status IN ('DONE', 'CANCELLED') THEN RAISE EXCEPTION 'TASK_NOT_RELEASABLE'; END IF;
  IF v_task.assigned_to IS NULL AND v_task.status = 'TODO' THEN
    RETURN jsonb_build_object('success', true, 'task_id', v_task.id, 'idempotent', true);
  END IF;
  IF v_task.assigned_to IS DISTINCT FROM p_actor_id
     AND v_member_role NOT IN ('OWNER', 'ADMIN')
     AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'TASK_RELEASE_FORBIDDEN';
  END IF;

  UPDATE public.scan_tasks
  SET assigned_to = NULL, status = 'TODO', updated_at = now()
  WHERE id = v_task.id;
  INSERT INTO public.scan_activity (scan_id, user_id, action, details)
  VALUES (v_task.scan_id, p_actor_id, 'TASK_RELEASED', jsonb_build_object(
    'task_id', v_task.id, 'title', v_task.title,
    'reason', NULLIF(trim(COALESCE(p_reason, '')), '')
  ));

  RETURN jsonb_build_object('success', true, 'task_id', v_task.id, 'idempotent', false);
END;
$$;


--
-- Name: report_scan_comment_ysql(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.report_scan_comment_ysql(p_comment_id uuid, p_actor_id uuid, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_report_id uuid;
  v_clean_reason text := trim(COALESCE(p_reason, ''));
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  IF length(v_clean_reason) NOT BETWEEN 2 AND 500 THEN RAISE EXCEPTION 'COMMENT_REPORT_REASON_INVALID'; END IF;
  PERFORM 1 FROM public.scan_comments WHERE id = p_comment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMMENT_NOT_FOUND'; END IF;
  INSERT INTO public.scan_comment_reports (comment_id, user_id, reason)
  VALUES (p_comment_id, p_actor_id, v_clean_reason)
  RETURNING id INTO v_report_id;
  RETURN jsonb_build_object('success', true, 'report_id', v_report_id);
END;
$$;


--
-- Name: requeue_chapter_email(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.requeue_chapter_email(p_id uuid, p_reason text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF p_reason IS NULL OR length(trim(p_reason)) = 0 OR length(p_reason) > 120 THEN
    RETURN false;
  END IF;

  UPDATE public.notifications
     SET email_state = 'PENDING',
         email_attempts = 0,
         email_next_attempt_at = now(),
         email_last_error = left('MANUAL:' || p_reason || '|prev:' || COALESCE(email_last_error, ''), 500)
   WHERE id = p_id
     AND type IN ('NEW_CHAPTER','BULK_CHAPTERS')
     AND email_state IN ('FAILED','NO_ADDRESS');

  RETURN FOUND;
END;
$$;


--
-- Name: reserve_media(uuid, uuid, text, text, integer, integer, integer, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reserve_media(p_id uuid, p_user uuid, p_provider text, p_mime text, p_width integer, p_height integer, p_bytes integer, p_sha256 text, p_purpose text DEFAULT 'editorial'::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  -- Authorization check: allow ADMIN, STAFF_SITE, legacy EDITOR, or specialized media purposes
  IF NOT EXISTS (
    SELECT 1 FROM public.access_roles a
    JOIN auth.users u ON u.id = a.user_id
    WHERE a.user_id = p_user
      AND NOT a.suspended
      AND u.email_confirmed_at IS NOT NULL
      AND (
        a.role IN ('ADMIN', 'STAFF_SITE', 'EDITOR')
        OR p_purpose IN ('avatar', 'banner', 'profile_banner', 'comment_banner', 'comment_media', 'comment_attachment')
        OR (
          p_purpose IN ('scan_logo', 'scan_banner', 'scan_chapter')
          AND EXISTS (
            SELECT 1 FROM public.scan_members sm
            WHERE sm.user_id = p_user
              AND COALESCE(sm.hidden_by_admin, false) = false
              AND sm.role IN ('OWNER', 'ADMIN', 'UPLOADER')
          )
        )
      )
  ) THEN
    RAISE EXCEPTION 'Upload não autorizado' USING errcode = '42501';
  END IF;

  -- IN-FLIGHT CONCURRENCY LOCK (throttles concurrent spam within a 15-second window)
  IF p_purpose IN ('avatar', 'banner', 'profile_banner', 'comment_banner', 'comment_media', 'comment_attachment') THEN
    IF (
      SELECT count(*) FROM public.media
      WHERE created_by = p_user
        AND storage_ready = false
        AND created_at > now() - interval '15 seconds'
    ) >= 5 THEN
      RAISE EXCEPTION 'Upload em andamento. Aguarde alguns instantes antes de enviar novamente.';
    END IF;
  END IF;

  -- Clean up stale unready reservations older than 5 minutes for this user
  DELETE FROM public.media
  WHERE created_by = p_user
    AND storage_ready = false
    AND created_at < now() - interval '5 minutes';

  INSERT INTO public.media(
    id, provider, provider_key, mime, width, height, bytes, sha256, created_by, storage_ready, purpose
  ) VALUES (
    p_id, p_provider, p_id::text, p_mime, p_width, p_height, p_bytes, p_sha256, p_user, false, p_purpose
  );
END;
$$;


--
-- Name: return_scan_chapter_stage_ysql(uuid, uuid, boolean, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.return_scan_chapter_stage_ysql(p_source_stage_id uuid, p_actor_id uuid, p_is_global_admin boolean, p_target_stage_slug text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_source public.scan_chapter_stages;
  v_source_workflow public.scan_workflow_stages;
  v_target public.scan_chapter_stages;
  v_target_workflow public.scan_workflow_stages;
  v_member_role text;
  v_actor_name text := 'Membro';
  v_availability_version integer;
  v_chapter_id uuid;
  v_has_source_position boolean := false;
  v_devolved_stage public.scan_chapter_stages;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED' USING ERRCODE = '42501'; END IF;
  IF length(trim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'REWORK_REASON_REQUIRED' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_source FROM public.scan_chapter_stages WHERE id = p_source_stage_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAPTER_STAGE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_source_workflow FROM public.scan_workflow_stages WHERE id = v_source.stage_id;

  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_source.scan_id AND user_id = p_actor_id AND COALESCE(hidden_by_admin, false) = false;

  IF v_member_role IS NULL AND NOT COALESCE(p_is_global_admin, false) THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(v_member_role, '') NOT IN ('OWNER', 'ADMIN') AND NOT COALESCE(p_is_global_admin, false) THEN
    IF v_source.assigned_to IS DISTINCT FROM p_actor_id THEN
      IF v_source_workflow.allowed_position_ids IS NOT NULL AND array_length(v_source_workflow.allowed_position_ids, 1) > 0 THEN
        SELECT EXISTS (
          SELECT 1 FROM public.scan_member_positions smp
          WHERE smp.scan_id = v_source.scan_id AND smp.user_id = p_actor_id
            AND COALESCE(smp.hidden_by_admin, false) = false
            AND smp.position_id = ANY(v_source_workflow.allowed_position_ids)
        ) INTO v_has_source_position;
      END IF;
      IF NOT v_has_source_position THEN
        RAISE EXCEPTION 'STAGE_RETURN_FORBIDDEN' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  v_chapter_id := COALESCE(v_source.production_chapter_id, v_source.chapter_id);

  SELECT chapter_stage.* INTO v_target
  FROM public.scan_chapter_stages chapter_stage
  JOIN public.scan_workflow_stages workflow_stage ON workflow_stage.id = chapter_stage.stage_id
  WHERE chapter_stage.scan_id = v_source.scan_id
    AND COALESCE(chapter_stage.production_chapter_id, chapter_stage.chapter_id) = v_chapter_id
    AND (
      workflow_stage.slug = p_target_stage_slug
      OR (p_target_stage_slug = 'clean' AND workflow_stage.slug = 'clean_redraw')
      OR (p_target_stage_slug = 'clean_redraw' AND workflow_stage.slug = 'clean')
      OR (p_target_stage_slug = 'revisao' AND workflow_stage.slug = 'revisor_qc')
      OR (p_target_stage_slug = 'revisor_qc' AND workflow_stage.slug = 'revisao')
      OR (p_target_stage_slug = 'typesetter' AND workflow_stage.slug = 'typeset')
    )
  FOR UPDATE OF chapter_stage;
  IF NOT FOUND THEN RAISE EXCEPTION 'REWORK_TARGET_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_target_workflow
  FROM public.scan_workflow_stages
  WHERE id = v_target.stage_id AND scan_id = v_source.scan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'WORKFLOW_STAGE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  v_availability_version := COALESCE(v_target.availability_version, 1) + 1;
  UPDATE public.scan_chapter_stages
  SET status = 'REWORK',
      rejection_reason = trim(p_reason),
      return_to_stage_id = v_source.id,
      previous_assigned_to = assigned_to,
      assigned_to = NULL,
      claimed_at = NULL,
      due_at = NULL,
      original_due_at = NULL,
      completed_at = NULL,
      completed_by = NULL,
      availability_version = v_availability_version,
      availability_reason = 'rework',
      notified_available = false,
      last_activity_at = now(),
      updated_at = now()
  WHERE id = v_target.id;

  -- Mark target current files as stale (preserve history!) only if explicitly returned for fix,
  -- while invalidating editorial conference & downstream stages
  IF v_source.id <> v_target.id THEN
    UPDATE public.scan_chapter_stages
    SET status = 'BLOCKED',
        assigned_to = NULL,
        claimed_at = NULL,
        due_at = NULL,
        original_due_at = NULL,
        completed_at = NULL,
        completed_by = NULL,
        availability_reason = 'rework_returned_upstream',
        last_activity_at = now(),
        updated_at = now()
    WHERE id = v_source.id;

    UPDATE public.scan_production_files
    SET is_stale = true,
        stale_reason = 'Etapa devolvida para correção a montante.'
    WHERE production_chapter_id = v_chapter_id
      AND stage_id = v_source.stage_id
      AND is_current = true;
  END IF;

  UPDATE public.scan_production_chapters
  SET checklist_state = COALESCE(checklist_state, '{}'::jsonb) - 'editorial_conference',
      updated_at = now()
  WHERE id = v_chapter_id;

  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name
  FROM public.members WHERE id = p_actor_id;

  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, stage_slug, event_type,
    user_id, user_name, details
  ) VALUES (
    v_source.scan_id, v_chapter_id, v_target.stage_id, v_target_workflow.slug,
    'REWORK_REQUESTED', p_actor_id, COALESCE(v_actor_name, 'Membro'),
    jsonb_build_object(
      'reason', trim(p_reason),
      'source_stage_id', v_source.id,
      'source_stage_slug', COALESCE(v_source_workflow.slug, ''),
      'target_stage_slug', v_target_workflow.slug,
      'availability_version', v_availability_version
    )
  );

  PERFORM public.reconcile_scan_chapter_dependencies_ysql(v_chapter_id);

  -- Update current_stage_slug on production chapter
  SELECT * INTO v_devolved_stage FROM public.scan_chapter_stages WHERE id = v_target.id;
  UPDATE public.scan_production_chapters
  SET current_stage_slug = v_target_workflow.slug,
      status = CASE WHEN status = 'PUBLISHED' THEN 'PUBLISHED' ELSE 'IN_PRODUCTION' END,
      updated_at = now()
  WHERE id = v_chapter_id;

  RETURN jsonb_build_object(
    'success', true,
    'status', 'REWORK',
    'target_stage_id', v_target.id,
    'target_stage_slug', v_target_workflow.slug,
    'availability_version', v_availability_version
  );
END;
$$;


--
-- Name: review_scan_application_ysql(uuid, uuid, boolean, text, text, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.review_scan_application_ysql(p_application_id uuid, p_actor_id uuid, p_is_global_editor boolean, p_action text, p_notes text DEFAULT NULL::text, p_add_to_team boolean DEFAULT false, p_initial_role text DEFAULT 'MEMBER'::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_application public.scan_applications;
  v_position_name text;
  v_status text;
  v_applicant_name text := 'Membro';
  v_scan_name text := 'Scan';
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  SELECT a.* INTO v_application
  FROM public.scan_applications a
  WHERE a.id = p_application_id
  FOR UPDATE OF a;
  IF NOT FOUND THEN RAISE EXCEPTION 'APPLICATION_NOT_FOUND'; END IF;
  SELECT name INTO v_position_name FROM public.scan_positions WHERE id = v_application.position_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'APPLICATION_POSITION_NOT_FOUND'; END IF;
  IF NOT public.can_manage_scan_recruitment_ysql(v_application.scan_id, p_actor_id, p_is_global_editor) THEN
    RAISE EXCEPTION 'APPLICATION_REVIEW_FORBIDDEN';
  END IF;
  IF p_action NOT IN ('APPROVE', 'REJECT', 'UNDER_REVIEW') THEN RAISE EXCEPTION 'APPLICATION_ACTION_INVALID'; END IF;
  IF p_action IN ('APPROVE', 'REJECT') AND v_application.status IN ('APPROVED', 'REJECTED', 'WITHDRAWN') THEN
    RAISE EXCEPTION 'APPLICATION_ALREADY_FINALIZED';
  END IF;
  IF p_initial_role NOT IN ('MEMBER', 'UPLOADER', 'ADMIN') THEN RAISE EXCEPTION 'APPLICATION_MEMBER_ROLE_INVALID'; END IF;

  v_status := CASE p_action WHEN 'APPROVE' THEN 'APPROVED' WHEN 'REJECT' THEN 'REJECTED' ELSE 'UNDER_REVIEW' END;
  UPDATE public.scan_applications
  SET status = v_status, internal_notes = COALESCE(p_notes, internal_notes),
      reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
  WHERE id = v_application.id;

  IF v_status = 'APPROVED' AND p_add_to_team THEN
    INSERT INTO public.scan_members (scan_id, user_id, role)
    VALUES (v_application.scan_id, v_application.user_id, p_initial_role)
    ON CONFLICT (scan_id, user_id) DO UPDATE
      SET role = CASE WHEN public.scan_members.role = 'OWNER' THEN 'OWNER' ELSE EXCLUDED.role END;
    INSERT INTO public.scan_member_positions (scan_id, user_id, position_id, is_primary)
    VALUES (v_application.scan_id, v_application.user_id, v_application.position_id, true)
    ON CONFLICT (scan_id, user_id, position_id) DO NOTHING;
  END IF;

  SELECT COALESCE(display_name, username, 'Membro') INTO v_applicant_name
  FROM public.members WHERE id = v_application.user_id;
  SELECT name INTO v_scan_name FROM public.scans WHERE id = v_application.scan_id;
  IF v_status = 'APPROVED' AND p_add_to_team THEN
    INSERT INTO public.scan_activity (scan_id, user_id, action, details)
    VALUES (v_application.scan_id, p_actor_id, 'MEMBER_ADDED', jsonb_build_object(
      'user_id', v_application.user_id, 'user_name', v_applicant_name,
      'role', p_initial_role, 'position_name', v_position_name
    ));
  END IF;
  INSERT INTO public.scan_activity (scan_id, user_id, action, details)
  VALUES (v_application.scan_id, p_actor_id, 'APPLICATION_STATUS', jsonb_build_object(
    'application_id', v_application.id, 'status', v_status,
    'applicant_name', v_applicant_name, 'position_name', v_position_name
  ));

  RETURN jsonb_build_object(
    'success', true, 'status', v_status,
    'added_to_team', v_status = 'APPROVED' AND p_add_to_team,
    'application_id', v_application.id, 'applicant_id', v_application.user_id,
    'scan_id', v_application.scan_id, 'scan_name', v_scan_name,
    'opening_title', (SELECT title FROM public.scan_recruitment_openings WHERE id = v_application.opening_id)
  );
END;
$$;


--
-- Name: select_optimal_storage_shard(text, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.select_optimal_storage_shard(p_pool_key text, p_chapter_id uuid DEFAULT NULL::uuid, p_scan_id uuid DEFAULT NULL::uuid) RETURNS TABLE(shard_id uuid, pool_id uuid, backend text, bot_reference text, channel_id text, display_name text, write_status text, is_overflow boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
#variable_conflict use_column
DECLARE
  v_target_pool_id uuid;
  v_overflow_pool_id uuid;
  v_allow_overflow boolean;
  v_group_id uuid;
  v_chosen_shard uuid;
  v_is_overflow boolean := false;
BEGIN
  -- 1. Resolve target pool (case-insensitive)
  SELECT sp.id, sp.overflow_allowed INTO v_target_pool_id, v_allow_overflow
  FROM public.storage_pools sp
  WHERE UPPER(sp.key) = UPPER(p_pool_key) AND sp.enabled = true;

  IF v_target_pool_id IS NULL THEN
    RAISE EXCEPTION 'Pool de armazenamento inválido ou desativado: %', p_pool_key;
  END IF;

  -- 2. Self-heal any shards whose cooldown has expired
  UPDATE public.storage_shards AS ss
  SET write_status = 'HEALTHY',
      cooldown_until = NULL,
      recent_failures = 0,
      updated_at = now()
  WHERE ss.write_status = 'COOLDOWN'
    AND (ss.cooldown_until IS NULL OR ss.cooldown_until <= now());

  -- 3. If chapter_id provided, check if a storage shard group already exists
  IF p_chapter_id IS NOT NULL THEN
    SELECT sg.id INTO v_group_id
    FROM public.storage_shard_groups sg
    WHERE sg.pool_id = v_target_pool_id AND sg.scope_type = 'CHAPTER' AND sg.scope_id = p_chapter_id;

    IF v_group_id IS NOT NULL THEN
      SELECT s.id INTO v_chosen_shard
      FROM public.storage_shard_group_members gm
      JOIN public.storage_shards s ON s.id = gm.shard_id
      WHERE gm.group_id = v_group_id
        AND s.enabled = true
        AND (s.write_status IN ('HEALTHY', 'DEGRADED') OR (s.write_status = 'COOLDOWN' AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())))
      ORDER BY
        s.active_uploads ASC,
        (s.recent_writes * 10 + s.recent_bytes / 1048576) ASC,
        random()
      LIMIT 1;
    END IF;
  END IF;

  -- 4. If partner scan dedicated shard exists
  IF v_chosen_shard IS NULL AND p_scan_id IS NOT NULL THEN
    SELECT s.id INTO v_chosen_shard
    FROM public.storage_shards s
    WHERE s.pool_id = v_target_pool_id
      AND s.owner_scan_id = p_scan_id
      AND s.enabled = true
      AND (s.write_status IN ('HEALTHY', 'DEGRADED') OR (s.write_status = 'COOLDOWN' AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())))
    ORDER BY s.active_uploads ASC, random()
    LIMIT 1;
  END IF;

  -- 5. Standard pool selection: least loaded healthy shard in target pool
  IF v_chosen_shard IS NULL THEN
    SELECT s.id INTO v_chosen_shard
    FROM public.storage_shards s
    WHERE s.pool_id = v_target_pool_id
      AND s.enabled = true
      AND s.owner_scan_id IS NULL
      AND (s.write_status IN ('HEALTHY', 'DEGRADED') OR (s.write_status = 'COOLDOWN' AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())))
    ORDER BY
      s.active_uploads ASC,
      (s.recent_writes * 10 + s.recent_bytes / 1048576) ASC,
      random()
    LIMIT 1;
  END IF;

  -- 6. Overflow pool fallback if target pool completely saturated
  IF v_chosen_shard IS NULL AND v_allow_overflow THEN
    SELECT sp.id INTO v_overflow_pool_id
    FROM public.storage_pools sp
    WHERE UPPER(sp.key) IN ('OVERFLOW_STORAGE', 'GENERAL_OVERFLOW') AND sp.enabled = true;

    IF v_overflow_pool_id IS NOT NULL THEN
      SELECT s.id INTO v_chosen_shard
      FROM public.storage_shards s
      WHERE s.pool_id = v_overflow_pool_id
        AND s.enabled = true
        AND (s.write_status IN ('HEALTHY', 'DEGRADED') OR (s.write_status = 'COOLDOWN' AND (s.cooldown_until IS NULL OR s.cooldown_until <= now())))
      ORDER BY s.active_uploads ASC, random()
      LIMIT 1;

      IF v_chosen_shard IS NOT NULL THEN
        v_is_overflow := true;
      END IF;
    END IF;
  END IF;

  IF v_chosen_shard IS NULL THEN
    RAISE EXCEPTION 'Nenhum shard de armazenamento saudável disponível no pool [%]', p_pool_key;
  END IF;

  RETURN QUERY
  SELECT
    s.id,
    s.pool_id,
    s.backend,
    s.bot_reference,
    s.channel_id,
    s.display_name,
    s.write_status,
    v_is_overflow
  FROM public.storage_shards s
  WHERE s.id = v_chosen_shard;
END;
$$;


--
-- Name: toggle_scan_comment_like_ysql(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.toggle_scan_comment_like_ysql(p_comment_id uuid, p_actor_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_liked boolean;
  v_likes_count integer;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(p_comment_id::text || ':' || p_actor_id::text));
  PERFORM 1 FROM public.scan_comments WHERE id = p_comment_id AND removed = false;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMMENT_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.scan_comment_likes WHERE user_id = p_actor_id AND comment_id = p_comment_id) THEN
    DELETE FROM public.scan_comment_likes WHERE user_id = p_actor_id AND comment_id = p_comment_id;
    v_liked := false;
  ELSE
    INSERT INTO public.scan_comment_likes (user_id, comment_id) VALUES (p_actor_id, p_comment_id);
    v_liked := true;
  END IF;
  SELECT count(*)::integer INTO v_likes_count FROM public.scan_comment_likes WHERE comment_id = p_comment_id;
  RETURN jsonb_build_object('success', true, 'liked', v_liked, 'likes_count', v_likes_count);
END;
$$;


--
-- Name: trg_chapter_publish_notify(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trg_chapter_publish_notify() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_work_title text;
  v_work_published boolean;
  v_chapter_label text;
  v_has_pages boolean := false;
  v_follower record;
BEGIN
  -- Fire only on first transition to published_at IS NOT NULL.
  IF NEW.published_at IS NULL OR (OLD IS NOT NULL AND OLD.published_at IS NOT NULL) THEN
    RETURN NEW;
  END IF;

  -- Historical/backfill IMPORTER chapters without is_fresh_release must not spam followers.
  IF NEW.origin = 'IMPORTER' AND COALESCE(NEW.is_fresh_release, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  -- Only notify when the work itself is published and the chapter actually has pages.
  SELECT w.title, COALESCE(w.published, false)
    INTO v_work_title, v_work_published
    FROM public.works w
   WHERE w.id = NEW.work_id;

  IF NOT COALESCE(v_work_published, false) THEN
    RETURN NEW;
  END IF;

  IF to_regclass('public.pages') IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM public.pages pg WHERE pg.chapter_id = NEW.id) INTO v_has_pages;
    IF NOT v_has_pages THEN
      RETURN NEW;
    END IF;
  END IF;

  v_chapter_label := COALESCE(NULLIF(trim(NEW.display_number), ''), NEW.number::text);

  FOR v_follower IN (
    SELECT l.user_id,
           COALESCE(p.inapp_new_chapters, true) AS inapp_enabled
      FROM public.library l
      LEFT JOIN public.member_notification_preferences p ON p.user_id = l.user_id
     WHERE l.work_id = NEW.work_id
       AND (l.following = true OR l.favorite = true)
  ) LOOP
    IF COALESCE(v_follower.inapp_enabled, true) THEN
      INSERT INTO public.notifications (
        user_id,
        kind,
        type,
        title,
        body,
        href,
        context,
        entity_type,
        entity_id,
        priority,
        dedupe_key
      ) VALUES (
        v_follower.user_id,
        'new_chapter',
        'NEW_CHAPTER',
        'Novo capítulo de ' || COALESCE(v_work_title, 'Obra') || ': #' || v_chapter_label,
        'O capítulo #' || v_chapter_label || ' de ' || COALESCE(v_work_title, 'Obra') || ' acabou de ser publicado no Project Nox.',
        '/ler/' || NEW.id,
        v_work_title,
        'CHAPTER',
        NEW.id::text,
        'NORMAL',
        'chapter_pub:' || NEW.id || ':' || v_follower.user_id
      )
      ON CONFLICT (user_id, dedupe_key) DO NOTHING;
    END IF;
  END LOOP;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never block or fail chapter publication / Importer V3 on notification error.
  RETURN NEW;
END;
$$;


--
-- Name: trg_notification_derive_email(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trg_notification_derive_email() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_email text;
  v_username text;
  v_subject text;
  v_html text;
  v_idempotency_key text;
  v_badge_color text := '#b59af5';
  v_badge_bg text := 'rgba(181, 154, 245, 0.14)';
  v_badge_border text := 'rgba(181, 154, 245, 0.4)';
  v_badge_text text := 'NOTIFICAÇÃO';
  v_cta_label text := 'Acessar no Project Nox';
  v_url text;
  v_priority text := 'NORMAL';
BEGIN
  -- Scoped chapter types are owned by the relay; the legacy queue must not see them.
  IF NEW.type IN ('NEW_CHAPTER','BULK_CHAPTERS') THEN
    RETURN NEW;
  END IF;

  -- A. Obter e-mail do destinatário via auth.users
  SELECT email INTO v_email
  FROM auth.users
  WHERE id = NEW.user_id;

  IF v_email IS NULL OR length(trim(v_email)) = 0 THEN
    RETURN NEW;
  END IF;

  -- B. Obter nome do usuário
  SELECT COALESCE(display_name, username, 'Membro') INTO v_username
  FROM public.members
  WHERE id = NEW.user_id;

  -- Legacy notifications may omit type/title; use a non-null generic subject.
  v_username := COALESCE(v_username, 'Membro');
  v_subject := '[Project Nox] ' || COALESCE(NULLIF(NEW.title, ''), 'Nova notificação');

  -- C. Chave de idempotência estrita derivada do notification_id
  v_idempotency_key := 'email:notif:' || NEW.id;

  -- D. Mapear template e prioridade por tipo de notificação
  IF NEW.kind = 'pipeline_stage_available' OR NEW.type IN ('TASK_ASSIGNED', 'STAGE_READY', 'QC_ISSUE', 'REWORK', 'MENTION', 'ROLE_MENTION', 'TICKET_SCAN_APPLICATION', 'TICKET_MODERATION') THEN
    v_priority := 'HIGH';
  ELSIF NEW.type IN ('BULK_CHAPTERS', 'TEST') THEN
    v_priority := 'LOW';
  ELSE
    v_priority := COALESCE(NEW.priority, 'NORMAL');
    IF v_priority NOT IN ('HIGH', 'NORMAL', 'LOW') THEN
      v_priority := 'NORMAL';
    END IF;
  END IF;

  IF NEW.kind = 'pipeline_stage_available' THEN
    IF NEW.title ILIKE '%retrabalho%' THEN
      v_badge_color := '#ef4444';
      v_badge_bg := 'rgba(239, 68, 68, 0.14)';
      v_badge_border := 'rgba(239, 68, 68, 0.4)';
      v_badge_text := 'RETRABALHO SOLICITADO';
    ELSIF NEW.title ILIKE '%fila%' THEN
      v_badge_color := '#f59e0b';
      v_badge_bg := 'rgba(245, 158, 11, 0.14)';
      v_badge_border := 'rgba(245, 158, 11, 0.4)';
      v_badge_text := 'FILA DE PRODUÇÃO';
    ELSIF NEW.title ILIKE '%aprovação%' OR NEW.title ILIKE '%pré aprovado%' THEN
      v_badge_color := '#10b981';
      v_badge_bg := 'rgba(16, 185, 129, 0.14)';
      v_badge_border := 'rgba(16, 185, 129, 0.4)';
      v_badge_text := 'PRÉ-APROVADO';
    ELSE
      v_badge_color := '#6366f1';
      v_badge_bg := 'rgba(99, 102, 241, 0.14)';
      v_badge_border := 'rgba(99, 102, 241, 0.4)';
      v_badge_text := 'ETAPA DO PIPELINE';
    END IF;
    v_subject := '[Scan] ' || COALESCE(NEW.title, 'Etapa disponível no Pipeline');
    v_cta_label := 'Reivindicar Etapa no Pipeline';
  ELSIF NEW.type = 'LEVEL_UP' THEN
    v_badge_color := '#eab308';
    v_badge_bg := 'rgba(234, 179, 8, 0.14)';
    v_badge_border := 'rgba(234, 179, 8, 0.4)';
    v_badge_text := 'LEVEL UP!';
    v_subject := 'Parabéns! ' || COALESCE(NEW.title, 'Você alcançou um novo nível no Project Nox!');
    v_cta_label := 'Ver Meu Perfil e Recompensas';
  ELSIF NEW.type = 'ACHIEVEMENT' THEN
    v_badge_color := '#f59e0b';
    v_badge_bg := 'rgba(245, 158, 11, 0.14)';
    v_badge_border := 'rgba(245, 158, 11, 0.4)';
    v_badge_text := 'CONQUISTA DESBLOQUEADA';
    v_subject := 'Nova conquista: ' || COALESCE(NEW.title, 'Conquista Nox');
    v_cta_label := 'Ver Minhas Conquistas';
  ELSIF NEW.type = 'NEW_CHAPTER' OR NEW.type = 'CHAPTER_PUBLISHED' THEN
    v_badge_color := '#10b981';
    v_badge_bg := 'rgba(16, 185, 129, 0.14)';
    v_badge_border := 'rgba(16, 185, 129, 0.4)';
    v_badge_text := 'NOVO CAPÍTULO';
    v_subject := 'Novo capítulo disponível: ' || COALESCE(NEW.title, 'Novo capítulo');
    v_cta_label := 'Ler Capítulo Agora';
  ELSIF NEW.type = 'MENTION' OR NEW.type = 'ROLE_MENTION' THEN
    v_badge_color := '#818cf8';
    v_badge_bg := 'rgba(129, 140, 248, 0.14)';
    v_badge_border := 'rgba(129, 140, 248, 0.4)';
    v_badge_text := CASE WHEN NEW.type = 'ROLE_MENTION' THEN 'MENÇÃO DE CARGO' ELSE 'MENÇÃO DIRETA' END;
    v_subject := 'Você recebeu uma menção no Project Nox';
    v_cta_label := 'Ver Mensagem na Plataforma';
  ELSIF NEW.type = 'REPLY_CHAT' OR NEW.type = 'REPLY_COMMENT' THEN
    v_badge_color := '#38bdf8';
    v_badge_bg := 'rgba(56, 189, 248, 0.14)';
    v_badge_border := 'rgba(56, 189, 248, 0.4)';
    v_badge_text := CASE WHEN NEW.type = 'REPLY_CHAT' THEN 'RESPOSTA NO CHAT' ELSE 'RESPOSTA EM COMENTÁRIO' END;
    v_subject := 'Nova resposta para você no Project Nox';
    v_cta_label := 'Ver Resposta';
  ELSIF NEW.type IN ('TASK_ASSIGNED', 'STAGE_READY', 'QC_ISSUE', 'REWORK') THEN
    v_badge_color := CASE WHEN NEW.type IN ('QC_ISSUE', 'REWORK') THEN '#ef4444' ELSE '#8b5cf6' END;
    v_badge_bg := CASE WHEN NEW.type IN ('QC_ISSUE', 'REWORK') THEN 'rgba(239, 68, 68, 0.14)' ELSE 'rgba(139, 92, 246, 0.14)' END;
    v_badge_border := CASE WHEN NEW.type IN ('QC_ISSUE', 'REWORK') THEN 'rgba(239, 68, 68, 0.4)' ELSE 'rgba(139, 92, 246, 0.4)' END;
    v_badge_text := CASE WHEN NEW.type = 'REWORK' THEN 'RETRABALHO SOLICITADO' WHEN NEW.type = 'QC_ISSUE' THEN 'QC PENDENTE' ELSE 'TAREFA DE PRODUÇÃO' END;
    v_subject := '[Scan] ' || COALESCE(NEW.title, 'Atualização de Produção');
    v_cta_label := 'Abrir Tarefa no Painel da Scan';
  ELSIF NEW.type IN ('APPLICATION', 'APPLICATION_UPDATE') THEN
    v_badge_color := '#ec4899';
    v_badge_bg := 'rgba(236, 72, 153, 0.14)';
    v_badge_border := 'rgba(236, 72, 153, 0.4)';
    v_badge_text := 'RECRUTAMENTO DE SCAN';
    v_subject := '[Scan] ' || COALESCE(NEW.title, 'Candidatura de Membro');
    v_cta_label := 'Ver Candidatura na Scan';
  ELSIF NEW.type = 'TICKET_SCAN_APPLICATION' THEN
    v_badge_color := '#dfc28d';
    v_badge_bg := 'rgba(223, 194, 141, 0.14)';
    v_badge_border := 'rgba(223, 194, 141, 0.45)';
    v_badge_text := 'INSCRIÇÃO DE SCAN';
    v_subject := '[Project Nox] Nova Parceria de Scan: ' || COALESCE(NEW.context, NEW.title);
    v_cta_label := 'Revisar Inscrição no Painel';
  ELSIF NEW.type = 'TICKET_REPORT' THEN
    v_badge_color := '#f59e0b';
    v_badge_bg := 'rgba(245, 158, 11, 0.14)';
    v_badge_border := 'rgba(245, 158, 11, 0.4)';
    v_badge_text := 'RELATÓRIO DE CONTEÚDO';
    v_subject := '[Project Nox] Relatório de Conteúdo: ' || COALESCE(NEW.context, NEW.title);
    v_cta_label := 'Verificar Relatório no Painel';
  ELSIF NEW.type = 'TICKET_MODERATION' THEN
    v_badge_color := '#ef4444';
    v_badge_bg := 'rgba(239, 68, 68, 0.14)';
    v_badge_border := 'rgba(239, 68, 68, 0.4)';
    v_badge_text := 'OCORRÊNCIA DE MODERAÇÃO';
    v_subject := '[Project Nox] Moderação de Conteúdo: ' || COALESCE(NEW.context, NEW.title);
    v_cta_label := 'Analisar Ocorrência no Painel';
  END IF;

  v_url := 'https://manga.project-nox-awerkori.workers.dev' || COALESCE(NEW.href, '/notificacoes');

  -- E. Gerar HTML do e-mail com layout unificado, PROJECT (dourado) e NOX (roxo) perfeitamente centralizados
  v_html := '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>'
    || '<body style="margin:0;padding:0;background-color:#07080d;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#f4f1f8;-webkit-font-smoothing:antialiased;">'
    || '<table width="100%" cellspacing="0" cellpadding="0" style="background-color:#07080d;min-height:100vh;padding:36px 12px;"><tr><td align="center" style="padding:0;">'
    || '<table width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#0f111a;border:1px solid #23273a;border-radius:16px;overflow:hidden;box-shadow:0 20px 48px rgba(0,0,0,0.7);">'
    -- Header centralizado
    || '<tr><td style="padding:32px 28px 24px 28px;background:linear-gradient(180deg,rgba(139,92,246,0.12) 0%,rgba(15,17,26,0.8) 100%);border-bottom:1px solid #1f2334;text-align:center;">'
    || '<table role="presentation" cellspacing="0" cellpadding="0" align="center" style="margin:0 auto;text-align:center;"><tr><td align="center" style="text-align:center;">'
    || '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;font-size:13px;font-weight:800;letter-spacing:0.26em;color:#dfc28d;text-transform:uppercase;line-height:1.1;margin:0 auto;padding-left:0.26em;text-align:center;">PROJECT</div>'
    || '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;font-size:24px;font-weight:900;letter-spacing:0.22em;color:#b59af5;text-transform:uppercase;line-height:1.1;margin:4px auto 0 auto;padding-left:0.22em;text-align:center;">NOX</div>'
    || '</td></tr></table>'
    -- Badge centralizada abaixo do logo
    || '<table role="presentation" cellspacing="0" cellpadding="0" align="center" style="margin:16px auto 0 auto;text-align:center;"><tr>'
    || '<td align="center" style="background-color:' || v_badge_bg || ';border:1px solid ' || v_badge_border || ';border-radius:9999px;padding:6px 18px;text-align:center;">'
    || '<span style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;font-size:11px;font-weight:800;color:' || v_badge_color || ';text-transform:uppercase;letter-spacing:0.08em;display:inline-block;line-height:1.2;">' || v_badge_text || '</span>'
    || '</td></tr></table>'
    || '</td></tr>'
    -- Body
    || '<tr><td style="padding:32px 36px 36px 36px;">'
    || '<p style="margin:0 0 16px 0;font-size:15px;color:#9e9aa8;line-height:1.5;">Olá, <strong style="color:#ffffff;">' || public.fn_html_escape(v_username) || '</strong>,</p>'
    || '<h1 style="margin:0 0 16px 0;font-size:21px;font-weight:800;color:#ffffff;line-height:1.35;letter-spacing:-0.01em;">' || public.fn_html_escape(COALESCE(NEW.title, 'Notificação')) || '</h1>'
    || CASE WHEN NEW.context IS NOT NULL AND length(trim(NEW.context)) > 0 THEN '<div style="margin:0 0 18px 0;display:inline-block;background:#151827;border:1px solid rgba(181,154,245,0.25);padding:5px 12px;border-radius:6px;font-size:12px;color:#c4b5fd;font-weight:700;">' || public.fn_html_escape(NEW.context) || '</div>' ELSE '' END
    || '<div style="background-color:#131624;border:1px solid #23273a;border-left:3px solid ' || v_badge_color || ';border-radius:8px;padding:18px 20px;margin:16px 0 24px 0;color:#d5d0e2;font-size:14.5px;line-height:1.65;">'
    || public.fn_html_escape(COALESCE(NEW.body, 'Você possui uma nova atualização.'))
    || '</div>'
    -- CTA Button
    || '<table role="presentation" cellspacing="0" cellpadding="0" align="center" style="margin:28px auto 8px auto;"><tr>'
    || '<td align="center" style="border-radius:10px;background-color:#7c3aed;">'
    || '<a href="' || public.fn_html_escape(v_url) || '" target="_blank" style="display:inline-block;padding:14px 34px;font-size:14.5px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;background:linear-gradient(135deg,#8b5cf6 0%,#6d28d9 100%);border:1px solid #9061f9;letter-spacing:0.02em;text-align:center;box-shadow:0 4px 14px rgba(124,58,237,0.35);">'
    || v_cta_label || ' &rarr;</a>'
    || '</td></tr></table>'
    -- Fallback link
    || '<div style="margin:28px 0 0 0;padding-top:20px;border-top:1px solid #1c2030;">'
    || '<p style="margin:0 0 8px 0;font-size:12px;color:#787484;line-height:1.5;text-align:center;">Se o botão acima não abrir, copie e cole o link no seu navegador:</p>'
    || '<div style="background:#090a10;border:1px solid #1c2030;border-radius:6px;padding:10px 14px;font-size:11px;color:#b59af5;font-family:monospace;word-break:break-all;text-align:center;line-height:1.45;">' || public.fn_html_escape(v_url) || '</div>'
    || '</div>'
    || '</td></tr>'
    -- Footer
    || '<tr><td style="padding:22px 32px;background-color:#0b0c13;border-top:1px solid #1a1c2b;font-size:12px;color:#6f6b7c;text-align:center;line-height:1.6;">'
    || '<p style="margin:0 0 4px 0;">Histórias que nascem nas sombras e conquistam a noite.</p>'
    || '<p style="margin:0;font-size:11px;color:#4b4756;">Project Nox &bull; manga.project-nox-awerkori.workers.dev</p>'
    || '</td></tr></table></td></tr></table></body></html>';

  -- F. Inserir na outbox (idempotência absoluta por idempotency_key e prioridade associada)
  INSERT INTO public.scan_email_outbox (
    notification_id,
    scan_id,
    recipient_user_id,
    recipient_email,
    subject,
    html_body,
    status,
    delivery_status,
    priority,
    idempotency_key,
    attempts
  ) VALUES (
    NEW.id,
    NEW.scan_id,
    NEW.user_id,
    v_email,
    v_subject,
    v_html,
    'PENDING',
    'QUEUED',
    v_priority,
    v_idempotency_key,
    0
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN NEW;
END;
$$;


--
-- Name: unpublish_scan_production_chapter_ysql(uuid, uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.unpublish_scan_production_chapter_ysql(p_production_chapter_id uuid, p_actor_id uuid, p_is_global_admin boolean DEFAULT false, p_reason text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE c public.scan_production_chapters; r text;
BEGIN
  SELECT * INTO c FROM public.scan_production_chapters WHERE id = p_production_chapter_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTION_CHAPTER_NOT_FOUND'; END IF;
  SELECT role INTO r FROM public.scan_members WHERE scan_id = c.scan_id AND user_id = p_actor_id;
  IF NOT COALESCE(p_is_global_admin, false) AND r NOT IN ('OWNER','ADMIN') THEN RAISE EXCEPTION 'UNPUBLISH_FORBIDDEN'; END IF;
  UPDATE public.scan_production_chapters SET status = 'UNPUBLISHED', updated_at = now() WHERE id = c.id;
  IF c.target_chapter_id IS NOT NULL THEN UPDATE public.chapters SET published_at = NULL WHERE id = c.target_chapter_id; END IF;
  INSERT INTO public.scan_chapter_timeline (scan_id, production_chapter_id, event_type, user_id, details)
  VALUES (c.scan_id, c.id, 'UNPUBLISHED', p_actor_id, jsonb_build_object('reason', p_reason));
  RETURN jsonb_build_object('success', true, 'status', 'UNPUBLISHED');
END;
$$;


--
-- Name: update_scan_chapter_stage_notes_ysql(uuid, uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_scan_chapter_stage_notes_ysql(p_chapter_stage_id uuid, p_actor_id uuid, p_is_global_admin boolean, p_notes text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_stage public.scan_chapter_stages;
  v_member_role text;
  v_actor_name text := 'Membro';
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED'; END IF;

  SELECT * INTO v_stage FROM public.scan_chapter_stages WHERE id = p_chapter_stage_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAPTER_STAGE_NOT_FOUND'; END IF;

  SELECT role INTO v_member_role FROM public.scan_members WHERE scan_id = v_stage.scan_id AND user_id = p_actor_id;
  IF v_member_role IS NULL AND NOT p_is_global_admin THEN
    RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED';
  END IF;

  IF v_stage.assigned_to IS DISTINCT FROM p_actor_id AND v_member_role NOT IN ('OWNER', 'ADMIN') AND NOT p_is_global_admin THEN
    RAISE EXCEPTION 'NOTE_UPDATE_FORBIDDEN';
  END IF;

  UPDATE public.scan_chapter_stages
  SET notes = trim(COALESCE(p_notes, '')),
      last_activity_at = now(),
      updated_at = now()
  WHERE id = v_stage.id;

  SELECT COALESCE(display_name, username, 'Membro') INTO v_actor_name FROM public.members WHERE id = p_actor_id;

  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, stage_slug, event_type, user_id, user_name, details
  ) VALUES (
    v_stage.scan_id, COALESCE(v_stage.production_chapter_id, v_stage.chapter_id),
    v_stage.stage_id, NULL, 'NOTE_UPDATED', p_actor_id, v_actor_name,
    jsonb_build_object('notes', trim(COALESCE(p_notes, '')))
  );

  RETURN jsonb_build_object('success', true, 'notes', trim(COALESCE(p_notes, '')));
END;
$$;


--
-- Name: update_work_latest_chapter(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_work_latest_chapter() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (TG_OP = 'INSERT') THEN
    IF NEW.published_at IS NOT NULL THEN
      UPDATE public.works
      SET latest_chapter_published_at = CASE 
            WHEN latest_chapter_published_at IS NULL THEN NEW.published_at
            ELSE GREATEST(latest_chapter_published_at, NEW.published_at)
          END
      WHERE id = NEW.work_id;
    END IF;
  ELSIF (TG_OP = 'UPDATE') THEN
    IF NEW.published_at IS DISTINCT FROM OLD.published_at THEN
      IF NEW.published_at IS NOT NULL THEN
        UPDATE public.works
        SET latest_chapter_published_at = CASE 
              WHEN latest_chapter_published_at IS NULL THEN NEW.published_at
              ELSE GREATEST(latest_chapter_published_at, NEW.published_at)
            END
        WHERE id = NEW.work_id;
      ELSIF NEW.published_at IS NULL THEN
        UPDATE public.works
        SET latest_chapter_published_at = (
          SELECT MAX(published_at)
          FROM public.chapters
          WHERE work_id = NEW.work_id AND published_at IS NOT NULL
        )
        WHERE id = NEW.work_id;
      END IF;
    END IF;
  ELSIF (TG_OP = 'DELETE') THEN
    IF OLD.published_at IS NOT NULL THEN
      UPDATE public.works
      SET latest_chapter_published_at = (
        SELECT MAX(published_at)
        FROM public.chapters
        WHERE work_id = OLD.work_id AND published_at IS NOT NULL
      )
      WHERE id = OLD.work_id;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;


--
-- Name: withdraw_scan_pipeline_file_ysql(uuid, uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.withdraw_scan_pipeline_file_ysql(p_file_id uuid, p_actor_id uuid, p_is_global_admin boolean, p_actor_name text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_file public.scan_production_files;
  v_stage public.scan_chapter_stages;
  v_workflow_stage public.scan_workflow_stages;
  v_member_role text;
  v_remaining_files boolean;
BEGIN
  SELECT * INTO v_file FROM public.scan_production_files WHERE id = p_file_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FILE_NOT_FOUND'; END IF;

  SELECT role INTO v_member_role
  FROM public.scan_members
  WHERE scan_id = v_file.scan_id AND user_id = p_actor_id;
  IF v_member_role IS NULL AND NOT p_is_global_admin THEN RAISE EXCEPTION 'SCAN_MEMBERSHIP_REQUIRED'; END IF;

  SELECT * INTO v_stage
  FROM public.scan_chapter_stages
  WHERE scan_id = v_file.scan_id
    AND stage_id = v_file.stage_id
    AND (production_chapter_id = v_file.production_chapter_id OR chapter_id = v_file.production_chapter_id)
  ORDER BY CASE WHEN production_chapter_id = v_file.production_chapter_id THEN 0 ELSE 1 END
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAPTER_STAGE_NOT_FOUND'; END IF;

  SELECT * INTO v_file FROM public.scan_production_files WHERE id = p_file_id FOR UPDATE;
  IF NOT v_file.is_current THEN
    RETURN jsonb_build_object('success', true, 'idempotent', true);
  END IF;
  IF NOT p_is_global_admin AND v_member_role NOT IN ('OWNER', 'ADMIN') AND v_file.uploaded_by IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'FILE_WITHDRAW_NOT_ALLOWED';
  END IF;

  UPDATE public.scan_production_files
  SET is_current = false,
      is_stale = true,
      stale_reason = 'Removido da entrega atual.'
  WHERE id = v_file.id;

  SELECT * INTO v_workflow_stage FROM public.scan_workflow_stages WHERE id = v_file.stage_id;
  SELECT EXISTS (
    SELECT 1 FROM public.scan_production_files
    WHERE production_chapter_id = v_file.production_chapter_id
      AND stage_id = v_file.stage_id
      AND is_current = true
  ) INTO v_remaining_files;

  IF v_stage.status = 'DONE' AND COALESCE(v_workflow_stage.requires_output, true) AND NOT v_remaining_files THEN
    UPDATE public.scan_chapter_stages
    SET status = 'REWORK', completed_at = NULL, completed_by = NULL,
        rejection_reason = 'O último arquivo atual da entrega foi removido. Envie uma nova versão antes de concluir.',
        last_activity_at = now(), updated_at = now()
    WHERE id = v_stage.id;
  ELSE
    UPDATE public.scan_chapter_stages
    SET last_activity_at = now(), updated_at = now()
    WHERE id = v_stage.id;
  END IF;

  INSERT INTO public.scan_chapter_timeline (
    scan_id, production_chapter_id, stage_id, stage_slug, event_type, user_id, user_name, details
  ) VALUES (
    v_file.scan_id, v_file.production_chapter_id, v_file.stage_id, v_file.stage_slug,
    'FILE_WITHDRAWN', p_actor_id, COALESCE(NULLIF(p_actor_name, ''), 'Membro'),
    jsonb_build_object('file_id', v_file.id, 'file_name', v_file.file_name, 'delivery_key', v_file.delivery_key)
  );

  PERFORM public.reconcile_scan_chapter_dependencies_ysql(v_file.production_chapter_id);
  RETURN jsonb_build_object('success', true, 'reopened', v_stage.status = 'DONE' AND COALESCE(v_workflow_stage.requires_output, true) AND NOT v_remaining_files);
END;
$$;


--
-- Name: work_metrics(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.work_metrics(p_work uuid) RETURNS TABLE(favorites bigint, likes bigint, readers bigint)
    LANGUAGE sql STABLE
    AS $$
     select (select count(*) from public.library where work_id=p_work and favorite),
     (select count(*) from public.likes where work_id=p_work),
     (select count(distinct r.user_id) from public.reading r join public.chapters c on c.id=r.chapter_id where c.work_id=p_work and c.published_at is not null)
     where exists(select 1 from public.works where id=p_work and published);
    $$;


--
-- Name: works_preserve_first_published(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.works_preserve_first_published() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.first_published_at IS DISTINCT FROM OLD.first_published_at THEN
    NEW.first_published_at := OLD.first_published_at;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: works_protect_adult_rating(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.works_protect_adult_rating() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  manual_downgrade boolean := (
    coalesce(NEW.metadata_provenance->'content_rating'->>'source', '') = 'manual'
    AND coalesce((NEW.metadata_provenance->'content_rating'->>'allow_downgrade')::boolean, false) = true
  );
BEGIN
  IF OLD.content_rating = 'ADULT_18'
     AND NEW.content_rating IS DISTINCT FROM 'ADULT_18'
     AND NOT manual_downgrade
  THEN
    NEW.content_rating := 'ADULT_18';
    NEW.age_rating := GREATEST(coalesce(NEW.age_rating, 18), 18);
  END IF;

  IF NOT manual_downgrade THEN
    IF NEW.content_rating = 'ADULT_18' AND coalesce(NEW.age_rating, 0) < 18 THEN
      NEW.age_rating := 18;
    END IF;
    IF coalesce(NEW.age_rating, 0) >= 18 AND NEW.content_rating IS DISTINCT FROM 'ADULT_18' THEN
      NEW.content_rating := 'ADULT_18';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: _backup_incident002_slug_chapters_20261129; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public._backup_incident002_slug_chapters_20261129 (
    id uuid,
    work_id uuid,
    number numeric(8,2),
    title text,
    published_at timestamp with time zone,
    source_id uuid,
    created_at timestamp with time zone,
    origin text,
    views_total bigint,
    is_fresh_release boolean,
    canonical_chapter_key text,
    display_number text,
    chapter_order_key text,
    chapter_kind text,
    edition text,
    language text
);


--
-- Name: _backup_incident002_slug_tasks_20261129; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public._backup_incident002_slug_tasks_20261129 (
    id uuid,
    task_type text,
    work_id uuid,
    work_key text,
    chapter_key text,
    priority smallint,
    base_priority smallint,
    state text,
    idempotency_key text,
    next_run_at timestamp with time zone,
    attempts integer,
    max_attempts integer,
    lease_owner text,
    lease_until timestamp with time zone,
    reason text,
    payload jsonb,
    checkpoint jsonb,
    monitoring boolean,
    created_at timestamp with time zone,
    updated_at timestamp with time zone
);


--
-- Name: access_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.access_roles (
    user_id uuid NOT NULL,
    role text DEFAULT 'USER'::text NOT NULL,
    suspended boolean DEFAULT false NOT NULL
);


--
-- Name: account; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    "accountId" text NOT NULL,
    "providerId" text NOT NULL,
    "userId" text NOT NULL,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamp with time zone,
    "refreshTokenExpiresAt" timestamp with time zone,
    scope text,
    password text,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: account_email_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_email_outbox (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    recipient_email text NOT NULL,
    subject text NOT NULL,
    html_body text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    idempotency_key text NOT NULL,
    scheduled_at timestamp with time zone DEFAULT now() NOT NULL,
    send_started_at timestamp with time zone,
    lease_expires_at timestamp with time zone,
    worker_id text,
    lease_version bigint DEFAULT 0 NOT NULL,
    sent_at timestamp with time zone,
    terminal_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    text_body text,
    CONSTRAINT account_email_outbox_html_body_len CHECK ((length(html_body) <= 2048)),
    CONSTRAINT account_email_outbox_last_error_len CHECK (((last_error IS NULL) OR (length(last_error) <= 300))),
    CONSTRAINT account_email_outbox_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text, 'SENT'::text, 'FAILED'::text]))),
    CONSTRAINT account_email_outbox_text_body_len CHECK (((text_body IS NULL) OR (length(text_body) <= 2048)))
);


--
-- Name: achievement_dedup_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.achievement_dedup_audit (
    retired_id text NOT NULL,
    canonical_id text NOT NULL,
    retired_at timestamp with time zone DEFAULT now() NOT NULL,
    condition_type text,
    condition_value integer,
    xp_retired integer,
    xp_canonical integer,
    reason text
);


--
-- Name: achievement_owner_cleanup_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.achievement_owner_cleanup_bak_20261128 (
    kind text,
    payload jsonb,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: achievement_unlock_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.achievement_unlock_events (
    id bigint NOT NULL,
    user_id uuid NOT NULL,
    achievement_id text NOT NULL,
    xp integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    seen_at timestamp with time zone
);


--
-- Name: achievement_unlock_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.achievement_unlock_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: achievement_unlock_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.achievement_unlock_events_id_seq OWNED BY public.achievement_unlock_events.id;


--
-- Name: achievement_user_resets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.achievement_user_resets (
    user_id uuid NOT NULL,
    reset_at timestamp with time zone DEFAULT now() NOT NULL,
    baseline jsonb DEFAULT '{}'::jsonb NOT NULL
);


--
-- Name: achievements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.achievements (
    id text NOT NULL,
    title text NOT NULL,
    description text NOT NULL,
    category text NOT NULL,
    icon text DEFAULT 'Sparkles'::text NOT NULL,
    badge_color text DEFAULT '#8b5cf6'::text NOT NULL,
    xp_reward integer DEFAULT 0 NOT NULL,
    condition_type text NOT NULL,
    condition_value integer DEFAULT 1 NOT NULL,
    is_secret boolean DEFAULT false NOT NULL,
    order_index integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    rarity text DEFAULT 'COMMON'::text NOT NULL,
    reward_item_id text,
    canonical_id text,
    retired_at timestamp with time zone
);


--
-- Name: admin_chapter_actions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_chapter_actions (
    id bigint NOT NULL,
    action text NOT NULL,
    chapter_id uuid,
    production_chapter_id uuid,
    work_id uuid,
    scan_id uuid,
    actor_id uuid,
    reason text,
    previous_state jsonb,
    result jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT admin_chapter_actions_action_check CHECK ((action = ANY (ARRAY['UNPUBLISH'::text, 'DELETE'::text])))
);


--
-- Name: admin_chapter_actions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.admin_chapter_actions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: admin_chapter_actions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.admin_chapter_actions_id_seq OWNED BY public.admin_chapter_actions.id;


--
-- Name: alias_only_campaign_rollback; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alias_only_campaign_rollback (
    campaign_id text NOT NULL,
    work_id uuid NOT NULL,
    aliases_before text[] NOT NULL,
    aliases_after text[] NOT NULL,
    added_aliases text[] NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: alias_only_work_checkpoint; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alias_only_work_checkpoint (
    work_id uuid NOT NULL,
    campaign_id text NOT NULL,
    priority_bucket smallint DEFAULT 5 NOT NULL,
    responded_sources text[] DEFAULT '{}'::text[] NOT NULL,
    confirmed_sources text[] DEFAULT '{}'::text[] NOT NULL,
    ambiguous_sources text[] DEFAULT '{}'::text[] NOT NULL,
    error_sources text[] DEFAULT '{}'::text[] NOT NULL,
    aliases_before_count integer DEFAULT 0 NOT NULL,
    aliases_after_count integer DEFAULT 0 NOT NULL,
    aliases_added text[] DEFAULT '{}'::text[] NOT NULL,
    pt_br_added text[] DEFAULT '{}'::text[] NOT NULL,
    completed_at timestamp with time zone DEFAULT now() NOT NULL,
    next_recheck_at timestamp with time zone
);


--
-- Name: alias_only_work_source_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alias_only_work_source_state (
    work_id uuid NOT NULL,
    source text NOT NULL,
    status text NOT NULL,
    responded boolean DEFAULT false NOT NULL,
    source_work_id text,
    source_url text,
    source_primary_title text,
    discovered_aliases text[] DEFAULT '{}'::text[] NOT NULL,
    added_aliases text[] DEFAULT '{}'::text[] NOT NULL,
    pt_br_aliases_added text[] DEFAULT '{}'::text[] NOT NULL,
    confidence numeric(5,4) DEFAULT 0 NOT NULL,
    match_method text,
    match_reason text,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    attempts integer DEFAULT 1 NOT NULL,
    last_error text,
    checked_at timestamp with time zone DEFAULT now() NOT NULL,
    next_retry_at timestamp with time zone
);


--
-- Name: api_session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_session (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ip text,
    user_agent text
);


--
-- Name: settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.settings (
    key text NOT NULL,
    value text NOT NULL
);


--
-- Name: app_settings; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.app_settings AS
 SELECT key,
    value
   FROM public.settings;


--
-- Name: audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_log_id_seq
    START WITH 1000
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 100;


--
-- Name: audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_log (
    id bigint DEFAULT nextval('public.audit_log_id_seq'::regclass) NOT NULL,
    actor_id uuid,
    action text NOT NULL,
    target_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL
);


--
-- Name: auth_abuse_buckets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auth_abuse_buckets (
    scope text NOT NULL,
    subject_hash text NOT NULL,
    window_start timestamp with time zone NOT NULL,
    hits integer DEFAULT 0 NOT NULL
);


--
-- Name: bench_cpu_m04_canary; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bench_cpu_m04_canary (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    worker_id text NOT NULL,
    stage_id text NOT NULL,
    payload_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: bench_cpu_substep11_canary; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bench_cpu_substep11_canary (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    worker_id text NOT NULL,
    stage_id text NOT NULL,
    payload_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


--
-- Name: bench_io_m06_canary; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bench_io_m06_canary (
    id bigint NOT NULL,
    worker_id character varying(64) NOT NULL,
    stage_id character varying(32) NOT NULL,
    payload_hash character varying(64) NOT NULL,
    io_bytes integer DEFAULT 1024 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: bench_io_m06_canary_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.bench_io_m06_canary_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 100;


--
-- Name: bench_io_m06_canary_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.bench_io_m06_canary_id_seq OWNED BY public.bench_io_m06_canary.id;


--
-- Name: bench_ram_m05_canary; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bench_ram_m05_canary (
    id bigint NOT NULL,
    worker_id character varying(64) NOT NULL,
    stage_id character varying(32) NOT NULL,
    payload_hash character varying(64) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: bench_ram_m05_canary_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.bench_ram_m05_canary_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 100;


--
-- Name: bench_ram_m05_canary_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.bench_ram_m05_canary_id_seq OWNED BY public.bench_ram_m05_canary.id;


--
-- Name: catalog_filter_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_filter_tags (
    id uuid NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    kind text NOT NULL,
    works_count integer DEFAULT 0 NOT NULL
);


--
-- Name: catalog_metadata_recovery_checkpoints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_metadata_recovery_checkpoints (
    campaign_id text NOT NULL,
    work_id uuid NOT NULL,
    status text NOT NULL,
    outcome_class text NOT NULL,
    priority_tier smallint DEFAULT 5 NOT NULL,
    demand_score numeric(10,2) DEFAULT 0 NOT NULL,
    attempts integer DEFAULT 1 NOT NULL,
    next_retry_at timestamp with time zone,
    pending_reason text,
    consulted_sources text[] DEFAULT '{}'::text[] CONSTRAINT catalog_metadata_recovery_checkpoint_consulted_sources_not_null NOT NULL,
    blocked_sources text[] DEFAULT '{}'::text[] NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT catalog_metadata_recovery_checkpoints_status_check CHECK ((status = ANY (ARRAY['COMPLETED'::text, 'PENDING_RETRY'::text, 'AMBIGUOUS_REVIEW'::text, 'BLOCKED_BY_SOURCE'::text, 'MANUAL_PROTECTED'::text])))
);


--
-- Name: catalog_metadata_recovery_proposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_metadata_recovery_proposals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    campaign_id text NOT NULL,
    work_id uuid NOT NULL,
    field text NOT NULL,
    decision text NOT NULL,
    old_value jsonb,
    proposed_value jsonb,
    reason text NOT NULL,
    provenance_source text,
    confidence numeric(5,4) DEFAULT 0 NOT NULL,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT catalog_metadata_recovery_proposals_decision_check CHECK ((decision = ANY (ARRAY['AUTO_APPLY'::text, 'AMBIGUOUS_REVIEW'::text, 'PRESERVED_VALID'::text, 'PENDING_RECOVERY'::text, 'BLOCKED_BY_SOURCE'::text, 'MANUAL_PROTECTED'::text]))),
    CONSTRAINT catalog_metadata_recovery_proposals_field_check CHECK ((field = ANY (ARRAY['cover'::text, 'synopsis'::text, 'title'::text, 'aliases'::text, 'content_rating'::text])))
);


--
-- Name: catalog_metadata_recovery_rollback; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_metadata_recovery_rollback (
    campaign_id text NOT NULL,
    work_id uuid NOT NULL,
    old_title text NOT NULL,
    old_aliases text[] DEFAULT '{}'::text[] NOT NULL,
    old_synopsis text DEFAULT ''::text NOT NULL,
    old_description text DEFAULT ''::text NOT NULL,
    old_cover_id uuid,
    old_metadata_provenance jsonb DEFAULT '{}'::jsonb CONSTRAINT catalog_metadata_recovery_roll_old_metadata_provenance_not_null NOT NULL,
    work_updated_at_before timestamp with time zone CONSTRAINT catalog_metadata_recovery_rollb_work_updated_at_before_not_null NOT NULL,
    work_updated_at_after timestamp with time zone,
    applied_fields text[] DEFAULT '{}'::text[] NOT NULL,
    new_cover_id uuid,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    rolled_back_at timestamp with time zone
);


--
-- Name: catalog_metadata_recovery_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_metadata_recovery_runs (
    campaign_id text NOT NULL,
    mode text NOT NULL,
    status text DEFAULT 'RUNNING'::text NOT NULL,
    batch_size integer DEFAULT 25 NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    CONSTRAINT catalog_metadata_recovery_runs_mode_check CHECK ((mode = ANY (ARRAY['DRY_RUN'::text, 'APPLY'::text]))),
    CONSTRAINT catalog_metadata_recovery_runs_status_check CHECK ((status = ANY (ARRAY['RUNNING'::text, 'PAUSED'::text, 'COMPLETED'::text, 'FAILED'::text, 'ROLLED_BACK'::text])))
);


--
-- Name: catalog_metadata_recovery_tag_rollback; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_metadata_recovery_tag_rollback (
    campaign_id text NOT NULL,
    work_id uuid NOT NULL,
    added_tag_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    added_tag_names text[] DEFAULT '{}'::text[] NOT NULL,
    removed_tag_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    removed_tag_names text[] DEFAULT '{}'::text[] CONSTRAINT catalog_metadata_recovery_tag_rollba_removed_tag_names_not_null NOT NULL,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    rolled_back_at timestamp with time zone
);


--
-- Name: chapter_credit_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapter_credit_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    chapter_id uuid,
    production_chapter_id uuid,
    publication_version integer DEFAULT 1 NOT NULL,
    scan_id uuid,
    scan_name_snapshot text NOT NULL,
    scan_slug_snapshot text NOT NULL,
    stage_name text NOT NULL,
    stage_slug text NOT NULL,
    position_name text,
    user_id uuid,
    display_name_snapshot text NOT NULL,
    avatar_id_snapshot text,
    role_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: chapter_publication_blocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapter_publication_blocks (
    canonical_key text NOT NULL,
    work_id uuid,
    chapter_id uuid,
    mode text NOT NULL,
    reason text,
    blocked_by uuid,
    blocked_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chapter_publication_blocks_mode_check CHECK ((mode = ANY (ARRAY['UNPUBLISHED_FOR_REVISION'::text, 'DELETED_ADMIN'::text])))
);


--
-- Name: chapter_reactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapter_reactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    chapter_id uuid NOT NULL,
    visitor_id text NOT NULL,
    emoji text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: chapter_redirects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapter_redirects (
    old_id uuid NOT NULL,
    new_id uuid NOT NULL,
    reason text DEFAULT 'legacy_duplicate'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: chapter_scans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapter_scans (
    chapter_id uuid NOT NULL,
    scan_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: chapter_views; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapter_views (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    chapter_id uuid NOT NULL,
    work_id uuid NOT NULL,
    user_id uuid,
    anonymous_hash text,
    origin text DEFAULT 'WEB'::text NOT NULL,
    viewed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: chapter_views_dedup_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapter_views_dedup_bak_20261128 (
    id uuid,
    chapter_id uuid,
    work_id uuid,
    user_id uuid,
    anonymous_hash text,
    origin text,
    viewed_at timestamp with time zone
);


--
-- Name: chapters_admin_delete_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapters_admin_delete_bak_20261128 (
    id uuid,
    work_id uuid,
    number numeric(8,2),
    title text,
    published_at timestamp with time zone,
    source_id uuid,
    created_at timestamp with time zone,
    origin text,
    views_total bigint,
    is_fresh_release boolean,
    canonical_chapter_key text,
    display_number text,
    chapter_order_key text,
    chapter_kind text,
    edition text,
    language text,
    backed_up_at timestamp with time zone
);


--
-- Name: chapters_consolidation_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapters_consolidation_bak_20261128 (
    id uuid DEFAULT gen_random_uuid() CONSTRAINT chapters_id_not_null NOT NULL,
    work_id uuid CONSTRAINT chapters_work_id_not_null NOT NULL,
    number numeric(8,2),
    title text DEFAULT ''::text CONSTRAINT chapters_title_not_null NOT NULL,
    published_at timestamp with time zone,
    source_id uuid,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT chapters_created_at_not_null NOT NULL,
    origin text DEFAULT 'MANUAL'::text CONSTRAINT chapters_origin_not_null NOT NULL,
    views_total bigint DEFAULT 0 CONSTRAINT chapters_views_total_not_null NOT NULL,
    is_fresh_release boolean DEFAULT true CONSTRAINT chapters_is_fresh_release_not_null NOT NULL,
    canonical_chapter_key text CONSTRAINT chapters_canonical_chapter_key_not_null NOT NULL,
    display_number text CONSTRAINT chapters_display_number_not_null NOT NULL,
    chapter_order_key text CONSTRAINT chapters_chapter_order_key_not_null NOT NULL,
    chapter_kind text CONSTRAINT chapters_chapter_kind_not_null NOT NULL,
    edition text CONSTRAINT chapters_edition_not_null NOT NULL,
    language text CONSTRAINT chapters_language_not_null NOT NULL,
    bak_reason text,
    bak_new_id uuid,
    bak_at timestamp with time zone DEFAULT now()
);


--
-- Name: chapters_display_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapters_display_bak_20261128 (
    id uuid,
    work_id uuid,
    display_number text
);


--
-- Name: chapters_display_bak_20261128_newkey; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chapters_display_bak_20261128_newkey (
    id uuid,
    work_id uuid,
    display_number text,
    bak_at timestamp with time zone
);


--
-- Name: comment_likes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.comment_likes (
    user_id uuid NOT NULL,
    comment_id uuid NOT NULL
);


--
-- Name: comment_mentions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.comment_mentions (
    comment_id uuid NOT NULL,
    mentioned_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    work_id uuid NOT NULL,
    chapter_id uuid,
    parent_id uuid,
    body text NOT NULL,
    removed boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted boolean DEFAULT false,
    deleted_at timestamp with time zone
);


--
-- Name: control_plane_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.control_plane_backups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    backup_id text NOT NULL,
    schema_version text NOT NULL,
    record_counts jsonb NOT NULL,
    checksum text NOT NULL,
    data_payload jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: cover_vision_work_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cover_vision_work_tasks (
    work_id uuid NOT NULL,
    candidate_covers jsonb NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 3 NOT NULL,
    inspected_urls text[] DEFAULT '{}'::text[] NOT NULL,
    detected_title text,
    attributing_source text,
    confidence numeric(5,4),
    evidence jsonb,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    next_retry_at timestamp with time zone
);


--
-- Name: editor_invites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.editor_invites (
    email text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: hero_discovery_selection; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.hero_discovery_selection (
    rotation_slot bigint NOT NULL,
    adult_allowed boolean NOT NULL,
    work_ids uuid[] NOT NULL,
    selected_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT hero_discovery_selection_work_ids_check CHECK (((cardinality(work_ids) >= 1) AND (cardinality(work_ids) <= 10)))
);


--
-- Name: importer_chapter_identity_merges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_chapter_identity_merges (
    retired_chapter_id uuid NOT NULL,
    canonical_chapter_id uuid NOT NULL,
    work_id uuid NOT NULL,
    reason text NOT NULL,
    canonical_display_number text CONSTRAINT importer_chapter_identity_mer_canonical_display_number_not_null NOT NULL,
    retired_display_number text CONSTRAINT importer_chapter_identity_merge_retired_display_number_not_null NOT NULL,
    canonical_page_count integer NOT NULL,
    retired_page_count integer NOT NULL,
    canonical_published_at timestamp with time zone,
    retired_published_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT importer_chapter_identity_merges_check CHECK ((retired_chapter_id <> canonical_chapter_id))
);


--
-- Name: importer_chapter_manifest; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_chapter_manifest (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    work_id uuid NOT NULL,
    chapter_number numeric NOT NULL,
    chapter_sort_key bigint NOT NULL,
    chapter_title text,
    status text NOT NULL,
    selected_source text,
    available_sources jsonb DEFAULT '[]'::jsonb NOT NULL,
    page_count integer,
    last_checked_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_chapter_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_chapter_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source text NOT NULL,
    source_chapter_id text NOT NULL,
    chapter_id uuid,
    work_mapping_id uuid NOT NULL,
    chapter_number numeric(8,2) NOT NULL,
    page_count integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'COMPLETED'::text NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_page_provider boolean DEFAULT true NOT NULL,
    work_id uuid,
    chapter_sort_key numeric(10,4),
    is_gap boolean DEFAULT false NOT NULL
);


--
-- Name: importer_checkpoints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_checkpoints (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source text NOT NULL,
    cursor_value text,
    last_checked_at timestamp with time zone DEFAULT now() NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_confirmed_gaps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_confirmed_gaps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    work_id uuid NOT NULL,
    start_chapter_number numeric NOT NULL,
    end_chapter_number numeric NOT NULL,
    start_sort_key numeric NOT NULL,
    end_sort_key numeric NOT NULL,
    verified_at timestamp with time zone DEFAULT now() NOT NULL,
    sources_checked text[] NOT NULL,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_diagnostic_telemetry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_diagnostic_telemetry (
    id text NOT NULL,
    session_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    data jsonb NOT NULL
);


--
-- Name: importer_job_metrics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_job_metrics (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    worker_id text NOT NULL,
    source text NOT NULL,
    work_id uuid,
    chapter_id uuid,
    chapter_number numeric(10,4) NOT NULL,
    page_count integer NOT NULL,
    total_bytes bigint DEFAULT 0 NOT NULL,
    duration_ms integer NOT NULL,
    download_ms integer DEFAULT 0 NOT NULL,
    upload_ms integer DEFAULT 0 NOT NULL,
    db_ms integer DEFAULT 0 NOT NULL,
    status text NOT NULL,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_lite_chapter_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_lite_chapter_sources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    work_id uuid NOT NULL,
    canonical_chapter_key text NOT NULL,
    source text NOT NULL,
    source_work_id text,
    source_chapter_id text NOT NULL,
    language text DEFAULT 'und'::text NOT NULL,
    edition text DEFAULT 'default'::text NOT NULL,
    order_key text DEFAULT ''::text NOT NULL,
    source_rank integer DEFAULT 100 NOT NULL,
    confirmed boolean DEFAULT false NOT NULL,
    has_chapter boolean DEFAULT true NOT NULL,
    last_verified_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_lite_chapters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_lite_chapters (
    work_id uuid NOT NULL,
    canonical_chapter_key text NOT NULL,
    chapter_id uuid NOT NULL,
    display_number text NOT NULL,
    order_key text NOT NULL,
    edition text DEFAULT 'default'::text NOT NULL,
    language text DEFAULT 'und'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_lite_metadata_enrichment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_lite_metadata_enrichment (
    source text NOT NULL,
    source_work_id text NOT NULL,
    work_id uuid NOT NULL,
    aliases_state text DEFAULT 'PENDING'::text NOT NULL,
    tags_state text DEFAULT 'PENDING'::text NOT NULL,
    aliases_added integer DEFAULT 0 NOT NULL,
    tags_added integer DEFAULT 0 NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    last_checked_at timestamp with time zone,
    next_retry_at timestamp with time zone,
    last_error text,
    version integer DEFAULT 2 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT importer_lite_metadata_enrichment_aliases_added_check CHECK ((aliases_added >= 0)),
    CONSTRAINT importer_lite_metadata_enrichment_aliases_state_check CHECK ((aliases_state = ANY (ARRAY['PENDING'::text, 'ENRICHED'::text, 'NO_ALIASES'::text, 'EXTERNAL_BLOCKED'::text, 'PARSER_ERROR'::text]))),
    CONSTRAINT importer_lite_metadata_enrichment_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT importer_lite_metadata_enrichment_tags_added_check CHECK ((tags_added >= 0)),
    CONSTRAINT importer_lite_metadata_enrichment_tags_state_check CHECK ((tags_state = ANY (ARRAY['PENDING'::text, 'ENRICHED'::text, 'NO_TAGS'::text, 'EXTERNAL_BLOCKED'::text, 'PARSER_ERROR'::text])))
);


--
-- Name: importer_lite_metadata_product_metrics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_lite_metadata_product_metrics (
    work_id uuid NOT NULL,
    aliases_activated_at timestamp with time zone,
    tags_activated_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_lite_metadata_source_cursor; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_lite_metadata_source_cursor (
    cursor_name text NOT NULL,
    last_source text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_lite_ready_works; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_lite_ready_works (
    work_key text NOT NULL,
    priority smallint NOT NULL,
    next_run_at timestamp with time zone NOT NULL,
    last_claimed_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    operation_rank smallint DEFAULT 1 NOT NULL,
    is_adult boolean DEFAULT false NOT NULL,
    CONSTRAINT importer_lite_ready_works_priority_check CHECK (((priority >= 0) AND (priority <= 3)))
);


--
-- Name: importer_lite_source_health; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_lite_source_health (
    source text NOT NULL,
    health text DEFAULT 'HEALTHY'::text NOT NULL,
    cooldown_until timestamp with time zone,
    consecutive_failures integer DEFAULT 0 NOT NULL,
    last_error text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    adaptive_rps numeric(6,3),
    adaptive_concurrency integer,
    min_interval_ms integer DEFAULT 0 NOT NULL,
    batch_size_factor numeric(4,2) DEFAULT 1.00 NOT NULL,
    recovery_stage text DEFAULT 'STEADY'::text NOT NULL,
    recovery_success_streak integer DEFAULT 0 NOT NULL,
    degradation_count_24h integer DEFAULT 0 NOT NULL,
    last_degraded_at timestamp with time zone,
    last_recovered_at timestamp with time zone,
    last_ramp_at timestamp with time zone,
    learned_safe_rps numeric(6,3),
    learned_safe_concurrency integer,
    paused_task_types text[] DEFAULT '{}'::text[] NOT NULL,
    success_count_window integer DEFAULT 0 NOT NULL,
    failure_count_window integer DEFAULT 0 NOT NULL,
    ewma_latency_ms integer,
    failure_patterns jsonb DEFAULT '{}'::jsonb NOT NULL,
    next_probe_at timestamp with time zone,
    CONSTRAINT importer_lite_source_health_health_check CHECK ((health = ANY (ARRAY['HEALTHY'::text, 'DEGRADED'::text, 'RATE_LIMITED'::text, 'RECOVERING'::text, 'BROKEN'::text, 'DISABLED'::text])))
);

CREATE TABLE public.importer_recovery_runs (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    trigger_type text NOT NULL,
    scope jsonb DEFAULT '{}'::jsonb NOT NULL,
    requested_by uuid,
    status text DEFAULT 'PENDING'::text NOT NULL,
    analyzed_count integer DEFAULT 0 NOT NULL,
    eligible_count integer DEFAULT 0 NOT NULL,
    dispatched_count integer DEFAULT 0 NOT NULL,
    closed_resolved_count integer DEFAULT 0 NOT NULL,
    orphans_requeued_count integer DEFAULT 0 NOT NULL,
    cross_source_queued_count integer DEFAULT 0 NOT NULL,
    human_review_count integer DEFAULT 0 NOT NULL,
    external_blocked_count integer DEFAULT 0 NOT NULL,
    completed_recovered_count integer DEFAULT 0 NOT NULL,
    tracked_task_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    summary jsonb DEFAULT '{}'::jsonb NOT NULL,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    dispatched_at timestamp with time zone,
    finished_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_lite_uploads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_lite_uploads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    task_id uuid NOT NULL,
    page_position integer NOT NULL,
    media_id uuid NOT NULL,
    sha256 text NOT NULL,
    bytes integer,
    mime text,
    bot_reference text,
    storage_shard_id text,
    channel_id text,
    telegram_message_id bigint,
    provider_key text,
    state text DEFAULT 'INTENT'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT importer_lite_uploads_page_position_check CHECK ((page_position > 0)),
    CONSTRAINT importer_lite_uploads_state_check CHECK ((state = ANY (ARRAY['INTENT'::text, 'RETRYABLE'::text, 'UPLOADED'::text, 'PERSISTED'::text, 'UNKNOWN'::text])))
);


--
-- Name: importer_p0_cycles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_p0_cycles (
    cycle_id uuid DEFAULT gen_random_uuid() NOT NULL,
    started_at timestamp with time zone NOT NULL,
    finished_at timestamp with time zone,
    total_eligible_works integer NOT NULL,
    unique_works_verified integer NOT NULL,
    sources_inspected integer NOT NULL,
    new_mappings_discovered integer DEFAULT 0,
    duration_seconds numeric(10,2),
    status text DEFAULT 'IN_PROGRESS'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb
);


--
-- Name: importer_p0_pair_coverage_checkpoints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_p0_pair_coverage_checkpoints (
    cycle_id uuid NOT NULL,
    status text NOT NULL,
    canonical_work_count integer CONSTRAINT importer_p0_pair_coverage_checkpo_canonical_work_count_not_null NOT NULL,
    source_count integer DEFAULT 43 NOT NULL,
    total_pairs bigint NOT NULL,
    completed_sources text[] DEFAULT '{}'::text[] CONSTRAINT importer_p0_pair_coverage_checkpoint_completed_sources_not_null NOT NULL,
    counts_by_status jsonb DEFAULT '{}'::jsonb NOT NULL,
    cursor_state jsonb DEFAULT '{}'::jsonb NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT importer_p0_pair_coverage_checkpoints_status_check CHECK ((status = ANY (ARRAY['RUNNING'::text, 'PAUSED'::text, 'COMPLETED'::text, 'COMPLETED_WITH_PENDING'::text])))
);


--
-- Name: importer_p2_onboarding_checkpoints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_p2_onboarding_checkpoints (
    candidate_key text NOT NULL,
    work_id uuid,
    status text NOT NULL,
    verified_main_sources text[] DEFAULT '{}'::text[] CONSTRAINT importer_p2_onboarding_checkpoin_verified_main_sources_not_null NOT NULL,
    failed_sources jsonb DEFAULT '{}'::jsonb NOT NULL,
    alias_sources_checked text[] DEFAULT '{}'::text[] CONSTRAINT importer_p2_onboarding_checkpoin_alias_sources_checked_not_null NOT NULL,
    quality_report jsonb DEFAULT '{}'::jsonb NOT NULL,
    checkpoint jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT importer_p2_onboarding_checkpoints_status_check CHECK ((status = ANY (ARRAY['DISCOVERING'::text, 'CONSOLIDATING'::text, 'QUALITY_GATE'::text, 'PENDING_IDENTITY_REVIEW'::text, 'PENDING_METADATA_RETRY'::text, 'COMMITTED'::text, 'MERGED_EXISTING'::text, 'FAILED'::text])))
);


--
-- Name: importer_publication_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_publication_events (
    chapter_id uuid NOT NULL,
    transition_at timestamp with time zone NOT NULL,
    recorded_at timestamp with time zone NOT NULL,
    bucket_minute timestamp with time zone NOT NULL,
    is_fresh_release boolean DEFAULT false NOT NULL,
    source text,
    work_id uuid,
    priority smallint
);


--
-- Name: COLUMN importer_publication_events.recorded_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.importer_publication_events.recorded_at IS 'DB clock immediately before transaction commit, NOT an exact commit timestamp. Event visibility is atomic with chapter and bucket.';


--
-- Name: importer_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    task_type text NOT NULL,
    source text NOT NULL,
    priority integer DEFAULT 10 NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    dedupe_key text NOT NULL,
    status text DEFAULT 'QUEUED'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    locked_by text,
    locked_at timestamp with time zone,
    lease_expires_at timestamp with time zone,
    next_run_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    chapter_sort_key numeric(10,4),
    last_recovered_error text,
    recovered_at timestamp with time zone,
    last_error_at timestamp with time zone,
    retry_reason text,
    progress_current integer DEFAULT 0,
    progress_total integer DEFAULT 0,
    progress_stage text,
    cancel_requested boolean DEFAULT false NOT NULL,
    cancelled_by uuid,
    cancelled_at timestamp with time zone,
    cancel_reason text,
    paused_by uuid,
    paused_at timestamp with time zone,
    pause_reason text
);


--
-- Name: importer_rate_buckets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_rate_buckets (
    bucket_minute timestamp with time zone NOT NULL,
    fresh_visible integer DEFAULT 0 NOT NULL,
    completed_jobs integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    visible_published integer DEFAULT 0 NOT NULL
);


--
-- Name: importer_retired_source_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_retired_source_records (
    source text NOT NULL,
    record_type text NOT NULL,
    original_id text NOT NULL,
    retirement_run_id uuid NOT NULL,
    retired_at timestamp with time zone DEFAULT now() NOT NULL,
    record jsonb NOT NULL
);


--
-- Name: importer_scheduler_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_scheduler_state (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_source_retirement_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_source_retirement_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source text NOT NULL,
    reason text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    counts jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_sources (
    id text NOT NULL,
    name text NOT NULL,
    base_url text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    rate_limit_per_second numeric(4,2) DEFAULT 2.00 NOT NULL,
    sync_interval_minutes integer DEFAULT 30 NOT NULL,
    last_sync_at timestamp with time zone,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'ACTIVE'::text NOT NULL,
    cooldown_until timestamp with time zone,
    blocked_reason text,
    blocked_details jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_health_check_at timestamp with time zone,
    chapter_ingestion_enabled boolean DEFAULT true NOT NULL,
    catalog_discovery_enabled boolean DEFAULT true NOT NULL
);


--
-- Name: importer_staff_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_staff_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid,
    action text NOT NULL,
    target_type text NOT NULL,
    target_id text NOT NULL,
    old_state text,
    new_state text,
    reason text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_staff_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_staff_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    work_id uuid NOT NULL,
    requested_by uuid NOT NULL,
    priority_boost integer DEFAULT 75 NOT NULL,
    reason text,
    status text DEFAULT 'QUEUED'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    cancelled_by uuid,
    cancelled_at timestamp with time zone,
    cancel_reason text,
    last_error text,
    last_attempt_at timestamp with time zone,
    next_attempt_at timestamp with time zone,
    attempt_count integer DEFAULT 0 NOT NULL
);


--
-- Name: importer_telemetry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_telemetry (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    worker_id text NOT NULL,
    rss_mb integer NOT NULL,
    heap_used_mb integer NOT NULL,
    heap_total_mb integer NOT NULL,
    external_mb integer NOT NULL,
    array_buffers_mb integer NOT NULL,
    event_loop_lag_ms integer NOT NULL,
    concurrency integer NOT NULL,
    active_jobs integer NOT NULL,
    cycle_action text NOT NULL,
    cycle_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_work_health; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_work_health (
    work_id uuid NOT NULL,
    health_status text NOT NULL,
    total_known_chapters integer DEFAULT 0 NOT NULL,
    total_imported_chapters integer DEFAULT 0 NOT NULL,
    missing_start boolean DEFAULT false NOT NULL,
    first_chapter_number numeric,
    latest_chapter_number numeric,
    gaps jsonb DEFAULT '[]'::jsonb NOT NULL,
    unresolved_gaps jsonb DEFAULT '[]'::jsonb NOT NULL,
    providers_summary jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_reconciled_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: importer_work_lifecycle; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_work_lifecycle (
    work_id uuid NOT NULL,
    stage text DEFAULT 'P2_PENDING'::text NOT NULL,
    p2_completed boolean DEFAULT false NOT NULL,
    p2_completed_at timestamp with time zone,
    p1_completed boolean DEFAULT false NOT NULL,
    p1_completed_at timestamp with time zone,
    p1_blocked boolean DEFAULT false NOT NULL,
    p1_blocked_reason text,
    p1_blocked_at timestamp with time zone,
    p1_next_revalidate_at timestamp with time zone,
    p1_cohort_pinned_at timestamp with time zone,
    p1_max_confirmed_chapter text,
    p1_sources_coverage jsonb DEFAULT '{}'::jsonb NOT NULL,
    p1_verification_evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    p0_active boolean DEFAULT false NOT NULL,
    p0_activated_at timestamp with time zone,
    reopened_count integer DEFAULT 0 NOT NULL,
    last_audit_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT importer_work_lifecycle_stage_check CHECK ((stage = ANY (ARRAY['P2_PENDING'::text, 'P2_COMPLETED'::text, 'P1_ACTIVE'::text, 'P1_BLOCKED'::text, 'P1_COMPLETED'::text, 'P0_ACTIVE'::text])))
);


--
-- Name: importer_work_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.importer_work_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source text NOT NULL,
    source_work_id text NOT NULL,
    work_id uuid,
    source_slug text NOT NULL,
    source_title text NOT NULL,
    sync_status text DEFAULT 'SYNCED'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_synced_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    confidence_score numeric DEFAULT 1.0,
    is_primary boolean DEFAULT false,
    match_method text DEFAULT 'EXACT'::text,
    frozen_by uuid,
    frozen_at timestamp with time zone,
    freeze_reason text
);


--
-- Name: library; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.library (
    user_id uuid NOT NULL,
    work_id uuid NOT NULL,
    status text DEFAULT 'READING'::text NOT NULL,
    favorite boolean DEFAULT false NOT NULL,
    following boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: likes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.likes (
    user_id uuid NOT NULL,
    work_id uuid NOT NULL
);


--
-- Name: media; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider text NOT NULL,
    provider_key text NOT NULL,
    mime text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    bytes integer NOT NULL,
    sha256 text NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    storage_ready boolean DEFAULT true NOT NULL,
    purpose text DEFAULT 'editorial'::text NOT NULL,
    storage_pool_id uuid,
    storage_shard_id uuid,
    bot_reference text DEFAULT 'primary'::text,
    access_class text DEFAULT 'PUBLIC'::text,
    status text DEFAULT 'ACTIVE'::text,
    pending_delete_at timestamp with time zone,
    scan_id uuid,
    chapter_id uuid
);


--
-- Name: media_chapter_repoint_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media_chapter_repoint_bak_20261128 (
    media_id uuid,
    old_chapter_id uuid,
    new_chapter_id uuid,
    bak_at timestamp with time zone DEFAULT now()
);


--
-- Name: media_index; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media_index (
    media_id uuid CONSTRAINT media_index_new_media_id_not_null NOT NULL,
    chat_id bigint CONSTRAINT media_index_new_chat_id_not_null NOT NULL,
    message_id bigint CONSTRAINT media_index_new_message_id_not_null NOT NULL,
    bytes bigint,
    provider_key text,
    bot_ref text
);


--
-- Name: media_index_stg; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media_index_stg (
    media_id uuid,
    chat_id bigint NOT NULL,
    message_id bigint NOT NULL,
    bytes bigint,
    file_name text,
    scanned_at timestamp with time zone DEFAULT now(),
    origem text
);


--
-- Name: media_locations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media_locations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    media_id uuid NOT NULL,
    storage_shard_id uuid NOT NULL,
    role text DEFAULT 'PRIMARY'::text NOT NULL,
    bot_reference text DEFAULT 'primary'::text NOT NULL,
    channel_id text,
    message_id text,
    file_id text NOT NULL,
    status text DEFAULT 'HEALTHY'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: media_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media_records (
    id uuid NOT NULL,
    purpose text NOT NULL,
    storage_pool_id uuid,
    storage_shard_id uuid,
    backend text DEFAULT 'TELEGRAM'::text NOT NULL,
    bot_reference text DEFAULT 'primary'::text NOT NULL,
    channel_id text,
    message_id text,
    file_id text,
    unique_file_id text,
    checksum text,
    size bigint DEFAULT 0 NOT NULL,
    mime_type text NOT NULL,
    scan_id uuid,
    work_id uuid,
    chapter_id uuid,
    uploaded_by uuid,
    access_class text DEFAULT 'PUBLIC'::text NOT NULL,
    status text DEFAULT 'ACTIVE'::text NOT NULL,
    pending_delete_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: media_recovery; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media_recovery (
    media_id uuid NOT NULL,
    dest_chat bigint NOT NULL,
    dest_message_id bigint NOT NULL,
    file_id text NOT NULL,
    bytes bigint,
    sha_ok boolean,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: member_achievement_activities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_achievement_activities (
    id bigint NOT NULL,
    user_id uuid NOT NULL,
    activity_type text NOT NULL,
    dedupe_key text NOT NULL,
    meta jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: member_achievement_activities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.member_achievement_activities_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: member_achievement_activities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.member_achievement_activities_id_seq OWNED BY public.member_achievement_activities.id;


--
-- Name: member_achievements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_achievements (
    user_id uuid NOT NULL,
    achievement_id text NOT NULL,
    unlocked_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: member_achievements_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_achievements_bak_20261128 (
    user_id uuid,
    achievement_id text,
    unlocked_at timestamp with time zone,
    backed_up_at timestamp with time zone
);


--
-- Name: member_inventory; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_inventory (
    user_id uuid NOT NULL,
    item_id text NOT NULL,
    acquired_at timestamp with time zone DEFAULT now() NOT NULL,
    origin text DEFAULT 'SHOP'::text NOT NULL
);


--
-- Name: member_notification_preferences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_notification_preferences (
    user_id uuid NOT NULL,
    email_new_chapters boolean DEFAULT true NOT NULL,
    email_mentions boolean DEFAULT true NOT NULL,
    email_replies boolean DEFAULT true NOT NULL,
    email_activity boolean DEFAULT true NOT NULL,
    inapp_new_chapters boolean DEFAULT true NOT NULL,
    inapp_mentions boolean DEFAULT true NOT NULL,
    inapp_replies boolean DEFAULT true NOT NULL,
    inapp_activity boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: member_pending_email_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_pending_email_changes (
    user_id uuid NOT NULL,
    new_email text NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL
);


--
-- Name: member_recovery_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_recovery_codes (
    user_id uuid NOT NULL,
    code_hash text NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: member_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_sessions (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    user_agent text,
    ip text,
    revoked_at timestamp with time zone
);


--
-- Name: member_totp; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_totp (
    user_id uuid NOT NULL,
    secret text NOT NULL,
    enabled_at timestamp with time zone,
    last_used_step bigint,
    failed_attempts integer DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: member_username_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_username_changes (
    id bigint NOT NULL,
    user_id uuid NOT NULL,
    old_username text NOT NULL,
    new_username text NOT NULL,
    changed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    recovery boolean DEFAULT false NOT NULL
);


--
-- Name: member_username_changes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.member_username_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: member_username_changes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.member_username_changes_id_seq OWNED BY public.member_username_changes.id;


--
-- Name: member_username_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_username_history (
    old_username text NOT NULL,
    user_id uuid NOT NULL,
    changed_at timestamp with time zone DEFAULT now() NOT NULL,
    reserved_until timestamp with time zone,
    reclaimed_at timestamp with time zone,
    superseded_at timestamp with time zone
);


--
-- Name: members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.members (
    id uuid NOT NULL,
    username text NOT NULL,
    display_name text NOT NULL,
    bio text DEFAULT ''::text NOT NULL,
    avatar_id uuid,
    xp integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    is_test boolean DEFAULT false NOT NULL,
    age_status text DEFAULT 'UNKNOWN'::text NOT NULL,
    blur_nsfw boolean DEFAULT true NOT NULL,
    equipped_title_id text DEFAULT 'iniciado-nox'::text,
    equipped_badge_id text DEFAULT 'marca-inicial'::text,
    manual_title boolean DEFAULT false NOT NULL,
    manual_badge boolean DEFAULT false NOT NULL,
    banner_id uuid,
    banner_position text DEFAULT 'center'::text NOT NULL,
    avatar_frame_id text,
    name_color text,
    equipped_medal_id text,
    equipped_comment_banner_id text,
    is_onboarded boolean DEFAULT true NOT NULL,
    equipped_banner_id text,
    privacy_show_achievements boolean DEFAULT true NOT NULL,
    privacy_show_cosmetics boolean DEFAULT true NOT NULL,
    featured_achievement_id text,
    privacy_show_favorites boolean DEFAULT true NOT NULL,
    privacy_show_reading_history boolean DEFAULT true NOT NULL,
    avatar_crop jsonb DEFAULT '{"x": 50, "y": 50, "zoom": 1}'::jsonb,
    banner_crop jsonb DEFAULT '{"x": 50, "y": 50, "zoom": 1}'::jsonb,
    privacy_show_scans boolean DEFAULT true NOT NULL,
    privacy_scan_mode text DEFAULT 'PRIMARY'::text NOT NULL,
    admin_hide_scan_badges boolean DEFAULT false NOT NULL,
    season_xp integer DEFAULT 0 NOT NULL,
    lifetime_xp integer DEFAULT 0 NOT NULL,
    equipped_site_title_id text,
    equipped_scan_title_id text
);


--
-- Name: members_xp_bak_ach_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.members_xp_bak_ach_20261128 (
    id uuid,
    xp integer,
    season_xp integer,
    lifetime_xp integer,
    backed_up_at timestamp with time zone
);


--
-- Name: mihon_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mihon_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token_hash text NOT NULL,
    token_type text DEFAULT 'access'::text NOT NULL,
    scopes text[] DEFAULT ARRAY['manga:read'::text, 'progress:read'::text, 'progress:write'::text, 'xp:earn'::text] NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked boolean DEFAULT false NOT NULL,
    device_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: notification_email_relay_health; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_email_relay_health (
    id smallint NOT NULL,
    last_sqlstate text,
    last_ok_at timestamp with time zone,
    last_failed_at timestamp with time zone,
    CONSTRAINT notification_email_relay_health_id_check CHECK ((id = 1))
);


--
-- Name: nox_m03_cpu_telemetry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nox_m03_cpu_telemetry (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    run_id text NOT NULL,
    substep text NOT NULL,
    stage text NOT NULL,
    cpu_user numeric,
    cpu_sys numeric,
    cpu_total numeric,
    mem_avail_mb integer,
    latency_ms numeric,
    details jsonb,
    created_at timestamp with time zone DEFAULT clock_timestamp()
);


--
-- Name: nox_pg_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nox_pg_migrations (
    filename text NOT NULL,
    checksum text NOT NULL,
    source_path text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: nox_schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nox_schema_migrations (
    filename text NOT NULL,
    checksum text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pages (
    chapter_id uuid NOT NULL,
    "position" integer NOT NULL,
    media_id uuid NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL
);


--
-- Name: pages_admin_delete_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pages_admin_delete_bak_20261128 (
    chapter_id uuid,
    "position" integer,
    media_id uuid,
    width integer,
    height integer,
    backed_up_at timestamp with time zone
);


--
-- Name: pages_consolidation_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pages_consolidation_bak_20261128 (
    chapter_id uuid CONSTRAINT pages_chapter_id_not_null NOT NULL,
    "position" integer CONSTRAINT pages_position_not_null NOT NULL,
    media_id uuid CONSTRAINT pages_media_id_not_null NOT NULL,
    width integer CONSTRAINT pages_width_not_null NOT NULL,
    height integer CONSTRAINT pages_height_not_null NOT NULL,
    bak_chapter_id uuid,
    bak_new_chapter_id uuid,
    bak_at timestamp with time zone DEFAULT now()
);


--
-- Name: progresso; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.progresso (
    chat_id bigint NOT NULL,
    max_id bigint
);


--
-- Name: ptbr_primary_title_campaign; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ptbr_primary_title_campaign (
    campaign_id text DEFAULT 'ptbr_primary_titles_v1'::text NOT NULL,
    work_id uuid NOT NULL,
    published boolean DEFAULT false NOT NULL,
    slug text NOT NULL,
    old_title text NOT NULL,
    chosen_title text NOT NULL,
    aliases_before text[] DEFAULT '{}'::text[] NOT NULL,
    aliases_after text[] DEFAULT '{}'::text[] NOT NULL,
    metadata_provenance_before jsonb,
    metadata_provenance_after jsonb,
    localization_method text NOT NULL,
    identity_confidence numeric(4,3) DEFAULT 1.000 NOT NULL,
    editorial_decision text NOT NULL,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    consulted_urls text[] DEFAULT '{}'::text[] NOT NULL,
    processing_state text DEFAULT 'COMPLETED'::text NOT NULL,
    persistence_result text NOT NULL,
    final_verification jsonb DEFAULT '{}'::jsonb NOT NULL,
    audited_by text DEFAULT 'antigravity-ai-personal-audit'::text NOT NULL,
    batch_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: reading; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reading (
    user_id uuid NOT NULL,
    chapter_id uuid NOT NULL,
    page integer DEFAULT 1 NOT NULL,
    max_page integer DEFAULT 1 NOT NULL,
    completed_at timestamp with time zone,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    active_read_seconds integer DEFAULT 0 NOT NULL
);


--
-- Name: reading_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reading_sessions (
    user_id uuid NOT NULL,
    chapter_id uuid NOT NULL,
    next_page integer DEFAULT 1 NOT NULL,
    accepted_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: reading_sync_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reading_sync_events (
    id bigint NOT NULL,
    user_id uuid NOT NULL,
    client_source text NOT NULL,
    client_event_id text NOT NULL,
    chapter_id uuid NOT NULL,
    page integer NOT NULL,
    completed boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: reading_sync_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.reading_sync_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: reading_sync_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.reading_sync_events_id_seq OWNED BY public.reading_sync_events.id;


--
-- Name: reading_time_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reading_time_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    chapter_id uuid NOT NULL,
    session_token text NOT NULL,
    client_source text DEFAULT 'web'::text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    last_heartbeat_at timestamp with time zone DEFAULT now() NOT NULL,
    last_page integer DEFAULT 1 NOT NULL,
    active_seconds integer DEFAULT 0 NOT NULL,
    ended_at timestamp with time zone
);


--
-- Name: reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    reporter_id uuid NOT NULL,
    target_type text NOT NULL,
    work_id uuid,
    chapter_id uuid,
    target_user_id uuid,
    comment_id uuid,
    reason text NOT NULL,
    details text,
    status text DEFAULT 'NOVO'::text NOT NULL,
    assigned_to uuid,
    resolution_notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    assigned_at timestamp with time zone,
    resolved_by uuid,
    resolved_at timestamp with time zone,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    deletion_reason text
);


--
-- Name: scan_academy_tutorials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_academy_tutorials (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    title text NOT NULL,
    slug text NOT NULL,
    category text DEFAULT 'Geral'::text NOT NULL,
    content text NOT NULL,
    is_published boolean DEFAULT true NOT NULL,
    target_position_id uuid,
    display_order integer DEFAULT 0 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'PUBLISHED'::text NOT NULL,
    mandatory_for_roles text[] DEFAULT '{}'::text[],
    material_type text DEFAULT 'TUTORIAL'::text NOT NULL,
    target_position_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL
);


--
-- Name: scan_activity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_activity (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    user_id uuid,
    action text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_application_answers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_application_answers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    application_id uuid NOT NULL,
    question_id uuid NOT NULL,
    answer text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_applications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_applications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    opening_id uuid NOT NULL,
    position_id uuid NOT NULL,
    user_id uuid NOT NULL,
    experience text DEFAULT ''::text NOT NULL,
    availability text DEFAULT ''::text NOT NULL,
    presentation text DEFAULT ''::text NOT NULL,
    portfolio_url text,
    contact_info text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    internal_notes text,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_attachments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    context_type text NOT NULL,
    context_id uuid NOT NULL,
    uploaded_by uuid NOT NULL,
    original_filename text NOT NULL,
    safe_filename text NOT NULL,
    mime_type text NOT NULL,
    size bigint NOT NULL,
    checksum text,
    storage_reference text NOT NULL,
    storage_provider text DEFAULT 'PRIVATE_STORAGE'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_channel_preferences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_channel_preferences (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    user_id uuid NOT NULL,
    preference text DEFAULT 'ALL'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_channel_read_states; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_channel_read_states (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    user_id uuid NOT NULL,
    last_read_message_id uuid,
    last_read_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_channel_read_states_ysql; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_channel_read_states_ysql (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    user_id uuid NOT NULL,
    last_read_message_id uuid,
    last_read_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_channels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_channels (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    description text,
    category text DEFAULT 'GERAL'::text NOT NULL,
    type text DEFAULT 'CHAT'::text NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    is_private boolean DEFAULT false NOT NULL,
    allowed_roles text[] DEFAULT '{OWNER,ADMIN,UPLOADER,MEMBER}'::text[] NOT NULL,
    is_archived boolean DEFAULT false NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    allowed_position_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL
);


--
-- Name: scan_chapter_note_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_chapter_note_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    production_chapter_id uuid NOT NULL,
    note_id uuid NOT NULL,
    actor_id uuid,
    event_type text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT scan_chapter_note_events_event_type_check CHECK ((event_type = ANY (ARRAY['CREATED'::text, 'EDITED'::text, 'DELETED'::text, 'PINNED'::text, 'UNPINNED'::text])))
);


--
-- Name: scan_chapter_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_chapter_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    production_chapter_id uuid NOT NULL,
    stage_id uuid,
    author_id uuid NOT NULL,
    body text NOT NULL,
    kind text DEFAULT 'NORMAL'::text NOT NULL,
    is_pinned boolean DEFAULT false NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT scan_chapter_notes_body_check CHECK (((length(TRIM(BOTH FROM body)) >= 1) AND (length(TRIM(BOTH FROM body)) <= 3000))),
    CONSTRAINT scan_chapter_notes_kind_check CHECK ((kind = ANY (ARRAY['NORMAL'::text, 'IMPORTANT'::text, 'PENDING'::text])))
);


--
-- Name: scan_chapter_qc_issues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_chapter_qc_issues (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    production_chapter_id uuid,
    chapter_id uuid,
    page_number integer NOT NULL,
    issue_type text NOT NULL,
    description text NOT NULL,
    assigned_to uuid,
    status text DEFAULT 'OPEN'::text NOT NULL,
    resolved_by uuid,
    resolved_at timestamp with time zone,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    region_label text,
    file_version integer
);


--
-- Name: scan_chapter_stages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_chapter_stages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    chapter_id uuid,
    stage_id uuid NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    assigned_to uuid,
    due_at timestamp with time zone,
    notes text,
    completed_at timestamp with time zone,
    completed_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    production_chapter_id uuid,
    claimed_at timestamp with time zone,
    last_activity_at timestamp with time zone DEFAULT now(),
    previous_assigned_to uuid,
    rejection_reason text,
    return_to_stage_id uuid,
    is_override boolean DEFAULT false NOT NULL,
    override_reason text,
    override_by uuid,
    override_action text,
    skip_reason text,
    skipped_by uuid,
    notified_available boolean DEFAULT false NOT NULL,
    availability_version integer DEFAULT 1 NOT NULL,
    availability_reason text DEFAULT 'initial'::text NOT NULL,
    qc_assignee_id uuid,
    original_due_at timestamp with time zone,
    extension_count integer DEFAULT 0 NOT NULL,
    extended_at timestamp with time zone,
    due_warning_sent_at timestamp with time zone
);


--
-- Name: scan_chapter_timeline; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_chapter_timeline (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    production_chapter_id uuid NOT NULL,
    stage_id uuid,
    stage_slug text,
    event_type text NOT NULL,
    user_id uuid,
    user_name text,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_checklist_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_checklist_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    name text NOT NULL,
    code text NOT NULL,
    required boolean DEFAULT true NOT NULL,
    display_order integer DEFAULT 0 NOT NULL
);


--
-- Name: scan_comment_likes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_comment_likes (
    user_id uuid NOT NULL,
    comment_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_comment_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_comment_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    comment_id uuid NOT NULL,
    user_id uuid NOT NULL,
    reason text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    user_id uuid NOT NULL,
    parent_id uuid,
    body text NOT NULL,
    removed boolean DEFAULT false NOT NULL,
    pinned boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_email_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_email_outbox (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid,
    recipient_user_id uuid NOT NULL,
    recipient_email text NOT NULL,
    subject text NOT NULL,
    html_body text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    idempotency_key text,
    scheduled_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    provider_message_id text,
    delivery_status text DEFAULT 'QUEUED'::text NOT NULL,
    notification_id uuid,
    priority text DEFAULT 'NORMAL'::text NOT NULL,
    claimed_at timestamp with time zone,
    claimed_by text,
    lease_expires_at timestamp with time zone,
    cancellation_reason text,
    cancelled_by text,
    cancelled_at timestamp with time zone,
    send_started_at timestamp with time zone,
    provider_request_key text,
    reconciled_at timestamp with time zone,
    reconciliation_notes text
);


--
-- Name: scan_global_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_global_audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid,
    scan_name text,
    admin_id uuid,
    action text NOT NULL,
    reason text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_integrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_integrations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    platform text NOT NULL,
    webhook_url text NOT NULL,
    name text DEFAULT 'Webhook'::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    notify_events jsonb DEFAULT '["new_chapter", "new_application", "new_member"]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_invites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_invites (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    code text NOT NULL,
    role text NOT NULL,
    created_by uuid NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    used_by uuid,
    revoked boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    invited_user_id uuid,
    position_id uuid,
    status text DEFAULT 'PENDING'::text NOT NULL,
    revoked_at timestamp with time zone,
    declined_at timestamp with time zone,
    position_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL
);


--
-- Name: scan_member_onboarding; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_member_onboarding (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    user_id uuid NOT NULL,
    completed_items jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_member_positions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_member_positions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    user_id uuid NOT NULL,
    position_id uuid NOT NULL,
    is_primary boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    is_public boolean DEFAULT true NOT NULL,
    hidden_by_admin boolean DEFAULT false NOT NULL
);


--
-- Name: scan_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_members (
    scan_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text DEFAULT 'MEMBER'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    is_public boolean DEFAULT true NOT NULL,
    hidden_by_admin boolean DEFAULT false NOT NULL,
    availability_status text DEFAULT 'ACTIVE'::text NOT NULL,
    availability_message text,
    availability_updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_members_bak_20261128; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_members_bak_20261128 (
    scan_id uuid,
    user_id uuid,
    role text,
    created_at timestamp with time zone,
    is_public boolean,
    hidden_by_admin boolean,
    availability_status text,
    availability_message text,
    availability_updated_at timestamp with time zone
);


--
-- Name: scan_message_mentions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_message_mentions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    mention_type text NOT NULL,
    target_user_id uuid,
    target_role_id uuid,
    mention_text text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_message_mentions_ysql; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_message_mentions_ysql (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    mention_type text NOT NULL,
    target_user_id uuid,
    target_role_id uuid,
    mention_text text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT scan_message_mentions_ysql_mention_type_check CHECK ((mention_type = ANY (ARRAY['USER'::text, 'ROLE'::text, 'ALL'::text])))
);


--
-- Name: scan_message_reactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_message_reactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    user_id uuid NOT NULL,
    emoji text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_message_threads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_message_threads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    parent_message_id uuid NOT NULL,
    user_id uuid NOT NULL,
    content text NOT NULL,
    is_resolved boolean DEFAULT false NOT NULL,
    resolved_by uuid,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    channel_id uuid,
    production_chapter_id uuid,
    user_id uuid NOT NULL,
    content text NOT NULL,
    mentions jsonb DEFAULT '[]'::jsonb NOT NULL,
    pinned boolean DEFAULT false NOT NULL,
    reply_to_id uuid,
    thread_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_edited boolean DEFAULT false NOT NULL,
    edited_at timestamp with time zone,
    deleted_at timestamp with time zone,
    deleted_by uuid
);


--
-- Name: scan_mural_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_mural_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    post_id uuid NOT NULL,
    scan_id uuid NOT NULL,
    author_id uuid NOT NULL,
    parent_comment_id uuid,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_mural_posts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_mural_posts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    author_id uuid NOT NULL,
    title text NOT NULL,
    content text NOT NULL,
    post_type text DEFAULT 'GERAL'::text NOT NULL,
    is_pinned boolean DEFAULT false NOT NULL,
    pinned_at timestamp with time zone,
    pinned_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_mural_reactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_mural_reactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    post_id uuid,
    comment_id uuid,
    scan_id uuid NOT NULL,
    user_id uuid NOT NULL,
    emoji text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_notification_dedupe; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_notification_dedupe (
    scan_id uuid NOT NULL,
    user_id uuid NOT NULL,
    dedupe_key text NOT NULL,
    notification_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_notification_preferences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_notification_preferences (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    user_id uuid NOT NULL,
    direct_mentions boolean DEFAULT true NOT NULL,
    role_mentions boolean DEFAULT true NOT NULL,
    tasks boolean DEFAULT true NOT NULL,
    chapters_waiting boolean DEFAULT true NOT NULL,
    comments boolean DEFAULT false NOT NULL,
    general_activity boolean DEFAULT false NOT NULL,
    email_enabled boolean DEFAULT false NOT NULL,
    email_frequency text DEFAULT 'IMMEDIATE'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    user_id uuid NOT NULL,
    type text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    deep_link text,
    is_read boolean DEFAULT false NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_onboarding_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_onboarding_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    title text NOT NULL,
    position_id uuid,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_partner_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_partner_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    scan_name text NOT NULL,
    scan_slug text NOT NULL,
    description text DEFAULT ''::text,
    discord text DEFAULT ''::text,
    fluxer text DEFAULT ''::text,
    website text DEFAULT ''::text,
    sample_links text DEFAULT ''::text,
    status text DEFAULT 'PENDING'::text NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    rejection_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    assigned_to uuid,
    assigned_at timestamp with time zone,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    deletion_reason text
);


--
-- Name: scan_pipeline_stage_seen; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_pipeline_stage_seen (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    scan_id uuid NOT NULL,
    chapter_stage_id uuid NOT NULL,
    production_chapter_id uuid NOT NULL,
    stage_slug text NOT NULL,
    availability_version integer DEFAULT 1 NOT NULL,
    seen_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_pipeline_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_pipeline_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    code text NOT NULL,
    description text,
    stages jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_pipeline_upload_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_pipeline_upload_attempts (
    id uuid NOT NULL,
    scan_id uuid NOT NULL,
    production_chapter_id uuid NOT NULL,
    stage_id uuid NOT NULL,
    user_id uuid NOT NULL,
    file_name text NOT NULL,
    byte_size bigint DEFAULT 0 NOT NULL,
    status text DEFAULT 'UPLOADING'::text NOT NULL,
    file_id uuid,
    error_code text,
    expires_at timestamp with time zone DEFAULT (now() + '02:00:00'::interval) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    provider text,
    bot_reference text,
    telegram_file_id text,
    telegram_message_id text,
    telegram_chat_id text,
    telegram_unique_file_id text,
    CONSTRAINT scan_pipeline_upload_attempts_status_check CHECK ((status = ANY (ARRAY['UPLOADING'::text, 'SUCCEEDED'::text, 'FAILED'::text, 'CANCELLED'::text])))
);


--
-- Name: scan_positions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_positions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    icon text,
    display_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_production_chapters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_production_chapters (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    work_id uuid NOT NULL,
    chapter_number numeric NOT NULL,
    chapter_title text,
    target_chapter_id uuid,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    template text DEFAULT 'MANHWA'::text NOT NULL,
    checklist_state jsonb DEFAULT '{}'::jsonb NOT NULL,
    current_stage_slug text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    chapter_label text,
    chapter_type text DEFAULT 'NUMBER'::text NOT NULL,
    chapter_sort_key numeric DEFAULT 0 NOT NULL,
    priority text DEFAULT 'NORMAL'::text NOT NULL,
    due_at timestamp with time zone,
    publication_version integer DEFAULT 1 NOT NULL,
    published_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    pause_reason text,
    cancel_reason text
);


--
-- Name: scan_project_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_project_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    work_id uuid NOT NULL,
    user_id uuid NOT NULL,
    message text DEFAULT ''::text,
    status text DEFAULT 'PENDING'::text NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    rejection_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_qc_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_qc_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    issue_id uuid NOT NULL,
    user_id uuid NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_recruitment_openings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_recruitment_openings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    position_id uuid NOT NULL,
    title text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    requirements text DEFAULT ''::text NOT NULL,
    language text DEFAULT 'pt-BR'::text NOT NULL,
    experience_level text DEFAULT 'QUALQUER'::text NOT NULL,
    availability text DEFAULT ''::text NOT NULL,
    slots integer,
    notes text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'OPEN'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_recruitment_questions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_recruitment_questions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    opening_id uuid NOT NULL,
    question text NOT NULL,
    question_type text DEFAULT 'TEXT_SHORT'::text NOT NULL,
    options jsonb DEFAULT '[]'::jsonb,
    required boolean DEFAULT true NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_slug_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_slug_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    old_slug text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_staff_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_staff_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    user_id uuid NOT NULL,
    parent_id uuid,
    body text NOT NULL,
    is_pinned boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_storage_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_storage_usage (
    scan_id uuid NOT NULL,
    pages bigint DEFAULT 0 NOT NULL,
    bytes bigint DEFAULT 0 NOT NULL,
    uploads bigint DEFAULT 0 NOT NULL,
    failures bigint DEFAULT 0 NOT NULL,
    active_uploads integer DEFAULT 0 NOT NULL,
    throughput numeric DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_task_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_task_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    task_id uuid NOT NULL,
    user_id uuid NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_task_handoffs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_task_handoffs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    task_id uuid NOT NULL,
    from_user_id uuid,
    to_user_id uuid NOT NULL,
    transferred_by uuid NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    work_id uuid,
    chapter_id uuid,
    stage_id uuid,
    title text NOT NULL,
    description text,
    assigned_to uuid,
    created_by uuid NOT NULL,
    priority text DEFAULT 'NORMAL'::text NOT NULL,
    status text DEFAULT 'TODO'::text NOT NULL,
    due_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    original_due_at timestamp with time zone,
    extension_count integer DEFAULT 0 NOT NULL,
    extended_at timestamp with time zone,
    due_warning_sent_at timestamp with time zone
);


--
-- Name: scan_transfer_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_transfer_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    from_user_id uuid NOT NULL,
    to_user_id uuid NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    responded_at timestamp with time zone
);


--
-- Name: scan_tutorial_reads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_tutorial_reads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tutorial_id uuid NOT NULL,
    user_id uuid NOT NULL,
    scan_id uuid NOT NULL,
    is_favorite boolean DEFAULT false NOT NULL,
    read_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_tutorial_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_tutorial_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tutorial_id uuid NOT NULL,
    scan_id uuid NOT NULL,
    version_number integer DEFAULT 1 NOT NULL,
    title text NOT NULL,
    content text NOT NULL,
    updated_by uuid,
    change_summary text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_wiki_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_wiki_pages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    title text NOT NULL,
    slug text NOT NULL,
    content text NOT NULL,
    category text DEFAULT 'Geral'::text NOT NULL,
    is_pinned boolean DEFAULT false NOT NULL,
    created_by uuid,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_wiki_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_wiki_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    page_id uuid NOT NULL,
    scan_id uuid NOT NULL,
    title text NOT NULL,
    content text NOT NULL,
    version_number integer DEFAULT 1 NOT NULL,
    author_id uuid,
    change_summary text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_work_uploaders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_work_uploaders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    work_id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_work_workflow_overrides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_work_workflow_overrides (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    work_id uuid NOT NULL,
    template text DEFAULT 'MANHWA'::text NOT NULL,
    custom_stages jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scan_workflow_stages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scan_workflow_stages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    description text,
    color text DEFAULT '#6366f1'::text,
    display_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    required boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    dependencies text[] DEFAULT '{}'::text[] NOT NULL,
    position_id uuid,
    allowed_position_ids uuid[] DEFAULT '{}'::uuid[],
    requires_output boolean DEFAULT true NOT NULL,
    output_type text DEFAULT 'FILE'::text NOT NULL,
    dependency_operator text DEFAULT 'AND'::text NOT NULL
);


--
-- Name: scans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    logo_id uuid,
    banner_id uuid,
    website text DEFAULT ''::text NOT NULL,
    discord text DEFAULT ''::text NOT NULL,
    fluxer text DEFAULT ''::text NOT NULL,
    is_official boolean DEFAULT false NOT NULL,
    status text DEFAULT 'ACTIVE'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    display_preposition text DEFAULT 'de'::text NOT NULL,
    pause_uploads boolean DEFAULT false NOT NULL,
    pause_recruitment boolean DEFAULT false NOT NULL,
    emergency_mode boolean DEFAULT false NOT NULL,
    emergency_reason text,
    status_reason text,
    bio text,
    pinned_items jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    token text NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "ipAddress" text,
    "userAgent" text,
    "userId" text NOT NULL
);


--
-- Name: shop_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shop_items (
    id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    kind text NOT NULL,
    price_xp integer NOT NULL,
    is_animated boolean DEFAULT false NOT NULL,
    asset_url text DEFAULT ''::text NOT NULL,
    style_data jsonb DEFAULT '{}'::jsonb NOT NULL,
    min_level integer DEFAULT 1 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    order_index integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    rarity text DEFAULT 'COMMON'::text NOT NULL,
    status text DEFAULT 'ACTIVE'::text NOT NULL,
    thumbnail_url text
);


--
-- Name: staff_api_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staff_api_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    token_hash text NOT NULL,
    token_prefix text NOT NULL,
    scopes text[] DEFAULT ARRAY['staff:upload'::text] NOT NULL,
    expires_at timestamp with time zone,
    last_used_at timestamp with time zone,
    revoked boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: storage_pools; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_pools (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    key text NOT NULL,
    display_name text NOT NULL,
    purpose text NOT NULL,
    reserved boolean DEFAULT false NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    overflow_allowed boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: storage_shard_group_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_shard_group_members (
    group_id uuid NOT NULL,
    shard_id uuid NOT NULL,
    weight integer DEFAULT 100 NOT NULL,
    priority integer DEFAULT 1 NOT NULL
);


--
-- Name: storage_shard_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_shard_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    pool_id uuid NOT NULL,
    scope_type text DEFAULT 'CHAPTER'::text NOT NULL,
    scope_id uuid NOT NULL,
    strategy text DEFAULT 'STICKY'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: storage_shards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_shards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    pool_id uuid NOT NULL,
    backend text DEFAULT 'TELEGRAM'::text NOT NULL,
    bot_reference text NOT NULL,
    channel_id text NOT NULL,
    display_name text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    reserved boolean DEFAULT false NOT NULL,
    owner_scan_id uuid,
    write_status text DEFAULT 'HEALTHY'::text NOT NULL,
    read_status text DEFAULT 'HEALTHY'::text NOT NULL,
    active_uploads integer DEFAULT 0 NOT NULL,
    queue_depth integer DEFAULT 0 NOT NULL,
    recent_successes integer DEFAULT 0 NOT NULL,
    recent_failures integer DEFAULT 0 NOT NULL,
    latency_ms integer DEFAULT 0 NOT NULL,
    throughput numeric DEFAULT 0 NOT NULL,
    error_rate numeric DEFAULT 0 NOT NULL,
    cooldown_until timestamp with time zone,
    weight integer DEFAULT 100 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    assigned_chapters_count integer DEFAULT 0 NOT NULL,
    assigned_pages_count bigint DEFAULT 0 NOT NULL,
    last_selected_at timestamp with time zone DEFAULT now(),
    recent_bytes bigint DEFAULT 0,
    recent_writes integer DEFAULT 0,
    recent_chapters integer DEFAULT 0,
    last_write_at timestamp with time zone,
    last_success_at timestamp with time zone,
    last_failure_at timestamp with time zone
);


--
-- Name: tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    kind text DEFAULT 'TAG'::text NOT NULL
);


--
-- Name: upload_session_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.upload_session_pages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    page_index integer NOT NULL,
    filename text NOT NULL,
    mime_type text NOT NULL,
    bytes integer NOT NULL,
    checksum text,
    status text DEFAULT 'PENDING'::text NOT NULL,
    media_id uuid,
    telegram_file_id text,
    telegram_file_path text,
    storage_shard_id uuid,
    width integer,
    height integer,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: upload_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.upload_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    scan_id uuid,
    work_id uuid NOT NULL,
    chapter_id uuid,
    pool_key text DEFAULT 'STAFF_STORAGE'::text NOT NULL,
    status text DEFAULT 'IN_PROGRESS'::text NOT NULL,
    total_pages integer DEFAULT 0 NOT NULL,
    uploaded_pages integer DEFAULT 0 NOT NULL,
    failed_pages integer DEFAULT 0 NOT NULL,
    pages_metadata jsonb DEFAULT '[]'::jsonb NOT NULL,
    error_message text,
    paused_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    chapter_number numeric(8,2),
    chapter_title text,
    volume text,
    language text DEFAULT 'pt-br'::text,
    expires_at timestamp with time zone DEFAULT (now() + '24:00:00'::interval),
    is_committed boolean DEFAULT false,
    metadata jsonb DEFAULT '{}'::jsonb
);


--
-- Name: user; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."user" (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    "emailVerified" boolean DEFAULT true NOT NULL,
    image text,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_blocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_blocks (
    user_id uuid NOT NULL,
    blocked_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_follows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_follows (
    follower_id uuid NOT NULL,
    following_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: verification; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.verification (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    identifier text NOT NULL,
    value text NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: work_glossary_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.work_glossary_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    work_id uuid NOT NULL,
    source_term text NOT NULL,
    preferred_translation text NOT NULL,
    category text DEFAULT 'Geral'::text NOT NULL,
    notes text,
    created_by uuid,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: work_ratings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.work_ratings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    work_id uuid NOT NULL,
    visitor_id text NOT NULL,
    user_id uuid,
    rating smallint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT work_ratings_rating_check CHECK (((rating >= 0) AND (rating <= 5)))
);


--
-- Name: work_references; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.work_references (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    scan_id uuid NOT NULL,
    work_id uuid NOT NULL,
    title text NOT NULL,
    ref_type text DEFAULT 'LINK'::text NOT NULL,
    content text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    notes text,
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: work_scans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.work_scans (
    work_id uuid NOT NULL,
    scan_id uuid NOT NULL,
    is_primary boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'ACTIVE'::text NOT NULL
);


--
-- Name: work_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.work_tags (
    work_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    system_generated boolean DEFAULT false NOT NULL
);


--
-- Name: works; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.works (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    title text NOT NULL,
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    synopsis text DEFAULT ''::text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    author text DEFAULT ''::text NOT NULL,
    artist text DEFAULT ''::text NOT NULL,
    kind text DEFAULT 'MANHWA'::text NOT NULL,
    status text DEFAULT 'ONGOING'::text NOT NULL,
    year integer,
    age_rating integer DEFAULT 12 NOT NULL,
    published boolean DEFAULT false NOT NULL,
    featured boolean DEFAULT false NOT NULL,
    cover_id uuid,
    source_id uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    search_text text DEFAULT ''::text NOT NULL,
    metadata_provenance jsonb DEFAULT '{}'::jsonb NOT NULL,
    content_rating text DEFAULT 'GENERAL'::text NOT NULL,
    views_total bigint DEFAULT 0 NOT NULL,
    latest_chapter_published_at timestamp with time zone,
    first_published_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: xp_awards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.xp_awards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    chapter_id uuid,
    work_id uuid,
    amount integer DEFAULT 25 NOT NULL,
    source text DEFAULT 'web'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ref_id uuid,
    meta jsonb
);


--
-- Name: achievement_unlock_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.achievement_unlock_events ALTER COLUMN id SET DEFAULT nextval('public.achievement_unlock_events_id_seq'::regclass);


--
-- Name: admin_chapter_actions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_chapter_actions ALTER COLUMN id SET DEFAULT nextval('public.admin_chapter_actions_id_seq'::regclass);


--
-- Name: bench_io_m06_canary id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bench_io_m06_canary ALTER COLUMN id SET DEFAULT nextval('public.bench_io_m06_canary_id_seq'::regclass);


--
-- Name: bench_ram_m05_canary id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bench_ram_m05_canary ALTER COLUMN id SET DEFAULT nextval('public.bench_ram_m05_canary_id_seq'::regclass);


--
-- Name: member_achievement_activities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_achievement_activities ALTER COLUMN id SET DEFAULT nextval('public.member_achievement_activities_id_seq'::regclass);


--
-- Name: member_username_changes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_username_changes ALTER COLUMN id SET DEFAULT nextval('public.member_username_changes_id_seq'::regclass);


--
-- Name: reading_sync_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_sync_events ALTER COLUMN id SET DEFAULT nextval('public.reading_sync_events_id_seq'::regclass);


--
-- Name: access_roles access_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.access_roles
    ADD CONSTRAINT access_roles_pkey PRIMARY KEY (user_id);


--
-- Name: account_email_outbox account_email_outbox_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_email_outbox
    ADD CONSTRAINT account_email_outbox_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: account_email_outbox account_email_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_email_outbox
    ADD CONSTRAINT account_email_outbox_pkey PRIMARY KEY (id);


--
-- Name: account account_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account
    ADD CONSTRAINT account_pkey PRIMARY KEY (id);


--
-- Name: achievement_dedup_audit achievement_dedup_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.achievement_dedup_audit
    ADD CONSTRAINT achievement_dedup_audit_pkey PRIMARY KEY (retired_id);


--
-- Name: achievement_unlock_events achievement_unlock_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.achievement_unlock_events
    ADD CONSTRAINT achievement_unlock_events_pkey PRIMARY KEY (id);


--
-- Name: achievement_unlock_events achievement_unlock_events_user_id_achievement_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.achievement_unlock_events
    ADD CONSTRAINT achievement_unlock_events_user_id_achievement_id_key UNIQUE (user_id, achievement_id);


--
-- Name: achievement_user_resets achievement_user_resets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.achievement_user_resets
    ADD CONSTRAINT achievement_user_resets_pkey PRIMARY KEY (user_id);


--
-- Name: achievements achievements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.achievements
    ADD CONSTRAINT achievements_pkey PRIMARY KEY (id);


--
-- Name: admin_chapter_actions admin_chapter_actions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_chapter_actions
    ADD CONSTRAINT admin_chapter_actions_pkey PRIMARY KEY (id);


--
-- Name: alias_only_campaign_rollback alias_only_campaign_rollback_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alias_only_campaign_rollback
    ADD CONSTRAINT alias_only_campaign_rollback_pkey PRIMARY KEY (campaign_id, work_id);


--
-- Name: alias_only_work_checkpoint alias_only_work_checkpoint_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alias_only_work_checkpoint
    ADD CONSTRAINT alias_only_work_checkpoint_pkey PRIMARY KEY (work_id);


--
-- Name: alias_only_work_source_state alias_only_work_source_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alias_only_work_source_state
    ADD CONSTRAINT alias_only_work_source_state_pkey PRIMARY KEY (work_id, source);


--
-- Name: api_session api_session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_session
    ADD CONSTRAINT api_session_pkey PRIMARY KEY (id);


--
-- Name: api_session api_session_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_session
    ADD CONSTRAINT api_session_token_key UNIQUE (token);


--
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);


--
-- Name: auth_abuse_buckets auth_abuse_buckets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auth_abuse_buckets
    ADD CONSTRAINT auth_abuse_buckets_pkey PRIMARY KEY (scope, subject_hash, window_start);


--
-- Name: bench_cpu_m04_canary bench_cpu_m04_canary_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bench_cpu_m04_canary
    ADD CONSTRAINT bench_cpu_m04_canary_pkey PRIMARY KEY (id);


--
-- Name: bench_cpu_substep11_canary bench_cpu_substep11_canary_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bench_cpu_substep11_canary
    ADD CONSTRAINT bench_cpu_substep11_canary_pkey PRIMARY KEY (id);


--
-- Name: bench_io_m06_canary bench_io_m06_canary_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bench_io_m06_canary
    ADD CONSTRAINT bench_io_m06_canary_pkey PRIMARY KEY (id);


--
-- Name: bench_ram_m05_canary bench_ram_m05_canary_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bench_ram_m05_canary
    ADD CONSTRAINT bench_ram_m05_canary_pkey PRIMARY KEY (id);


--
-- Name: catalog_filter_tags catalog_filter_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_filter_tags
    ADD CONSTRAINT catalog_filter_tags_pkey PRIMARY KEY (id);


--
-- Name: catalog_metadata_recovery_checkpoints catalog_metadata_recovery_checkpoints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_metadata_recovery_checkpoints
    ADD CONSTRAINT catalog_metadata_recovery_checkpoints_pkey PRIMARY KEY (campaign_id, work_id);


--
-- Name: catalog_metadata_recovery_proposals catalog_metadata_recovery_proposa_campaign_id_work_id_field_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_metadata_recovery_proposals
    ADD CONSTRAINT catalog_metadata_recovery_proposa_campaign_id_work_id_field_key UNIQUE (campaign_id, work_id, field);


--
-- Name: catalog_metadata_recovery_proposals catalog_metadata_recovery_proposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_metadata_recovery_proposals
    ADD CONSTRAINT catalog_metadata_recovery_proposals_pkey PRIMARY KEY (id);


--
-- Name: catalog_metadata_recovery_rollback catalog_metadata_recovery_rollback_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_metadata_recovery_rollback
    ADD CONSTRAINT catalog_metadata_recovery_rollback_pkey PRIMARY KEY (campaign_id, work_id);


--
-- Name: catalog_metadata_recovery_runs catalog_metadata_recovery_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_metadata_recovery_runs
    ADD CONSTRAINT catalog_metadata_recovery_runs_pkey PRIMARY KEY (campaign_id);


--
-- Name: catalog_metadata_recovery_tag_rollback catalog_metadata_recovery_tag_rollback_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_metadata_recovery_tag_rollback
    ADD CONSTRAINT catalog_metadata_recovery_tag_rollback_pkey PRIMARY KEY (campaign_id, work_id);


--
-- Name: chapter_credit_snapshots chapter_credit_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chapter_credit_snapshots
    ADD CONSTRAINT chapter_credit_snapshots_pkey PRIMARY KEY (id);


--
-- Name: chapter_publication_blocks chapter_publication_blocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chapter_publication_blocks
    ADD CONSTRAINT chapter_publication_blocks_pkey PRIMARY KEY (canonical_key);


--
-- Name: chapter_reactions chapter_reactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chapter_reactions
    ADD CONSTRAINT chapter_reactions_pkey PRIMARY KEY (id);


--
-- Name: chapter_redirects chapter_redirects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chapter_redirects
    ADD CONSTRAINT chapter_redirects_pkey PRIMARY KEY (old_id);


--
-- Name: chapter_scans chapter_scans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chapter_scans
    ADD CONSTRAINT chapter_scans_pkey PRIMARY KEY (chapter_id, scan_id);


--
-- Name: chapter_views chapter_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chapter_views
    ADD CONSTRAINT chapter_views_pkey PRIMARY KEY (id);


--
-- Name: chapters chapters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chapters
    ADD CONSTRAINT chapters_pkey PRIMARY KEY (id);


--
-- Name: comment_likes comment_likes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comment_likes
    ADD CONSTRAINT comment_likes_pkey PRIMARY KEY (user_id, comment_id);


--
-- Name: comment_mentions comment_mentions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comment_mentions
    ADD CONSTRAINT comment_mentions_pkey PRIMARY KEY (comment_id, mentioned_user_id);


--
-- Name: comments comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_pkey PRIMARY KEY (id);


--
-- Name: control_plane_backups control_plane_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.control_plane_backups
    ADD CONSTRAINT control_plane_backups_pkey PRIMARY KEY (id);


--
-- Name: cover_vision_work_tasks cover_vision_work_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cover_vision_work_tasks
    ADD CONSTRAINT cover_vision_work_tasks_pkey PRIMARY KEY (work_id);


--
-- Name: editor_invites editor_invites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editor_invites
    ADD CONSTRAINT editor_invites_pkey PRIMARY KEY (email);


--
-- Name: hero_discovery_selection hero_discovery_selection_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hero_discovery_selection
    ADD CONSTRAINT hero_discovery_selection_pkey PRIMARY KEY (rotation_slot, adult_allowed);


--
-- Name: importer_chapter_identity_merges importer_chapter_identity_merges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_chapter_identity_merges
    ADD CONSTRAINT importer_chapter_identity_merges_pkey PRIMARY KEY (retired_chapter_id);


--
-- Name: importer_chapter_manifest importer_chapter_manifest_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_chapter_manifest
    ADD CONSTRAINT importer_chapter_manifest_pkey PRIMARY KEY (id);


--
-- Name: importer_chapter_mappings importer_chapter_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_chapter_mappings
    ADD CONSTRAINT importer_chapter_mappings_pkey PRIMARY KEY (id);


--
-- Name: importer_checkpoints importer_checkpoints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_checkpoints
    ADD CONSTRAINT importer_checkpoints_pkey PRIMARY KEY (id);


--
-- Name: importer_confirmed_gaps importer_confirmed_gaps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_confirmed_gaps
    ADD CONSTRAINT importer_confirmed_gaps_pkey PRIMARY KEY (id);


--
-- Name: importer_diagnostic_telemetry importer_diagnostic_telemetry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_diagnostic_telemetry
    ADD CONSTRAINT importer_diagnostic_telemetry_pkey PRIMARY KEY (id);


--
-- Name: importer_job_metrics importer_job_metrics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_job_metrics
    ADD CONSTRAINT importer_job_metrics_pkey PRIMARY KEY (id);


--
-- Name: importer_lite_chapter_sources importer_lite_chapter_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_chapter_sources
    ADD CONSTRAINT importer_lite_chapter_sources_pkey PRIMARY KEY (id);


--
-- Name: importer_lite_chapter_sources importer_lite_chapter_sources_source_source_chapter_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_chapter_sources
    ADD CONSTRAINT importer_lite_chapter_sources_source_source_chapter_id_key UNIQUE (source, source_chapter_id);


--
-- Name: importer_lite_chapter_sources importer_lite_chapter_sources_work_id_canonical_chapter_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_chapter_sources
    ADD CONSTRAINT importer_lite_chapter_sources_work_id_canonical_chapter_key_key UNIQUE (work_id, canonical_chapter_key, source, source_chapter_id);


--
-- Name: importer_lite_chapters importer_lite_chapters_chapter_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_chapters
    ADD CONSTRAINT importer_lite_chapters_chapter_id_key UNIQUE (chapter_id);


--
-- Name: importer_lite_chapters importer_lite_chapters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_chapters
    ADD CONSTRAINT importer_lite_chapters_pkey PRIMARY KEY (work_id, canonical_chapter_key);


--
-- Name: importer_lite_metadata_enrichment importer_lite_metadata_enrichment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_metadata_enrichment
    ADD CONSTRAINT importer_lite_metadata_enrichment_pkey PRIMARY KEY (source, source_work_id);


--
-- Name: importer_lite_metadata_product_metrics importer_lite_metadata_product_metrics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_metadata_product_metrics
    ADD CONSTRAINT importer_lite_metadata_product_metrics_pkey PRIMARY KEY (work_id);


--
-- Name: importer_lite_metadata_source_cursor importer_lite_metadata_source_cursor_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_metadata_source_cursor
    ADD CONSTRAINT importer_lite_metadata_source_cursor_pkey PRIMARY KEY (cursor_name);


--
-- Name: importer_lite_ready_works importer_lite_ready_works_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_ready_works
    ADD CONSTRAINT importer_lite_ready_works_pkey PRIMARY KEY (work_key);


--
-- Name: importer_lite_source_health importer_lite_source_health_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_source_health
    ADD CONSTRAINT importer_lite_source_health_pkey PRIMARY KEY (source);


--
-- Name: importer_lite_tasks importer_lite_tasks_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_tasks
    ADD CONSTRAINT importer_lite_tasks_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: importer_lite_tasks importer_lite_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_tasks
    ADD CONSTRAINT importer_lite_tasks_pkey PRIMARY KEY (id);


--
-- Name: importer_lite_uploads importer_lite_uploads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_uploads
    ADD CONSTRAINT importer_lite_uploads_pkey PRIMARY KEY (id);


--
-- Name: importer_lite_uploads importer_lite_uploads_task_id_page_position_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_uploads
    ADD CONSTRAINT importer_lite_uploads_task_id_page_position_key UNIQUE (task_id, page_position);


--
-- Name: importer_p0_cycles importer_p0_cycles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_p0_cycles
    ADD CONSTRAINT importer_p0_cycles_pkey PRIMARY KEY (cycle_id);


--
-- Name: importer_p0_pair_coverage_checkpoints importer_p0_pair_coverage_checkpoints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_p0_pair_coverage_checkpoints
    ADD CONSTRAINT importer_p0_pair_coverage_checkpoints_pkey PRIMARY KEY (cycle_id);


--
-- Name: importer_p2_onboarding_checkpoints importer_p2_onboarding_checkpoints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_p2_onboarding_checkpoints
    ADD CONSTRAINT importer_p2_onboarding_checkpoints_pkey PRIMARY KEY (candidate_key);


--
-- Name: importer_publication_events importer_publication_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_publication_events
    ADD CONSTRAINT importer_publication_events_pkey PRIMARY KEY (chapter_id);


--
-- Name: importer_queue importer_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_queue
    ADD CONSTRAINT importer_queue_pkey PRIMARY KEY (id);


--
-- Name: importer_rate_buckets importer_rate_buckets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_rate_buckets
    ADD CONSTRAINT importer_rate_buckets_pkey PRIMARY KEY (bucket_minute);


--
-- Name: importer_retired_source_records importer_retired_source_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_retired_source_records
    ADD CONSTRAINT importer_retired_source_records_pkey PRIMARY KEY (source, record_type, original_id);


--
-- Name: importer_scheduler_state importer_scheduler_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_scheduler_state
    ADD CONSTRAINT importer_scheduler_state_pkey PRIMARY KEY (key);


--
-- Name: importer_source_retirement_runs importer_source_retirement_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_source_retirement_runs
    ADD CONSTRAINT importer_source_retirement_runs_pkey PRIMARY KEY (id);


--
-- Name: importer_sources importer_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_sources
    ADD CONSTRAINT importer_sources_pkey PRIMARY KEY (id);


--
-- Name: importer_staff_audit importer_staff_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_staff_audit
    ADD CONSTRAINT importer_staff_audit_pkey PRIMARY KEY (id);


--
-- Name: importer_staff_requests importer_staff_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_staff_requests
    ADD CONSTRAINT importer_staff_requests_pkey PRIMARY KEY (id);


--
-- Name: importer_telemetry importer_telemetry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_telemetry
    ADD CONSTRAINT importer_telemetry_pkey PRIMARY KEY (id);


--
-- Name: importer_work_health importer_work_health_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_work_health
    ADD CONSTRAINT importer_work_health_pkey PRIMARY KEY (work_id);


--
-- Name: importer_work_lifecycle importer_work_lifecycle_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_work_lifecycle
    ADD CONSTRAINT importer_work_lifecycle_pkey PRIMARY KEY (work_id);


--
-- Name: importer_work_mappings importer_work_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_work_mappings
    ADD CONSTRAINT importer_work_mappings_pkey PRIMARY KEY (id);


--
-- Name: library library_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.library
    ADD CONSTRAINT library_pkey PRIMARY KEY (user_id, work_id);


--
-- Name: likes likes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.likes
    ADD CONSTRAINT likes_pkey PRIMARY KEY (user_id, work_id);


--
-- Name: media_locations media_locations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media_locations
    ADD CONSTRAINT media_locations_pkey PRIMARY KEY (id);


--
-- Name: media media_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_pkey PRIMARY KEY (id);


--
-- Name: media_records media_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media_records
    ADD CONSTRAINT media_records_pkey PRIMARY KEY (id);


--
-- Name: media_recovery media_recovery_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media_recovery
    ADD CONSTRAINT media_recovery_pkey PRIMARY KEY (media_id);


--
-- Name: member_achievement_activities member_achievement_activities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_achievement_activities
    ADD CONSTRAINT member_achievement_activities_pkey PRIMARY KEY (id);


--
-- Name: member_achievement_activities member_achievement_activities_user_id_activity_type_dedupe__key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_achievement_activities
    ADD CONSTRAINT member_achievement_activities_user_id_activity_type_dedupe__key UNIQUE (user_id, activity_type, dedupe_key);


--
-- Name: member_achievements member_achievements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_achievements
    ADD CONSTRAINT member_achievements_pkey PRIMARY KEY (user_id, achievement_id);


--
-- Name: member_inventory member_inventory_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_inventory
    ADD CONSTRAINT member_inventory_pkey PRIMARY KEY (user_id, item_id);


--
-- Name: member_notification_preferences member_notification_preferences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_notification_preferences
    ADD CONSTRAINT member_notification_preferences_pkey PRIMARY KEY (user_id);


--
-- Name: member_pending_email_changes member_pending_email_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_pending_email_changes
    ADD CONSTRAINT member_pending_email_changes_pkey PRIMARY KEY (user_id);


--
-- Name: member_recovery_codes member_recovery_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_recovery_codes
    ADD CONSTRAINT member_recovery_codes_pkey PRIMARY KEY (user_id, code_hash);


--
-- Name: member_sessions member_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_sessions
    ADD CONSTRAINT member_sessions_pkey PRIMARY KEY (id);


--
-- Name: member_totp member_totp_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_totp
    ADD CONSTRAINT member_totp_pkey PRIMARY KEY (user_id);


--
-- Name: member_username_changes member_username_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_username_changes
    ADD CONSTRAINT member_username_changes_pkey PRIMARY KEY (id);


--
-- Name: member_username_history member_username_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_username_history
    ADD CONSTRAINT member_username_history_pkey PRIMARY KEY (old_username);


--
-- Name: members members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.members
    ADD CONSTRAINT members_pkey PRIMARY KEY (id);


--
-- Name: mihon_tokens mihon_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mihon_tokens
    ADD CONSTRAINT mihon_tokens_pkey PRIMARY KEY (id);


--
-- Name: notification_email_relay_health notification_email_relay_health_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_email_relay_health
    ADD CONSTRAINT notification_email_relay_health_pkey PRIMARY KEY (id);


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: nox_m03_cpu_telemetry nox_m03_cpu_telemetry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nox_m03_cpu_telemetry
    ADD CONSTRAINT nox_m03_cpu_telemetry_pkey PRIMARY KEY (id);


--
-- Name: nox_pg_migrations nox_pg_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nox_pg_migrations
    ADD CONSTRAINT nox_pg_migrations_pkey PRIMARY KEY (filename);


--
-- Name: nox_schema_migrations nox_schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nox_schema_migrations
    ADD CONSTRAINT nox_schema_migrations_pkey PRIMARY KEY (filename);


--
-- Name: pages pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pages
    ADD CONSTRAINT pages_pkey PRIMARY KEY (chapter_id, "position");


--
-- Name: progresso progresso_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.progresso
    ADD CONSTRAINT progresso_pkey PRIMARY KEY (chat_id);


--
-- Name: ptbr_primary_title_campaign ptbr_primary_title_campaign_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ptbr_primary_title_campaign
    ADD CONSTRAINT ptbr_primary_title_campaign_pkey PRIMARY KEY (campaign_id, work_id);


--
-- Name: reading reading_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading
    ADD CONSTRAINT reading_pkey PRIMARY KEY (user_id, chapter_id);


--
-- Name: reading_sessions reading_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_sessions
    ADD CONSTRAINT reading_sessions_pkey PRIMARY KEY (user_id, chapter_id);


--
-- Name: reading_sync_events reading_sync_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_sync_events
    ADD CONSTRAINT reading_sync_events_pkey PRIMARY KEY (id);


--
-- Name: reading_sync_events reading_sync_events_user_id_client_source_client_event_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_sync_events
    ADD CONSTRAINT reading_sync_events_user_id_client_source_client_event_id_key UNIQUE (user_id, client_source, client_event_id);


--
-- Name: reading_time_sessions reading_time_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_time_sessions
    ADD CONSTRAINT reading_time_sessions_pkey PRIMARY KEY (id);


--
-- Name: reading_time_sessions reading_time_sessions_user_id_chapter_id_session_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_time_sessions
    ADD CONSTRAINT reading_time_sessions_user_id_chapter_id_session_token_key UNIQUE (user_id, chapter_id, session_token);


--
-- Name: reports reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_pkey PRIMARY KEY (id);


--
-- Name: scan_academy_tutorials scan_academy_tutorials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_academy_tutorials
    ADD CONSTRAINT scan_academy_tutorials_pkey PRIMARY KEY (id);


--
-- Name: scan_activity scan_activity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_activity
    ADD CONSTRAINT scan_activity_pkey PRIMARY KEY (id);


--
-- Name: scan_application_answers scan_application_answers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_application_answers
    ADD CONSTRAINT scan_application_answers_pkey PRIMARY KEY (id);


--
-- Name: scan_applications scan_applications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_applications
    ADD CONSTRAINT scan_applications_pkey PRIMARY KEY (id);


--
-- Name: scan_attachments scan_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_attachments
    ADD CONSTRAINT scan_attachments_pkey PRIMARY KEY (id);


--
-- Name: scan_channel_preferences scan_channel_preferences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_channel_preferences
    ADD CONSTRAINT scan_channel_preferences_pkey PRIMARY KEY (id);


--
-- Name: scan_channel_read_states scan_channel_read_states_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_channel_read_states
    ADD CONSTRAINT scan_channel_read_states_pkey PRIMARY KEY (id);


--
-- Name: scan_channel_read_states_ysql scan_channel_read_states_ysql_channel_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_channel_read_states_ysql
    ADD CONSTRAINT scan_channel_read_states_ysql_channel_id_user_id_key UNIQUE (channel_id, user_id);


--
-- Name: scan_channel_read_states_ysql scan_channel_read_states_ysql_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_channel_read_states_ysql
    ADD CONSTRAINT scan_channel_read_states_ysql_pkey PRIMARY KEY (id);


--
-- Name: scan_channels scan_channels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_channels
    ADD CONSTRAINT scan_channels_pkey PRIMARY KEY (id);


--
-- Name: scan_chapter_note_events scan_chapter_note_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_note_events
    ADD CONSTRAINT scan_chapter_note_events_pkey PRIMARY KEY (id);


--
-- Name: scan_chapter_notes scan_chapter_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_notes
    ADD CONSTRAINT scan_chapter_notes_pkey PRIMARY KEY (id);


--
-- Name: scan_chapter_qc_issues scan_chapter_qc_issues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_qc_issues
    ADD CONSTRAINT scan_chapter_qc_issues_pkey PRIMARY KEY (id);


--
-- Name: scan_chapter_stages scan_chapter_stages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_stages
    ADD CONSTRAINT scan_chapter_stages_pkey PRIMARY KEY (id);


--
-- Name: scan_chapter_timeline scan_chapter_timeline_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_timeline
    ADD CONSTRAINT scan_chapter_timeline_pkey PRIMARY KEY (id);


--
-- Name: scan_checklist_configs scan_checklist_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_checklist_configs
    ADD CONSTRAINT scan_checklist_configs_pkey PRIMARY KEY (id);


--
-- Name: scan_comment_likes scan_comment_likes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_comment_likes
    ADD CONSTRAINT scan_comment_likes_pkey PRIMARY KEY (user_id, comment_id);


--
-- Name: scan_comment_reports scan_comment_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_comment_reports
    ADD CONSTRAINT scan_comment_reports_pkey PRIMARY KEY (id);


--
-- Name: scan_comments scan_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_comments
    ADD CONSTRAINT scan_comments_pkey PRIMARY KEY (id);


--
-- Name: scan_email_outbox scan_email_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_email_outbox
    ADD CONSTRAINT scan_email_outbox_pkey PRIMARY KEY (id);


--
-- Name: scan_email_outbox_ysql scan_email_outbox_ysql_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_email_outbox_ysql
    ADD CONSTRAINT scan_email_outbox_ysql_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: scan_email_outbox_ysql scan_email_outbox_ysql_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_email_outbox_ysql
    ADD CONSTRAINT scan_email_outbox_ysql_pkey PRIMARY KEY (id);


--
-- Name: scan_global_audit_log scan_global_audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_global_audit_log
    ADD CONSTRAINT scan_global_audit_log_pkey PRIMARY KEY (id);


--
-- Name: scan_integrations scan_integrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_integrations
    ADD CONSTRAINT scan_integrations_pkey PRIMARY KEY (id);


--
-- Name: scan_invites scan_invites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_invites
    ADD CONSTRAINT scan_invites_pkey PRIMARY KEY (id);


--
-- Name: scan_member_onboarding scan_member_onboarding_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_member_onboarding
    ADD CONSTRAINT scan_member_onboarding_pkey PRIMARY KEY (id);


--
-- Name: scan_member_positions scan_member_positions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_member_positions
    ADD CONSTRAINT scan_member_positions_pkey PRIMARY KEY (id);


--
-- Name: scan_members scan_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_members
    ADD CONSTRAINT scan_members_pkey PRIMARY KEY (scan_id, user_id);


--
-- Name: scan_message_mentions scan_message_mentions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_message_mentions
    ADD CONSTRAINT scan_message_mentions_pkey PRIMARY KEY (id);


--
-- Name: scan_message_mentions_ysql scan_message_mentions_ysql_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_message_mentions_ysql
    ADD CONSTRAINT scan_message_mentions_ysql_pkey PRIMARY KEY (id);


--
-- Name: scan_message_reactions scan_message_reactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_message_reactions
    ADD CONSTRAINT scan_message_reactions_pkey PRIMARY KEY (id);


--
-- Name: scan_message_threads scan_message_threads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_message_threads
    ADD CONSTRAINT scan_message_threads_pkey PRIMARY KEY (id);


--
-- Name: scan_messages scan_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_messages
    ADD CONSTRAINT scan_messages_pkey PRIMARY KEY (id);


--
-- Name: scan_mural_comments scan_mural_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_mural_comments
    ADD CONSTRAINT scan_mural_comments_pkey PRIMARY KEY (id);


--
-- Name: scan_mural_posts scan_mural_posts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_mural_posts
    ADD CONSTRAINT scan_mural_posts_pkey PRIMARY KEY (id);


--
-- Name: scan_mural_reactions scan_mural_reactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_mural_reactions
    ADD CONSTRAINT scan_mural_reactions_pkey PRIMARY KEY (id);


--
-- Name: scan_notification_dedupe scan_notification_dedupe_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_notification_dedupe
    ADD CONSTRAINT scan_notification_dedupe_pkey PRIMARY KEY (scan_id, user_id, dedupe_key);


--
-- Name: scan_notification_preferences scan_notification_preferences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_notification_preferences
    ADD CONSTRAINT scan_notification_preferences_pkey PRIMARY KEY (id);


--
-- Name: scan_notifications scan_notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_notifications
    ADD CONSTRAINT scan_notifications_pkey PRIMARY KEY (id);


--
-- Name: scan_onboarding_templates scan_onboarding_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_onboarding_templates
    ADD CONSTRAINT scan_onboarding_templates_pkey PRIMARY KEY (id);


--
-- Name: scan_partner_requests scan_partner_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_partner_requests
    ADD CONSTRAINT scan_partner_requests_pkey PRIMARY KEY (id);


--
-- Name: scan_pipeline_stage_seen scan_pipeline_stage_seen_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_pipeline_stage_seen
    ADD CONSTRAINT scan_pipeline_stage_seen_pkey PRIMARY KEY (id);


--
-- Name: scan_pipeline_templates scan_pipeline_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_pipeline_templates
    ADD CONSTRAINT scan_pipeline_templates_pkey PRIMARY KEY (id);


--
-- Name: scan_pipeline_upload_attempts scan_pipeline_upload_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_pipeline_upload_attempts
    ADD CONSTRAINT scan_pipeline_upload_attempts_pkey PRIMARY KEY (id);


--
-- Name: scan_positions scan_positions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_positions
    ADD CONSTRAINT scan_positions_pkey PRIMARY KEY (id);


--
-- Name: scan_production_chapters scan_production_chapters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_production_chapters
    ADD CONSTRAINT scan_production_chapters_pkey PRIMARY KEY (id);


--
-- Name: scan_production_files scan_production_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_production_files
    ADD CONSTRAINT scan_production_files_pkey PRIMARY KEY (id);


--
-- Name: scan_project_requests scan_project_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_project_requests
    ADD CONSTRAINT scan_project_requests_pkey PRIMARY KEY (id);


--
-- Name: scan_qc_comments scan_qc_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_qc_comments
    ADD CONSTRAINT scan_qc_comments_pkey PRIMARY KEY (id);


--
-- Name: scan_recruitment_openings scan_recruitment_openings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_recruitment_openings
    ADD CONSTRAINT scan_recruitment_openings_pkey PRIMARY KEY (id);


--
-- Name: scan_recruitment_questions scan_recruitment_questions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_recruitment_questions
    ADD CONSTRAINT scan_recruitment_questions_pkey PRIMARY KEY (id);


--
-- Name: scan_slug_history scan_slug_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_slug_history
    ADD CONSTRAINT scan_slug_history_pkey PRIMARY KEY (id);


--
-- Name: scan_staff_notes scan_staff_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_staff_notes
    ADD CONSTRAINT scan_staff_notes_pkey PRIMARY KEY (id);


--
-- Name: scan_storage_usage scan_storage_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_storage_usage
    ADD CONSTRAINT scan_storage_usage_pkey PRIMARY KEY (scan_id);


--
-- Name: scan_task_comments scan_task_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_task_comments
    ADD CONSTRAINT scan_task_comments_pkey PRIMARY KEY (id);


--
-- Name: scan_task_handoffs scan_task_handoffs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_task_handoffs
    ADD CONSTRAINT scan_task_handoffs_pkey PRIMARY KEY (id);


--
-- Name: scan_tasks scan_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_tasks
    ADD CONSTRAINT scan_tasks_pkey PRIMARY KEY (id);


--
-- Name: scan_transfer_requests scan_transfer_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_transfer_requests
    ADD CONSTRAINT scan_transfer_requests_pkey PRIMARY KEY (id);


--
-- Name: scan_tutorial_reads scan_tutorial_reads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_tutorial_reads
    ADD CONSTRAINT scan_tutorial_reads_pkey PRIMARY KEY (id);


--
-- Name: scan_tutorial_versions scan_tutorial_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_tutorial_versions
    ADD CONSTRAINT scan_tutorial_versions_pkey PRIMARY KEY (id);


--
-- Name: scan_wiki_pages scan_wiki_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_wiki_pages
    ADD CONSTRAINT scan_wiki_pages_pkey PRIMARY KEY (id);


--
-- Name: scan_wiki_versions scan_wiki_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_wiki_versions
    ADD CONSTRAINT scan_wiki_versions_pkey PRIMARY KEY (id);


--
-- Name: scan_work_uploaders scan_work_uploaders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_work_uploaders
    ADD CONSTRAINT scan_work_uploaders_pkey PRIMARY KEY (id);


--
-- Name: scan_work_workflow_overrides scan_work_workflow_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_work_workflow_overrides
    ADD CONSTRAINT scan_work_workflow_overrides_pkey PRIMARY KEY (id);


--
-- Name: scan_workflow_stages scan_workflow_stages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_workflow_stages
    ADD CONSTRAINT scan_workflow_stages_pkey PRIMARY KEY (id);


--
-- Name: scans scans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scans
    ADD CONSTRAINT scans_pkey PRIMARY KEY (id);


--
-- Name: session session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (id);


--
-- Name: session session_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_token_key UNIQUE (token);


--
-- Name: settings settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_pkey PRIMARY KEY (key);


--
-- Name: shop_items shop_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shop_items
    ADD CONSTRAINT shop_items_pkey PRIMARY KEY (id);


--
-- Name: staff_api_tokens staff_api_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_api_tokens
    ADD CONSTRAINT staff_api_tokens_pkey PRIMARY KEY (id);


--
-- Name: staff_api_tokens staff_api_tokens_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_api_tokens
    ADD CONSTRAINT staff_api_tokens_token_hash_key UNIQUE (token_hash);


--
-- Name: storage_pools storage_pools_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_pools
    ADD CONSTRAINT storage_pools_pkey PRIMARY KEY (id);


--
-- Name: storage_shard_group_members storage_shard_group_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_shard_group_members
    ADD CONSTRAINT storage_shard_group_members_pkey PRIMARY KEY (group_id, shard_id);


--
-- Name: storage_shard_groups storage_shard_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_shard_groups
    ADD CONSTRAINT storage_shard_groups_pkey PRIMARY KEY (id);


--
-- Name: storage_shards storage_shards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_shards
    ADD CONSTRAINT storage_shards_pkey PRIMARY KEY (id);


--
-- Name: tags tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);


--
-- Name: upload_session_pages upload_session_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.upload_session_pages
    ADD CONSTRAINT upload_session_pages_pkey PRIMARY KEY (id);


--
-- Name: upload_sessions upload_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.upload_sessions
    ADD CONSTRAINT upload_sessions_pkey PRIMARY KEY (id);


--
-- Name: upload_session_pages uq_upload_session_page_index; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.upload_session_pages
    ADD CONSTRAINT uq_upload_session_page_index UNIQUE (session_id, page_index);


--
-- Name: user_blocks user_blocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_blocks
    ADD CONSTRAINT user_blocks_pkey PRIMARY KEY (user_id, blocked_id);


--
-- Name: user user_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT user_email_key UNIQUE (email);


--
-- Name: user_follows user_follows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_follows
    ADD CONSTRAINT user_follows_pkey PRIMARY KEY (follower_id, following_id);


--
-- Name: user user_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT user_pkey PRIMARY KEY (id);


--
-- Name: verification verification_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.verification
    ADD CONSTRAINT verification_pkey PRIMARY KEY (id);


--
-- Name: work_glossary_entries work_glossary_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_glossary_entries
    ADD CONSTRAINT work_glossary_entries_pkey PRIMARY KEY (id);


--
-- Name: work_ratings work_ratings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_ratings
    ADD CONSTRAINT work_ratings_pkey PRIMARY KEY (id);


--
-- Name: work_ratings work_ratings_work_id_visitor_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_ratings
    ADD CONSTRAINT work_ratings_work_id_visitor_id_key UNIQUE (work_id, visitor_id);


--
-- Name: work_references work_references_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_references
    ADD CONSTRAINT work_references_pkey PRIMARY KEY (id);


--
-- Name: work_scans work_scans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_scans
    ADD CONSTRAINT work_scans_pkey PRIMARY KEY (work_id, scan_id);


--
-- Name: work_tags work_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_tags
    ADD CONSTRAINT work_tags_pkey PRIMARY KEY (work_id, tag_id);


--
-- Name: works works_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.works
    ADD CONSTRAINT works_pkey PRIMARY KEY (id);


--
-- Name: xp_awards xp_awards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.xp_awards
    ADD CONSTRAINT xp_awards_pkey PRIMARY KEY (id);


--
-- Name: account_email_outbox_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX account_email_outbox_due_idx ON public.account_email_outbox USING btree (scheduled_at, created_at) WHERE (status = 'PENDING'::text);


--
-- Name: account_email_outbox_lease_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX account_email_outbox_lease_idx ON public.account_email_outbox USING btree (lease_expires_at) WHERE (status = 'PROCESSING'::text);


--
-- Name: account_email_outbox_terminal_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX account_email_outbox_terminal_idx ON public.account_email_outbox USING btree (terminal_at) WHERE (terminal_at IS NOT NULL);


--
-- Name: api_session_expires_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_session_expires_idx ON public.api_session USING btree (expires_at);


--
-- Name: auth_abuse_buckets_window_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX auth_abuse_buckets_window_idx ON public.auth_abuse_buckets USING btree (window_start);


--
-- Name: chapter_reactions_chapter_id_visitor_id_emoji_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chapter_reactions_chapter_id_visitor_id_emoji_key ON public.chapter_reactions USING btree (chapter_id, visitor_id, emoji);


--
-- Name: chapters_reader_canonical_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chapters_reader_canonical_order_idx ON public.chapters USING btree (work_id, chapter_order_key, canonical_chapter_key, id) WHERE (published_at IS NOT NULL);


--
-- Name: chapters_source_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chapters_source_id_key ON public.chapters USING btree (source_id);


--
-- Name: chapters_work_canonical_chapter_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chapters_work_canonical_chapter_key_uq ON public.chapters USING btree (work_id, canonical_chapter_key) WHERE (canonical_chapter_key IS NOT NULL);


--
-- Name: control_plane_backups_backup_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX control_plane_backups_backup_id_key ON public.control_plane_backups USING btree (backup_id);


--
-- Name: hero_discovery_selection_selected_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX hero_discovery_selection_selected_idx ON public.hero_discovery_selection USING btree (selected_at DESC);


--
-- Name: idx_ach_unlock_events_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ach_unlock_events_pending ON public.achievement_unlock_events USING btree (user_id, created_at, id) WHERE (seen_at IS NULL);


--
-- Name: idx_achievements_cat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_achievements_cat ON public.achievements USING btree (category, order_index);


--
-- Name: idx_alias_only_checkpoint_campaign; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_alias_only_checkpoint_campaign ON public.alias_only_work_checkpoint USING btree (campaign_id);


--
-- Name: idx_alias_only_checkpoint_recheck; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_alias_only_checkpoint_recheck ON public.alias_only_work_checkpoint USING btree (next_recheck_at) WHERE (next_recheck_at IS NOT NULL);


--
-- Name: idx_alias_only_source_retry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_alias_only_source_retry ON public.alias_only_work_source_state USING btree (status, next_retry_at) WHERE (next_retry_at IS NOT NULL);


--
-- Name: idx_audit_log_action_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_log_action_created_at ON public.audit_log USING btree (action, created_at DESC);


--
-- Name: idx_audit_log_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_log_created_at ON public.audit_log USING btree (created_at DESC);


--
-- Name: idx_chapter_reactions_chapter; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapter_reactions_chapter ON public.chapter_reactions USING btree (chapter_id, emoji);


--
-- Name: idx_chapter_reactions_visitor_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapter_reactions_visitor_created ON public.chapter_reactions USING btree (visitor_id, created_at DESC);


--
-- Name: idx_chapter_scans_scan; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapter_scans_scan ON public.chapter_scans USING btree (scan_id);


--
-- Name: idx_chapter_views_chap_anon; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapter_views_chap_anon ON public.chapter_views USING btree (chapter_id, anonymous_hash, viewed_at);


--
-- Name: idx_chapter_views_chap_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapter_views_chap_user ON public.chapter_views USING btree (chapter_id, user_id, viewed_at);


--
-- Name: idx_chapter_views_dedupe_anon; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapter_views_dedupe_anon ON public.chapter_views USING btree (chapter_id, anonymous_hash, viewed_at DESC) WHERE (anonymous_hash IS NOT NULL);


--
-- Name: idx_chapter_views_dedupe_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapter_views_dedupe_user ON public.chapter_views USING btree (chapter_id, user_id, viewed_at DESC) WHERE (user_id IS NOT NULL);


--
-- Name: idx_chapter_views_work_views; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapter_views_work_views ON public.chapter_views USING btree (work_id, viewed_at DESC);


--
-- Name: idx_chapters_published_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapters_published_at ON public.chapters USING btree (published_at DESC, id DESC);


--
-- Name: idx_chapters_timeline_published_desc_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapters_timeline_published_desc_id ON public.chapters USING btree (published_at DESC, id DESC) WHERE (published_at IS NOT NULL);


--
-- Name: idx_chapters_work_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapters_work_id ON public.chapters USING btree (work_id);


--
-- Name: idx_chapters_work_pub; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapters_work_pub ON public.chapters USING btree (work_id, published_at DESC);


--
-- Name: idx_chapters_work_published_desc_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chapters_work_published_desc_id ON public.chapters USING btree (work_id, published_at DESC, id DESC) WHERE (published_at IS NOT NULL);


--
-- Name: idx_cmr_checkpoints_retry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cmr_checkpoints_retry ON public.catalog_metadata_recovery_checkpoints USING btree (campaign_id, status, next_retry_at) WHERE (status = 'PENDING_RETRY'::text);


--
-- Name: idx_cmr_proposals_decision; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cmr_proposals_decision ON public.catalog_metadata_recovery_proposals USING btree (campaign_id, decision, field);


--
-- Name: idx_cmr_tag_rollback_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cmr_tag_rollback_active ON public.catalog_metadata_recovery_tag_rollback USING btree (campaign_id) WHERE (rolled_back_at IS NULL);


--
-- Name: idx_comments_deleted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_comments_deleted ON public.comments USING btree (deleted) WHERE (deleted = true);


--
-- Name: idx_comments_user_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_comments_user_active ON public.comments USING btree (user_id, created_at DESC) WHERE (removed = false);


--
-- Name: idx_cover_vision_tasks_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cover_vision_tasks_due ON public.cover_vision_work_tasks USING btree (status, next_retry_at, created_at);


--
-- Name: idx_diag_telemetry_session; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_diag_telemetry_session ON public.importer_diagnostic_telemetry USING btree (session_id, created_at DESC);


--
-- Name: idx_importer_chapter_mappings_work; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_chapter_mappings_work ON public.importer_chapter_mappings USING btree (work_id, chapter_sort_key);


--
-- Name: idx_importer_confirmed_gaps_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_confirmed_gaps_lookup ON public.importer_confirmed_gaps USING btree (work_id, start_sort_key, end_sort_key);


--
-- Name: idx_importer_mappings_staged; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_mappings_staged ON public.importer_chapter_mappings USING btree (work_id, chapter_sort_key) WHERE (status = ANY (ARRAY['STAGED'::text, 'WAITING_FOR_GAP'::text]));


--
-- Name: idx_importer_mappings_status_sort; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_mappings_status_sort ON public.importer_chapter_mappings USING btree (status, chapter_sort_key);


--
-- Name: idx_importer_mappings_status_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_mappings_status_updated ON public.importer_chapter_mappings USING btree (status, updated_at DESC);


--
-- Name: idx_importer_queue_active_work; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_queue_active_work ON public.importer_queue USING btree (((payload ->> 'workId'::text)), chapter_sort_key) WHERE ((status = ANY (ARRAY['QUEUED'::text, 'IMPORTING'::text, 'RETRY'::text])) AND (task_type = 'IMPORT_CHAPTER'::text));


--
-- Name: idx_importer_queue_fetch; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_queue_fetch ON public.importer_queue USING btree (source, status, task_type, created_at);


--
-- Name: idx_importer_queue_one_importing_canonical_chapter; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_importer_queue_one_importing_canonical_chapter ON public.importer_queue USING btree (((payload ->> 'workId'::text)), chapter_sort_key) WHERE ((task_type = 'IMPORT_CHAPTER'::text) AND (status = 'IMPORTING'::text) AND (payload ? 'workId'::text) AND (chapter_sort_key IS NOT NULL));


--
-- Name: idx_importer_queue_p1_claim; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_queue_p1_claim ON public.importer_queue USING btree (priority DESC, chapter_sort_key) WHERE ((status = ANY (ARRAY['QUEUED'::text, 'RETRY'::text])) AND (task_type = 'IMPORT_CHAPTER'::text));


--
-- Name: idx_importer_queue_p1_claim_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_queue_p1_claim_source ON public.importer_queue USING btree (source, priority DESC, chapter_sort_key) WHERE ((status = ANY (ARRAY['QUEUED'::text, 'RETRY'::text])) AND (task_type = 'IMPORT_CHAPTER'::text));


--
-- Name: idx_importer_queue_p1_paused; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_queue_p1_paused ON public.importer_queue USING btree (priority DESC, chapter_sort_key) WHERE ((status = 'PAUSED_BY_STAFF'::text) AND (task_type = 'IMPORT_CHAPTER'::text));


--
-- Name: idx_importer_queue_p1_paused_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_queue_p1_paused_source ON public.importer_queue USING btree (source, priority DESC, chapter_sort_key) WHERE ((status = 'PAUSED_BY_STAFF'::text) AND (task_type = 'IMPORT_CHAPTER'::text));


--
-- Name: idx_importer_queue_status_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_queue_status_updated ON public.importer_queue USING btree (status, updated_at DESC);


--
-- Name: idx_importer_queue_work_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_queue_work_id ON public.importer_queue USING btree (((payload ->> 'workId'::text)));


--
-- Name: idx_importer_rate_buckets_minute; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_rate_buckets_minute ON public.importer_rate_buckets USING btree (bucket_minute DESC);


--
-- Name: idx_importer_work_mappings_source_slug; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_work_mappings_source_slug ON public.importer_work_mappings USING btree (source_slug);


--
-- Name: idx_importer_work_mappings_source_title; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_work_mappings_source_title ON public.importer_work_mappings USING btree (source_title);


--
-- Name: idx_importer_work_mappings_sync_upd; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_work_mappings_sync_upd ON public.importer_work_mappings USING btree (sync_status, updated_at DESC);


--
-- Name: idx_importer_work_mappings_work_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_importer_work_mappings_work_id ON public.importer_work_mappings USING btree (work_id);


--
-- Name: idx_library_user_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_library_user_updated ON public.library USING btree (user_id, updated_at DESC);


--
-- Name: idx_maa_user_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_maa_user_type ON public.member_achievement_activities USING btree (user_id, activity_type, created_at DESC);


--
-- Name: idx_media_sha256_ready; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_media_sha256_ready ON public.media USING btree (sha256) WHERE (storage_ready = true);


--
-- Name: idx_notifications_email_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_email_due ON public.notifications USING btree (email_next_attempt_at) WHERE (email_state = 'PENDING'::text);


--
-- Name: idx_notifications_user_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_user_created ON public.notifications USING btree (user_id, created_at DESC);


--
-- Name: idx_ptbr_campaign_batch; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ptbr_campaign_batch ON public.ptbr_primary_title_campaign USING btree (campaign_id, batch_id);


--
-- Name: idx_ptbr_campaign_method; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ptbr_campaign_method ON public.ptbr_primary_title_campaign USING btree (campaign_id, localization_method, published);


--
-- Name: idx_reading_user_completed; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_reading_user_completed ON public.reading USING btree (user_id, completed_at DESC) WHERE (completed_at IS NOT NULL);


--
-- Name: idx_reading_user_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_reading_user_updated ON public.reading USING btree (user_id, updated_at DESC);


--
-- Name: idx_reports_assigned_to; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_reports_assigned_to ON public.reports USING btree (assigned_to);


--
-- Name: idx_reports_deleted_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_reports_deleted_at ON public.reports USING btree (deleted_at);


--
-- Name: idx_rts_user_chapter; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rts_user_chapter ON public.reading_time_sessions USING btree (user_id, chapter_id);


--
-- Name: idx_rts_user_hb; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rts_user_hb ON public.reading_time_sessions USING btree (user_id, last_heartbeat_at DESC);


--
-- Name: idx_scan_channel_read_lookup_ysql_v2; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_channel_read_lookup_ysql_v2 ON public.scan_channel_read_states_ysql USING btree (channel_id, user_id);


--
-- Name: idx_scan_chapter_note_events_audit; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_chapter_note_events_audit ON public.scan_chapter_note_events USING btree (note_id, created_at DESC);


--
-- Name: idx_scan_chapter_notes_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_chapter_notes_active ON public.scan_chapter_notes USING btree (production_chapter_id, is_pinned DESC, created_at DESC) WHERE (deleted_at IS NULL);


--
-- Name: idx_scan_chapter_stages_due_in_progress; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_chapter_stages_due_in_progress ON public.scan_chapter_stages USING btree (status, due_at) WHERE ((status = 'IN_PROGRESS'::text) AND (assigned_to IS NOT NULL) AND (due_at IS NOT NULL));


--
-- Name: idx_scan_email_outbox_ysql_queue; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_email_outbox_ysql_queue ON public.scan_email_outbox_ysql USING btree (status, priority, scheduled_at, created_at);


--
-- Name: idx_scan_message_mentions_ysql_message; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_message_mentions_ysql_message ON public.scan_message_mentions_ysql USING btree (message_id);


--
-- Name: idx_scan_message_mentions_ysql_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_message_mentions_ysql_user ON public.scan_message_mentions_ysql USING btree (target_user_id);


--
-- Name: idx_scan_notifications_user_unread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_notifications_user_unread ON public.scan_notifications USING btree (scan_id, user_id, is_read, created_at DESC);


--
-- Name: idx_scan_partner_requests_assigned_to; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_partner_requests_assigned_to ON public.scan_partner_requests USING btree (assigned_to);


--
-- Name: idx_scan_partner_requests_deleted_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_partner_requests_deleted_at ON public.scan_partner_requests USING btree (deleted_at);


--
-- Name: idx_scan_pipeline_attempt_telegram_cleanup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_pipeline_attempt_telegram_cleanup ON public.scan_pipeline_upload_attempts USING btree (telegram_chat_id, telegram_message_id) WHERE (telegram_message_id IS NOT NULL);


--
-- Name: idx_scan_pipeline_upload_attempts_completion_guard; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_pipeline_upload_attempts_completion_guard ON public.scan_pipeline_upload_attempts USING btree (production_chapter_id, stage_id, status, expires_at);


--
-- Name: idx_scan_production_files_delivery_versions; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_scan_production_files_delivery_versions ON public.scan_production_files USING btree (production_chapter_id, stage_id, delivery_key, version DESC);


--
-- Name: idx_staff_api_tokens_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_staff_api_tokens_hash ON public.staff_api_tokens USING btree (token_hash);


--
-- Name: idx_staff_api_tokens_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_staff_api_tokens_user ON public.staff_api_tokens USING btree (user_id);


--
-- Name: idx_upload_session_pages_media_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_upload_session_pages_media_id ON public.upload_session_pages USING btree (media_id) WHERE (media_id IS NOT NULL);


--
-- Name: idx_upload_session_pages_session_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_upload_session_pages_session_status ON public.upload_session_pages USING btree (session_id, status);


--
-- Name: idx_upload_sessions_expires_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_upload_sessions_expires_at ON public.upload_sessions USING btree (expires_at) WHERE (NOT is_committed);


--
-- Name: idx_user_follows_following; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_follows_following ON public.user_follows USING btree (following_id, created_at DESC);


--
-- Name: idx_work_ratings_work_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_work_ratings_work_id ON public.work_ratings USING btree (work_id);


--
-- Name: idx_work_tags_tag_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_work_tags_tag_id ON public.work_tags USING btree (tag_id);


--
-- Name: idx_works_first_published; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_works_first_published ON public.works USING btree (first_published_at DESC, id DESC) WHERE (published = true);


--
-- Name: idx_works_lancamentos_published_desc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_works_lancamentos_published_desc ON public.works USING btree (latest_chapter_published_at DESC, id DESC) WHERE ((published = true) AND (latest_chapter_published_at IS NOT NULL));


--
-- Name: idx_works_latest_pub; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_works_latest_pub ON public.works USING btree (latest_chapter_published_at DESC);


--
-- Name: idx_works_published_general_views; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_works_published_general_views ON public.works USING btree (views_total DESC, id DESC) WHERE ((published = true) AND (age_rating < 18) AND (upper(btrim(COALESCE(content_rating, ''::text))) = 'GENERAL'::text));


--
-- Name: idx_works_published_latest_pub; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_works_published_latest_pub ON public.works USING btree (latest_chapter_published_at DESC, id DESC) WHERE (published = true);


--
-- Name: idx_works_published_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_works_published_updated ON public.works USING btree (published, updated_at DESC);


--
-- Name: idx_works_published_views; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_works_published_views ON public.works USING btree (published, views_total DESC);


--
-- Name: idx_works_search_text_all_trgm; Type: INDEX; Schema: public; Owner: -
--



--
-- Name: idx_works_search_text_trgm; Type: INDEX; Schema: public; Owner: -
--



--
-- Name: idx_works_stale_search_text; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_works_stale_search_text ON public.works USING btree (id) WHERE ((published = true) AND (search_text IS NULL));


--
-- Name: idx_works_updated_at_desc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_works_updated_at_desc ON public.works USING btree (updated_at DESC NULLS LAST);


--
-- Name: importer_chapter_identity_merges_canonical_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_chapter_identity_merges_canonical_idx ON public.importer_chapter_identity_merges USING btree (canonical_chapter_id);


--
-- Name: importer_chapter_mappings_source_source_chapter_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX importer_chapter_mappings_source_source_chapter_id_key ON public.importer_chapter_mappings USING btree (source, source_chapter_id);


--
-- Name: importer_checkpoints_source_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX importer_checkpoints_source_key ON public.importer_checkpoints USING btree (source);


--
-- Name: importer_lite_chapter_sources_manifest_repair_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_chapter_sources_manifest_repair_idx ON public.importer_lite_chapter_sources USING btree (updated_at, work_id, canonical_chapter_key, source_rank, source) WHERE ((confirmed = true) AND (has_chapter = true));


--
-- Name: importer_lite_chapter_sources_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_chapter_sources_order_idx ON public.importer_lite_chapter_sources USING btree (work_id, order_key);


--
-- Name: importer_lite_chapter_sources_select_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_chapter_sources_select_idx ON public.importer_lite_chapter_sources USING btree (work_id, canonical_chapter_key, confirmed, source_rank);


--
-- Name: importer_lite_chapters_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_chapters_order_idx ON public.importer_lite_chapters USING btree (work_id, order_key);


--
-- Name: importer_lite_metadata_enrichment_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_metadata_enrichment_pending_idx ON public.importer_lite_metadata_enrichment USING btree (updated_at, source) WHERE ((aliases_state = 'PENDING'::text) OR (tags_state = 'PENDING'::text));


--
-- Name: importer_lite_metadata_enrichment_recovery_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_metadata_enrichment_recovery_idx ON public.importer_lite_metadata_enrichment USING btree (next_retry_at, source) WHERE ((aliases_state = 'EXTERNAL_BLOCKED'::text) OR (tags_state = 'EXTERNAL_BLOCKED'::text));


--
-- Name: importer_lite_metadata_refetch_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_metadata_refetch_claim_idx ON public.importer_lite_tasks USING btree (next_run_at, created_at, id) WHERE ((task_type = 'CATALOG'::text) AND (monitoring = false) AND (state = ANY (ARRAY['READY'::text, 'RETRY_WAIT'::text])) AND (payload ? 'metadataSourceRefresh'::text));


--
-- Name: importer_lite_metadata_refetch_source_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_metadata_refetch_source_created_idx ON public.importer_lite_tasks USING btree (((payload ->> 'source'::text)), created_at DESC) WHERE ((task_type = 'CATALOG'::text) AND (payload ? 'metadataSourceRefresh'::text));


--
-- Name: importer_lite_new_work_catalog_ready_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_new_work_catalog_ready_idx ON public.importer_lite_tasks USING btree (created_at, id) WHERE ((state = 'READY'::text) AND (task_type = 'CATALOG'::text) AND (work_id IS NULL) AND (monitoring = false));


--
-- Name: importer_lite_ready_works_fair_claim_v2_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_ready_works_fair_claim_v2_idx ON public.importer_lite_ready_works USING btree (priority, operation_rank, last_claimed_at NULLS FIRST, next_run_at, work_key);


--
-- Name: importer_lite_ready_works_op1_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_ready_works_op1_active_idx ON public.importer_lite_ready_works USING btree (priority, last_claimed_at NULLS FIRST, next_run_at, work_key) WHERE (operation_rank <= 1);


--
-- Name: importer_lite_ready_works_op1_cat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_ready_works_op1_cat_idx ON public.importer_lite_ready_works USING btree (priority, operation_rank, is_adult, last_claimed_at NULLS FIRST, next_run_at, work_key) WHERE (operation_rank <= 1);


--
-- Name: importer_lite_tasks_blocked_work_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_blocked_work_idx ON public.importer_lite_tasks USING btree (work_id, updated_at) WHERE (state = 'BLOCKED'::text);


--
-- Name: importer_lite_tasks_cross_source_deferred_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_cross_source_deferred_open_idx ON public.importer_lite_tasks USING btree (next_run_at, id) WHERE ((task_type = 'CATALOG'::text) AND (state = 'DONE'::text) AND (payload ? 'metadataCrossSourceDiscovery'::text) AND ((checkpoint ->> 'coverage'::text) = 'CROSS_SOURCE_PARTIAL_EXTERNAL_DEFERRED'::text) AND (COALESCE((NULLIF((checkpoint ->> 'deferredRounds'::text), ''::text))::integer, 0) < 2));


--
-- Name: importer_lite_tasks_generic_retry_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_generic_retry_due_idx ON public.importer_lite_tasks USING btree (monitoring, next_run_at) WHERE ((state = 'RETRY_WAIT'::text) AND (COALESCE(reason, ''::text) <> 'SOURCE_RATE_LIMITED'::text));


--
-- Name: importer_lite_tasks_hist_p1_work_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_hist_p1_work_key_idx ON public.importer_lite_tasks USING btree (work_key) WHERE ((task_type = 'CATALOG'::text) AND (monitoring = false) AND (base_priority = 2) AND (state = ANY (ARRAY['READY'::text, 'RUNNING'::text, 'RETRY_WAIT'::text])) AND (payload ? 'historicalP1Backfill'::text));


--
-- Name: importer_lite_tasks_historical_p1_backfill_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_historical_p1_backfill_idx ON public.importer_lite_tasks USING btree (state, next_run_at, created_at, id) WHERE ((task_type = 'CATALOG'::text) AND (monitoring = false) AND (priority = 2) AND (state = ANY (ARRAY['READY'::text, 'RUNNING'::text, 'RETRY_WAIT'::text])) AND (payload ? 'historicalP1Backfill'::text));


--
-- Name: importer_lite_tasks_metadata_replay_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_metadata_replay_claim_idx ON public.importer_lite_tasks USING btree (priority, next_run_at, created_at, id) WHERE ((task_type = 'CATALOG'::text) AND (monitoring = false) AND (state = ANY (ARRAY['READY'::text, 'RETRY_WAIT'::text])) AND (payload ? 'metadataEnrichment'::text));


--
-- Name: importer_lite_tasks_monitor_ready_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_monitor_ready_idx ON public.importer_lite_tasks USING btree (next_run_at, created_at) WHERE ((state = 'READY'::text) AND (task_type = 'CATALOG'::text) AND (monitoring = true));


--
-- Name: importer_lite_tasks_p0_ready_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_p0_ready_due_idx ON public.importer_lite_tasks USING btree (next_run_at, work_key) WHERE ((state = 'READY'::text) AND (priority < 2) AND (monitoring = false));


--
-- Name: importer_lite_tasks_p0_source_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_p0_source_due_idx ON public.importer_lite_tasks USING btree (((payload ->> 'source'::text)), priority, next_run_at) WHERE ((state = 'READY'::text) AND (task_type = 'CATALOG'::text) AND (monitoring = true));


--
-- Name: importer_lite_tasks_p1_catalog_active_work_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_p1_catalog_active_work_idx ON public.importer_lite_tasks USING btree (work_key) WHERE ((state = ANY (ARRAY['READY'::text, 'RUNNING'::text, 'RETRY_WAIT'::text])) AND (monitoring = false) AND (task_type = 'CATALOG'::text) AND (base_priority = 2) AND (NOT (payload ? 'metadataEnrichment'::text)));


--
-- Name: importer_lite_tasks_p1_exec_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_p1_exec_idx ON public.importer_lite_tasks USING btree (state, lease_until) WHERE ((priority = 2) AND (monitoring = false) AND (task_type = ANY (ARRAY['IMPORT_CHAPTER'::text, 'PUBLISH'::text])) AND (state = ANY (ARRAY['READY'::text, 'RUNNING'::text])));


--
-- Name: importer_lite_tasks_p1_ready_work_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_p1_ready_work_lookup_idx ON public.importer_lite_tasks USING btree (work_key, work_id, chapter_key) WHERE ((state = 'READY'::text) AND (priority = 2) AND (monitoring = false) AND (task_type = ANY (ARRAY['IMPORT_CHAPTER'::text, 'PUBLISH'::text])));


--
-- Name: importer_lite_tasks_progress_monitor_next_run_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_progress_monitor_next_run_idx ON public.importer_lite_tasks USING btree (next_run_at) WHERE ((task_type = 'CATALOG'::text) AND (monitoring = true) AND (state = ANY (ARRAY['READY'::text, 'RETRY_WAIT'::text])));


--
-- Name: importer_lite_tasks_progress_ready_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_progress_ready_created_idx ON public.importer_lite_tasks USING btree (created_at) WHERE ((state = 'READY'::text) AND (monitoring = false));


--
-- Name: importer_lite_tasks_publish_recovery_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_publish_recovery_idx ON public.importer_lite_tasks USING btree (updated_at) WHERE ((state = 'DONE'::text) AND (task_type = 'IMPORT_CHAPTER'::text) AND (checkpoint ? 'mediaIds'::text) AND (NOT (checkpoint ? 'publishedAt'::text)));


--
-- Name: importer_lite_tasks_ready_work_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_ready_work_idx ON public.importer_lite_tasks USING btree (work_key, priority, next_run_at, created_at) INCLUDE (id, work_id, chapter_key, task_type, monitoring) WHERE (state = 'READY'::text);


--
-- Name: importer_lite_tasks_recovery_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_recovery_idx ON public.importer_lite_tasks USING btree (state, lease_until, next_run_at) WHERE (state = ANY (ARRAY['RUNNING'::text, 'RETRY_WAIT'::text]));


--
-- Name: importer_lite_tasks_running_chapter_work_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_running_chapter_work_idx ON public.importer_lite_tasks USING btree (work_key) INCLUDE (id, priority, lease_until, monitoring) WHERE ((state = 'RUNNING'::text) AND (task_type = ANY (ARRAY['IMPORT_CHAPTER'::text, 'PUBLISH'::text])));


--
-- Name: importer_lite_tasks_source_cooldown_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_source_cooldown_due_idx ON public.importer_lite_tasks USING btree (next_run_at, work_key, created_at, id) WHERE ((state = 'RETRY_WAIT'::text) AND (task_type = 'IMPORT_CHAPTER'::text) AND (monitoring = false) AND (reason = 'SOURCE_RATE_LIMITED'::text));


--
-- Name: importer_lite_tasks_source_refetch_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_source_refetch_active_idx ON public.importer_lite_tasks USING btree (next_run_at, id) WHERE ((task_type = 'CATALOG'::text) AND (state = ANY (ARRAY['READY'::text, 'RUNNING'::text, 'RETRY_WAIT'::text])) AND (payload ? 'metadataSourceRefresh'::text));


--
-- Name: importer_lite_tasks_v4_active_work_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_v4_active_work_idx ON public.importer_lite_tasks USING btree (work_id) WHERE ((task_type = 'CATALOG'::text) AND (state = ANY (ARRAY['READY'::text, 'RUNNING'::text, 'RETRY_WAIT'::text])) AND ((payload ->> 'metadataEnrichmentVersion'::text) = '4'::text));


--
-- Name: importer_lite_tasks_v7_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_v7_claim_idx ON public.importer_lite_tasks USING btree (next_run_at, id) WHERE ((task_type = 'CATALOG'::text) AND (state = ANY (ARRAY['READY'::text, 'RUNNING'::text, 'RETRY_WAIT'::text])) AND (idempotency_key >= 'lite:metadata:cross-source:v7:'::text) AND (idempotency_key < 'lite:metadata:cross-source:v7:~'::text));


--
-- Name: importer_lite_tasks_work_active_chapter_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_work_active_chapter_idx ON public.importer_lite_tasks USING btree (work_key, task_type, state, ((payload ->> 'orderKey'::text))) WHERE ((task_type = ANY (ARRAY['IMPORT_CHAPTER'::text, 'PUBLISH'::text])) AND (state = ANY (ARRAY['RUNNING'::text, 'READY'::text, 'RETRY_WAIT'::text])));


--
-- Name: importer_lite_tasks_work_chapter_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_work_chapter_idx ON public.importer_lite_tasks USING btree (work_id, chapter_key) WHERE (chapter_key IS NOT NULL);


--
-- Name: importer_lite_tasks_work_pending_chapter_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_tasks_work_pending_chapter_order_idx ON public.importer_lite_tasks USING btree (work_key, NULLIF((payload ->> 'orderKey'::text), ''::text), id) WHERE ((task_type = ANY (ARRAY['IMPORT_CHAPTER'::text, 'PUBLISH'::text])) AND (state = ANY (ARRAY['READY'::text, 'RETRY_WAIT'::text])));


--
-- Name: importer_lite_uploads_recovery_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_lite_uploads_recovery_idx ON public.importer_lite_uploads USING btree (state, updated_at) WHERE (state = ANY (ARRAY['INTENT'::text, 'RETRYABLE'::text, 'UPLOADED'::text, 'UNKNOWN'::text]));


--
-- Name: importer_p2_onboarding_checkpoints_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_p2_onboarding_checkpoints_status_idx ON public.importer_p2_onboarding_checkpoints USING btree (status, updated_at DESC);


--
-- Name: importer_publication_events_minute_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_publication_events_minute_idx ON public.importer_publication_events USING btree (bucket_minute);


--
-- Name: importer_publication_events_source_window_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_publication_events_source_window_idx ON public.importer_publication_events USING btree (transition_at DESC, source);


--
-- Name: importer_queue_dedupe_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX importer_queue_dedupe_key_key ON public.importer_queue USING btree (dedupe_key);


--
-- Name: importer_retired_source_records_run_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_retired_source_records_run_idx ON public.importer_retired_source_records USING btree (retirement_run_id, record_type);


--
-- Name: importer_source_retirement_runs_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_source_retirement_runs_source_idx ON public.importer_source_retirement_runs USING btree (source, completed_at DESC);


--
-- Name: importer_work_lifecycle_blocked_reval_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_work_lifecycle_blocked_reval_idx ON public.importer_work_lifecycle USING btree (p1_next_revalidate_at) WHERE ((p1_blocked = true) AND (p1_completed = false));


--
-- Name: importer_work_lifecycle_cohort_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_work_lifecycle_cohort_idx ON public.importer_work_lifecycle USING btree (p1_cohort_pinned_at) WHERE ((p1_cohort_pinned_at IS NOT NULL) AND (p1_completed = false) AND (p1_blocked = false));


--
-- Name: importer_work_lifecycle_p1_excluded_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_work_lifecycle_p1_excluded_idx ON public.importer_work_lifecycle USING btree (work_id) WHERE ((p1_completed = true) OR (p1_blocked = true));


--
-- Name: importer_work_lifecycle_p2_done_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX importer_work_lifecycle_p2_done_idx ON public.importer_work_lifecycle USING btree (work_id) WHERE (p2_completed = true);


--
-- Name: importer_work_mappings_source_source_work_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX importer_work_mappings_source_source_work_id_key ON public.importer_work_mappings USING btree (source, source_work_id);


--
-- Name: media_index_chat_msg_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX media_index_chat_msg_key ON public.media_index USING btree (chat_id, message_id);


--
-- Name: media_index_media_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX media_index_media_idx ON public.media_index USING btree (media_id);


--
-- Name: media_index_stg_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX media_index_stg_chat_idx ON public.media_index_stg USING btree (chat_id);


--
-- Name: media_recovery_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX media_recovery_created_idx ON public.media_recovery USING btree (created_at);


--
-- Name: member_sessions_user_last_seen_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX member_sessions_user_last_seen_idx ON public.member_sessions USING btree (user_id, last_seen_at DESC);


--
-- Name: member_username_changes_user_changed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX member_username_changes_user_changed_idx ON public.member_username_changes USING btree (user_id, changed_at DESC);


--
-- Name: member_username_history_reserved_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX member_username_history_reserved_idx ON public.member_username_history USING btree (reserved_until) WHERE (superseded_at IS NULL);


--
-- Name: member_username_history_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX member_username_history_user_idx ON public.member_username_history USING btree (user_id, changed_at DESC);


--
-- Name: members_username_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX members_username_key ON public.members USING btree (username);


--
-- Name: mihon_tokens_token_hash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mihon_tokens_token_hash_key ON public.mihon_tokens USING btree (token_hash);


--
-- Name: notifications_user_id_dedupe_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX notifications_user_id_dedupe_key_key ON public.notifications USING btree (user_id, dedupe_key);


--
-- Name: scan_academy_tutorials_scan_id_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_academy_tutorials_scan_id_slug_key ON public.scan_academy_tutorials USING btree (scan_id, slug);


--
-- Name: scan_application_answers_application_id_question_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_application_answers_application_id_question_id_key ON public.scan_application_answers USING btree (application_id, question_id);


--
-- Name: scan_channel_preferences_channel_id_user_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_channel_preferences_channel_id_user_id_key ON public.scan_channel_preferences USING btree (channel_id, user_id);


--
-- Name: scan_channel_read_states_channel_id_user_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_channel_read_states_channel_id_user_id_key ON public.scan_channel_read_states USING btree (channel_id, user_id);


--
-- Name: scan_channels_scan_id_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_channels_scan_id_slug_key ON public.scan_channels USING btree (scan_id, slug);


--
-- Name: scan_chapter_stages_chapter_id_stage_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_chapter_stages_chapter_id_stage_id_key ON public.scan_chapter_stages USING btree (chapter_id, stage_id);


--
-- Name: scan_checklist_configs_scan_id_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_checklist_configs_scan_id_code_key ON public.scan_checklist_configs USING btree (scan_id, code);


--
-- Name: scan_email_outbox_idempotency_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_email_outbox_idempotency_key_key ON public.scan_email_outbox USING btree (idempotency_key);


--
-- Name: scan_invites_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_invites_code_key ON public.scan_invites USING btree (code);


--
-- Name: scan_member_onboarding_scan_id_user_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_member_onboarding_scan_id_user_id_key ON public.scan_member_onboarding USING btree (scan_id, user_id);


--
-- Name: scan_member_positions_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_member_positions_unique ON public.scan_member_positions USING btree (scan_id, user_id, position_id);


--
-- Name: scan_message_reactions_message_id_user_id_emoji_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_message_reactions_message_id_user_id_emoji_key ON public.scan_message_reactions USING btree (message_id, user_id, emoji);


--
-- Name: scan_notification_preferences_scan_id_user_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_notification_preferences_scan_id_user_id_key ON public.scan_notification_preferences USING btree (scan_id, user_id);


--
-- Name: scan_pipeline_templates_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_pipeline_templates_code_key ON public.scan_pipeline_templates USING btree (code);


--
-- Name: scan_positions_scan_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_positions_scan_name_key ON public.scan_positions USING btree (scan_id, name);


--
-- Name: scan_production_chapters_scan_id_work_id_chapter_number_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_production_chapters_scan_id_work_id_chapter_number_key ON public.scan_production_chapters USING btree (scan_id, work_id, chapter_number);


--
-- Name: scan_slug_history_old_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_slug_history_old_slug_key ON public.scan_slug_history USING btree (old_slug);


--
-- Name: scan_tutorial_reads_tutorial_id_user_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_tutorial_reads_tutorial_id_user_id_key ON public.scan_tutorial_reads USING btree (tutorial_id, user_id);


--
-- Name: scan_wiki_pages_scan_id_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_wiki_pages_scan_id_slug_key ON public.scan_wiki_pages USING btree (scan_id, slug);


--
-- Name: scan_work_uploaders_scan_id_work_id_user_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_work_uploaders_scan_id_work_id_user_id_key ON public.scan_work_uploaders USING btree (scan_id, work_id, user_id);


--
-- Name: scan_work_workflow_overrides_scan_id_work_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_work_workflow_overrides_scan_id_work_id_key ON public.scan_work_workflow_overrides USING btree (scan_id, work_id);


--
-- Name: scan_workflow_stages_scan_id_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scan_workflow_stages_scan_id_slug_key ON public.scan_workflow_stages USING btree (scan_id, slug);


--
-- Name: scans_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX scans_slug_key ON public.scans USING btree (slug);


--
-- Name: storage_pools_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX storage_pools_key_key ON public.storage_pools USING btree (key);


--
-- Name: tags_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tags_name_key ON public.tags USING btree (name);


--
-- Name: tags_normalized_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tags_normalized_name_unique ON public.tags USING btree (lower(regexp_replace(btrim(name), '\\s+'::text, ' '::text, 'g'::text)));


--
-- Name: tags_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tags_slug_key ON public.tags USING btree (slug);


--
-- Name: unique_user_chapter_xp; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX unique_user_chapter_xp ON public.xp_awards USING btree (user_id, chapter_id);


--
-- Name: uq_chapter_credit_snapshots_identity; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_chapter_credit_snapshots_identity ON public.chapter_credit_snapshots USING btree (chapter_id, production_chapter_id, publication_version, stage_slug, user_id);


--
-- Name: uq_importer_chapter_manifest; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_importer_chapter_manifest ON public.importer_chapter_manifest USING btree (work_id, chapter_sort_key);


--
-- Name: uq_pipeline_stage_seen; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_pipeline_stage_seen ON public.scan_pipeline_stage_seen USING btree (user_id, chapter_stage_id, availability_version);


--
-- Name: uq_scan_production_files_current_delivery; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_scan_production_files_current_delivery ON public.scan_production_files USING btree (production_chapter_id, stage_id, delivery_key) WHERE (is_current = true);


--
-- Name: uq_scan_production_files_delivery_version; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_scan_production_files_delivery_version ON public.scan_production_files USING btree (production_chapter_id, stage_id, delivery_key, version);


--
-- Name: uq_storage_shard_group_scope; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_storage_shard_group_scope ON public.storage_shard_groups USING btree (pool_id, scope_type, scope_id);


--
-- Name: ux_chapter_views_anon; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_chapter_views_anon ON public.chapter_views USING btree (chapter_id, anonymous_hash) WHERE ((user_id IS NULL) AND (anonymous_hash IS NOT NULL));


--
-- Name: ux_chapter_views_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_chapter_views_user ON public.chapter_views USING btree (chapter_id, user_id) WHERE (user_id IS NOT NULL);


--
-- Name: ux_xp_achievement_once; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_xp_achievement_once ON public.xp_awards USING btree (user_id, ((meta ->> 'achievement_id'::text))) WHERE ((source = 'ACHIEVEMENT'::text) AND (meta ? 'achievement_id'::text));


--
-- Name: ux_xp_ref_once; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_xp_ref_once ON public.xp_awards USING btree (user_id, source, ref_id) WHERE (ref_id IS NOT NULL);


--
-- Name: ux_xp_work_once; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_xp_work_once ON public.xp_awards USING btree (user_id, source, work_id) WHERE ((source = ANY (ARRAY['RATE_WORK'::text, 'FAVORITE'::text])) AND (work_id IS NOT NULL));


--
-- Name: works_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX works_slug_key ON public.works USING btree (slug);


--
-- Name: works_source_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX works_source_id_key ON public.works USING btree (source_id);


--
-- Name: member_achievement_activities ach_eval_activities; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_activities AFTER INSERT ON public.member_achievement_activities FOR EACH ROW EXECUTE FUNCTION public.ach_eval_row();


--
-- Name: chapter_reactions ach_eval_chapter_reactions; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_chapter_reactions AFTER INSERT ON public.chapter_reactions FOR EACH ROW EXECUTE FUNCTION public.ach_eval_reaction();


--
-- Name: comment_likes ach_eval_comment_likes; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_comment_likes AFTER INSERT ON public.comment_likes FOR EACH ROW EXECUTE FUNCTION public.ach_eval_comment_like();


--
-- Name: comments ach_eval_comments; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_comments AFTER INSERT ON public.comments FOR EACH ROW EXECUTE FUNCTION public.ach_eval_row();


--
-- Name: member_inventory ach_eval_inventory; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_inventory AFTER INSERT ON public.member_inventory FOR EACH ROW EXECUTE FUNCTION public.ach_eval_row();


--
-- Name: library ach_eval_library; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_library AFTER INSERT OR UPDATE ON public.library FOR EACH ROW EXECUTE FUNCTION public.ach_eval_row();


--
-- Name: members ach_eval_members; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_members AFTER UPDATE OF bio, avatar_id, banner_id, equipped_banner_id, equipped_comment_banner_id, equipped_title_id, avatar_frame_id, name_color ON public.members FOR EACH ROW EXECUTE FUNCTION public.ach_eval_member();


--
-- Name: members ach_eval_members_insert; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_members_insert AFTER INSERT ON public.members FOR EACH ROW EXECUTE FUNCTION public.ach_eval_member_insert();


--
-- Name: members ach_eval_members_xp; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_members_xp AFTER UPDATE OF xp, season_xp ON public.members FOR EACH ROW WHEN (((pg_trigger_depth() = 0) AND (current_setting('nox.in_ach_eval'::text, true) IS DISTINCT FROM '1'::text) AND ((new.xp IS DISTINCT FROM old.xp) OR (new.season_xp IS DISTINCT FROM old.season_xp)))) EXECUTE FUNCTION public.ach_eval_member_xp();


--
-- Name: reading ach_eval_reading; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_reading AFTER INSERT OR UPDATE ON public.reading FOR EACH ROW EXECUTE FUNCTION public.ach_eval_row();


--
-- Name: user_follows ach_eval_user_follows; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ach_eval_user_follows AFTER INSERT ON public.user_follows FOR EACH ROW EXECUTE FUNCTION public.ach_eval_follow();


--
-- Name: chapters chapters_block_autopublish_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chapters_block_autopublish_trg BEFORE INSERT OR UPDATE ON public.chapters FOR EACH ROW EXECUTE FUNCTION public.chapters_block_autopublish();


--
-- Name: chapters chapters_identity_defaults; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chapters_identity_defaults BEFORE INSERT OR UPDATE OF number, title, canonical_chapter_key, display_number, chapter_order_key, chapter_kind, edition, language ON public.chapters FOR EACH ROW EXECUTE FUNCTION public.chapter_apply_identity_defaults();


--
-- Name: importer_work_mappings importer_lite_mappings_sync_ready_adult_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER importer_lite_mappings_sync_ready_adult_trg AFTER INSERT OR UPDATE OF source, work_id ON public.importer_work_mappings FOR EACH ROW EXECUTE FUNCTION public.importer_lite_sync_ready_work_is_adult_from_mappings();


--
-- Name: works importer_lite_metadata_alias_activation; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER importer_lite_metadata_alias_activation AFTER INSERT OR UPDATE OF aliases ON public.works FOR EACH ROW EXECUTE FUNCTION public.importer_lite_record_alias_activation();


--
-- Name: work_tags importer_lite_metadata_tag_activation; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER importer_lite_metadata_tag_activation AFTER INSERT ON public.work_tags FOR EACH ROW EXECUTE FUNCTION public.importer_lite_record_tag_activation();


--
-- Name: importer_lite_ready_works importer_lite_ready_works_is_adult_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER importer_lite_ready_works_is_adult_trg BEFORE INSERT OR UPDATE OF work_key ON public.importer_lite_ready_works FOR EACH ROW EXECUTE FUNCTION public.importer_lite_ready_works_sync_is_adult();


--
-- Name: importer_staff_requests importer_lite_staff_priority_sync_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER importer_lite_staff_priority_sync_trigger AFTER INSERT OR DELETE OR UPDATE ON public.importer_staff_requests FOR EACH ROW EXECUTE FUNCTION public.importer_lite_staff_priority_sync();


--
-- Name: work_tags importer_lite_work_tags_sync_ready_adult_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER importer_lite_work_tags_sync_ready_adult_trg AFTER INSERT OR DELETE OR UPDATE ON public.work_tags FOR EACH ROW EXECUTE FUNCTION public.importer_lite_sync_ready_work_is_adult_from_work_tags();


--
-- Name: works importer_lite_works_sync_ready_adult_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER importer_lite_works_sync_ready_adult_trg AFTER UPDATE OF content_rating, age_rating ON public.works FOR EACH ROW EXECUTE FUNCTION public.importer_lite_sync_ready_work_is_adult_from_works();


--
-- Name: tags tags_normalize_before_write; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER tags_normalize_before_write BEFORE INSERT OR UPDATE OF name, slug, kind ON public.tags FOR EACH ROW EXECUTE FUNCTION public.normalize_taxonomy_term();


--
-- Name: chapters trg_chapter_published_notify; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_chapter_published_notify AFTER INSERT OR UPDATE OF published_at ON public.chapters FOR EACH ROW EXECUTE FUNCTION public.trg_chapter_publish_notify();


--
-- Name: importer_queue trg_importer_queue_staff_forced; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_importer_queue_staff_forced BEFORE INSERT ON public.importer_queue FOR EACH ROW EXECUTE FUNCTION public.importer_queue_staff_forced_sync();


--
-- Name: notifications trg_notifications_email_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_notifications_email_state BEFORE INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.mark_notification_email_pending();


--
-- Name: notifications trg_notifications_email_state_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_notifications_email_state_guard BEFORE UPDATE ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.guard_notification_email_state();


--
-- Name: chapters trg_update_work_latest_chapter; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_update_work_latest_chapter AFTER INSERT OR DELETE OR UPDATE OF published_at ON public.chapters FOR EACH ROW EXECUTE FUNCTION public.update_work_latest_chapter();


--
-- Name: works works_preserve_first_published_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER works_preserve_first_published_trg BEFORE UPDATE ON public.works FOR EACH ROW EXECUTE FUNCTION public.works_preserve_first_published();


--
-- Name: works works_protect_adult_rating_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER works_protect_adult_rating_trg BEFORE UPDATE ON public.works FOR EACH ROW EXECUTE FUNCTION public.works_protect_adult_rating();


--
-- Name: works works_search_text; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER works_search_text BEFORE INSERT OR UPDATE OF title, aliases ON public.works FOR EACH ROW EXECUTE FUNCTION public.index_work_search();


--
-- Name: account_email_outbox account_email_outbox_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_email_outbox
    ADD CONSTRAINT account_email_outbox_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: account account_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account
    ADD CONSTRAINT "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: api_session api_session_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_session
    ADD CONSTRAINT api_session_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: importer_chapter_identity_merges importer_chapter_identity_merges_canonical_chapter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_chapter_identity_merges
    ADD CONSTRAINT importer_chapter_identity_merges_canonical_chapter_id_fkey FOREIGN KEY (canonical_chapter_id) REFERENCES public.chapters(id) ON DELETE RESTRICT;


--
-- Name: importer_chapter_identity_merges importer_chapter_identity_merges_retired_chapter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_chapter_identity_merges
    ADD CONSTRAINT importer_chapter_identity_merges_retired_chapter_id_fkey FOREIGN KEY (retired_chapter_id) REFERENCES public.chapters(id) ON DELETE RESTRICT;


--
-- Name: importer_chapter_identity_merges importer_chapter_identity_merges_work_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_chapter_identity_merges
    ADD CONSTRAINT importer_chapter_identity_merges_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.works(id) ON DELETE RESTRICT;


--
-- Name: importer_lite_chapter_sources importer_lite_chapter_sources_source_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_chapter_sources
    ADD CONSTRAINT importer_lite_chapter_sources_source_fkey FOREIGN KEY (source) REFERENCES public.importer_sources(id) ON DELETE RESTRICT;


--
-- Name: importer_lite_chapter_sources importer_lite_chapter_sources_work_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_chapter_sources
    ADD CONSTRAINT importer_lite_chapter_sources_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.works(id) ON DELETE RESTRICT;


--
-- Name: importer_lite_chapters importer_lite_chapters_chapter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_chapters
    ADD CONSTRAINT importer_lite_chapters_chapter_id_fkey FOREIGN KEY (chapter_id) REFERENCES public.chapters(id) ON DELETE RESTRICT;


--
-- Name: importer_lite_chapters importer_lite_chapters_work_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_chapters
    ADD CONSTRAINT importer_lite_chapters_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.works(id) ON DELETE RESTRICT;


--
-- Name: importer_lite_metadata_enrichment importer_lite_metadata_enrichment_source_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_metadata_enrichment
    ADD CONSTRAINT importer_lite_metadata_enrichment_source_fkey FOREIGN KEY (source) REFERENCES public.importer_sources(id) ON DELETE RESTRICT;


--
-- Name: importer_lite_metadata_enrichment importer_lite_metadata_enrichment_work_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_metadata_enrichment
    ADD CONSTRAINT importer_lite_metadata_enrichment_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.works(id) ON DELETE RESTRICT;


--
-- Name: importer_lite_metadata_product_metrics importer_lite_metadata_product_metrics_work_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_metadata_product_metrics
    ADD CONSTRAINT importer_lite_metadata_product_metrics_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.works(id) ON DELETE CASCADE;


--
-- Name: importer_lite_source_health importer_lite_source_health_source_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_source_health
    ADD CONSTRAINT importer_lite_source_health_source_fkey FOREIGN KEY (source) REFERENCES public.importer_sources(id) ON DELETE RESTRICT;


--
-- Name: importer_lite_tasks importer_lite_tasks_work_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_tasks
    ADD CONSTRAINT importer_lite_tasks_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.works(id) ON DELETE RESTRICT;


--
-- Name: importer_lite_uploads importer_lite_uploads_task_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_lite_uploads
    ADD CONSTRAINT importer_lite_uploads_task_id_fkey FOREIGN KEY (task_id) REFERENCES public.importer_lite_tasks(id) ON DELETE RESTRICT;


--
-- Name: importer_p2_onboarding_checkpoints importer_p2_onboarding_checkpoints_work_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_p2_onboarding_checkpoints
    ADD CONSTRAINT importer_p2_onboarding_checkpoints_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.works(id) ON DELETE SET NULL;


--
-- Name: importer_retired_source_records importer_retired_source_records_retirement_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_retired_source_records
    ADD CONSTRAINT importer_retired_source_records_retirement_run_id_fkey FOREIGN KEY (retirement_run_id) REFERENCES public.importer_source_retirement_runs(id) ON DELETE RESTRICT;


--
-- Name: importer_work_lifecycle importer_work_lifecycle_work_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.importer_work_lifecycle
    ADD CONSTRAINT importer_work_lifecycle_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.works(id) ON DELETE CASCADE;


--
-- Name: member_achievement_activities member_achievement_activities_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_achievement_activities
    ADD CONSTRAINT member_achievement_activities_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: member_notification_preferences member_notification_preferences_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_notification_preferences
    ADD CONSTRAINT member_notification_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: member_pending_email_changes member_pending_email_changes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_pending_email_changes
    ADD CONSTRAINT member_pending_email_changes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: member_recovery_codes member_recovery_codes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_recovery_codes
    ADD CONSTRAINT member_recovery_codes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: member_sessions member_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_sessions
    ADD CONSTRAINT member_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: member_totp member_totp_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_totp
    ADD CONSTRAINT member_totp_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: member_username_changes member_username_changes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_username_changes
    ADD CONSTRAINT member_username_changes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: member_username_history member_username_history_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_username_history
    ADD CONSTRAINT member_username_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: reading_sync_events reading_sync_events_chapter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_sync_events
    ADD CONSTRAINT reading_sync_events_chapter_id_fkey FOREIGN KEY (chapter_id) REFERENCES public.chapters(id) ON DELETE CASCADE;


--
-- Name: reading_sync_events reading_sync_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_sync_events
    ADD CONSTRAINT reading_sync_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: reading_time_sessions reading_time_sessions_chapter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_time_sessions
    ADD CONSTRAINT reading_time_sessions_chapter_id_fkey FOREIGN KEY (chapter_id) REFERENCES public.chapters(id) ON DELETE CASCADE;


--
-- Name: reading_time_sessions reading_time_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reading_time_sessions
    ADD CONSTRAINT reading_time_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: reports reports_deleted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.members(id) ON DELETE SET NULL;


--
-- Name: reports reports_resolved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES public.members(id) ON DELETE SET NULL;


--
-- Name: scan_chapter_note_events scan_chapter_note_events_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_note_events
    ADD CONSTRAINT scan_chapter_note_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.members(id) ON DELETE SET NULL;


--
-- Name: scan_chapter_note_events scan_chapter_note_events_note_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_note_events
    ADD CONSTRAINT scan_chapter_note_events_note_id_fkey FOREIGN KEY (note_id) REFERENCES public.scan_chapter_notes(id) ON DELETE CASCADE;


--
-- Name: scan_chapter_note_events scan_chapter_note_events_production_chapter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_note_events
    ADD CONSTRAINT scan_chapter_note_events_production_chapter_id_fkey FOREIGN KEY (production_chapter_id) REFERENCES public.scan_production_chapters(id) ON DELETE CASCADE;


--
-- Name: scan_chapter_note_events scan_chapter_note_events_scan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_note_events
    ADD CONSTRAINT scan_chapter_note_events_scan_id_fkey FOREIGN KEY (scan_id) REFERENCES public.scans(id) ON DELETE CASCADE;


--
-- Name: scan_chapter_notes scan_chapter_notes_author_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_notes
    ADD CONSTRAINT scan_chapter_notes_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.members(id) ON DELETE RESTRICT;


--
-- Name: scan_chapter_notes scan_chapter_notes_deleted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_notes
    ADD CONSTRAINT scan_chapter_notes_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.members(id) ON DELETE SET NULL;


--
-- Name: scan_chapter_notes scan_chapter_notes_production_chapter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_notes
    ADD CONSTRAINT scan_chapter_notes_production_chapter_id_fkey FOREIGN KEY (production_chapter_id) REFERENCES public.scan_production_chapters(id) ON DELETE CASCADE;


--
-- Name: scan_chapter_notes scan_chapter_notes_scan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_notes
    ADD CONSTRAINT scan_chapter_notes_scan_id_fkey FOREIGN KEY (scan_id) REFERENCES public.scans(id) ON DELETE CASCADE;


--
-- Name: scan_chapter_notes scan_chapter_notes_stage_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_chapter_notes
    ADD CONSTRAINT scan_chapter_notes_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES public.scan_workflow_stages(id) ON DELETE SET NULL;


--
-- Name: scan_email_outbox_ysql scan_email_outbox_ysql_recipient_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_email_outbox_ysql
    ADD CONSTRAINT scan_email_outbox_ysql_recipient_user_id_fkey FOREIGN KEY (recipient_user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: scan_email_outbox_ysql scan_email_outbox_ysql_scan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_email_outbox_ysql
    ADD CONSTRAINT scan_email_outbox_ysql_scan_id_fkey FOREIGN KEY (scan_id) REFERENCES public.scans(id) ON DELETE CASCADE;


--
-- Name: scan_notification_dedupe scan_notification_dedupe_scan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_notification_dedupe
    ADD CONSTRAINT scan_notification_dedupe_scan_id_fkey FOREIGN KEY (scan_id) REFERENCES public.scans(id) ON DELETE CASCADE;


--
-- Name: scan_notification_dedupe scan_notification_dedupe_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_notification_dedupe
    ADD CONSTRAINT scan_notification_dedupe_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: scan_partner_requests scan_partner_requests_assigned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_partner_requests
    ADD CONSTRAINT scan_partner_requests_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.members(id) ON DELETE SET NULL;


--
-- Name: scan_partner_requests scan_partner_requests_deleted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_partner_requests
    ADD CONSTRAINT scan_partner_requests_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES public.members(id) ON DELETE SET NULL;


--
-- Name: scan_pipeline_upload_attempts scan_pipeline_upload_attempts_file_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_pipeline_upload_attempts
    ADD CONSTRAINT scan_pipeline_upload_attempts_file_id_fkey FOREIGN KEY (file_id) REFERENCES public.scan_production_files(id) ON DELETE SET NULL;


--
-- Name: scan_pipeline_upload_attempts scan_pipeline_upload_attempts_production_chapter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_pipeline_upload_attempts
    ADD CONSTRAINT scan_pipeline_upload_attempts_production_chapter_id_fkey FOREIGN KEY (production_chapter_id) REFERENCES public.scan_production_chapters(id) ON DELETE CASCADE;


--
-- Name: scan_pipeline_upload_attempts scan_pipeline_upload_attempts_scan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_pipeline_upload_attempts
    ADD CONSTRAINT scan_pipeline_upload_attempts_scan_id_fkey FOREIGN KEY (scan_id) REFERENCES public.scans(id) ON DELETE CASCADE;


--
-- Name: scan_pipeline_upload_attempts scan_pipeline_upload_attempts_stage_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_pipeline_upload_attempts
    ADD CONSTRAINT scan_pipeline_upload_attempts_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES public.scan_workflow_stages(id) ON DELETE CASCADE;


--
-- Name: scan_pipeline_upload_attempts scan_pipeline_upload_attempts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scan_pipeline_upload_attempts
    ADD CONSTRAINT scan_pipeline_upload_attempts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: session session_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: staff_api_tokens staff_api_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_api_tokens
    ADD CONSTRAINT staff_api_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: upload_session_pages upload_session_pages_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.upload_session_pages
    ADD CONSTRAINT upload_session_pages_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.upload_sessions(id) ON DELETE CASCADE;


--
-- Name: work_ratings work_ratings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_ratings
    ADD CONSTRAINT work_ratings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.members(id) ON DELETE CASCADE;


--
-- Name: work_ratings work_ratings_work_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.work_ratings
    ADD CONSTRAINT work_ratings_work_id_fkey FOREIGN KEY (work_id) REFERENCES public.works(id) ON DELETE CASCADE;


--
-- Name: account_email_outbox; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.account_email_outbox ENABLE ROW LEVEL SECURITY;

--
-- Name: auth_abuse_buckets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.auth_abuse_buckets ENABLE ROW LEVEL SECURITY;

--
-- Name: member_notification_preferences; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.member_notification_preferences ENABLE ROW LEVEL SECURITY;

--
-- Name: member_pending_email_changes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.member_pending_email_changes ENABLE ROW LEVEL SECURITY;

--
-- Name: member_recovery_codes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.member_recovery_codes ENABLE ROW LEVEL SECURITY;

--
-- Name: member_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.member_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: member_totp; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.member_totp ENABLE ROW LEVEL SECURITY;

--
-- Name: member_username_changes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.member_username_changes ENABLE ROW LEVEL SECURITY;

--
-- Name: member_username_history; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.member_username_history ENABLE ROW LEVEL SECURITY;

--
-- Name: notification_email_relay_health notification_email_relay_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notification_email_relay_all ON public.notification_email_relay_health TO notification_email_relay USING (true) WITH CHECK (true);


--
-- Name: notifications notification_email_relay_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notification_email_relay_all ON public.notifications TO notification_email_relay USING (true) WITH CHECK (true);


--
-- Name: scan_email_outbox_ysql notification_email_relay_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notification_email_relay_all ON public.scan_email_outbox_ysql TO notification_email_relay USING (true) WITH CHECK (true);


--
-- Name: notification_email_relay_health; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notification_email_relay_health ENABLE ROW LEVEL SECURITY;

--
-- Name: member_notification_preferences notification_email_relay_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notification_email_relay_read ON public.member_notification_preferences FOR SELECT TO notification_email_relay USING (true);


--
-- Name: account_email_outbox nox_app_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_all ON public.account_email_outbox TO nox_app USING (true) WITH CHECK (true);


--
-- Name: auth_abuse_buckets nox_app_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_all ON public.auth_abuse_buckets TO nox_app USING (true) WITH CHECK (true);


--
-- Name: member_notification_preferences nox_app_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_all ON public.member_notification_preferences TO nox_app USING (true) WITH CHECK (true);


--
-- Name: member_pending_email_changes nox_app_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_all ON public.member_pending_email_changes TO nox_app USING (true) WITH CHECK (true);


--
-- Name: member_recovery_codes nox_app_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_all ON public.member_recovery_codes TO nox_app USING (true) WITH CHECK (true);


--
-- Name: member_sessions nox_app_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_all ON public.member_sessions TO nox_app USING (true) WITH CHECK (true);


--
-- Name: member_totp nox_app_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_all ON public.member_totp TO nox_app USING (true) WITH CHECK (true);


--
-- Name: member_username_history nox_app_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_all ON public.member_username_history TO nox_app USING (true) WITH CHECK (true);


--
-- Name: scan_email_outbox_ysql nox_app_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_all ON public.scan_email_outbox_ysql TO nox_app USING (true) WITH CHECK (true);


--
-- Name: member_username_changes nox_app_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_insert ON public.member_username_changes FOR INSERT TO nox_app WITH CHECK (true);


--
-- Name: member_username_changes nox_app_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nox_app_read ON public.member_username_changes FOR SELECT TO nox_app USING (true);


--
-- Name: scan_email_outbox_ysql; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.scan_email_outbox_ysql ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--


