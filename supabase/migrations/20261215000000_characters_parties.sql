-- Characters and constant parties.
--
-- 1. A member's character: main class with its level and up to 3 subclasses with theirs
--    (members.class, members.level, members.subclasses). A player sets the character linked to
--    their own account; the clan's owner and officers set anyone's. set_member_character is the
--    only writer, and it checks both.
-- 2. Constant parties (static_parties) get a leader (static_parties.leader_id), at most 12 members,
--    and permission checks: add_member_to_party and remove_member_from_party had none, so any
--    signed-in user could move anyone. Now only the clan's owner and officers change parties.

ALTER TABLE public.members
  ADD COLUMN IF NOT EXISTS level smallint,
  ADD COLUMN IF NOT EXISTS subclasses jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS character_updated_at timestamptz;

DO $$ BEGIN
  ALTER TABLE public.members ADD CONSTRAINT members_level_check
    CHECK (level IS NULL OR level BETWEEN 1 AND 99);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.members ADD CONSTRAINT members_subclasses_check
    CHECK (CASE WHEN jsonb_typeof(subclasses) = 'array' THEN jsonb_array_length(subclasses) <= 3 ELSE false END);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE public.static_parties
  ADD COLUMN IF NOT EXISTS leader_id uuid REFERENCES public.members(id) ON DELETE SET NULL;

-- ── Character ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.set_member_character(p_member_id uuid, p_class text, p_level integer, p_subclasses jsonb DEFAULT '[]'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server UUID;
  v_user   UUID;
  v_class  TEXT := NULLIF(btrim(COALESCE(p_class, '')), '');
  v_subs   JSONB := '[]'::jsonb;
  v_item   JSONB;
  v_sub    TEXT;
  v_raw    TEXT;
  v_lvl    INTEGER;
BEGIN
  SELECT m.server_id, m.user_id INTO v_server, v_user FROM public.members m WHERE m.id = p_member_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Member not found';
  END IF;
  -- The player edits their own character; anyone else's needs the clan's owner or an officer
  IF auth.uid() IS NULL OR v_user IS DISTINCT FROM auth.uid() THEN
    PERFORM public.assert_server_staff(v_server);
  END IF;

  IF v_class IS NOT NULL AND length(v_class) > 40 THEN
    RAISE EXCEPTION 'Class name is too long' USING HINT = 'character_class';
  END IF;
  IF p_level IS NOT NULL AND (p_level < 1 OR p_level > 99) THEN
    RAISE EXCEPTION 'Level must be from 1 to 99' USING HINT = 'character_level';
  END IF;

  p_subclasses := COALESCE(p_subclasses, '[]'::jsonb);
  IF jsonb_typeof(p_subclasses) <> 'array' THEN
    RAISE EXCEPTION 'Subclasses must be a list' USING HINT = 'character_subclasses';
  END IF;
  FOR v_item IN SELECT e.value FROM jsonb_array_elements(p_subclasses) e LOOP
    v_sub := NULLIF(btrim(COALESCE(v_item->>'class', '')), '');
    CONTINUE WHEN v_sub IS NULL;
    IF length(v_sub) > 40 THEN
      RAISE EXCEPTION 'Class name is too long' USING HINT = 'character_class';
    END IF;
    v_raw := NULLIF(btrim(COALESCE(v_item->>'level', '')), '');
    IF v_raw IS NOT NULL AND v_raw !~ '^[0-9]{1,3}$' THEN
      RAISE EXCEPTION 'Level must be from 1 to 99' USING HINT = 'character_level';
    END IF;
    v_lvl := v_raw::integer;
    IF v_lvl IS NOT NULL AND (v_lvl < 1 OR v_lvl > 99) THEN
      RAISE EXCEPTION 'Level must be from 1 to 99' USING HINT = 'character_level';
    END IF;
    v_subs := v_subs || jsonb_build_array(jsonb_build_object('class', v_sub, 'level', v_lvl));
  END LOOP;
  IF jsonb_array_length(v_subs) > 3 THEN
    RAISE EXCEPTION 'At most 3 subclasses' USING HINT = 'character_subclasses';
  END IF;

  UPDATE public.members
     SET class = v_class, level = p_level, subclasses = v_subs, character_updated_at = now()
   WHERE id = p_member_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_member_character(uuid, text, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_character(uuid, text, integer, jsonb) TO authenticated;

-- ── Constant parties ────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.add_member_to_party(p_party_id uuid, p_member_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server UUID;
  v_old    UUID;
  v_count  INTEGER;
BEGIN
  -- Lock the party so two officers adding at once cannot pass 12 together
  SELECT sp.server_id INTO v_server FROM public.static_parties sp WHERE sp.id = p_party_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Party not found';
  END IF;
  PERFORM public.assert_server_staff(v_server);
  IF NOT EXISTS (SELECT 1 FROM public.members m WHERE m.id = p_member_id AND m.server_id = v_server) THEN
    RAISE EXCEPTION 'Member not found';
  END IF;

  SELECT spm.party_id INTO v_old FROM public.static_party_members spm WHERE spm.member_id = p_member_id;
  IF v_old = p_party_id THEN
    RETURN;
  END IF;
  SELECT count(*) INTO v_count FROM public.static_party_members spm WHERE spm.party_id = p_party_id;
  IF v_count >= 12 THEN
    RAISE EXCEPTION 'The party is full: 12 members at most' USING HINT = 'party_full';
  END IF;

  -- A member is in one party at a time: moving leaves the old one (and its lead)
  IF v_old IS NOT NULL THEN
    DELETE FROM public.static_party_members WHERE member_id = p_member_id;
    UPDATE public.static_parties SET leader_id = NULL WHERE id = v_old AND leader_id = p_member_id;
  END IF;
  INSERT INTO public.static_party_members (party_id, member_id) VALUES (p_party_id, p_member_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.remove_member_from_party(p_member_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_party  UUID;
  v_server UUID;
BEGIN
  SELECT spm.party_id, sp.server_id INTO v_party, v_server
    FROM public.static_party_members spm
    JOIN public.static_parties sp ON sp.id = spm.party_id
   WHERE spm.member_id = p_member_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM public.assert_server_staff(v_server);
  DELETE FROM public.static_party_members WHERE member_id = p_member_id;
  UPDATE public.static_parties SET leader_id = NULL WHERE id = v_party AND leader_id = p_member_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_party_leader(p_party_id uuid, p_member_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server UUID;
BEGIN
  SELECT sp.server_id INTO v_server FROM public.static_parties sp WHERE sp.id = p_party_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Party not found';
  END IF;
  PERFORM public.assert_server_staff(v_server);
  IF p_member_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.static_party_members spm WHERE spm.party_id = p_party_id AND spm.member_id = p_member_id
  ) THEN
    RAISE EXCEPTION 'The leader must be in the party' USING HINT = 'party_leader_not_member';
  END IF;
  UPDATE public.static_parties SET leader_id = p_member_id WHERE id = p_party_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rename_static_party(p_party_id uuid, p_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server UUID;
  v_name   TEXT := btrim(COALESCE(p_name, ''));
BEGIN
  SELECT sp.server_id INTO v_server FROM public.static_parties sp WHERE sp.id = p_party_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Party not found';
  END IF;
  PERFORM public.assert_server_staff(v_server);
  IF v_name = '' OR length(v_name) > 40 THEN
    RAISE EXCEPTION 'Party name must be 1 to 40 characters' USING HINT = 'party_name';
  END IF;
  BEGIN
    UPDATE public.static_parties SET name = v_name WHERE id = p_party_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A party with this name already exists' USING HINT = 'party_name_taken';
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.add_member_to_party(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_member_to_party(uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.remove_member_from_party(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_member_from_party(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.set_party_leader(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_party_leader(uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.rename_static_party(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rename_static_party(uuid, text) TO authenticated;
