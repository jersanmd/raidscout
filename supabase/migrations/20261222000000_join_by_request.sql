-- Joining the clan by request, switched on and off by the clan's staff.
--
-- Off (as before): a new account types its character's name; the name must already be on the
-- Members page (added there by the leader or an officer), and accepting the claim links it.
-- On: nobody has to add the character first. The new account types its name and sends a join
-- request (member_claim_requests.is_join_request). The leader, an officer or a site admin accepts
-- it — the character is created then (or linked, if a character with that name has no account
-- yet; the name may be corrected on accept) — or declines it.
--
-- Also fixes review_claim_request: it had no permission check, so anyone (even signed out) could
-- accept their own claim and join a clan. Now only the clan's leader, officers or a site admin.

ALTER TABLE public.servers ADD COLUMN IF NOT EXISTS join_by_request boolean NOT NULL DEFAULT false;
ALTER TABLE public.member_claim_requests ADD COLUMN IF NOT EXISTS is_join_request boolean NOT NULL DEFAULT false;

-- ── who manages joining: leader, officers, site admin ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.can_manage_joining(p_server_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT public.is_admin() OR EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = p_server_id AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'));
$function$;
REVOKE ALL ON FUNCTION public.can_manage_joining(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_manage_joining(uuid) TO authenticated;

-- ── the switch ───────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_join_by_request(p_server_id uuid, p_on boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.can_manage_joining(p_server_id) THEN
    RAISE EXCEPTION 'Only the clan leader, officers or a site admin can change this';
  END IF;
  UPDATE public.servers SET join_by_request = COALESCE(p_on, false) WHERE id = p_server_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_join_by_request(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_join_by_request(uuid, boolean) TO authenticated;

-- ── a new account asks to join under its character's name ────────────────────────────────────
-- The character does not have to exist. One pending request per account and clan: sending again
-- changes the name on it. Returns the request id (NULL for someone already in the clan).
CREATE OR REPLACE FUNCTION public.request_to_join(p_server_id uuid, p_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_id uuid;
  v_name text := btrim(COALESCE(p_name, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in first'; END IF;
  IF length(v_name) < 2 OR length(v_name) > 32 THEN
    RAISE EXCEPTION 'The character name must be 2 to 32 characters long';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.servers s WHERE s.id = p_server_id AND s.join_by_request AND s.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'This clan does not take join requests';
  END IF;
  IF EXISTS (SELECT 1 FROM public.server_members sm WHERE sm.server_id = p_server_id AND sm.user_id = auth.uid()) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.members m
             WHERE m.server_id = p_server_id AND lower(btrim(m.name)) = lower(v_name)
               AND m.user_id IS NOT NULL AND m.user_id <> auth.uid()) THEN
    RAISE EXCEPTION 'The character "%" already belongs to another player', v_name;
  END IF;

  SELECT cr.id INTO v_id FROM public.member_claim_requests cr
   WHERE cr.server_id = p_server_id AND cr.user_id = auth.uid() AND cr.status = 'pending'
   ORDER BY cr.created_at LIMIT 1;
  IF v_id IS NOT NULL THEN
    UPDATE public.member_claim_requests SET requested_name = v_name, is_join_request = true WHERE id = v_id;
    RETURN v_id;
  END IF;

  INSERT INTO public.member_claim_requests (server_id, user_id, requested_name, is_join_request)
  VALUES (p_server_id, auth.uid(), v_name, true)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.request_to_join(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_to_join(uuid, text) TO authenticated;

-- ── accepting / declining ────────────────────────────────────────────────────────────────────
-- p_member_name: for join requests, the officer may correct the character's name on accept.
DROP FUNCTION IF EXISTS public.review_claim_request(uuid, text, text);
CREATE OR REPLACE FUNCTION public.review_claim_request(p_request_id uuid, p_action text, p_reason text DEFAULT NULL, p_member_name text DEFAULT NULL)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server_id uuid;
  v_user_id uuid;
  v_requested_name text;
  v_status text;
  v_join boolean;
  v_name text;
  v_member_id uuid;
  v_existing_user_id uuid;
BEGIN
  SELECT server_id, user_id, requested_name, status, is_join_request
    INTO v_server_id, v_user_id, v_requested_name, v_status, v_join
  FROM public.member_claim_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Claim request not found'; END IF;

  IF NOT public.can_manage_joining(v_server_id) THEN
    RAISE EXCEPTION 'Only the clan leader, officers or a site admin can review requests';
  END IF;
  IF v_status <> 'pending' THEN RAISE EXCEPTION 'This request was already reviewed'; END IF;

  IF p_action = 'accept' THEN
    v_name := btrim(CASE WHEN v_join AND NULLIF(btrim(COALESCE(p_member_name, '')), '') IS NOT NULL
                         THEN p_member_name ELSE v_requested_name END);

    SELECT id, user_id INTO v_member_id, v_existing_user_id
    FROM public.members
    WHERE server_id = v_server_id AND lower(btrim(name)) = lower(v_name)
    LIMIT 1;

    IF v_member_id IS NULL THEN
      IF NOT v_join THEN
        RAISE EXCEPTION 'Member "%" not found in this server.', v_name;
      END IF;
      -- join request: the character did not exist yet, it is created now
      INSERT INTO public.members (server_id, name, user_id)
      VALUES (v_server_id, v_name, v_user_id)
      RETURNING id INTO v_member_id;
    ELSIF v_existing_user_id IS NOT NULL AND v_existing_user_id <> v_user_id THEN
      RAISE EXCEPTION 'Member "%" is already claimed by another user.', v_name;
    ELSE
      UPDATE public.members SET user_id = v_user_id WHERE id = v_member_id AND user_id IS NULL;
    END IF;

    INSERT INTO public.server_members (server_id, user_id, role)
    VALUES (v_server_id, v_user_id, 'member')
    ON CONFLICT (server_id, user_id) DO NOTHING;

    UPDATE public.member_claim_requests
       SET status = 'accepted', requested_name = v_name, reviewer_id = auth.uid(), resolved_at = now()
     WHERE id = p_request_id;

  ELSIF p_action = 'decline' THEN
    UPDATE public.member_claim_requests
       SET status = 'declined', reviewer_id = auth.uid(), decline_reason = p_reason, resolved_at = now()
     WHERE id = p_request_id;
  ELSE
    RAISE EXCEPTION 'Invalid action: %', p_action;
  END IF;

  RETURN v_member_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.review_claim_request(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_claim_request(uuid, text, text, text) TO authenticated;

-- ── pending requests: site admins see them too; join requests are marked ─────────────────────
DROP FUNCTION IF EXISTS public.get_pending_claims(uuid);
CREATE OR REPLACE FUNCTION public.get_pending_claims(p_server_id uuid)
 RETURNS TABLE(id uuid, user_id uuid, user_email text, requested_name text, status text, created_at timestamp with time zone,
               is_join_request boolean, character_exists boolean)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT cr.id, cr.user_id, u.email::text AS user_email, cr.requested_name, cr.status, cr.created_at,
         cr.is_join_request,
         EXISTS (SELECT 1 FROM public.members m
                 WHERE m.server_id = cr.server_id AND lower(btrim(m.name)) = lower(btrim(cr.requested_name)))
  FROM public.member_claim_requests cr
  JOIN auth.users u ON u.id = cr.user_id
  WHERE cr.server_id = p_server_id AND cr.status = 'pending'
    AND public.can_manage_joining(p_server_id)
  ORDER BY cr.created_at ASC;
$function$;
REVOKE ALL ON FUNCTION public.get_pending_claims(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pending_claims(uuid) TO authenticated;

-- the player's own list shows which of their requests are join requests
DROP FUNCTION IF EXISTS public.get_my_claims();
CREATE OR REPLACE FUNCTION public.get_my_claims()
 RETURNS TABLE(id uuid, server_id uuid, server_name text, requested_name text, status text, decline_reason text, is_read boolean,
               created_at timestamp with time zone, resolved_at timestamp with time zone, is_join_request boolean)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT cr.id, cr.server_id, s.name AS server_name, cr.requested_name, cr.status, cr.decline_reason, cr.is_read,
         cr.created_at, cr.resolved_at, cr.is_join_request
  FROM public.member_claim_requests cr
  JOIN public.servers s ON s.id = cr.server_id
  WHERE cr.user_id = auth.uid()
  ORDER BY cr.created_at DESC;
$function$;
REVOKE ALL ON FUNCTION public.get_my_claims() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_claims() TO authenticated;
