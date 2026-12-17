-- Self check-in by code.
--
-- After a boss kill an officer opens a check-in window for that kill. The site shows a short
-- code (e.g. K7M2QX) that the officer announces in game or in voice chat. Players who are
-- logged in and have claimed their character enter the code on the site within the window,
-- and that adds them to the kill's attendance exactly as if an officer had ticked them:
-- a row in attendance_records (points come from there) plus award_dkp_on_kill for DKP.
--
-- Codes live only in checkin_sessions, which has RLS on and no policies: everything goes
-- through the SECURITY DEFINER functions below, so players never read codes from the table.

CREATE TABLE IF NOT EXISTS public.checkin_sessions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id       UUID NOT NULL REFERENCES public.servers(id) ON DELETE CASCADE,
  death_record_id UUID NOT NULL REFERENCES public.death_records(id) ON DELETE CASCADE,
  code            TEXT NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  closed_at       TIMESTAMPTZ,
  created_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS checkin_sessions_code_idx ON public.checkin_sessions (code) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS checkin_sessions_death_record_idx ON public.checkin_sessions (death_record_id);
ALTER TABLE public.checkin_sessions ENABLE ROW LEVEL SECURITY;

-- Failed code entries, to stop guessing: more than 10 wrong codes in 10 minutes locks the user out
-- for the rest of that window.
CREATE TABLE IF NOT EXISTS public.checkin_failures (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS checkin_failures_user_idx ON public.checkin_failures (user_id, created_at);
ALTER TABLE public.checkin_failures ENABLE ROW LEVEL SECURITY;

-- Which session (if any) each attendance row came from, so officers can see who checked in themselves.
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS checkin_session_id UUID REFERENCES public.checkin_sessions(id) ON DELETE SET NULL;

-- ── open_checkin: officer starts (or restarts) the window for a kill ─────────────────────────
CREATE OR REPLACE FUNCTION public.open_checkin(p_death_record_id UUID, p_minutes INTEGER DEFAULT 10)
RETURNS TABLE (session_id UUID, code TEXT, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_server_id UUID;
  v_code      TEXT;
  v_alphabet  CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 10), 1), 120);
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
  INSERT INTO public.checkin_sessions (server_id, death_record_id, code, expires_at, created_by)
  VALUES (v_server_id, p_death_record_id, v_code, v_expires, auth.uid())
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires;
END;
$$;

-- ── close_checkin: officer ends the window early ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.close_checkin(p_death_record_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_server_id UUID;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);
  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL;
END;
$$;

-- ── get_checkin_status: what the officer's check-in panel shows ──────────────────────────────
-- Returns the open window (code + expiry, or nulls) and everyone on the kill's attendance,
-- marking who checked in by code.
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

  SELECT cs.id, cs.code, cs.expires_at INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'code', v_session.code,
    'expires_at', v_session.expires_at,
    'server_time', now(),
    'attendees', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'member_id', m.id,
               'name', m.name,
               'by_code', ar.checkin_session_id IS NOT NULL,
               'at', ar.created_at)
             ORDER BY ar.created_at DESC)
      FROM public.attendance_records ar
      JOIN public.members m ON m.id = ar.member_id
      WHERE ar.death_record_id = p_death_record_id
    ), '[]'::jsonb)
  );
END;
$$;

-- ── checkin_with_code: a player checks in ────────────────────────────────────────────────────
-- Result: { status, ... } where status is one of
--   ok              added to attendance (boss, member, death_time included)
--   already         was already on the attendance list
--   invalid_code    no open window with that code
--   not_linked      the user has no claimed character on that server
--   too_many_tries  more than 10 wrong codes in the last 10 minutes
CREATE OR REPLACE FUNCTION public.checkin_with_code(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_code     TEXT := upper(regexp_replace(COALESCE(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_session  RECORD;
  v_member   RECORD;
  v_boss     TEXT;
  v_death_at TIMESTAMPTZ;
  v_inserted INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in required';
  END IF;

  IF (SELECT count(*) FROM public.checkin_failures f
      WHERE f.user_id = v_uid AND f.created_at > now() - interval '10 minutes') >= 10 THEN
    RETURN jsonb_build_object('status', 'too_many_tries');
  END IF;

  SELECT cs.id, cs.server_id, cs.death_record_id INTO v_session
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

  SELECT b.name, dr.death_time INTO v_boss, v_death_at
  FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id
  WHERE dr.id = v_session.death_record_id;

  INSERT INTO public.attendance_records (death_record_id, member_id, server_id, checkin_session_id)
  VALUES (v_session.death_record_id, v_member.id, v_session.server_id, v_session.id)
  ON CONFLICT (death_record_id, member_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted = 0 THEN
    RETURN jsonb_build_object('status', 'already', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at);
  END IF;

  -- DKP for this kill (idempotent: only members without an earn_kill row get one)
  PERFORM public.award_dkp_on_kill(v_session.death_record_id);

  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
  VALUES (v_uid, 'attendance_checkin', 'attendance', v_session.death_record_id::TEXT,
          jsonb_build_object('member_name', v_member.name, 'boss_name', v_boss, 'death_time', v_death_at),
          v_session.server_id);

  RETURN jsonb_build_object('status', 'ok', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at);
END;
$$;

REVOKE ALL ON FUNCTION public.open_checkin(UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_checkin(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_checkin_status(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.checkin_with_code(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_checkin(UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_checkin(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_checkin_status(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_with_code(TEXT) TO authenticated;
