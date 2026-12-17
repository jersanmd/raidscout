-- Players could not see that a check-in was open: the code is announced in game, and the site
-- showed nothing on the boss. get_open_checkins tells a player which kills and activities of their
-- clan have a check-in open right now, until when, whether a screenshot is needed and whether they
-- are on that attendance already. It never returns the code itself.
--
-- Only users with a claimed character on that server get the list (the same character
-- checkin_with_code would mark); everyone else gets an empty one.

CREATE OR REPLACE FUNCTION public.get_open_checkins(p_server_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_member UUID;
BEGIN
  IF v_uid IS NOT NULL THEN
    SELECT m.id INTO v_member
    FROM public.members m
    WHERE m.server_id = p_server_id AND m.user_id = v_uid
    ORDER BY m.is_active DESC NULLS LAST, m.created_at
    LIMIT 1;
  END IF;

  IF v_member IS NULL THEN
    RETURN jsonb_build_object('linked', false, 'server_time', now(), 'items', '[]'::jsonb);
  END IF;

  RETURN jsonb_build_object('linked', true, 'server_time', now(), 'items', COALESCE((
    SELECT jsonb_agg(x.item ORDER BY x.expires_at)
    FROM (
      SELECT cs.expires_at, jsonb_build_object(
        'kind', 'boss',
        'target_id', cs.death_record_id,
        'boss_id', dr.boss_id,
        'activity_id', NULL,
        'name', b.name,
        'expires_at', cs.expires_at,
        'require_screenshot', cs.require_screenshot,
        'checked_in', EXISTS (
          SELECT 1 FROM public.attendance_records ar
          WHERE ar.death_record_id = cs.death_record_id AND ar.member_id = v_member)
      ) AS item
      FROM public.checkin_sessions cs
      JOIN public.death_records dr ON dr.id = cs.death_record_id
      JOIN public.bosses b ON b.id = dr.boss_id
      WHERE cs.server_id = p_server_id AND cs.closed_at IS NULL AND cs.expires_at > now()
      UNION ALL
      SELECT cs.expires_at, jsonb_build_object(
        'kind', 'activity',
        'target_id', cs.activity_instance_id,
        'boss_id', NULL,
        'activity_id', ai.activity_id,
        'name', a.name,
        'expires_at', cs.expires_at,
        'require_screenshot', cs.require_screenshot,
        'checked_in', EXISTS (
          SELECT 1 FROM public.activity_attendance aa
          WHERE aa.activity_instance_id = cs.activity_instance_id AND aa.member_id = v_member AND aa.present)
      ) AS item
      FROM public.checkin_sessions cs
      JOIN public.activity_instances ai ON ai.id = cs.activity_instance_id
      JOIN public.activities a ON a.id = ai.activity_id
      WHERE cs.server_id = p_server_id AND cs.closed_at IS NULL AND cs.expires_at > now()
    ) x
  ), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public.get_open_checkins(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_open_checkins(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
