-- The self-hosted site serves one clan. A clan (server) can be created only on the first launch,
-- while the site has none. After that players are not offered "create a server": they claim their
-- character in the clan, and officers join with the leader's invite code.
--
-- To add another clan on purpose, the admin allows one more from the database:
--   UPDATE public.selfhost_settings SET allow_new_server = true;
-- (selfhost\windows\new-clan.cmd does this). The next clan created uses it up.
-- Site admins (user_roles.role = 'admin') may always create one.

CREATE TABLE IF NOT EXISTS public.selfhost_settings (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  allow_new_server BOOLEAN NOT NULL DEFAULT false
);
INSERT INTO public.selfhost_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
-- Read and changed only through the functions below and psql: no policies on purpose.
ALTER TABLE public.selfhost_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.selfhost_settings FROM PUBLIC, anon, authenticated;

-- Whether the signed-in user may create a clan now. The site asks it to decide what to show;
-- the INSERT policy on servers and create_server_with_bosses enforce it.
CREATE OR REPLACE FUNCTION public.can_create_server()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    NOT EXISTS (SELECT 1 FROM public.servers WHERE deleted_at IS NULL)
    OR COALESCE((SELECT s.allow_new_server FROM public.selfhost_settings s WHERE s.id), false)
    OR EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid() AND r.role = 'admin')
  );
$$;

REVOKE ALL ON FUNCTION public.can_create_server() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_create_server() TO authenticated;

DROP POLICY IF EXISTS "Authenticated users can create servers" ON public.servers;
CREATE POLICY "Authenticated users can create servers" ON public.servers
  FOR INSERT TO authenticated
  WITH CHECK (public.can_create_server());

-- A permission to add one more clan is used up by the clan it lets in.
CREATE OR REPLACE FUNCTION public.selfhost_server_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.selfhost_settings SET allow_new_server = false WHERE id AND allow_new_server;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.selfhost_server_created() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_selfhost_server_created ON public.servers;
CREATE TRIGGER trg_selfhost_server_created
  AFTER INSERT ON public.servers
  FOR EACH STATEMENT EXECUTE FUNCTION public.selfhost_server_created();

-- Same as before, with the check first. The function runs as its owner, which RLS does not stop,
-- so it checks by itself; the lock keeps two first-launch sign-ups from both creating a clan.
CREATE OR REPLACE FUNCTION public.create_server_with_bosses(p_name text, p_game_id uuid, p_seed boolean DEFAULT true, p_guild_name text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_server_id UUID;
  v_user_id UUID;
  v_count INTEGER;
  v_guild_id UUID;
  v_guild_count INTEGER;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '28000';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('public.create_server_with_bosses'));
  IF NOT public.can_create_server() THEN
    RAISE EXCEPTION 'Creating a new clan is closed on this site.'
      USING ERRCODE = '42501', HINT = 'server_creation_closed';
  END IF;

  INSERT INTO public.servers (name, owner_id, game_id, game, trial_ends_at)
  VALUES (p_name, v_user_id, p_game_id,
    (SELECT slug FROM public.games WHERE id = p_game_id),
    now() + INTERVAL '7 days')
  RETURNING id INTO v_server_id;

  INSERT INTO public.server_members (server_id, user_id, role)
  VALUES (v_server_id, v_user_id, 'owner');

  IF p_guild_name IS NOT NULL AND p_guild_name != '' THEN
    INSERT INTO public.guilds (name, server_id)
    VALUES (p_guild_name, v_server_id);
  END IF;

  IF p_seed THEN
    INSERT INTO public.bosses (server_id, template_id, name, spawn_type, respawn_hours, schedule, is_enabled, is_custom, boss_points, points)
    SELECT v_server_id, bt.id, bt.name, bt.spawn_type, bt.respawn_hours, bt.schedule, true, false, COALESCE(bt.points, 1), COALESCE(bt.points, 1)
    FROM public.boss_templates bt
    WHERE bt.game_id = p_game_id OR p_game_id IS NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;

    INSERT INTO public.activities (server_id, template_id, name, schedule_type, schedule, duration_minutes, points_per_participant, party_size, is_enabled, is_custom)
    SELECT v_server_id, at.id, at.name, at.schedule_type, at.schedule, at.duration_minutes, at.points_per_participant, at.party_size, true, false
    FROM public.activity_templates at
    WHERE at.game_id = p_game_id OR p_game_id IS NULL;
  END IF;

  SELECT COUNT(*) INTO v_guild_count FROM public.guilds WHERE server_id = v_server_id;
  IF v_guild_count = 1 THEN
    SELECT id INTO v_guild_id FROM public.guilds WHERE server_id = v_server_id LIMIT 1;

    INSERT INTO public.boss_guilds (boss_id, guild_id, sort_order, mode)
    SELECT b.id, v_guild_id, 1, 'rotation'
    FROM public.bosses b WHERE b.server_id = v_server_id;

    INSERT INTO public.activity_guilds (activity_id, guild_id, sort_order, mode)
    SELECT a.id, v_guild_id, 1, 'rotation'
    FROM public.activities a WHERE a.server_id = v_server_id;
  END IF;

  -- Mark all bosses as alive (initial spawn)
  PERFORM public.bulk_mark_bosses_alive(v_server_id);

  RETURN v_server_id;
END;
$function$;
