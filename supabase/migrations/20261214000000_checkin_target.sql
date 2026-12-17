-- With two check-ins open at once (two bosses, or a boss and a siege) a player enters the code on
-- the card of the boss they were at. checkin_with_code takes that kill or activity run as p_target:
-- a code that belongs to another open check-in is refused with status 'other_target' (and the name
-- of the boss or activity it is for) instead of putting the player on the other attendance.
-- Without p_target (the «Check in» page) it works as before.

DROP FUNCTION IF EXISTS public.checkin_with_code(text, text);

CREATE OR REPLACE FUNCTION public.checkin_with_code(p_code text, p_screenshot text DEFAULT NULL::text, p_target uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  -- entered on one boss's (or activity's) card, the code must be that one's
  IF p_target IS NOT NULL
     AND p_target IS DISTINCT FROM COALESCE(v_session.death_record_id, v_session.activity_instance_id) THEN
    RETURN jsonb_build_object('status', 'other_target', 'boss', COALESCE(
      (SELECT b.name FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id
       WHERE dr.id = v_session.death_record_id),
      (SELECT a.name FROM public.activity_instances ai JOIN public.activities a ON a.id = ai.activity_id
       WHERE ai.id = v_session.activity_instance_id)));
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
$function$;

REVOKE ALL ON FUNCTION public.checkin_with_code(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkin_with_code(text, text, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
