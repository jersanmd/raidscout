-- The points multiplier follows the constant party: a player put into a party goes from
-- ×0.5 (solo) to ×1 (constant party), a player taken out of every party goes from ×1 to ×0.5.
-- Any other multiplier an officer set by hand (×2, ×0.75, ...) is left alone.
--
-- One trigger covers every way a party changes: add_member_to_party (also when it moves a player
-- from another party), remove_member_from_party and delete_static_party. It is deferred to the
-- end of the transaction and looks at where the player is then, so a move between parties does
-- not flip the multiplier to ×0.5 and back. Each change goes to the audit log like a change made
-- on the Members page, with the reason. As before, the multiplier is kept on each attendance
-- record when the player is marked, so past kills keep the points they had.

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
BEGIN
  IF TG_OP = 'DELETE' THEN v_member_id := OLD.member_id; ELSE v_member_id := NEW.member_id; END IF;

  SELECT m.server_id, m.name, m.points_multiplier INTO v_member
  FROM public.members m WHERE m.id = v_member_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;  -- the member itself was deleted

  SELECT sp.name INTO v_party
  FROM public.static_party_members spm JOIN public.static_parties sp ON sp.id = spm.party_id
  WHERE spm.member_id = v_member_id LIMIT 1;
  v_in_party := FOUND;

  IF v_in_party AND v_member.points_multiplier = 0.5 THEN
    v_new := 1;
  ELSIF NOT v_in_party AND v_member.points_multiplier = 1 THEN
    v_new := 0.5;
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

DROP TRIGGER IF EXISTS trg_party_multiplier ON public.static_party_members;
CREATE CONSTRAINT TRIGGER trg_party_multiplier
  AFTER INSERT OR DELETE ON public.static_party_members
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.sync_party_multiplier();
