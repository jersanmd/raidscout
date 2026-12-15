-- History: every clan member sees the check-in screenshots of a kill, and the clan writes down
-- what dropped from the boss.
--
-- 1. Check-in screenshots were readable only by the player who sent them and by the leader and
--    officers. Now any member of the clan the kill belongs to can open them.
-- 2. kill_screenshots(): the screenshots of one boss kill or activity, for any clan member.
-- 3. kill_drops: items that dropped from a boss kill. Clan members read them; only the leader,
--    officers and site admins add or remove them.

-- ── 1. Who may read a check-in screenshot ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.can_view_checkin_screenshot(p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.attendance_records ar
    JOIN public.server_members sm ON sm.server_id = ar.server_id
    WHERE ar.checkin_screenshot = p_name
      AND sm.user_id = auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.activity_attendance aa
    JOIN public.activity_instances ai ON ai.id = aa.activity_instance_id
    JOIN public.activities a ON a.id = ai.activity_id
    JOIN public.server_members sm ON sm.server_id = a.server_id
    WHERE aa.checkin_screenshot = p_name
      AND sm.user_id = auth.uid());
$function$;

-- ── 2. Screenshots of one kill / activity ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.kill_screenshots(p_death_record_id uuid DEFAULT NULL, p_activity_instance_id uuid DEFAULT NULL)
 RETURNS TABLE(member_name text, path text, at timestamptz)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server_id uuid;
BEGIN
  IF p_death_record_id IS NOT NULL THEN
    SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  ELSE
    SELECT a.server_id INTO v_server_id
    FROM public.activity_instances ai JOIN public.activities a ON a.id = ai.activity_id
    WHERE ai.id = p_activity_instance_id;
  END IF;
  IF v_server_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.server_members sm WHERE sm.server_id = v_server_id AND sm.user_id = auth.uid()
  ) THEN
    RETURN;
  END IF;

  IF p_death_record_id IS NOT NULL THEN
    RETURN QUERY
      SELECT m.name::text, ar.checkin_screenshot::text, ar.created_at
      FROM public.attendance_records ar JOIN public.members m ON m.id = ar.member_id
      WHERE ar.death_record_id = p_death_record_id AND ar.checkin_screenshot IS NOT NULL
      ORDER BY ar.created_at;
  ELSE
    RETURN QUERY
      SELECT m.name::text, aa.checkin_screenshot::text, aa.created_at
      FROM public.activity_attendance aa JOIN public.members m ON m.id = aa.member_id
      WHERE aa.activity_instance_id = p_activity_instance_id AND aa.checkin_screenshot IS NOT NULL
      ORDER BY aa.created_at;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.kill_screenshots(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kill_screenshots(uuid, uuid) TO authenticated;

-- ── 3. Drop from a boss kill ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.kill_drops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id uuid NOT NULL REFERENCES public.servers(id) ON DELETE CASCADE,
  death_record_id uuid NOT NULL REFERENCES public.death_records(id) ON DELETE CASCADE,
  catalog_item_id uuid REFERENCES public.items(id) ON DELETE SET NULL,
  item_name text NOT NULL CHECK (length(btrim(item_name)) BETWEEN 1 AND 200),
  image_url text,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 1000000),
  added_by uuid DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kill_drops_death_record_idx ON public.kill_drops(death_record_id);
CREATE INDEX IF NOT EXISTS kill_drops_server_idx ON public.kill_drops(server_id);

-- server_id always follows the kill, whatever the client sends
CREATE OR REPLACE FUNCTION public.kill_drops_fill_server()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  SELECT dr.server_id INTO NEW.server_id FROM public.death_records dr WHERE dr.id = NEW.death_record_id;
  IF TG_OP = 'INSERT' THEN NEW.added_by := auth.uid(); END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS kill_drops_fill_server ON public.kill_drops;
CREATE TRIGGER kill_drops_fill_server BEFORE INSERT OR UPDATE ON public.kill_drops
  FOR EACH ROW EXECUTE FUNCTION public.kill_drops_fill_server();

ALTER TABLE public.kill_drops ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Clan members read kill drops" ON public.kill_drops;
CREATE POLICY "Clan members read kill drops" ON public.kill_drops FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.server_members sm WHERE sm.server_id = kill_drops.server_id AND sm.user_id = auth.uid()));

-- leader, officers of the kill's clan, or a site admin
CREATE OR REPLACE FUNCTION public.can_manage_kill_drops(p_server_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT public.is_admin() OR EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = p_server_id AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'));
$function$;
REVOKE ALL ON FUNCTION public.can_manage_kill_drops(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_manage_kill_drops(uuid) TO authenticated;

DROP POLICY IF EXISTS "Staff add kill drops" ON public.kill_drops;
CREATE POLICY "Staff add kill drops" ON public.kill_drops FOR INSERT TO authenticated
  WITH CHECK (public.can_manage_kill_drops((SELECT dr.server_id FROM public.death_records dr WHERE dr.id = kill_drops.death_record_id)));

DROP POLICY IF EXISTS "Staff remove kill drops" ON public.kill_drops;
CREATE POLICY "Staff remove kill drops" ON public.kill_drops FOR DELETE TO authenticated
  USING (public.can_manage_kill_drops(kill_drops.server_id));

REVOKE ALL ON public.kill_drops FROM anon;
GRANT SELECT, INSERT, DELETE ON public.kill_drops TO authenticated;
