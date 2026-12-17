-- A new member starts solo: points multiplier ×0.5 until the clan leader or an officer puts them
-- into a constant party (that turns it into ×1, see 20261216000000_party_multiplier.sql) or sets
-- another value on the Members page. Members that already exist keep their multiplier.
--
-- Every way a member is created leaves the multiplier to the column default: the officer adding
-- one or many on the Members page, a player's request, viewer_upsert_member. A member created by
-- someone who is not the clan leader or an officer gets ×0.5 whatever they send (it was ×1).

ALTER TABLE public.members ALTER COLUMN points_multiplier SET DEFAULT 0.5;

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
    NEW.points_multiplier := 0.5;
  ELSIF NEW.points_multiplier IS DISTINCT FROM OLD.points_multiplier THEN
    RAISE EXCEPTION 'Only server staff can change the points multiplier';
  END IF;
  RETURN NEW;
END;
$$;
