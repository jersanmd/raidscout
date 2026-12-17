-- Member avatars: a picture on the profile, in the member list and next to the account menu.
--
-- The site squares and shrinks the picture to 256×256 before uploading it into the public bucket
-- member-avatars as <server id>/<member id>/<random>.webp|jpg, then sets members.avatar_path with
-- set_member_avatar and deletes the previous file. The player uploads and removes their own
-- avatar; the clan owner and officers can do it for anyone in their clan (to take down a picture
-- that does not belong there). Anyone may view avatars: the bucket is public, like the profile.

ALTER TABLE public.members ADD COLUMN IF NOT EXISTS avatar_path text;

-- Whether the signed-in user may upload or delete this file in member-avatars: the path must be
-- <server id>/<member id>/<file>.webp|jpg|png for a member of that server who is the user
-- themselves, or the user must be the clan's owner or an officer (or a site admin).
CREATE OR REPLACE FUNCTION public.can_edit_member_avatar(p_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_parts text[] := string_to_array(p_name, '/');
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_server uuid;
  v_user uuid;
BEGIN
  IF auth.uid() IS NULL OR coalesce(array_length(v_parts, 1), 0) <> 3
     OR v_parts[1] !~ v_uuid OR v_parts[2] !~ v_uuid
     OR v_parts[3] !~ '^[0-9a-z-]{1,64}\.(webp|jpg|png)$' THEN
    RETURN false;
  END IF;
  SELECT m.server_id, m.user_id INTO v_server, v_user
  FROM public.members m
  WHERE m.id = v_parts[2]::uuid AND m.server_id = v_parts[1]::uuid;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  RETURN v_user = auth.uid()
    OR public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.server_members sm
      WHERE sm.server_id = v_server AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator')
    );
END;
$$;

REVOKE ALL ON FUNCTION public.can_edit_member_avatar(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_edit_member_avatar(text) TO authenticated;

-- Set (an uploaded file of this member) or clear (p_path NULL) a member's avatar.
CREATE OR REPLACE FUNCTION public.set_member_avatar(p_member_id uuid, p_path text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_server uuid;
  v_user uuid;
BEGIN
  SELECT m.server_id, m.user_id INTO v_server, v_user FROM public.members m WHERE m.id = p_member_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Member not found';
  END IF;
  -- The player sets their own avatar; anyone else's needs the clan's owner or an officer
  IF auth.uid() IS NULL OR v_user IS DISTINCT FROM auth.uid() THEN
    PERFORM public.assert_server_staff(v_server);
  END IF;
  IF p_path IS NOT NULL AND NOT (
    split_part(p_path, '/', 1) = v_server::text
    AND split_part(p_path, '/', 2) = p_member_id::text
    AND EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'member-avatars' AND o.name = p_path)
  ) THEN
    RAISE EXCEPTION 'Avatar file not found';
  END IF;
  UPDATE public.members SET avatar_path = p_path WHERE id = p_member_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_member_avatar(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_avatar(uuid, text) TO authenticated;

-- Storage: public bucket, files up to 1 MB (the site uploads 256×256 pictures of 10–40 KB).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('member-avatars', 'member-avatars', true, 1048576, '{image/webp,image/jpeg,image/png}') ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Member avatars: upload own or as staff" ON storage.objects;
CREATE POLICY "Member avatars: upload own or as staff" ON storage.objects AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'member-avatars'::text) AND public.can_edit_member_avatar(name));
DROP POLICY IF EXISTS "Member avatars: delete own or as staff" ON storage.objects;
CREATE POLICY "Member avatars: delete own or as staff" ON storage.objects AS PERMISSIVE FOR DELETE TO authenticated
  USING ((bucket_id = 'member-avatars'::text) AND public.can_edit_member_avatar(name));
-- Deleting through the Storage API reads the row back, so it needs SELECT as well. Viewing goes
-- through the public URL and needs no policy, so nobody else can list the bucket.
DROP POLICY IF EXISTS "Member avatars: read own or as staff" ON storage.objects;
CREATE POLICY "Member avatars: read own or as staff" ON storage.objects AS PERMISSIVE FOR SELECT TO authenticated
  USING ((bucket_id = 'member-avatars'::text) AND public.can_edit_member_avatar(name));

NOTIFY pgrst, 'reload schema';
