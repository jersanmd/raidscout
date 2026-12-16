-- Security: a clan's data is for its members only.
--
-- Until now the roster, kills (with their times), distributions, notes, DKP settings and more were
-- readable by anyone on the internet, signed in or not (policies "Anyone can read ..." with USING
-- true), and dozens of functions could be called without signing in. That served guest view links
-- (/view/<key>); a self-hosted clan site turns those off, so:
--
--   * the "anyone / anon / any signed-in user can read" policies of clan tables are replaced by
--     policies for the clan's members (site admins see every clan, as before);
--   * clan settings (app_settings) are changed by the clan's staff, not by any member; global
--     settings (server_id null: maintenance mode) stay readable by everyone, signed in or not;
--   * the anon role (a visitor who has not signed in) keeps read access to app_settings only, and
--     can call no function of the public schema (guest view functions included).

-- ── clan tables: members only ────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Anon users can read activities" ON public.activities;
DROP POLICY IF EXISTS "Anon users can read activity_instances" ON public.activity_instances;
DROP POLICY IF EXISTS "Anon users can read overrides" ON public.boss_spawn_overrides;
DROP POLICY IF EXISTS "Anon users can read bosses" ON public.bosses;
DROP POLICY IF EXISTS "Anyone can read bosses" ON public.bosses;
DROP POLICY IF EXISTS "Anyone can read cp_updates" ON public.cp_updates;
DROP POLICY IF EXISTS "Anyone can read death records" ON public.death_records;
DROP POLICY IF EXISTS "Authenticated users can read death records" ON public.death_records;
DROP POLICY IF EXISTS "Anyone can read distributions" ON public.distributions;
DROP POLICY IF EXISTS "Anyone can read dkp config" ON public.dkp_config;
DROP POLICY IF EXISTS "Anyone can read guilds" ON public.guilds;
DROP POLICY IF EXISTS "Anyone can read member_notes" ON public.member_notes;
DROP POLICY IF EXISTS "Anyone can read members" ON public.members;
DROP POLICY IF EXISTS "Anyone can read server_classes" ON public.server_classes;
DROP POLICY IF EXISTS "Anyone can read items" ON public.items;
DROP POLICY IF EXISTS "Authenticated users can read snapshots" ON public.leaderboard_snapshots;

-- tables whose only read policy was the open one
CREATE POLICY "Clan members read bosses" ON public.bosses FOR SELECT TO authenticated
  USING (public.is_member_of_server(server_id));
CREATE POLICY "Clan members read members" ON public.members FOR SELECT TO authenticated
  USING (public.is_member_of_server(server_id));
CREATE POLICY "Clan members read dkp config" ON public.dkp_config FOR SELECT TO authenticated
  USING (public.is_member_of_server(server_id));
CREATE POLICY "Clan members read guilds" ON public.guilds FOR SELECT TO authenticated
  USING (public.is_member_of_server(server_id));
CREATE POLICY "Clan members read snapshots" ON public.leaderboard_snapshots FOR SELECT TO authenticated
  USING (public.is_member_of_server(server_id));
-- the shared item catalog (server_id null) stays readable by every signed-in player
CREATE POLICY "Signed-in players read the item catalog" ON public.items FOR SELECT TO authenticated
  USING (server_id IS NULL);

-- ── app_settings ─────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Anyone can read app settings" ON public.app_settings;
DROP POLICY IF EXISTS "Server members can manage app settings" ON public.app_settings;
DROP POLICY IF EXISTS "Server moderators can manage app settings" ON public.app_settings;
CREATE POLICY "Everyone reads global settings" ON public.app_settings FOR SELECT TO anon, authenticated
  USING (server_id IS NULL);
CREATE POLICY "Clan members read clan settings" ON public.app_settings FOR SELECT TO authenticated
  USING (server_id IS NOT NULL AND public.is_member_of_server(server_id));
-- is_server_staff(null) is is_admin(): global settings are changed by site admins
CREATE POLICY "Staff manage settings" ON public.app_settings FOR ALL TO authenticated
  USING (public.is_server_staff(server_id)) WITH CHECK (public.is_server_staff(server_id));

-- ── visitors who have not signed in ──────────────────────────────────────────────────────────
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
DO $$
DECLARE c record;
BEGIN
  -- column-level grants (servers has them) survive a table-level revoke
  FOR c IN
    SELECT DISTINCT table_name, column_name FROM information_schema.column_privileges
    WHERE grantee = 'anon' AND table_schema = 'public'
  LOOP
    EXECUTE format('REVOKE ALL (%I) ON public.%I FROM anon', c.column_name, c.table_name);
  END LOOP;
END $$;
GRANT SELECT ON public.app_settings TO anon;

-- functions: whoever may call one today keeps it, except anon and the PUBLIC default
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid, p.oid::regprocedure AS sig
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prokind = 'f'
      AND p.prorettype <> 'trigger'::regtype
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    IF has_function_privilege('authenticated', f.oid, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
    IF has_function_privilege('service_role', f.oid, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f.sig);
  END LOOP;
END $$;
-- functions created later are not callable by anon either
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;
