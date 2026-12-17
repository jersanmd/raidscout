-- Storage buckets and storage.objects policies for RaidScout (not part of schema.sql:
-- the schema dump leaves out the Supabase-managed storage schema). Safe to re-run.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('cp-screenshots', 'cp-screenshots', true, 10485760, '{image/png,image/jpeg,image/jpg,image/webp,image/gif}') ON CONFLICT (id) DO NOTHING;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('game-icons', 'game-icons', true, 5242880, '{image/png,image/jpeg,image/webp,image/gif}') ON CONFLICT (id) DO NOTHING;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('rally-images', 'rally-images', true, 5242880, '{image/png,image/jpeg,image/webp,image/gif}') ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Allow authenticated uploads" ON storage.objects;
CREATE POLICY "Allow authenticated uploads" ON storage.objects AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'game-icons'::text));
DROP POLICY IF EXISTS "Allow public reads" ON storage.objects;
CREATE POLICY "Allow public reads" ON storage.objects AS PERMISSIVE FOR SELECT TO public
  USING ((bucket_id = 'game-icons'::text));
DROP POLICY IF EXISTS "Authenticated delete rally images" ON storage.objects;
CREATE POLICY "Authenticated delete rally images" ON storage.objects AS PERMISSIVE FOR DELETE TO authenticated
  USING ((bucket_id = 'rally-images'::text));
DROP POLICY IF EXISTS "Authenticated insert rally images" ON storage.objects;
CREATE POLICY "Authenticated insert rally images" ON storage.objects AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'rally-images'::text));
DROP POLICY IF EXISTS "Authenticated update rally images" ON storage.objects;
CREATE POLICY "Authenticated update rally images" ON storage.objects AS PERMISSIVE FOR UPDATE TO authenticated
  USING ((bucket_id = 'rally-images'::text));
DROP POLICY IF EXISTS "Authenticated users can delete game icons" ON storage.objects;
CREATE POLICY "Authenticated users can delete game icons" ON storage.objects AS PERMISSIVE FOR DELETE TO authenticated
  USING ((bucket_id = 'game-icons'::text));
DROP POLICY IF EXISTS "Authenticated users can upload game icons" ON storage.objects;
CREATE POLICY "Authenticated users can upload game icons" ON storage.objects AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'game-icons'::text));
DROP POLICY IF EXISTS "Public can read game icons" ON storage.objects;
CREATE POLICY "Public can read game icons" ON storage.objects AS PERMISSIVE FOR SELECT TO public
  USING ((bucket_id = 'game-icons'::text));
DROP POLICY IF EXISTS "Public read rally images" ON storage.objects;
CREATE POLICY "Public read rally images" ON storage.objects AS PERMISSIVE FOR SELECT TO public
  USING ((bucket_id = 'rally-images'::text));
DROP POLICY IF EXISTS "Server members read own rally images" ON storage.objects;
CREATE POLICY "Server members read own rally images" ON storage.objects AS PERMISSIVE FOR SELECT TO authenticated
  USING (((bucket_id = 'rally-images'::text) AND (((storage.foldername(name))[1] IN ( SELECT (sm.server_id)::text AS server_id
   FROM server_members sm
  WHERE (sm.user_id = ( SELECT auth.uid() AS uid)))) OR ((storage.foldername(name))[1] IN ( SELECT (s.id)::text AS id
   FROM servers s
  WHERE (s.owner_id = ( SELECT auth.uid() AS uid)))) OR is_admin())));
DROP POLICY IF EXISTS "Service can insert cp-screenshots" ON storage.objects;
CREATE POLICY "Service can insert cp-screenshots" ON storage.objects AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (((bucket_id = 'cp-screenshots'::text) AND (auth.role() = 'service_role'::text)));

-- Check-in screenshots (migration 20261208000000): private bucket. A player uploads into their
-- own folder <user id>/ and may delete an upload until it is attached to attendance; the
-- uploader and the staff of the kill's server can view it.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('checkin-screenshots', 'checkin-screenshots', false, 10485760, '{image/png,image/jpeg,image/webp}') ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Check-in screenshots: upload own" ON storage.objects;
CREATE POLICY "Check-in screenshots: upload own" ON storage.objects AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'checkin-screenshots'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text));
DROP POLICY IF EXISTS "Check-in screenshots: delete own unused" ON storage.objects;
CREATE POLICY "Check-in screenshots: delete own unused" ON storage.objects AS PERMISSIVE FOR DELETE TO authenticated
  USING ((bucket_id = 'checkin-screenshots'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) AND (NOT public.checkin_screenshot_in_use(name)));
DROP POLICY IF EXISTS "Check-in screenshots: read own or as staff" ON storage.objects;
CREATE POLICY "Check-in screenshots: read own or as staff" ON storage.objects AS PERMISSIVE FOR SELECT TO authenticated
  USING ((bucket_id = 'checkin-screenshots'::text) AND (((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) OR public.can_view_checkin_screenshot(name)));

-- Member avatars (migration 20261219000000): public bucket; the player uploads and deletes their
-- own avatar, the clan owner and officers anyone's in their clan (public.can_edit_member_avatar).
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
