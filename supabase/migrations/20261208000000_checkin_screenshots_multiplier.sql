-- Player points multiplier and screenshots for check-in by code.
--
-- 1. members.points_multiplier is each player's share of a kill: for example 1 for players in a
--    constant party and 0.5 for solo players. Only server staff can change it
--    (set_member_multiplier, guarded by a trigger because the members table is writable by
--    any signed-in user).
-- 2. attendance_records / activity_attendance.points_multiplier keep the player's multiplier at
--    the moment they were marked (filled in by a trigger, whoever inserts the row), so changing a
--    player's multiplier later does not rewrite past kills.
-- 3. DKP (award_dkp_on_kill), the leaderboard (get_leaderboard) and late-attendance credits
--    multiply by it.
-- 4. A check-in window can require a screenshot: the player uploads it to the private
--    checkin-screenshots bucket under <user id>/ and passes its path to checkin_with_code; the
--    officer's panel (get_checkin_status) lists it next to the player.

ALTER TABLE public.members
  ADD COLUMN IF NOT EXISTS points_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1
    CHECK (points_multiplier >= 0 AND points_multiplier <= 10);
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS points_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1;
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS checkin_screenshot TEXT;
ALTER TABLE public.activity_attendance
  ADD COLUMN IF NOT EXISTS points_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1;
ALTER TABLE public.checkin_sessions
  ADD COLUMN IF NOT EXISTS require_screenshot BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS attendance_records_checkin_screenshot_idx
  ON public.attendance_records (checkin_screenshot) WHERE checkin_screenshot IS NOT NULL;

-- ── Only staff change a multiplier ───────────────────────────────────────────────────────────
-- Players may still insert or edit member rows elsewhere (claims), so a non-staff insert gets 1
-- and a non-staff update may not touch the multiplier. No JWT (database admin) or the service
-- role pass.
CREATE OR REPLACE FUNCTION public.guard_points_multiplier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR auth.role() = 'service_role' THEN RETURN NEW; END IF;
  IF EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = NEW.server_id AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator')
  ) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.points_multiplier := 1;
  ELSIF NEW.points_multiplier IS DISTINCT FROM OLD.points_multiplier THEN
    RAISE EXCEPTION 'Only server staff can change the points multiplier';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_points_multiplier ON public.members;
CREATE TRIGGER trg_guard_points_multiplier
  BEFORE INSERT OR UPDATE ON public.members
  FOR EACH ROW EXECUTE FUNCTION public.guard_points_multiplier();

-- ── Attendance keeps the multiplier the player had when marked ───────────────────────────────
CREATE OR REPLACE FUNCTION public.fill_points_multiplier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  NEW.points_multiplier := COALESCE(
    (SELECT m.points_multiplier FROM public.members m WHERE m.id = NEW.member_id), 1);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_attendance_points_multiplier ON public.attendance_records;
CREATE TRIGGER trg_attendance_points_multiplier
  BEFORE INSERT ON public.attendance_records
  FOR EACH ROW EXECUTE FUNCTION public.fill_points_multiplier();
DROP TRIGGER IF EXISTS trg_activity_attendance_points_multiplier ON public.activity_attendance;
CREATE TRIGGER trg_activity_attendance_points_multiplier
  BEFORE INSERT ON public.activity_attendance
  FOR EACH ROW EXECUTE FUNCTION public.fill_points_multiplier();

-- ── set_member_multiplier: officer sets a player's multiplier ───────────────────────────────
CREATE OR REPLACE FUNCTION public.set_member_multiplier(p_member_id UUID, p_multiplier NUMERIC)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_member RECORD;
  v_value  NUMERIC := round(p_multiplier, 2);
BEGIN
  SELECT m.server_id, m.name, m.points_multiplier INTO v_member
  FROM public.members m WHERE m.id = p_member_id;
  PERFORM public.assert_server_staff(v_member.server_id);
  IF v_value IS NULL OR v_value < 0 OR v_value > 10 THEN
    RAISE EXCEPTION 'Multiplier must be between 0 and 10';
  END IF;
  IF v_value = v_member.points_multiplier THEN RETURN; END IF;
  UPDATE public.members SET points_multiplier = v_value WHERE id = p_member_id;
  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
  VALUES (auth.uid(), 'member_multiplier_change', 'member', p_member_id::TEXT,
          jsonb_build_object('member_name', v_member.name, 'old', v_member.points_multiplier, 'new', v_value),
          v_member.server_id);
END;
$$;

-- ── Who may see a check-in screenshot ────────────────────────────────────────────────────────
-- Used by the storage policies: staff of the server whose kill the screenshot is attached to.
CREATE OR REPLACE FUNCTION public.can_view_checkin_screenshot(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.attendance_records ar
    JOIN public.server_members sm ON sm.server_id = ar.server_id
    WHERE ar.checkin_screenshot = p_name
      AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'));
$$;

-- A screenshot attached to attendance is evidence: its owner may no longer delete it.
CREATE OR REPLACE FUNCTION public.checkin_screenshot_in_use(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.attendance_records ar WHERE ar.checkin_screenshot = p_name);
$$;

-- ── DKP, late-attendance credit and leaderboard multiply by the attendance multiplier ─────────
CREATE OR REPLACE FUNCTION "public"."award_dkp_on_kill"("p_death_record_id" "uuid") RETURNS SETOF "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID; v_boss_points INTEGER; v_multiplier REAL; v_amount INTEGER; v_member_amount INTEGER;
  v_attendee RECORD; v_existing RECORD; v_txn_id UUID;
BEGIN
  SELECT dr.server_id, COALESCE(b.boss_points, 1) INTO v_server_id, v_boss_points
  FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id WHERE dr.id = p_death_record_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT COALESCE(dkp_multiplier, 1.0) INTO v_multiplier FROM public.dkp_config WHERE server_id = v_server_id;
  IF NOT FOUND OR v_multiplier = 0 THEN RETURN; END IF;
  v_amount := ROUND(v_boss_points * v_multiplier);
  FOR v_attendee IN SELECT ar.member_id, COALESCE(ar.points_multiplier, 1) AS mult FROM public.attendance_records ar WHERE ar.death_record_id = p_death_record_id
  LOOP
    SELECT id INTO v_existing FROM public.dkp_transactions
    WHERE reference_id = p_death_record_id AND reference_type = 'death_record' AND member_id = v_attendee.member_id AND type = 'earn_kill' LIMIT 1;
    -- each player's share: boss points × DKP multiplier × the player's multiplier when marked
    v_member_amount := ROUND((v_boss_points * v_multiplier)::NUMERIC * v_attendee.mult);
    IF v_existing.id IS NULL AND v_member_amount > 0 THEN
      INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
      VALUES (v_server_id, v_attendee.member_id, v_member_amount, 'earn_kill', 'Boss kill', p_death_record_id, 'death_record') RETURNING id INTO v_txn_id;
      RETURN NEXT v_txn_id;
    END IF;
  END LOOP;
  FOR v_existing IN SELECT dt.id, dt.member_id, dt.amount FROM public.dkp_transactions dt
    WHERE dt.reference_id = p_death_record_id AND dt.reference_type = 'death_record' AND dt.type = 'earn_kill'
    AND dt.member_id NOT IN (SELECT ar.member_id FROM public.attendance_records ar WHERE ar.death_record_id = p_death_record_id)
  LOOP
    -- Idempotency guard: skip if a reversal for this member/kill was already recorded.
    IF NOT EXISTS (
      SELECT 1 FROM public.dkp_transactions
      WHERE reference_id = p_death_record_id AND reference_type = 'death_record'
        AND member_id = v_existing.member_id AND type = 'earn_adjustment' AND reason = 'Removed from attendance'
    ) THEN
      INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
      VALUES (v_server_id, v_existing.member_id, -v_existing.amount, 'earn_adjustment', 'Removed from attendance', p_death_record_id, 'death_record')
      RETURNING id INTO v_txn_id; RETURN NEXT v_txn_id;
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."credit_late_attendance"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id   UUID;
  v_tz          TEXT;
  v_server_created_at TIMESTAMPTZ;
  v_cutoff      TIMESTAMPTZ;
  v_death_time  TIMESTAMPTZ;
  v_boss_id     UUID;
  v_boss_name   TEXT;
  v_guild_id    UUID;
  v_guild_name  TEXT;
  v_points      NUMERIC;
BEGIN
  SELECT dr.death_time, dr.boss_id, COALESCE(NEW.server_id, dr.server_id)
  INTO v_death_time, v_boss_id, v_server_id
  FROM public.death_records dr WHERE dr.id = NEW.death_record_id;

  IF v_death_time IS NULL OR v_server_id IS NULL THEN RETURN NEW; END IF;

  SELECT m.guild_id INTO v_guild_id FROM public.members m WHERE m.id = NEW.member_id;
  SELECT g.name INTO v_guild_name FROM public.guilds g WHERE g.id = v_guild_id;

  SELECT COALESCE(s.timezone, 'UTC'), s.created_at
  INTO v_tz, v_server_created_at
  FROM public.servers s WHERE s.id = v_server_id;

  SELECT COALESCE(
    (SELECT a.value::timestamptz FROM public.app_settings a
      WHERE a.server_id = v_server_id
        AND a.key = 'leaderboard_reset_at:' || v_guild_name),
    v_server_created_at
  ) INTO v_cutoff;

  -- Not late: the kill is inside the open period and already scores normally.
  IF v_cutoff IS NULL OR v_death_time >= v_cutoff THEN RETURN NEW; END IF;

  SELECT
    COALESCE(bg.points, b.boss_points, 0) * COALESCE((
      SELECT MAX((pr.config->>'multiplier')::numeric) FROM public.point_rules pr
      WHERE pr.guild_id = v_guild_id AND pr.rule_type = 'time_multiplier' AND pr.enabled = true
        AND (((pr.config->>'start_hour')::int <= (pr.config->>'end_hour')::int
              AND EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
              AND EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) <  (pr.config->>'end_hour')::int)
          OR ((pr.config->>'start_hour')::int > (pr.config->>'end_hour')::int
              AND (EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
                OR EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) <  (pr.config->>'end_hour')::int)))
    ), 1),
    b.name
  INTO v_points, v_boss_name
  FROM public.bosses b
  LEFT JOIN (
    SELECT DISTINCT ON (boss_id, guild_id) boss_id, guild_id, points
    FROM public.boss_guilds WHERE points IS NOT NULL
    ORDER BY boss_id, guild_id, points DESC
  ) bg ON bg.boss_id = b.id AND bg.guild_id = v_guild_id
  WHERE b.id = v_boss_id;

  v_points := v_points * COALESCE(NEW.points_multiplier, 1);
  IF v_points IS NULL OR round(v_points) = 0 THEN RETURN NEW; END IF;

  -- created_at defaults to now(), so the credit lands on the current period.
  INSERT INTO public.point_adjustments
    (member_id, server_id, points, reason, adjusted_by, attendance_record_id)
  VALUES (
    NEW.member_id, v_server_id, round(v_points)::int,
    'Late attendance — ' || COALESCE(v_boss_name, 'boss kill') || ', killed ' ||
      to_char(v_death_time AT TIME ZONE v_tz, 'Mon DD HH12:MI AM'),
    auth.uid(), NEW.id
  )
  ON CONFLICT (attendance_record_id) WHERE attendance_record_id IS NOT NULL DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."get_leaderboard"("p_server_id" "uuid", "p_since" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_until" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("member_id" "uuid", "member_name" "text", "boss_points" bigint, "activity_points" bigint, "total_points" bigint, "boss_kills" bigint, "activities_attended" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_guild_resets jsonb;
  v_tz text;
  v_server_created_at timestamptz;
BEGIN
  SELECT COALESCE(s.timezone, 'UTC'), s.created_at INTO v_tz, v_server_created_at FROM public.servers s WHERE s.id = p_server_id;

  SELECT COALESCE(jsonb_object_agg(g.id::text, s.value), '{}'::jsonb) INTO v_guild_resets
  FROM public.app_settings s
  JOIN public.guilds g ON g.server_id = s.server_id AND s.key = 'leaderboard_reset_at:' || g.name
  WHERE s.server_id = p_server_id;

  RETURN QUERY
  WITH boss_scores AS (
    SELECT m.id AS mid, m.name AS mname,
      COALESCE(SUM(COALESCE(bg.points, b.boss_points, 0) * COALESCE(ar.points_multiplier, 1) * COALESCE(
        (SELECT MAX((pr.config->>'multiplier')::numeric) FROM public.point_rules pr
         WHERE pr.guild_id = m.guild_id AND pr.rule_type = 'time_multiplier' AND pr.enabled = true
         AND (((pr.config->>'start_hour')::int <= (pr.config->>'end_hour')::int
               AND EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
               AND EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)
              OR ((pr.config->>'start_hour')::int > (pr.config->>'end_hour')::int
                  AND (EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
                       OR EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)))), 1)), 0) AS bp,
      COUNT(DISTINCT dr.id) AS bk
    FROM public.members m
    LEFT JOIN public.attendance_records ar ON ar.member_id = m.id
    LEFT JOIN public.death_records dr ON dr.id = ar.death_record_id
      AND dr.server_id = p_server_id
      AND dr.death_time >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
        v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
      AND (p_until IS NULL OR dr.death_time <= p_until)
    LEFT JOIN public.bosses b ON b.id = dr.boss_id
    LEFT JOIN (SELECT DISTINCT ON (boss_id, guild_id) boss_id, guild_id, points FROM public.boss_guilds WHERE points IS NOT NULL ORDER BY boss_id, guild_id, points DESC) bg ON bg.boss_id = b.id AND bg.guild_id = m.guild_id
    WHERE m.server_id = p_server_id GROUP BY m.id, m.name
  ),
  activity_scores AS (
    SELECT m.id AS mid,
      COALESCE(SUM(COALESCE(ag.points, a.points_per_participant, 0) * COALESCE(aa.points_multiplier, 1) * COALESCE(
        (SELECT MAX((pr.config->>'multiplier')::numeric) FROM public.point_rules pr
         WHERE pr.guild_id = m.guild_id AND pr.rule_type = 'time_multiplier' AND pr.enabled = true
         AND (((pr.config->>'start_hour')::int <= (pr.config->>'end_hour')::int
               AND EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
               AND EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)
              OR ((pr.config->>'start_hour')::int > (pr.config->>'end_hour')::int
                  AND (EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
                       OR EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)))), 1)), 0) AS ap,
      COUNT(DISTINCT aa.activity_instance_id) AS aa_count
    FROM public.members m
    LEFT JOIN public.activity_attendance aa ON aa.member_id = m.id AND aa.present = true
    LEFT JOIN public.activity_instances ai ON ai.id = aa.activity_instance_id
      AND ai.end_time >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
        v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
      AND (p_until IS NULL OR ai.end_time <= p_until)
    LEFT JOIN public.activities a ON a.id = ai.activity_id AND a.server_id = p_server_id
    LEFT JOIN (SELECT DISTINCT ON (activity_id, guild_id) activity_id, guild_id, points FROM public.activity_guilds WHERE points IS NOT NULL ORDER BY activity_id, guild_id, points DESC) ag ON ag.activity_id = a.id AND ag.guild_id = m.guild_id
    WHERE m.server_id = p_server_id GROUP BY m.id
  ),
  point_adjustments AS (
    SELECT pa.member_id AS mid, COALESCE(SUM(pa.points), 0) AS adj_pts
    FROM public.point_adjustments pa
    LEFT JOIN public.members m ON m.id = pa.member_id
    WHERE pa.server_id = p_server_id
      AND pa.created_at >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
        v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
      AND (p_until IS NULL OR pa.created_at <= p_until)
      -- A late-attendance credit stands down whenever its own kill is back inside
      -- the window and scoring on its own account.
      AND (pa.attendance_record_id IS NULL OR NOT EXISTS (
        SELECT 1
        FROM public.attendance_records ar2
        JOIN public.death_records dr2 ON dr2.id = ar2.death_record_id
        WHERE ar2.id = pa.attendance_record_id
          AND dr2.server_id = p_server_id
          AND dr2.death_time >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
            v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
          AND (p_until IS NULL OR dr2.death_time <= p_until)
      ))
    GROUP BY pa.member_id
  )
  SELECT bs.mid, bs.mname, bs.bp::bigint, COALESCE(ascores.ap, 0)::bigint,
    (bs.bp + COALESCE(ascores.ap, 0) + COALESCE(pa.adj_pts, 0))::bigint, bs.bk::bigint, COALESCE(ascores.aa_count, 0)::bigint
  FROM boss_scores bs LEFT JOIN activity_scores ascores ON ascores.mid = bs.mid LEFT JOIN point_adjustments pa ON pa.mid = bs.mid
  ORDER BY (bs.bp + COALESCE(ascores.ap, 0) + COALESCE(pa.adj_pts, 0)) DESC;
END;
$$;

-- ── Check-in RPCs with screenshots and multipliers ───────────────────────────────────────────
DROP FUNCTION IF EXISTS public.open_checkin(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.checkin_with_code(TEXT);

-- open_checkin: officer starts (or restarts) the window for a kill
CREATE OR REPLACE FUNCTION public.open_checkin(
  p_death_record_id UUID,
  p_minutes INTEGER DEFAULT 10,
  p_require_screenshot BOOLEAN DEFAULT false
)
RETURNS TABLE (session_id UUID, code TEXT, expires_at TIMESTAMPTZ, require_screenshot BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_server_id UUID;
  v_code      TEXT;
  v_alphabet  CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 10), 1), 120);
  v_require   BOOLEAN := COALESCE(p_require_screenshot, false);
  v_id        UUID;
  v_expires   TIMESTAMPTZ;
  i           INTEGER;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);

  -- one open window per kill: close any earlier one
  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL;

  -- a code that no other open window is using
  LOOP
    v_code := '';
    FOR i IN 1..6 LOOP
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::INTEGER, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.checkin_sessions cs
      WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
    );
  END LOOP;

  v_expires := now() + make_interval(mins => v_minutes);
  INSERT INTO public.checkin_sessions (server_id, death_record_id, code, expires_at, created_by, require_screenshot)
  VALUES (v_server_id, p_death_record_id, v_code, v_expires, auth.uid(), v_require)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires, v_require;
END;
$$;

-- get_checkin_status: what the officer's check-in panel shows. The open window (code, expiry,
-- whether a screenshot is required, or nulls) and everyone on the kill's attendance with how
-- they got there, their screenshot and multiplier.
CREATE OR REPLACE FUNCTION public.get_checkin_status(p_death_record_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_server_id UUID;
  v_session   RECORD;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);

  SELECT cs.id, cs.code, cs.expires_at, cs.require_screenshot INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'code', v_session.code,
    'expires_at', v_session.expires_at,
    'require_screenshot', v_session.require_screenshot,
    'server_time', now(),
    'attendees', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'attendance_id', ar.id,
               'member_id', m.id,
               'name', m.name,
               'by_code', ar.checkin_session_id IS NOT NULL,
               'at', ar.created_at,
               'screenshot', ar.checkin_screenshot,
               'multiplier', ar.points_multiplier)
             ORDER BY ar.created_at DESC)
      FROM public.attendance_records ar
      JOIN public.members m ON m.id = ar.member_id
      WHERE ar.death_record_id = p_death_record_id
    ), '[]'::jsonb)
  );
END;
$$;

-- checkin_with_code: a player checks in, optionally with a screenshot already uploaded to
-- checkin-screenshots/<their user id>/...
-- Result: { status, ... } where status is one of
--   ok                   added to attendance (boss, member, death_time, multiplier, dkp)
--   already              was already on the attendance list (a screenshot is kept if it had none)
--   screenshot_required  this window needs a screenshot and none was given
--   bad_screenshot       the path is not the caller's own upload
--   invalid_code         no open window with that code
--   not_linked           the user has no claimed character on that server
--   too_many_tries       more than 10 wrong codes in the last 10 minutes
CREATE OR REPLACE FUNCTION public.checkin_with_code(p_code TEXT, p_screenshot TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_code     TEXT := upper(regexp_replace(COALESCE(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_shot     TEXT := NULLIF(btrim(COALESCE(p_screenshot, '')), '');
  v_session  RECORD;
  v_member   RECORD;
  v_existing RECORD;
  v_boss     TEXT;
  v_death_at TIMESTAMPTZ;
  v_att_id   UUID;
  v_mult     NUMERIC;
  v_dkp      INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in required';
  END IF;

  IF (SELECT count(*) FROM public.checkin_failures f
      WHERE f.user_id = v_uid AND f.created_at > now() - interval '10 minutes') >= 10 THEN
    RETURN jsonb_build_object('status', 'too_many_tries');
  END IF;

  SELECT cs.id, cs.server_id, cs.death_record_id, cs.require_screenshot INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  IF v_session.id IS NULL THEN
    INSERT INTO public.checkin_failures (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('status', 'invalid_code');
  END IF;

  -- the caller's claimed character on that server (active ones first)
  SELECT m.id, m.name INTO v_member
  FROM public.members m
  WHERE m.server_id = v_session.server_id AND m.user_id = v_uid
  ORDER BY m.is_active DESC NULLS LAST, m.created_at
  LIMIT 1;

  IF v_member.id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_linked');
  END IF;

  -- the screenshot must be the caller's own upload in the check-in bucket
  IF v_shot IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id = 'checkin-screenshots' AND o.name = v_shot
      AND (storage.foldername(o.name))[1] = v_uid::TEXT
  ) THEN
    RETURN jsonb_build_object('status', 'bad_screenshot');
  END IF;

  SELECT b.name, dr.death_time INTO v_boss, v_death_at
  FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id
  WHERE dr.id = v_session.death_record_id;

  SELECT ar.id, ar.checkin_screenshot INTO v_existing
  FROM public.attendance_records ar
  WHERE ar.death_record_id = v_session.death_record_id AND ar.member_id = v_member.id;

  IF v_existing.id IS NOT NULL THEN
    -- already marked (e.g. by an officer): keep the screenshot as proof if there was none
    IF v_shot IS NOT NULL AND v_existing.checkin_screenshot IS NULL THEN
      UPDATE public.attendance_records SET checkin_screenshot = v_shot WHERE id = v_existing.id;
    END IF;
    RETURN jsonb_build_object('status', 'already', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at);
  END IF;

  IF v_session.require_screenshot AND v_shot IS NULL THEN
    RETURN jsonb_build_object('status', 'screenshot_required', 'boss', v_boss);
  END IF;

  INSERT INTO public.attendance_records (death_record_id, member_id, server_id, checkin_session_id, checkin_screenshot)
  VALUES (v_session.death_record_id, v_member.id, v_session.server_id, v_session.id, v_shot)
  ON CONFLICT (death_record_id, member_id) DO NOTHING
  RETURNING id, points_multiplier INTO v_att_id, v_mult;

  IF v_att_id IS NULL THEN
    RETURN jsonb_build_object('status', 'already', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at);
  END IF;

  -- DKP for this kill (idempotent: only members without an earn_kill row get one)
  PERFORM public.award_dkp_on_kill(v_session.death_record_id);
  SELECT dt.amount INTO v_dkp FROM public.dkp_transactions dt
  WHERE dt.reference_id = v_session.death_record_id AND dt.reference_type = 'death_record'
    AND dt.member_id = v_member.id AND dt.type = 'earn_kill'
  LIMIT 1;

  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
  VALUES (v_uid, 'attendance_checkin', 'attendance', v_session.death_record_id::TEXT,
          jsonb_build_object('member_name', v_member.name, 'boss_name', v_boss, 'death_time', v_death_at,
                             'multiplier', v_mult, 'screenshot', v_shot IS NOT NULL),
          v_session.server_id);

  RETURN jsonb_build_object('status', 'ok', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at,
                            'multiplier', v_mult, 'dkp', v_dkp);
END;
$$;

REVOKE ALL ON FUNCTION public.open_checkin(UUID, INTEGER, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_checkin_status(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.checkin_with_code(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_member_multiplier(UUID, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.guard_points_multiplier() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fill_points_multiplier() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_checkin(UUID, INTEGER, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_checkin_status(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_with_code(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_member_multiplier(UUID, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_view_checkin_screenshot(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_screenshot_in_use(TEXT) TO authenticated;

-- ── Storage ───────────────────────────────────────────────────────────────────────────────
-- Check-in screenshots (migration 20261208000000): private bucket. A player uploads into their
-- own folder <user id>/ and may delete an upload until it is attached to attendance; the
-- uploader and the staff of the kill's server can view it.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('checkin-screenshots', 'checkin-screenshots', false, 10485760, '{image/png,image/jpeg,image/webp}') ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Check-in screenshots: upload own" ON storage.objects;
CREATE POLICY "Check-in screenshots: upload own" ON storage.objects AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'checkin-screenshots'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text));
DROP POLICY IF EXISTS "Check-in screenshots: delete own unused" ON storage.objects;
CREATE POLICY "Check-in screenshots: delete own unused" ON storage.objects AS PERMISSIVE FOR DELETE TO authenticated
  USING ((bucket_id = 'checkin-screenshots'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) AND (NOT public.checkin_screenshot_in_use(name)));
DROP POLICY IF EXISTS "Check-in screenshots: read own or as staff" ON storage.objects;
CREATE POLICY "Check-in screenshots: read own or as staff" ON storage.objects AS PERMISSIVE FOR SELECT TO authenticated
  USING ((bucket_id = 'checkin-screenshots'::text) AND (((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) OR public.can_view_checkin_screenshot(name)));
