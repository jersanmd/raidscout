-- An officer may choose the check-in code (for example a word to announce in game) instead of a
-- random one. open_checkin and open_activity_checkin take it as p_code: 4 to 12 Latin letters or
-- digits, in any case, spaces and dashes ignored (the same way checkin_with_code reads what players
-- type). Empty or NULL gives a random 6-character code as before. A code that another open check-in
-- is using is refused, so a code always points at one kill or activity.

-- The code for a check-in that is about to open: the chosen one, checked, or a random unused one.
-- Called by the two functions below (which run as their owner); not callable by users.
CREATE OR REPLACE FUNCTION public.checkin_pick_code(p_code TEXT)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SET search_path TO ''
AS $$
DECLARE
  v_alphabet CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I
  v_code     TEXT := upper(regexp_replace(COALESCE(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  i          INTEGER;
BEGIN
  IF btrim(COALESCE(p_code, '')) <> '' THEN
    IF p_code ~ '[^A-Za-z0-9 -]' OR length(v_code) NOT BETWEEN 4 AND 12 THEN
      RAISE EXCEPTION 'The code must be 4 to 12 Latin letters or digits.'
        USING ERRCODE = '22023', HINT = 'checkin_code_format';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.checkin_sessions cs
      WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
    ) THEN
      RAISE EXCEPTION 'This code is already used by another open check-in. Choose another one.'
        USING ERRCODE = '23505', HINT = 'checkin_code_taken';
    END IF;
    RETURN v_code;
  END IF;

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
  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.checkin_pick_code(TEXT) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.open_checkin(uuid, integer, boolean);
CREATE OR REPLACE FUNCTION public.open_checkin(p_death_record_id uuid, p_minutes integer DEFAULT 10,
  p_require_screenshot boolean DEFAULT false, p_code text DEFAULT NULL)
 RETURNS TABLE(session_id uuid, code text, expires_at timestamp with time zone, require_screenshot boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server_id UUID;
  v_code      TEXT;
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 10), 1), 120);
  v_require   BOOLEAN := COALESCE(p_require_screenshot, false);
  v_id        UUID;
  v_expires   TIMESTAMPTZ;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);

  -- one open window per kill: close any earlier one (its code is free again)
  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL;

  v_code := public.checkin_pick_code(p_code);

  v_expires := now() + make_interval(mins => v_minutes);
  INSERT INTO public.checkin_sessions (server_id, death_record_id, code, expires_at, created_by, require_screenshot)
  VALUES (v_server_id, p_death_record_id, v_code, v_expires, auth.uid(), v_require)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires, v_require;
END;
$function$;

REVOKE ALL ON FUNCTION public.open_checkin(uuid, integer, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_checkin(uuid, integer, boolean, text) TO authenticated;

DROP FUNCTION IF EXISTS public.open_activity_checkin(uuid, integer, boolean);
CREATE OR REPLACE FUNCTION public.open_activity_checkin(p_activity_instance_id uuid, p_minutes integer DEFAULT 5,
  p_require_screenshot boolean DEFAULT false, p_code text DEFAULT NULL)
 RETURNS TABLE(session_id uuid, code text, expires_at timestamp with time zone, require_screenshot boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server_id UUID := public.activity_instance_server(p_activity_instance_id);
  v_code      TEXT;
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 5), 1), 120);
  v_require   BOOLEAN := COALESCE(p_require_screenshot, false);
  v_id        UUID;
  v_expires   TIMESTAMPTZ;
BEGIN
  PERFORM public.assert_server_staff(v_server_id);

  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.activity_instance_id = p_activity_instance_id AND cs.closed_at IS NULL;

  v_code := public.checkin_pick_code(p_code);

  v_expires := now() + make_interval(mins => v_minutes);
  INSERT INTO public.checkin_sessions (server_id, activity_instance_id, code, expires_at, created_by, require_screenshot)
  VALUES (v_server_id, p_activity_instance_id, v_code, v_expires, auth.uid(), v_require)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires, v_require;
END;
$function$;

REVOKE ALL ON FUNCTION public.open_activity_checkin(uuid, integer, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_activity_checkin(uuid, integer, boolean, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
