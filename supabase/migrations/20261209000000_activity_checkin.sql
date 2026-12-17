-- Check-in by code for activities (sieges and other events), and DKP for activity attendance.
--
-- 1. A check-in window (checkin_sessions) now belongs either to a boss kill (death_record_id) or
--    to one held activity (activity_instance_id). Players use the same code page; for an
--    activity they are added to activity_attendance, with the same screenshot rule.
-- 2. Activity attendance earns DKP like a boss kill: activity points × the server's DKP
--    multiplier × the player's multiplier when marked. A trigger keeps it in step with the
--    attendance however it changes (officer, code, copy, removal), and an activity that is deleted
--    takes its DKP back.

-- ── Tables ───────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.checkin_sessions ALTER COLUMN death_record_id DROP NOT NULL;
ALTER TABLE public.checkin_sessions
  ADD COLUMN IF NOT EXISTS activity_instance_id UUID REFERENCES public.activity_instances(id) ON DELETE CASCADE;
ALTER TABLE public.checkin_sessions DROP CONSTRAINT IF EXISTS checkin_sessions_target_check;
ALTER TABLE public.checkin_sessions
  ADD CONSTRAINT checkin_sessions_target_check CHECK (num_nonnulls(death_record_id, activity_instance_id) = 1);
CREATE INDEX IF NOT EXISTS checkin_sessions_activity_instance_idx ON public.checkin_sessions (activity_instance_id);

ALTER TABLE public.activity_attendance
  ADD COLUMN IF NOT EXISTS checkin_session_id UUID REFERENCES public.checkin_sessions(id) ON DELETE SET NULL;
ALTER TABLE public.activity_attendance
  ADD COLUMN IF NOT EXISTS checkin_screenshot TEXT;
CREATE INDEX IF NOT EXISTS activity_attendance_checkin_screenshot_idx
  ON public.activity_attendance (checkin_screenshot) WHERE checkin_screenshot IS NOT NULL;

-- ── DKP for activity attendance ──────────────────────────────────────────────────────────────
-- Works on the member's net DKP for the activity, so removing and re-adding a player never
-- double-counts. Like award_dkp_on_kill: no dkp_config row or a 0 multiplier means no DKP.
CREATE OR REPLACE FUNCTION public.activity_attendance_dkp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_row       public.activity_attendance;
  v_present   BOOLEAN;
  v_server_id UUID;
  v_points    INTEGER;
  v_rate      REAL;
  v_net       INTEGER;
  v_amount    INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_row := OLD; v_present := false;
  ELSE
    v_row := NEW; v_present := COALESCE(NEW.present, false);
    IF TG_OP = 'UPDATE' AND NEW.present IS NOT DISTINCT FROM OLD.present THEN RETURN NULL; END IF;
  END IF;

  SELECT a.server_id, COALESCE(a.points_per_participant, 1) INTO v_server_id, v_points
  FROM public.activity_instances ai
  JOIN public.activities a ON a.id = ai.activity_id
  JOIN public.servers s ON s.id = a.server_id
  WHERE ai.id = v_row.activity_instance_id;
  -- the instance, its server or the member is being deleted: nothing to book
  -- (reverse_activity_dkp has already taken back the DKP of a deleted instance)
  IF v_server_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.members m WHERE m.id = v_row.member_id) THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(sum(dt.amount), 0) INTO v_net
  FROM public.dkp_transactions dt
  WHERE dt.reference_id = v_row.activity_instance_id AND dt.reference_type = 'activity_instance'
    AND dt.member_id = v_row.member_id;

  IF v_present AND v_net <= 0 THEN
    SELECT COALESCE(dc.dkp_multiplier, 1.0) INTO v_rate FROM public.dkp_config dc WHERE dc.server_id = v_server_id;
    IF NOT FOUND OR v_rate = 0 THEN RETURN NULL; END IF;
    v_amount := ROUND((v_points * v_rate)::NUMERIC * COALESCE(v_row.points_multiplier, 1)) - v_net;
    IF v_amount > 0 THEN
      INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
      VALUES (v_server_id, v_row.member_id, v_amount, 'earn_activity', 'Activity', v_row.activity_instance_id, 'activity_instance');
    END IF;
  ELSIF NOT v_present AND v_net > 0 THEN
    INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
    VALUES (v_server_id, v_row.member_id, -v_net, 'earn_adjustment', 'Removed from attendance', v_row.activity_instance_id, 'activity_instance');
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_activity_attendance_dkp ON public.activity_attendance;
CREATE TRIGGER trg_activity_attendance_dkp
  AFTER INSERT OR UPDATE OF present OR DELETE ON public.activity_attendance
  FOR EACH ROW EXECUTE FUNCTION public.activity_attendance_dkp();

-- Deleting a held activity takes its DKP back (its attendance goes with it by cascade).
CREATE OR REPLACE FUNCTION public.reverse_activity_dkp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
  SELECT dt.server_id, dt.member_id, -sum(dt.amount), 'earn_adjustment', 'Activity deleted', OLD.id, 'activity_instance'
  FROM public.dkp_transactions dt
  -- skip rows whose server or member is going away in the same delete
  JOIN public.servers s ON s.id = dt.server_id
  JOIN public.members m ON m.id = dt.member_id
  WHERE dt.reference_id = OLD.id AND dt.reference_type = 'activity_instance'
  GROUP BY dt.server_id, dt.member_id
  HAVING sum(dt.amount) > 0;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_reverse_activity_dkp ON public.activity_instances;
CREATE TRIGGER trg_reverse_activity_dkp
  BEFORE DELETE ON public.activity_instances
  FOR EACH ROW EXECUTE FUNCTION public.reverse_activity_dkp();

-- ── Screenshots attached to activity attendance count too ────────────────────────────────────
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
      AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'))
  OR EXISTS (
    SELECT 1 FROM public.activity_attendance aa
    JOIN public.activity_instances ai ON ai.id = aa.activity_instance_id
    JOIN public.activities a ON a.id = ai.activity_id
    JOIN public.server_members sm ON sm.server_id = a.server_id
    WHERE aa.checkin_screenshot = p_name
      AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'));
$$;

CREATE OR REPLACE FUNCTION public.checkin_screenshot_in_use(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.attendance_records ar WHERE ar.checkin_screenshot = p_name)
      OR EXISTS (SELECT 1 FROM public.activity_attendance aa WHERE aa.checkin_screenshot = p_name);
$$;

-- ── Officer side for activities ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.activity_instance_server(p_activity_instance_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT a.server_id FROM public.activity_instances ai
  JOIN public.activities a ON a.id = ai.activity_id
  WHERE ai.id = p_activity_instance_id;
$$;

-- open_activity_checkin: officer starts (or restarts) the window for one held activity
CREATE OR REPLACE FUNCTION public.open_activity_checkin(
  p_activity_instance_id UUID,
  p_minutes INTEGER DEFAULT 5,
  p_require_screenshot BOOLEAN DEFAULT false
)
RETURNS TABLE (session_id UUID, code TEXT, expires_at TIMESTAMPTZ, require_screenshot BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_server_id UUID := public.activity_instance_server(p_activity_instance_id);
  v_code      TEXT;
  v_alphabet  CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 5), 1), 120);
  v_require   BOOLEAN := COALESCE(p_require_screenshot, false);
  v_id        UUID;
  v_expires   TIMESTAMPTZ;
  i           INTEGER;
BEGIN
  PERFORM public.assert_server_staff(v_server_id);

  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.activity_instance_id = p_activity_instance_id AND cs.closed_at IS NULL;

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
  INSERT INTO public.checkin_sessions (server_id, activity_instance_id, code, expires_at, created_by, require_screenshot)
  VALUES (v_server_id, p_activity_instance_id, v_code, v_expires, auth.uid(), v_require)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires, v_require;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_activity_checkin(p_activity_instance_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  PERFORM public.assert_server_staff(public.activity_instance_server(p_activity_instance_id));
  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.activity_instance_id = p_activity_instance_id AND cs.closed_at IS NULL;
END;
$$;

-- get_activity_checkin_status: same shape as get_checkin_status, for one held activity
CREATE OR REPLACE FUNCTION public.get_activity_checkin_status(p_activity_instance_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_session RECORD;
BEGIN
  PERFORM public.assert_server_staff(public.activity_instance_server(p_activity_instance_id));

  SELECT cs.id, cs.code, cs.expires_at, cs.require_screenshot INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.activity_instance_id = p_activity_instance_id AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'code', v_session.code,
    'expires_at', v_session.expires_at,
    'require_screenshot', v_session.require_screenshot,
    'server_time', now(),
    'attendees', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'attendance_id', aa.id,
               'member_id', m.id,
               'name', m.name,
               'by_code', aa.checkin_session_id IS NOT NULL,
               'at', aa.created_at,
               'screenshot', aa.checkin_screenshot,
               'multiplier', aa.points_multiplier)
             ORDER BY aa.created_at DESC)
      FROM public.activity_attendance aa
      JOIN public.members m ON m.id = aa.member_id
      WHERE aa.activity_instance_id = p_activity_instance_id AND aa.present
    ), '[]'::jsonb)
  );
END;
$$;

-- ── checkin_with_code: boss kills and activities ─────────────────────────────────────────────
-- Result: { status, kind ('boss' | 'activity'), boss (kill or activity name), member, death_time
-- (kill or activity time), multiplier, dkp } where status is one of
--   ok, already, screenshot_required, bad_screenshot, invalid_code, not_linked, too_many_tries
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
  v_kind     TEXT;
  v_name     TEXT;
  v_when     TIMESTAMPTZ;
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

  SELECT cs.id, cs.server_id, cs.death_record_id, cs.activity_instance_id, cs.require_screenshot INTO v_session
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

  IF v_session.activity_instance_id IS NOT NULL THEN
    -- ── activity ──
    v_kind := 'activity';
    SELECT a.name, ai.start_time INTO v_name, v_when
    FROM public.activity_instances ai JOIN public.activities a ON a.id = ai.activity_id
    WHERE ai.id = v_session.activity_instance_id;

    SELECT aa.id, aa.present, aa.checkin_screenshot INTO v_existing
    FROM public.activity_attendance aa
    WHERE aa.activity_instance_id = v_session.activity_instance_id AND aa.member_id = v_member.id;

    IF v_existing.id IS NOT NULL AND v_existing.present THEN
      IF v_shot IS NOT NULL AND v_existing.checkin_screenshot IS NULL THEN
        UPDATE public.activity_attendance SET checkin_screenshot = v_shot WHERE id = v_existing.id;
      END IF;
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    IF v_session.require_screenshot AND v_shot IS NULL THEN
      RETURN jsonb_build_object('status', 'screenshot_required', 'kind', v_kind, 'boss', v_name);
    END IF;

    IF v_existing.id IS NOT NULL THEN
      UPDATE public.activity_attendance
      SET present = true, checkin_session_id = v_session.id, checkin_screenshot = v_shot
      WHERE id = v_existing.id
      RETURNING id, points_multiplier INTO v_att_id, v_mult;
    ELSE
      INSERT INTO public.activity_attendance (activity_instance_id, member_id, present, checkin_session_id, checkin_screenshot)
      VALUES (v_session.activity_instance_id, v_member.id, true, v_session.id, v_shot)
      ON CONFLICT (activity_instance_id, member_id) DO NOTHING
      RETURNING id, points_multiplier INTO v_att_id, v_mult;
    END IF;

    IF v_att_id IS NULL THEN
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    -- DKP comes from trg_activity_attendance_dkp; report the member's total for this activity
    SELECT NULLIF(sum(dt.amount), 0)::INTEGER INTO v_dkp FROM public.dkp_transactions dt
    WHERE dt.reference_id = v_session.activity_instance_id AND dt.reference_type = 'activity_instance'
      AND dt.member_id = v_member.id;

    INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
    VALUES (v_uid, 'attendance_checkin', 'activity', v_session.activity_instance_id::TEXT,
            jsonb_build_object('member_name', v_member.name, 'activity_name', v_name, 'death_time', v_when,
                               'multiplier', v_mult, 'screenshot', v_shot IS NOT NULL),
            v_session.server_id);
  ELSE
    -- ── boss kill ──
    v_kind := 'boss';
    SELECT b.name, dr.death_time INTO v_name, v_when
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
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    IF v_session.require_screenshot AND v_shot IS NULL THEN
      RETURN jsonb_build_object('status', 'screenshot_required', 'kind', v_kind, 'boss', v_name);
    END IF;

    INSERT INTO public.attendance_records (death_record_id, member_id, server_id, checkin_session_id, checkin_screenshot)
    VALUES (v_session.death_record_id, v_member.id, v_session.server_id, v_session.id, v_shot)
    ON CONFLICT (death_record_id, member_id) DO NOTHING
    RETURNING id, points_multiplier INTO v_att_id, v_mult;

    IF v_att_id IS NULL THEN
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    -- DKP for this kill (idempotent: only members without an earn_kill row get one)
    PERFORM public.award_dkp_on_kill(v_session.death_record_id);
    SELECT dt.amount INTO v_dkp FROM public.dkp_transactions dt
    WHERE dt.reference_id = v_session.death_record_id AND dt.reference_type = 'death_record'
      AND dt.member_id = v_member.id AND dt.type = 'earn_kill'
    LIMIT 1;

    INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
    VALUES (v_uid, 'attendance_checkin', 'attendance', v_session.death_record_id::TEXT,
            jsonb_build_object('member_name', v_member.name, 'boss_name', v_name, 'death_time', v_when,
                               'multiplier', v_mult, 'screenshot', v_shot IS NOT NULL),
            v_session.server_id);
  END IF;

  RETURN jsonb_build_object('status', 'ok', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when,
                            'multiplier', v_mult, 'dkp', v_dkp);
END;
$$;

REVOKE ALL ON FUNCTION public.activity_attendance_dkp() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reverse_activity_dkp() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_instance_server(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.open_activity_checkin(UUID, INTEGER, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_activity_checkin(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_activity_checkin_status(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.checkin_with_code(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activity_instance_server(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.open_activity_checkin(UUID, INTEGER, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_activity_checkin(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_activity_checkin_status(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_with_code(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_view_checkin_screenshot(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_screenshot_in_use(TEXT) TO authenticated;
