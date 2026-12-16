-- Security: close row-level policies that let any signed-in account (sign-up is open and needs no
-- email confirmation) write to other people's data. Found by simulating a fresh account:
--
--   * server_members "Users can join servers": INSERT with only user_id = auth.uid() — anyone could
--     add themselves to any clan with role 'owner' and take it over. Joining goes through
--     join_server_by_invite / review_claim_request / create_server_with_bosses (SECURITY DEFINER),
--     and owners add officers through their own policies, so the policy is dropped.
--   * members: INSERT / UPDATE / DELETE allowed to every authenticated user (USING true). Now the
--     clan's leader and officers and site admins. Players change their own character through
--     set_member_character; viewers through viewer_upsert_member (both SECURITY DEFINER).
--   * death_records: any authenticated user could delete any kill, and insert kills into any clan.
--     Now only members of that clan (and site admins).
--   * leaderboard_snapshots, discord_configs: writable by anyone signed in. Now the clan's staff.
--   * item_collections / item_collection_items / item_collection_manual_ownership: "server_id IN
--     (SELECT id FROM servers)" is true for every clan. Now members of that clan.
--   * notifications "Service can insert notifications" (WITH CHECK true): anyone could send any user
--     a notification. Notifications are written by SECURITY DEFINER functions and the service role,
--     which bypass row-level security, so the policy is dropped.
--   * member_claim_requests "Users can manage own claims" (ALL): a player could write a request
--     straight into 'accepted'. Players now only read their own requests and mark them read;
--     requests are created and reviewed through the RPCs.

-- ── staff helper ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.is_server_staff(p_server_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT public.is_admin() OR EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = p_server_id AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'));
$function$;
REVOKE ALL ON FUNCTION public.is_server_staff(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_server_staff(uuid) TO authenticated;

-- ── server_members ───────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Users can join servers" ON public.server_members;

-- ── members ──────────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Authenticated users can insert members" ON public.members;
DROP POLICY IF EXISTS "Authenticated users can update members" ON public.members;
DROP POLICY IF EXISTS "Authenticated users can delete members" ON public.members;
CREATE POLICY "Staff insert members" ON public.members FOR INSERT TO authenticated
  WITH CHECK (public.is_server_staff(server_id));
CREATE POLICY "Staff update members" ON public.members FOR UPDATE TO authenticated
  USING (public.is_server_staff(server_id)) WITH CHECK (public.is_server_staff(server_id));
CREATE POLICY "Staff delete members" ON public.members FOR DELETE TO authenticated
  USING (public.is_server_staff(server_id));

-- ── death_records ────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Authenticated users can delete death records" ON public.death_records;
DROP POLICY IF EXISTS "Users can insert their own death records" ON public.death_records;
CREATE POLICY "Clan members delete death records" ON public.death_records FOR DELETE TO authenticated
  USING (public.is_member_of_server(server_id));
CREATE POLICY "Clan members insert their own death records" ON public.death_records FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_member_of_server(server_id));

-- ── leaderboard_snapshots ────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Authenticated users can insert snapshots" ON public.leaderboard_snapshots;
DROP POLICY IF EXISTS "Authenticated users can delete snapshots" ON public.leaderboard_snapshots;
CREATE POLICY "Staff insert snapshots" ON public.leaderboard_snapshots FOR INSERT TO authenticated
  WITH CHECK (public.is_server_staff(server_id));
CREATE POLICY "Staff delete snapshots" ON public.leaderboard_snapshots FOR DELETE TO authenticated
  USING (public.is_server_staff(server_id));

-- ── discord_configs ──────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Authenticated users can manage discord_configs" ON public.discord_configs;
DROP POLICY IF EXISTS "Users can manage discord_configs" ON public.discord_configs;
DROP POLICY IF EXISTS "Service role can read discord_configs" ON public.discord_configs;
CREATE POLICY "Staff manage discord_configs" ON public.discord_configs FOR ALL TO authenticated
  USING (public.is_server_staff(raidscout_server_id)) WITH CHECK (public.is_server_staff(raidscout_server_id));

-- ── item collections ─────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS collections_server_select ON public.item_collections;
DROP POLICY IF EXISTS collections_server_insert ON public.item_collections;
DROP POLICY IF EXISTS collections_server_update ON public.item_collections;
DROP POLICY IF EXISTS collections_server_delete ON public.item_collections;
CREATE POLICY collections_member_all ON public.item_collections FOR ALL TO authenticated
  USING (public.is_member_of_server(server_id)) WITH CHECK (public.is_member_of_server(server_id));

DROP POLICY IF EXISTS collection_items_select ON public.item_collection_items;
DROP POLICY IF EXISTS collection_items_insert ON public.item_collection_items;
DROP POLICY IF EXISTS collection_items_update ON public.item_collection_items;
DROP POLICY IF EXISTS collection_items_delete ON public.item_collection_items;
CREATE POLICY collection_items_member_all ON public.item_collection_items FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.item_collections c WHERE c.id = collection_id AND public.is_member_of_server(c.server_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.item_collections c WHERE c.id = collection_id AND public.is_member_of_server(c.server_id)));

DROP POLICY IF EXISTS manual_ownership_select ON public.item_collection_manual_ownership;
DROP POLICY IF EXISTS manual_ownership_insert ON public.item_collection_manual_ownership;
DROP POLICY IF EXISTS manual_ownership_update ON public.item_collection_manual_ownership;
DROP POLICY IF EXISTS manual_ownership_delete ON public.item_collection_manual_ownership;
CREATE POLICY manual_ownership_member_all ON public.item_collection_manual_ownership FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.item_collections c WHERE c.id = collection_id AND public.is_member_of_server(c.server_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.item_collections c WHERE c.id = collection_id AND public.is_member_of_server(c.server_id)));

-- ── notifications ────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Service can insert notifications" ON public.notifications;

-- ── member_claim_requests ────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Users can manage own claims" ON public.member_claim_requests;
CREATE POLICY "Users read own claims" ON public.member_claim_requests FOR SELECT TO authenticated
  USING (user_id = auth.uid());
-- marking an answered request as read is the only change a player makes to it
CREATE POLICY "Users mark own claims read" ON public.member_claim_requests FOR UPDATE TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
-- SECURITY INVOKER on purpose: current_user then tells a direct write (authenticated) from a
-- SECURITY DEFINER function (its owner).
CREATE OR REPLACE FUNCTION public.guard_claim_request_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
BEGIN
  -- SECURITY DEFINER functions (request_to_join, review_claim_request, ...) run as their owner
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF auth.uid() IS NULL OR auth.role() = 'service_role' OR public.is_server_staff(OLD.server_id) THEN RETURN NEW; END IF;
  IF NEW.server_id IS DISTINCT FROM OLD.server_id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.requested_name IS DISTINCT FROM OLD.requested_name OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.reviewer_id IS DISTINCT FROM OLD.reviewer_id OR NEW.decline_reason IS DISTINCT FROM OLD.decline_reason
     OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at OR NEW.is_join_request IS DISTINCT FROM OLD.is_join_request THEN
    RAISE EXCEPTION 'Only the clan staff can change a request';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_guard_claim_request_update ON public.member_claim_requests;
CREATE TRIGGER trg_guard_claim_request_update BEFORE UPDATE ON public.member_claim_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_claim_request_update();
