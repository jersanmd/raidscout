-- The self-hosted site sends no email, so a player who forgot their password cannot reset it by
-- link. Instead the clan owner resets it on the server settings page (Members tab): the site gets
-- a temporary password, shows it to the owner once, and the owner passes it on to the player.
--
-- reset_member_password sets the temporary password, signs the player out everywhere (their
-- sessions and refresh tokens go; a token already issued keeps working until it expires, at most
-- an hour) and marks the account with temp_password in user_metadata, so after signing in with it
-- the site asks the player to choose their own password (that clears the mark). Each reset goes
-- to the audit log as member_password_reset.
--
-- Only the clan owner can do it, only for accounts of their own clan, and not for themselves (they
-- change theirs from the account menu), another owner or a site admin.

CREATE OR REPLACE FUNCTION public.reset_member_password(p_server_id uuid, p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  -- No 0/o, 1/l/i: the password is read off a screen and retyped.
  v_alphabet constant text := 'abcdefghjkmnpqrstuvwxyz23456789';
  v_bytes bytea := extensions.gen_random_bytes(10);
  v_password text := '';
  v_email text;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.server_members m
    WHERE m.server_id = p_server_id AND m.user_id = auth.uid() AND m.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'Only the clan owner can reset passwords' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Change your own password from the account menu' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members m
    WHERE m.server_id = p_server_id AND m.user_id = p_user_id AND m.role <> 'owner'
  ) OR EXISTS (
    SELECT 1 FROM public.user_roles r WHERE r.user_id = p_user_id AND r.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'This account is not a member of your clan' USING ERRCODE = '42501';
  END IF;

  FOR i IN 0 .. length(v_bytes) - 1 LOOP
    v_password := v_password || substr(v_alphabet, get_byte(v_bytes, i) % length(v_alphabet) + 1, 1);
  END LOOP;

  UPDATE auth.users
  SET encrypted_password = extensions.crypt(v_password, extensions.gen_salt('bf', 10)),
      raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || '{"temp_password": true}'::jsonb,
      updated_at = now()
  WHERE id = p_user_id
  RETURNING email INTO v_email;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account not found';
  END IF;

  DELETE FROM auth.refresh_tokens WHERE user_id = p_user_id::text;
  DELETE FROM auth.sessions WHERE user_id = p_user_id;

  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  VALUES (auth.uid(), 'member_password_reset', 'user', p_user_id::text, p_server_id,
          jsonb_build_object('email', v_email));

  RETURN v_password;
END;
$$;

REVOKE ALL ON FUNCTION public.reset_member_password(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reset_member_password(uuid, uuid) TO authenticated;
