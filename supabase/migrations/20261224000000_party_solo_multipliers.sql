-- The solo and constant party multipliers are set per clan (Server Settings → DKP), instead of the
-- fixed ×0.5 (solo) and ×1 (constant party).
--
-- servers.solo_multiplier / servers.party_multiplier (defaults 0.5 and 1, as before).
-- set_party_multipliers changes them and moves every member that had the old value to the new one:
-- players in a constant party with the old party value, players without a party with the old solo
-- value. A multiplier an officer set by hand to anything else is left alone. Every change goes to
-- the audit log. Past kills keep their points (the multiplier is kept on each attendance record).
--
-- Only site admins (user_roles 'admin') change them.
--
-- Everything that used 0.5 / 1 now reads these: a new member starts with the solo value, joining a
-- party turns solo into party, leaving every party turns party into solo.

ALTER TABLE public.servers
  ADD COLUMN IF NOT EXISTS solo_multiplier numeric(4,2) NOT NULL DEFAULT 0.5,
  ADD COLUMN IF NOT EXISTS party_multiplier numeric(4,2) NOT NULL DEFAULT 1;

DO $$ BEGIN
  ALTER TABLE public.servers ADD CONSTRAINT servers_party_solo_multiplier_check
    CHECK (solo_multiplier BETWEEN 0 AND 10 AND party_multiplier BETWEEN 0 AND 10);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- servers has column-level SELECT grants
GRANT SELECT (solo_multiplier, party_multiplier) ON public.servers TO authenticated, anon;

-- ── new members start solo; only staff (or a site admin) change a multiplier ─────────────────
CREATE OR REPLACE FUNCTION public.guard_points_multiplier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_solo numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT s.solo_multiplier INTO v_solo FROM public.servers s WHERE s.id = NEW.server_id;
    v_solo := COALESCE(v_solo, 0.5);
  END IF;

  IF auth.uid() IS NULL OR auth.role() = 'service_role' THEN RETURN NEW; END IF;
  IF public.is_admin() OR EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = NEW.server_id AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator')
  ) THEN
    -- staff adding a member without choosing a multiplier get the column default (0.5): use the clan's solo value
    IF TG_OP = 'INSERT' AND NEW.points_multiplier = 0.5 THEN NEW.points_multiplier := v_solo; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.points_multiplier := v_solo;
  ELSIF NEW.points_multiplier IS DISTINCT FROM OLD.points_multiplier THEN
    RAISE EXCEPTION 'Only server staff can change the points multiplier';
  END IF;
  RETURN NEW;
END;
$$;

-- ── joining / leaving a constant party ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.sync_party_multiplier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_member_id UUID;
  v_member RECORD;
  v_party TEXT;
  v_in_party BOOLEAN;
  v_new NUMERIC;
  v_solo NUMERIC;
  v_cp NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN v_member_id := OLD.member_id; ELSE v_member_id := NEW.member_id; END IF;

  SELECT m.server_id, m.name, m.points_multiplier INTO v_member
  FROM public.members m WHERE m.id = v_member_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;  -- the member itself was deleted

  SELECT s.solo_multiplier, s.party_multiplier INTO v_solo, v_cp FROM public.servers s WHERE s.id = v_member.server_id;
  v_solo := COALESCE(v_solo, 0.5);
  v_cp := COALESCE(v_cp, 1);

  SELECT sp.name INTO v_party
  FROM public.static_party_members spm JOIN public.static_parties sp ON sp.id = spm.party_id
  WHERE spm.member_id = v_member_id LIMIT 1;
  v_in_party := FOUND;

  IF v_solo = v_cp THEN
    RETURN NULL;
  ELSIF v_in_party AND v_member.points_multiplier = v_solo THEN
    v_new := v_cp;
  ELSIF NOT v_in_party AND v_member.points_multiplier = v_cp THEN
    v_new := v_solo;
  ELSE
    RETURN NULL;
  END IF;

  UPDATE public.members SET points_multiplier = v_new WHERE id = v_member_id;
  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
  VALUES (auth.uid(), 'member_multiplier_change', 'member', v_member_id::TEXT,
          jsonb_build_object('member_name', v_member.name, 'old', v_member.points_multiplier, 'new', v_new,
                             'reason', CASE WHEN v_in_party THEN 'party_join' ELSE 'party_leave' END,
                             'party_name', v_party),
          v_member.server_id);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_party_multiplier() FROM PUBLIC, anon, authenticated;

-- ── the setting ──────────────────────────────────────────────────────────────────────────────
-- Returns how many members were moved to the new values.
CREATE OR REPLACE FUNCTION public.set_party_multipliers(p_server_id uuid, p_solo numeric, p_party numeric)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_solo numeric := round(p_solo, 2);
  v_cp numeric := round(p_party, 2);
  v_old_solo numeric;
  v_old_cp numeric;
  v_moved integer := 0;
  r record;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only a site admin can change the solo and constant party multipliers';
  END IF;
  IF v_solo IS NULL OR v_cp IS NULL OR v_solo < 0 OR v_solo > 10 OR v_cp < 0 OR v_cp > 10 THEN
    RAISE EXCEPTION 'Multiplier must be between 0 and 10';
  END IF;

  SELECT s.solo_multiplier, s.party_multiplier INTO v_old_solo, v_old_cp
  FROM public.servers s WHERE s.id = p_server_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Server not found'; END IF;
  IF v_old_solo = v_solo AND v_old_cp = v_cp THEN RETURN 0; END IF;

  UPDATE public.servers SET solo_multiplier = v_solo, party_multiplier = v_cp WHERE id = p_server_id;

  FOR r IN
    SELECT m.id, m.name, m.points_multiplier AS old_value,
           CASE WHEN EXISTS (SELECT 1 FROM public.static_party_members spm WHERE spm.member_id = m.id)
                THEN v_cp ELSE v_solo END AS new_value
    FROM public.members m
    WHERE m.server_id = p_server_id
      AND ((EXISTS (SELECT 1 FROM public.static_party_members spm WHERE spm.member_id = m.id) AND m.points_multiplier = v_old_cp)
        OR (NOT EXISTS (SELECT 1 FROM public.static_party_members spm WHERE spm.member_id = m.id) AND m.points_multiplier = v_old_solo))
  LOOP
    CONTINUE WHEN r.old_value = r.new_value;
    UPDATE public.members SET points_multiplier = r.new_value WHERE id = r.id;
    INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
    VALUES (auth.uid(), 'member_multiplier_change', 'member', r.id::TEXT,
            jsonb_build_object('member_name', r.name, 'old', r.old_value, 'new', r.new_value, 'reason', 'clan_setting'),
            p_server_id);
    v_moved := v_moved + 1;
  END LOOP;

  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
  VALUES (auth.uid(), 'dkp_config_update', 'server', p_server_id::TEXT,
          jsonb_build_object('solo_multiplier', jsonb_build_array(v_old_solo, v_solo),
                             'party_multiplier', jsonb_build_array(v_old_cp, v_cp),
                             'members_moved', v_moved),
          p_server_id);
  RETURN v_moved;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_party_multipliers(uuid, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_party_multipliers(uuid, numeric, numeric) TO authenticated;
