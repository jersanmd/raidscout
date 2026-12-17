-- public.servers could be read by anyone, even signed out: the policy "Anyone can read servers"
-- lets every row through and Supabase grants SELECT on every column to anon and authenticated.
-- That included the officer invite code, so any player could read it and join as an officer, as
-- well as the guest-view key, the Discord webhook and the PayPal subscription id.
--
-- Now anon and authenticated read only the plain columns. The secrets go through functions that
-- check who asks: the invite code to the clan owner (get_server_invite_code), the guest-view key to
-- the owner and officers (get_server_viewer_key, already there). The self-hosted site has no
-- Discord, so the guest view no longer gets the webhook either.
--
-- Clans made by create_server_with_bosses had no invite code at all (the site showed the first 8
-- characters of the id instead, which did not work): every clan gets a code now, new ones by default.

REVOKE SELECT ON public.servers FROM anon, authenticated;
GRANT SELECT (id, name, owner_id, created_at, timezone, notification_prefix, viewer_can_edit,
  viewer_can_mark_died, game_id, deleted_at, game, trial_ends_at, subscription_ends_at)
  ON public.servers TO anon, authenticated;

ALTER TABLE public.servers
  ALTER COLUMN invite_code SET DEFAULT upper(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 8));
UPDATE public.servers
  SET invite_code = upper(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 8))
  WHERE invite_code IS NULL OR invite_code = '';

-- The invite code, for the clan owner (and site admins).
CREATE OR REPLACE FUNCTION public.get_server_invite_code(s_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_code text;
BEGIN
  IF NOT (public.is_admin() OR EXISTS (
    SELECT 1 FROM public.server_members m
    WHERE m.server_id = s_id AND m.user_id = auth.uid() AND m.role = 'owner'
  )) THEN
    RAISE EXCEPTION 'Only the clan owner can see the invite code' USING ERRCODE = '42501';
  END IF;
  SELECT s.invite_code INTO v_code FROM public.servers s WHERE s.id = s_id;
  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.get_server_invite_code(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_server_invite_code(uuid) TO authenticated;

-- Join as an officer by invite code: signed-in users only, live clans only, any letter case.
CREATE OR REPLACE FUNCTION public.join_server_by_invite(invite text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  srv servers%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('error', 'Not authenticated');
  END IF;
  SELECT * INTO srv FROM servers
  WHERE upper(invite_code) = upper(btrim(invite)) AND deleted_at IS NULL
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Invalid invite code');
  END IF;
  -- Check not already a member
  IF EXISTS (SELECT 1 FROM server_members WHERE server_id = srv.id AND user_id = auth.uid()) THEN
    RETURN jsonb_build_object('error', 'Already a member of this server');
  END IF;
  -- Add as moderator
  INSERT INTO server_members (server_id, user_id, role) VALUES (srv.id, auth.uid(), 'moderator');
  RETURN jsonb_build_object('id', srv.id, 'name', srv.name, 'role', 'moderator');
END;
$function$;

REVOKE ALL ON FUNCTION public.join_server_by_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_server_by_invite(text) TO authenticated;

-- Same shape as before; the webhook column stays for the site's code but is always empty.
CREATE OR REPLACE FUNCTION public.get_server_by_viewer_key(v_key text)
 RETURNS TABLE(id uuid, name text, viewer_can_edit boolean, viewer_can_mark_died boolean, discord_webhook_url text, timezone text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN QUERY
    SELECT s.id, s.name, s.viewer_can_edit, s.viewer_can_mark_died, NULL::text, s.timezone
    FROM public.servers s
    WHERE s.viewer_key = v_key::uuid
      AND s.deleted_at IS NULL;
END;
$function$;

-- Joining by invite code failed with "there is no unique or exclusion constraint matching the ON
-- CONFLICT specification": the trigger that gives a new officer a permissions row upserts on
-- (server_id, user_id), and the schema lacked that key. Keep the newest of any duplicates, add it.
DELETE FROM public.moderator_permissions a
  USING public.moderator_permissions b
  WHERE a.server_id = b.server_id AND a.user_id = b.user_id
    AND (a.created_at, a.id) < (b.created_at, b.id);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.moderator_permissions'::regclass
      AND conname = 'moderator_permissions_server_id_user_id_key'
  ) THEN
    ALTER TABLE public.moderator_permissions
      ADD CONSTRAINT moderator_permissions_server_id_user_id_key UNIQUE (server_id, user_id);
  END IF;
END;
$$;
