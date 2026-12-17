


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "pg_catalog";






CREATE SCHEMA IF NOT EXISTS "private";


ALTER SCHEMA "private" OWNER TO "postgres";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";






CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";






CREATE OR REPLACE FUNCTION "private"."server_has_viewer_link"("p_server_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.servers s WHERE s.id = p_server_id AND s.viewer_key IS NOT NULL);
$$;


ALTER FUNCTION "private"."server_has_viewer_link"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."add_member_to_party"("p_party_id" "uuid", "p_member_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  -- Remove from any other party first (exclusive)
  DELETE FROM public.static_party_members WHERE member_id = p_member_id;
  -- Add to target party
  INSERT INTO public.static_party_members (party_id, member_id)
  VALUES (p_party_id, p_member_id);
END; $$;


ALTER FUNCTION "public"."add_member_to_party"("p_party_id" "uuid", "p_member_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."adjust_boss_rotation"("p_boss_id" "uuid", "p_direction" integer) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_new_adjustment INTEGER;
  v_server_id UUID;
  v_user_id UUID;
BEGIN
  -- Get the server for this boss
  SELECT server_id INTO v_server_id FROM public.bosses WHERE id = p_boss_id;
  IF v_server_id IS NULL THEN
    RAISE EXCEPTION 'Boss not found';
  END IF;
  -- Allow owner, moderator, or viewer (with valid key) ?????? same as other write ops
  v_user_id := auth.uid();
  -- Update the rotation adjustment
  UPDATE public.bosses 
  SET rotation_adjustment = rotation_adjustment + p_direction
  WHERE id = p_boss_id
  RETURNING rotation_adjustment INTO v_new_adjustment;
  RETURN v_new_adjustment;
END;
$$;


ALTER FUNCTION "public"."adjust_boss_rotation"("p_boss_id" "uuid", "p_direction" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."adjust_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid", "p_amount" integer, "p_reason" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE v_txn_id UUID;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members
    WHERE user_id = auth.uid() AND server_id = p_server_id AND role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Staff access required';
  END IF;

  INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_type)
  VALUES (p_server_id, p_member_id, p_amount, 'earn_adjustment', p_reason, 'manual') RETURNING id INTO v_txn_id;
  RETURN v_txn_id;
END;
$$;


ALTER FUNCTION "public"."adjust_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid", "p_amount" integer, "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."adjust_member_points"("p_member_id" "uuid", "p_server_id" "uuid", "p_points" integer, "p_reason" "text" DEFAULT ''::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_adjustment_id UUID;
BEGIN
  -- Only moderators and owners of this server
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = p_server_id
      AND sm.user_id = auth.uid()
      AND sm.role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Only server moderators/owners can adjust points';
  END IF;
  IF p_points = 0 THEN
    RAISE EXCEPTION 'Points adjustment must be non-zero';
  END IF;
  INSERT INTO public.point_adjustments (member_id, server_id, points, reason, adjusted_by)
  VALUES (p_member_id, p_server_id, p_points, p_reason, auth.uid())
  RETURNING id INTO v_adjustment_id;
  RETURN v_adjustment_id;
END;
$$;


ALTER FUNCTION "public"."adjust_member_points"("p_member_id" "uuid", "p_server_id" "uuid", "p_points" integer, "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."admin_forcespawn_all"("p_server_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_count INT;
BEGIN
  -- Auth check: only admins
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin') THEN
    RAISE EXCEPTION 'Only admins can force-spawn bosses';
  END IF;

  DELETE FROM public.boss_spawn_overrides WHERE server_id = p_server_id;

  WITH forced AS (
    INSERT INTO public.boss_spawn_overrides (server_id, boss_id, death_time)
    SELECT
      p_server_id,
      b.id,
      NOW() - (COALESCE(b.respawn_hours, 24) || ' hours')::INTERVAL
    FROM public.bosses b
    WHERE b.server_id = p_server_id
      AND b.spawn_type = 'fixed_hours'
      AND b.is_enabled IS NOT FALSE
      AND b.deleted_at IS NULL
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_count FROM forced;

  RETURN v_count;
END;
$$;


ALTER FUNCTION "public"."admin_forcespawn_all"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."advance_boss_rotation"("p_boss_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_mode TEXT;
  v_counter INTEGER;
BEGIN
  -- Check if boss has any rotation-mode guild assignments
  SELECT bg.mode INTO v_mode
  FROM public.boss_guilds bg
  WHERE bg.boss_id = p_boss_id AND bg.mode = 'rotation'
  LIMIT 1;
  IF v_mode IS NULL THEN
    -- Not a rotation-mode boss — do nothing, just return current counter
    SELECT COALESCE(rotation_counter, 1) INTO v_counter
    FROM public.bosses WHERE id = p_boss_id;
    RETURN v_counter;
  END IF;
  -- Increment counter for rotation-mode boss
  UPDATE public.bosses
  SET rotation_counter = COALESCE(rotation_counter, 1) + 1
  WHERE id = p_boss_id
  RETURNING rotation_counter INTO v_counter;
  RETURN v_counter;
END;
$$;


ALTER FUNCTION "public"."advance_boss_rotation"("p_boss_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."apply_dkp_txn_to_balance"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO public.dkp_balances (member_id, server_id, balance, updated_at)
    VALUES (NEW.member_id, NEW.server_id, NEW.amount, now())
    ON CONFLICT (member_id, server_id)
    DO UPDATE SET balance = public.dkp_balances.balance + EXCLUDED.balance,
                  updated_at = now();
  END IF;
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE public.dkp_balances
    SET balance = balance - OLD.amount, updated_at = now()
    WHERE member_id = OLD.member_id AND server_id = OLD.server_id;
  END IF;
  RETURN NULL;
END;
$$;


ALTER FUNCTION "public"."apply_dkp_txn_to_balance"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."apply_snapshot_point_delta"("p_snapshot_id" "uuid", "p_member_id" "uuid", "p_member_name" "text", "p_delta" integer) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_rankings JSONB;
  v_found    BOOLEAN;
BEGIN
  IF p_delta = 0 OR p_snapshot_id IS NULL THEN RETURN; END IF;

  SELECT ls.rankings INTO v_rankings
  FROM public.leaderboard_snapshots ls WHERE ls.id = p_snapshot_id FOR UPDATE;

  IF v_rankings IS NULL OR jsonb_typeof(v_rankings) <> 'array' THEN RETURN; END IF;

  -- Snapshots written by the frontend use memberId; backfilled ones use member_id.
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rankings) e
    WHERE COALESCE(e->>'memberId', e->>'member_id') = p_member_id::text
  ) INTO v_found;

  IF v_found THEN
    SELECT jsonb_agg(
             CASE WHEN COALESCE(e->>'memberId', e->>'member_id') = p_member_id::text
                  THEN jsonb_set(e, '{points}',
                         to_jsonb(GREATEST(0, COALESCE((e->>'points')::int, 0) + p_delta)))
                  ELSE e END)
    INTO v_rankings
    FROM jsonb_array_elements(v_rankings) e;
  ELSIF p_delta > 0 THEN
    -- Member scored nothing in that period and was left out of the snapshot.
    v_rankings := v_rankings || jsonb_build_array(jsonb_build_object(
      'rank', 0,
      'memberId', p_member_id::text,
      'memberName', COALESCE(p_member_name, 'Unknown'),
      'points', p_delta));
  ELSE
    RETURN;
  END IF;

  -- Re-rank: points changed, so the published order has to follow.
  SELECT jsonb_agg(jsonb_set(e, '{rank}', to_jsonb(rn)) ORDER BY rn)
  INTO v_rankings
  FROM (
    SELECT e, row_number() OVER (
             ORDER BY COALESCE((e->>'points')::int, 0) DESC,
                      COALESCE(e->>'memberName', e->>'member_name', '')) AS rn
    FROM jsonb_array_elements(v_rankings) e
  ) t;

  UPDATE public.leaderboard_snapshots SET rankings = v_rankings WHERE id = p_snapshot_id;
END;
$$;


ALTER FUNCTION "public"."apply_snapshot_point_delta"("p_snapshot_id" "uuid", "p_member_id" "uuid", "p_member_name" "text", "p_delta" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."approve_item"("p_item_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin') THEN
    RAISE EXCEPTION 'Only admins can approve items';
  END IF;
  UPDATE public.items
  SET status = 'approved',
      approved_by = auth.uid(),
      approved_at = now()
  WHERE id = p_item_id;
END;
$$;


ALTER FUNCTION "public"."approve_item"("p_item_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."assert_server_staff"("p_server_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF auth.role() = 'service_role' THEN RETURN; END IF;
  IF p_server_id IS NULL THEN
    RAISE EXCEPTION 'Target not found';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = p_server_id
      AND sm.user_id = auth.uid()
      AND sm.role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Staff access required';
  END IF;
END;
$$;


ALTER FUNCTION "public"."assert_server_staff"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."assert_viewer_link_manager"("p_server_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF public.is_admin()
     OR EXISTS (SELECT 1 FROM public.servers s WHERE s.id = p_server_id AND s.owner_id = auth.uid()) THEN
    RETURN;
  END IF;
  -- owner/moderator membership; lets service_role through
  PERFORM public.assert_server_staff(p_server_id);
END;
$$;


ALTER FUNCTION "public"."assert_viewer_link_manager"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."assign_party_to_activity"("p_party_id" "uuid", "p_activity_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.static_parties
  SET activity_id = p_activity_id, boss_id = NULL
  WHERE id = p_party_id;
END; $$;


ALTER FUNCTION "public"."assign_party_to_activity"("p_party_id" "uuid", "p_activity_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."assign_party_to_boss"("p_party_id" "uuid", "p_boss_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.static_parties
  SET boss_id = p_boss_id, activity_id = NULL
  WHERE id = p_party_id;
END; $$;


ALTER FUNCTION "public"."assign_party_to_boss"("p_party_id" "uuid", "p_boss_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_death_record_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  boss_name TEXT;
BEGIN
  -- Skip trigger logging for viewer inserts (logged explicitly in viewer RPC)
  IF NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT name INTO boss_name FROM bosses WHERE id = NEW.boss_id;
  PERFORM log_server_action(
    NEW.server_id,
    'record_death',
    'boss',
    NEW.boss_id::text,
    jsonb_build_object(
      'boss_name', boss_name,
      'death_time', NEW.death_time
    )
  );
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."audit_death_record_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_member_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  -- Members table doesn't have user_id; check if auth.uid() is available
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM log_server_action(
    NEW.server_id,
    'add_member',
    'member',
    NEW.id::text,
    jsonb_build_object('name', NEW.name)
  );
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."audit_member_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_server_delete"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  PERFORM log_admin_action('delete_server', 'server', OLD.id::text,
    jsonb_build_object('name', OLD.name, 'owner_id', OLD.owner_id));
  RETURN OLD;
END;
$$;


ALTER FUNCTION "public"."audit_server_delete"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_server_update"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
DECLARE
  changes JSONB := '{}';
BEGIN
  IF OLD.discord_webhook_url IS DISTINCT FROM NEW.discord_webhook_url THEN
    changes := changes || jsonb_build_object('webhook', CASE WHEN NEW.discord_webhook_url IS NOT NULL AND NEW.discord_webhook_url != '' THEN 'set' ELSE 'removed' END);
  END IF;
  IF OLD.timezone IS DISTINCT FROM NEW.timezone THEN
    changes := changes || jsonb_build_object('timezone', NEW.timezone);
  END IF;
  IF OLD.notification_prefix IS DISTINCT FROM NEW.notification_prefix THEN
    changes := changes || jsonb_build_object('notification_prefix', NEW.notification_prefix);
  END IF;
  IF OLD.viewer_can_edit IS DISTINCT FROM NEW.viewer_can_edit THEN
    changes := changes || jsonb_build_object('viewer_can_edit', NEW.viewer_can_edit);
  END IF;
  IF OLD.viewer_can_mark_died IS DISTINCT FROM NEW.viewer_can_mark_died THEN
    changes := changes || jsonb_build_object('viewer_can_mark_died', NEW.viewer_can_mark_died);
  END IF;
  IF changes != '{}' THEN
    PERFORM log_server_action(
      NEW.id,
      'update_settings',
      'server',
      NEW.id::text,
      changes
    );
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."audit_server_update"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."audit_user_roles_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM log_admin_action('set_role', 'user', NEW.user_id::text,
      jsonb_build_object('role', NEW.role));
  ELSIF TG_OP = 'UPDATE' THEN
    PERFORM log_admin_action('set_role', 'user', NEW.user_id::text,
      jsonb_build_object('old_role', OLD.role, 'new_role', NEW.role));
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM log_admin_action('delete_role', 'user', OLD.user_id::text,
      jsonb_build_object('old_role', OLD.role));
  END IF;
  RETURN NULL;
END;
$$;


ALTER FUNCTION "public"."audit_user_roles_change"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."auto_kill_test_servers"() RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  srv RECORD;
  boss RECORD;
  last_death RECORD;
  kill_time TIMESTAMPTZ;
  death_id UUID;
  member_count INT;
  attendees INT;
  picked UUID[];
  total_kills INT := 0;
BEGIN
  FOR srv IN
    SELECT id, name FROM public.servers
    WHERE deleted_at IS NULL AND LOWER(name) LIKE '%test%'
  LOOP
    FOR boss IN
      SELECT id, name, spawn_type, respawn_hours, schedule
      FROM public.bosses
      WHERE server_id = srv.id AND is_enabled = true
    LOOP
      SELECT death_time INTO last_death
      FROM public.death_records
      WHERE boss_id = boss.id AND server_id = srv.id
        AND (is_initial_spawn IS NULL OR is_initial_spawn = false)
      ORDER BY death_time DESC LIMIT 1;

      IF boss.spawn_type = 'fixed_hours' THEN
        IF last_death.death_time IS NULL THEN
          kill_time := NOW() - (random() * boss.respawn_hours * 3600) * INTERVAL '1 second';
        ELSE
          kill_time := last_death.death_time + (boss.respawn_hours * 3600) * INTERVAL '1 second';
          IF kill_time > NOW() THEN CONTINUE; END IF;
          kill_time := kill_time + (random() * 7200) * INTERVAL '1 second';
          IF kill_time > NOW() THEN kill_time := NOW(); END IF;
        END IF;

      ELSIF boss.spawn_type = 'fixed_schedule' AND boss.schedule IS NOT NULL THEN
        kill_time := NULL;
        DECLARE
          slot JSONB;
          check_date DATE;
          slot_ts TIMESTAMPTZ;
        BEGIN
          FOR slot IN SELECT * FROM jsonb_array_elements(boss.schedule::jsonb) LOOP
            FOR d IN 0..6 LOOP
              check_date := (CURRENT_DATE - d)::DATE;
              IF EXTRACT(DOW FROM check_date) = (slot->>'day')::INT THEN
                slot_ts := (check_date || ' ' || (slot->>'time'))::TIMESTAMPTZ AT TIME ZONE 'UTC';
                IF slot_ts <= NOW() AND (kill_time IS NULL OR slot_ts > kill_time) THEN
                  kill_time := slot_ts;
                END IF;
              END IF;
            END LOOP;
          END LOOP;
        END;
        IF kill_time IS NULL THEN CONTINUE; END IF;
        IF last_death.death_time IS NOT NULL AND last_death.death_time >= kill_time THEN
          CONTINUE;
        END IF;
        kill_time := kill_time + (random() * 14400) * INTERVAL '1 second';
        IF kill_time > NOW() THEN kill_time := NOW(); END IF;
      ELSE
        CONTINUE;
      END IF;

      INSERT INTO public.death_records (boss_id, server_id, death_time)
      VALUES (boss.id, srv.id, kill_time)
      RETURNING id INTO death_id;

      SELECT COUNT(*) INTO member_count FROM public.members WHERE server_id = srv.id;
      IF member_count > 0 THEN
        attendees := GREATEST(1, FLOOR(member_count * (0.3 + random() * 0.5))::INT);
        picked := ARRAY(
          SELECT id FROM public.members WHERE server_id = srv.id ORDER BY random() LIMIT attendees
        );
        INSERT INTO public.attendance_records (death_record_id, member_id, server_id)
        SELECT death_id, id, srv.id FROM public.members
        WHERE id = ANY(picked) AND server_id = srv.id;
      END IF;

      total_kills := total_kills + 1;
    END LOOP;
  END LOOP;
  RETURN 'Killed ' || total_kills || ' bosses across test servers';
END;
$$;


ALTER FUNCTION "public"."auto_kill_test_servers"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."auto_resolve_auction"("p_item_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_auction RECORD;
  v_winner_bid_id UUID;
BEGIN
  FOR v_auction IN SELECT id FROM public.dkp_auctions
    WHERE item_id = p_item_id AND status = 'active' AND bid_end_time <= now()
  LOOP
    -- Find the highest active bid for this auction
    SELECT id INTO v_winner_bid_id
    FROM public.dkp_bids
    WHERE auction_id = v_auction.id AND status = 'active'
    ORDER BY bid_amount DESC, created_at ASC
    LIMIT 1;

    -- Resolve with winner if there's a bid, otherwise cancel.
    -- Wrapped in exception handler so a single auction failure doesn't roll back the entire batch.
    BEGIN
      PERFORM public.resolve_auction(v_auction.id, v_winner_bid_id);
    EXCEPTION WHEN OTHERS THEN
      -- Log and continue; the duplicate-resolution guard in resolve_auction handles most concurrency cases
      RAISE WARNING 'auto_resolve_auction: failed to resolve auction % for item %: %', v_auction.id, p_item_id, SQLERRM;
    END;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."auto_resolve_auction"("p_item_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."award_dkp_on_kill"("p_death_record_id" "uuid") RETURNS SETOF "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID; v_boss_points INTEGER; v_multiplier REAL; v_amount INTEGER;
  v_attendee RECORD; v_existing RECORD; v_txn_id UUID;
BEGIN
  SELECT dr.server_id, COALESCE(b.boss_points, 1) INTO v_server_id, v_boss_points
  FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id WHERE dr.id = p_death_record_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT COALESCE(dkp_multiplier, 1.0) INTO v_multiplier FROM public.dkp_config WHERE server_id = v_server_id;
  IF NOT FOUND OR v_multiplier = 0 THEN RETURN; END IF;
  v_amount := ROUND(v_boss_points * v_multiplier);
  FOR v_attendee IN SELECT ar.member_id FROM public.attendance_records ar WHERE ar.death_record_id = p_death_record_id
  LOOP
    SELECT id INTO v_existing FROM public.dkp_transactions
    WHERE reference_id = p_death_record_id AND reference_type = 'death_record' AND member_id = v_attendee.member_id AND type = 'earn_kill' LIMIT 1;
    IF v_existing.id IS NULL THEN
      INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
      VALUES (v_server_id, v_attendee.member_id, v_amount, 'earn_kill', 'Boss kill', p_death_record_id, 'death_record') RETURNING id INTO v_txn_id;
      RETURN NEXT v_txn_id;
    END IF;
  END LOOP;
  FOR v_existing IN SELECT dt.id, dt.member_id, dt.amount FROM public.dkp_transactions dt
    WHERE dt.reference_id = p_death_record_id AND dt.reference_type = 'death_record' AND dt.type = 'earn_kill'
    AND dt.member_id NOT IN (SELECT ar.member_id FROM public.attendance_records ar WHERE ar.death_record_id = p_death_record_id)
  LOOP
    -- Idempotency guard: skip if a reversal for this member/kill was already recorded.
    IF NOT EXISTS (
      SELECT 1 FROM public.dkp_transactions
      WHERE reference_id = p_death_record_id AND reference_type = 'death_record'
        AND member_id = v_existing.member_id AND type = 'earn_adjustment' AND reason = 'Removed from attendance'
    ) THEN
      INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
      VALUES (v_server_id, v_existing.member_id, -v_existing.amount, 'earn_adjustment', 'Removed from attendance', p_death_record_id, 'death_record')
      RETURNING id INTO v_txn_id; RETURN NEXT v_txn_id;
    END IF;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."award_dkp_on_kill"("p_death_record_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."batch_set_guild_salary"("p_guild_id" "uuid", "p_boss_ids" "text", "p_has_salary" boolean) RETURNS integer
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  boss_arr uuid[];
  updated_count integer;
  inserted_count integer;
BEGIN
  boss_arr := p_boss_ids::uuid[];
  UPDATE boss_guilds
  SET has_salary = p_has_salary
  WHERE guild_id = p_guild_id
    AND boss_id = ANY(boss_arr);
  GET DIAGNOSTICS updated_count = ROW_COUNT;
  INSERT INTO boss_guilds (boss_id, guild_id, has_salary, mode)
  SELECT bid, p_guild_id, p_has_salary, 'rotation'
  FROM unnest(boss_arr) AS bid
  WHERE NOT EXISTS (
    SELECT 1 FROM boss_guilds
    WHERE boss_id = bid AND guild_id = p_guild_id
  );
  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  RETURN updated_count + inserted_count;
END;
$$;


ALTER FUNCTION "public"."batch_set_guild_salary"("p_guild_id" "uuid", "p_boss_ids" "text", "p_has_salary" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."bot_next_spawns"("p_server_id" "uuid", "p_tz" "text" DEFAULT 'Asia/Manila'::"text") RETURNS TABLE("boss_id" "uuid", "boss_name" "text", "spawn_type" "text", "spawn_time" timestamp with time zone, "is_alive" boolean, "guild_name" "text", "respawn_hours" integer)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_now timestamptz := now();
  v_cutoff timestamptz := v_now + interval '24 hours';
  rec record; v_last_death timestamptz; v_override timestamptz; v_spawn timestamptz;
  v_recent timestamptz; v_next_slot timestamptz; v_alive_until timestamptz; v_was_killed boolean;
  v_diff int; slot record; check_day date; d int; slot_utc timestamptz;
BEGIN
  FOR rec IN
    SELECT b.*, COALESCE(b.respawn_hours, 0) AS rh FROM public.bosses b
    WHERE b.server_id = p_server_id AND b.is_enabled IS NOT FALSE AND b.deleted_at IS NULL AND b.spawn_type IN ('fixed_hours', 'fixed_schedule')
    ORDER BY b.name
  LOOP
    SELECT dr.death_time INTO v_last_death FROM public.death_records dr
    WHERE dr.boss_id = rec.id AND dr.server_id = p_server_id AND dr.is_initial_spawn IS NOT TRUE
    ORDER BY dr.death_time DESC LIMIT 1;
    SELECT bso.death_time INTO v_override FROM public.boss_spawn_overrides bso
    WHERE bso.boss_id = rec.id AND bso.server_id = p_server_id;
    IF rec.spawn_type = 'fixed_hours' THEN
      IF COALESCE(v_override, v_last_death) IS NOT NULL THEN
        v_spawn := COALESCE(v_override, v_last_death) + (rec.rh || ' hours')::interval;
      ELSE v_spawn := '2025-01-01 00:00:00+00'::timestamptz; END IF;
    ELSIF rec.spawn_type = 'fixed_schedule' AND rec.schedule IS NOT NULL THEN
      v_recent := NULL;
      FOR d IN 0..7 LOOP
        check_day := (v_now AT TIME ZONE p_tz)::date - d;
        FOR slot IN SELECT * FROM jsonb_to_recordset(rec.schedule) AS s(day int, "time" text) LOOP
          v_diff := slot.day - EXTRACT(DOW FROM check_day)::int;
          IF v_diff < -3 THEN v_diff := v_diff + 7; END IF;
          IF v_diff > 3 THEN v_diff := v_diff - 7; END IF;
          slot_utc := ((check_day + v_diff)::text || ' ' || slot."time")::timestamptz;
          IF slot_utc <= v_now AND (v_recent IS NULL OR slot_utc > v_recent) THEN v_recent := slot_utc; END IF;
        END LOOP;
      END LOOP;
      IF v_recent IS NOT NULL AND v_last_death IS NOT NULL THEN
        v_next_slot := NULL;
        FOR d IN 0..7 LOOP
          check_day := ((v_recent AT TIME ZONE p_tz)::date + (d + 1));
          FOR slot IN SELECT * FROM jsonb_to_recordset(rec.schedule) AS s(day int, "time" text) LOOP
            v_diff := slot.day - EXTRACT(DOW FROM check_day)::int;
            IF v_diff < -3 THEN v_diff := v_diff + 7; END IF;
            IF v_diff > 3 THEN v_diff := v_diff - 7; END IF;
            slot_utc := ((check_day + v_diff)::text || ' ' || slot."time")::timestamptz;
            IF slot_utc > v_recent AND (v_next_slot IS NULL OR slot_utc < v_next_slot) THEN v_next_slot := slot_utc; END IF;
          END LOOP;
          EXIT WHEN v_next_slot IS NOT NULL;
        END LOOP;
        IF v_next_slot IS NOT NULL THEN
          v_alive_until := LEAST(v_next_slot - interval '1 hour', v_recent + interval '24 hours');
          v_was_killed := v_last_death >= v_recent;
          IF NOT v_was_killed AND v_now >= v_recent AND v_now < v_alive_until THEN v_spawn := v_recent;
          ELSE
            v_spawn := NULL;
            FOR d IN 0..7 LOOP
              check_day := (v_now AT TIME ZONE p_tz)::date + d;
              FOR slot IN SELECT * FROM jsonb_to_recordset(rec.schedule) AS s(day int, "time" text) LOOP
                v_diff := slot.day - EXTRACT(DOW FROM check_day)::int;
                IF v_diff < -3 THEN v_diff := v_diff + 7; END IF;
                IF v_diff > 3 THEN v_diff := v_diff - 7; END IF;
                slot_utc := ((check_day + v_diff)::text || ' ' || slot."time")::timestamptz;
                IF slot_utc > v_now AND (v_spawn IS NULL OR slot_utc < v_spawn) THEN v_spawn := slot_utc; END IF;
              END LOOP;
              EXIT WHEN v_spawn IS NOT NULL;
            END LOOP;
          END IF;
        ELSE v_spawn := NULL; END IF;
      ELSE
        v_spawn := NULL;
        FOR d IN 0..7 LOOP
          check_day := (v_now AT TIME ZONE p_tz)::date + d;
          FOR slot IN SELECT * FROM jsonb_to_recordset(rec.schedule) AS s(day int, "time" text) LOOP
            v_diff := slot.day - EXTRACT(DOW FROM check_day)::int;
            IF v_diff < -3 THEN v_diff := v_diff + 7; END IF;
            IF v_diff > 3 THEN v_diff := v_diff - 7; END IF;
            slot_utc := ((check_day + v_diff)::text || ' ' || slot."time")::timestamptz;
            IF slot_utc > v_now AND (v_spawn IS NULL OR slot_utc < v_spawn) THEN v_spawn := slot_utc; END IF;
          END LOOP;
          EXIT WHEN v_spawn IS NOT NULL;
        END LOOP;
      END IF;
    ELSE CONTINUE;
    END IF;
    IF v_spawn IS NOT NULL AND v_spawn <= v_cutoff THEN
      boss_id := rec.id; boss_name := rec.name; spawn_type := rec.spawn_type;
      spawn_time := v_spawn; is_alive := v_spawn <= v_now; guild_name := ''; respawn_hours := rec.rh;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."bot_next_spawns"("p_server_id" "uuid", "p_tz" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."bot_server_snapshot"("p_server_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  SELECT jsonb_build_object(
    'timezone', COALESCE(s.timezone, 'Asia/Manila'),
    'bosses', COALESCE((
      SELECT jsonb_agg(row_to_json(b))
      FROM bosses b
      WHERE b.server_id = p_server_id
        AND b.is_enabled IS NOT FALSE
        AND b.deleted_at IS NULL
    ), '[]'::jsonb),
    'deaths', COALESCE((
      SELECT jsonb_agg(row_to_json(d))
      FROM (
        SELECT DISTINCT ON (boss_id) *
        FROM death_records
        WHERE server_id = p_server_id
          AND is_initial_spawn IS NOT TRUE
        ORDER BY boss_id, death_time DESC
      ) d
    ), '[]'::jsonb),
    'guilds', COALESCE((
      SELECT jsonb_agg(row_to_json(g))
      FROM guilds g
      WHERE g.server_id = p_server_id
    ), '[]'::jsonb),
    'overrides', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('boss_id', o.boss_id, 'death_time', o.death_time))
      FROM boss_spawn_overrides o
      WHERE o.server_id = p_server_id
    ), '[]'::jsonb),
    'boss_guilds', COALESCE((
      SELECT jsonb_agg(row_to_json(bg))
      FROM boss_guilds bg
      WHERE bg.guild_id IN (SELECT id FROM guilds WHERE server_id = p_server_id)
    ), '[]'::jsonb),
    'boss_assists', COALESCE((
      SELECT jsonb_agg(row_to_json(ba))
      FROM boss_assists ba
      WHERE ba.boss_id IN (SELECT id FROM bosses WHERE server_id = p_server_id AND is_enabled IS NOT FALSE AND deleted_at IS NULL)
    ), '[]'::jsonb),
    'activities', COALESCE((
      SELECT jsonb_agg(row_to_json(a))
      FROM activities a
      WHERE a.server_id = p_server_id
        AND a.is_enabled IS NOT FALSE
        AND a.deleted_at IS NULL
    ), '[]'::jsonb),
    'activity_guilds', COALESCE((
      SELECT jsonb_agg(row_to_json(ag))
      FROM activity_guilds ag
      WHERE ag.guild_id IN (SELECT id FROM guilds WHERE server_id = p_server_id)
    ), '[]'::jsonb)
  )
  INTO v_result
  FROM servers s
  WHERE s.id = p_server_id;

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;


ALTER FUNCTION "public"."bot_server_snapshot"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."bulk_mark_bosses_alive"("p_server_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  boss_record RECORD;
  marked integer := 0;
BEGIN
  FOR boss_record IN
    SELECT b.id, b.respawn_hours
    FROM public.bosses b
    WHERE b.server_id = p_server_id
      AND b.spawn_type = 'fixed_hours'
      AND b.respawn_hours IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.death_records dr
        WHERE dr.boss_id = b.id AND dr.server_id = p_server_id
      )
  LOOP
    -- Delete any existing override
    DELETE FROM public.boss_spawn_overrides
    WHERE boss_id = boss_record.id AND server_id = p_server_id;
    -- Insert override so the boss appears alive
    INSERT INTO public.boss_spawn_overrides (boss_id, server_id, death_time)
    VALUES (
      boss_record.id,
      p_server_id,
      now() - (boss_record.respawn_hours || ' hours')::interval
    );
    marked := marked + 1;
  END LOOP;
  RETURN marked;
END;
$$;


ALTER FUNCTION "public"."bulk_mark_bosses_alive"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."can_access_server"("s_id" "uuid") RETURNS boolean
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM server_members sm
    WHERE sm.server_id = s_id AND sm.user_id = auth.uid()
  ) OR is_admin();
$$;


ALTER FUNCTION "public"."can_access_server"("s_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."can_kill_boss"("p_server_id" "uuid", "p_boss_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_boss RECORD;
  v_latest RECORD;
  v_now TIMESTAMPTZ := now();
  v_timezone TEXT;
  v_server_now TIMESTAMPTZ;
  v_next_spawn TIMESTAMPTZ;
  v_alive_until TIMESTAMPTZ;
  v_slot_day INT;
  v_slot_time TEXT;
  v_slot_mins INT;
  v_current_day INT;
  v_current_mins INT;
  v_best_day INT := -1;
  v_best_mins INT := -1;
  v_best_time TEXT;
  v_slot_entry JSONB;
  v_slot_ts TIMESTAMPTZ;
  v_raw_alive TIMESTAMPTZ;
  v_respawn_hours INT;
BEGIN
  -- Get server timezone
  SELECT s.timezone INTO v_timezone FROM public.servers s WHERE s.id = p_server_id;
  v_server_now := v_now AT TIME ZONE COALESCE(v_timezone, 'UTC');
  -- Get boss info
  SELECT * INTO v_boss FROM public.bosses
  WHERE id = p_boss_id AND server_id = p_server_id;
  IF v_boss IS NULL THEN
    RETURN jsonb_build_object('can_kill', false, 'reason', 'Boss not found');
  END IF;
  -- Get latest death
  SELECT death_time INTO v_latest FROM public.death_records
  WHERE boss_id = p_boss_id AND server_id = p_server_id
  ORDER BY death_time DESC LIMIT 1;
  -- One-time boss: completed if already killed
  IF v_boss.is_recurring = false AND v_latest.death_time IS NOT NULL THEN
    RETURN jsonb_build_object('can_kill', false, 'reason', 'Already completed (one-time)');
  END IF;
  -- ── Fixed Hours ──
  IF v_boss.spawn_type = 'fixed_hours' THEN
    IF v_boss.respawn_hours IS NULL THEN
      RETURN jsonb_build_object('can_kill', false, 'reason', 'No respawn hours configured');
    END IF;
    IF v_latest.death_time IS NULL THEN
      -- No death yet: check utc_start from schedule
      IF v_boss.schedule IS NOT NULL AND jsonb_typeof(v_boss.schedule) = 'object' AND v_boss.schedule ? 'utc_start' THEN
        v_next_spawn := (v_boss.schedule->>'utc_start')::TIMESTAMPTZ;
        IF v_now >= v_next_spawn THEN
          RETURN jsonb_build_object('can_kill', true, 'boss_name', v_boss.name);
        END IF;
      END IF;
      RETURN jsonb_build_object('can_kill', false, 'reason', 'Not yet spawned (no death record)');
    END IF;
    v_next_spawn := v_latest.death_time + (v_boss.respawn_hours || ' hours')::INTERVAL;
    IF v_now >= v_next_spawn THEN
      RETURN jsonb_build_object('can_kill', true, 'boss_name', v_boss.name);
    END IF;
    RETURN jsonb_build_object('can_kill', false, 'reason', 'Still on cooldown',
      'next_spawn', to_char(v_next_spawn, 'YYYY-MM-DD HH24:MI:SS TZ'));
  END IF;
  -- ── Fixed Schedule ──
  IF v_boss.spawn_type = 'fixed_schedule' THEN
    IF v_boss.schedule IS NULL OR jsonb_array_length(v_boss.schedule) = 0 THEN
      RETURN jsonb_build_object('can_kill', false, 'reason', 'No schedule configured');
    END IF;
    -- Get current day & time in server timezone
    v_current_day := extract(DOW FROM v_server_now)::INT; -- 0=Sun
    v_current_mins := extract(HOUR FROM v_server_now)::INT * 60 + extract(MINUTE FROM v_server_now)::INT;
    -- Find the most recent schedule slot
    FOR v_slot_entry IN SELECT * FROM jsonb_array_elements(v_boss.schedule)
    LOOP
      v_slot_day := (v_slot_entry->>'day')::INT;
      v_slot_time := v_slot_entry->>'time';
      v_slot_mins := (split_part(v_slot_time, ':', 1)::INT * 60 + split_part(v_slot_time, ':', 2)::INT);
      -- Slot is "past" if earlier today or on a previous day this week
      IF (v_slot_day = v_current_day AND v_slot_mins <= v_current_mins)
         OR (v_slot_day < v_current_day) THEN
        IF v_slot_day > v_best_day OR (v_slot_day = v_best_day AND v_slot_mins > v_best_mins) THEN
          v_best_day := v_slot_day;
          v_best_mins := v_slot_mins;
          v_best_time := v_slot_time;
        END IF;
      END IF;
    END LOOP;
    -- If no past slot today, check last slot of previous week
    IF v_best_day = -1 THEN
      FOR v_slot_entry IN SELECT * FROM jsonb_array_elements(v_boss.schedule)
      LOOP
        v_slot_day := (v_slot_entry->>'day')::INT;
        v_slot_mins := (split_part(v_slot_entry->>'time', ':', 1)::INT * 60 + split_part(v_slot_entry->>'time', ':', 2)::INT);
        IF (v_slot_day * 1440 + v_slot_mins) > (v_best_day * 1440 + v_best_mins) THEN
          v_best_day := v_slot_day;
          v_best_mins := v_slot_mins;
          v_best_time := v_slot_entry->>'time';
        END IF;
      END LOOP;
      -- Build timestamp for last week's slot
      v_slot_ts := date_trunc('day', v_server_now)
        + ((v_current_day - v_best_day + 7) % 7 || ' days')::INTERVAL * -1
        + (split_part(v_best_time, ':', 1)::INT || ' hours')::INTERVAL
        + (split_part(v_best_time, ':', 2)::INT || ' minutes')::INTERVAL;
      -- Only use last week's slot if it was within 48 hours (prevent week-long alive windows)
      IF extract(EPOCH FROM v_server_now - v_slot_ts) > 172800 THEN
        -- No valid recent slot — just return next spawn
        RETURN jsonb_build_object('can_kill', false, 'reason', 'No recent schedule slot within 48h');
      END IF;
    ELSE
      -- Build timestamp for today's slot
      v_slot_ts := date_trunc('day', v_server_now)
        + (split_part(v_best_time, ':', 1)::INT || ' hours')::INTERVAL
        + (split_part(v_best_time, ':', 2)::INT || ' minutes')::INTERVAL;
    END IF;
    -- If there's a death record, check if it was killed AFTER the most recent slot
    IF v_latest.death_time IS NOT NULL THEN
      IF v_latest.death_time >= v_slot_ts THEN
        -- Already killed in this window
        RETURN jsonb_build_object('can_kill', false, 'reason', 'Already killed in current window');
      END IF;
    END IF;
    -- No death this window — boss is alive
    RETURN jsonb_build_object('can_kill', true, 'boss_name', v_boss.name);
  END IF;
  RETURN jsonb_build_object('can_kill', false, 'reason', 'Unknown spawn type');
END;
$$;


ALTER FUNCTION "public"."can_kill_boss"("p_server_id" "uuid", "p_boss_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."cancel_bid"("p_bid_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_bid RECORD;
  v_next RECORD;
  v_new_count INTEGER;
BEGIN
  SELECT b.id, b.member_id, b.bid_amount, b.status, b.auction_id, m.server_id
  INTO v_bid
  FROM public.dkp_bids b
  JOIN public.members m ON m.id = b.member_id
  WHERE b.id = p_bid_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'Bid not found'; END IF;
  IF v_bid.status != 'active' THEN RAISE EXCEPTION 'Bid is not active'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.members m
    WHERE m.id = v_bid.member_id AND m.user_id = auth.uid()
  ) AND NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = v_bid.server_id AND sm.user_id = auth.uid()
      AND sm.role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'You can only cancel your own bids';
  END IF;

  -- Same lock order as everywhere: auction, then the member's balance row.
  IF v_bid.auction_id IS NOT NULL THEN
    PERFORM 1 FROM public.dkp_auctions WHERE id = v_bid.auction_id FOR UPDATE;
  END IF;
  PERFORM 1 FROM public.dkp_balances
  WHERE server_id = v_bid.server_id AND member_id = v_bid.member_id
  FOR UPDATE;

  INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
  VALUES (v_bid.server_id, v_bid.member_id, v_bid.bid_amount, 'earn_refund', 'Bid cancelled', p_bid_id, 'bid');

  UPDATE public.dkp_bids SET status = 'cancelled', resolved_at = now() WHERE id = p_bid_id;

  IF v_bid.auction_id IS NOT NULL THEN
    SELECT member_id, bid_amount INTO v_next
    FROM public.dkp_bids
    WHERE auction_id = v_bid.auction_id AND status = 'active'
    ORDER BY bid_amount DESC, created_at ASC
    LIMIT 1;

    UPDATE public.dkp_auctions
    SET highest_bid = COALESCE(v_next.bid_amount, 0),
        highest_bidder_id = v_next.member_id,
        bid_count = GREATEST(bid_count - 1, 0)
    WHERE id = v_bid.auction_id
    RETURNING bid_count INTO v_new_count;

    PERFORM public.dkp_broadcast(v_bid.server_id, 'sync', jsonb_build_object(
      'kind', 'bid_cancelled',
      'auctionId', v_bid.auction_id,
      'highestBid', COALESCE(v_next.bid_amount, 0),
      'highestBidderId', v_next.member_id,
      'bidCount', v_new_count,
      'cancelledMemberId', v_bid.member_id,
      'ts', now()
    ));
  END IF;
END;
$$;


ALTER FUNCTION "public"."cancel_bid"("p_bid_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."check_and_announce_spawns"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  srv RECORD;
  boss RECORD;
  next_spawn TIMESTAMPTZ;
  mins_left INT;
  notify_msg TEXT;
  req_id BIGINT;
  body JSONB;
BEGIN
  -- Clean up old notifications for spawns that have passed
  DELETE FROM discord_notifications WHERE spawn_time < NOW();
  -- Loop through all servers that have a Discord webhook configured
  FOR srv IN
    SELECT id, discord_webhook_url
    FROM servers
    WHERE discord_webhook_url IS NOT NULL
      AND discord_webhook_url != ''
  LOOP
    -- For each boss in this server with fixed_hours spawn type
    FOR boss IN
      SELECT b.id, b.name, b.respawn_hours,
             (SELECT MAX(dr.death_time)
              FROM death_records dr
              WHERE dr.boss_id = b.id
                AND dr.server_id = srv.id) AS last_death
      FROM bosses b
      WHERE b.server_id = srv.id
        AND b.spawn_type = 'fixed_hours'
        AND b.respawn_hours IS NOT NULL
    LOOP
      -- Skip bosses that have never been killed
      IF boss.last_death IS NULL THEN
        CONTINUE;
      END IF;
      next_spawn := boss.last_death + (boss.respawn_hours * INTERVAL '1 hour');
      mins_left := EXTRACT(EPOCH FROM (next_spawn - NOW()))::INT / 60;
      -- Only notify if spawning in the next 5 minutes
      IF mins_left < 0 OR mins_left > 5 THEN
        CONTINUE;
      END IF;
      -- Skip if we already notified for this boss's current spawn cycle on this server
      IF EXISTS (
        SELECT 1 FROM discord_notifications
        WHERE boss_id = boss.id
          AND server_id = srv.id
      ) THEN
        CONTINUE;
      END IF;
      notify_msg := '@everyone ?????????????? **' || boss.name || '** spawning in ' ||
        mins_left || ' min at ' || to_char(next_spawn, 'HH12:MI AM') || '!';
      body := jsonb_build_object(
        'content', notify_msg,
        'username', 'RaidScout'
      );
      -- Send the Discord webhook via pg_net
      SELECT net.http_post(
        url := srv.discord_webhook_url,
        body := body,
        headers := '{"Content-Type": "application/json"}'::jsonb,
        timeout_milliseconds := 5000
      ) INTO req_id;
      -- Record that we sent this notification
      INSERT INTO discord_notifications (boss_id, spawn_time, server_id)
      VALUES (boss.id, next_spawn, srv.id)
      ON CONFLICT (boss_id, spawn_time, server_id) DO NOTHING;
    END LOOP;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."check_and_announce_spawns"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."check_impending_spawns"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  srv RECORD;
  boss RECORD;
  next_spawn TIMESTAMPTZ;
  mins_left INT;
  body JSONB;
  req_id BIGINT;
  tz TEXT;
BEGIN
  FOR srv IN
    SELECT id, name, discord_webhook_url, COALESCE(timezone, 'Asia/Manila') AS timezone
    FROM servers
    WHERE discord_webhook_url IS NOT NULL AND discord_webhook_url != ''
  LOOP
    tz := srv.timezone;
    FOR boss IN
      SELECT b.id, b.name, b.respawn_hours,
        (SELECT MAX(dr.death_time) FROM death_records dr WHERE dr.boss_id = b.id) AS last_death
      FROM bosses b
      WHERE b.server_id = srv.id
        AND b.spawn_type = 'fixed_hours'
        AND b.respawn_hours IS NOT NULL
    LOOP
      IF boss.last_death IS NULL THEN CONTINUE; END IF;
      next_spawn := boss.last_death + (boss.respawn_hours * INTERVAL '1 hour');
      -- Compare in server's local timezone
      mins_left := EXTRACT(EPOCH FROM (next_spawn AT TIME ZONE tz - (now() AT TIME ZONE tz)))::INT / 60;
      IF mins_left < 0 OR mins_left > 5 THEN CONTINUE; END IF;
      IF EXISTS (
        SELECT 1 FROM spawn_notifications
        WHERE server_id = srv.id AND boss_id = boss.id AND spawn_time = next_spawn
      ) THEN CONTINUE; END IF;
      body := jsonb_build_object(
        'server_id', srv.id,
        'event', 'boss_spawned',
        'boss_name', boss.name,
        'spawn_time', to_char(next_spawn AT TIME ZONE tz, 'HH12:MI AM')
      );
      SELECT net.http_post(
        url := 'https://oeugehqgpodzhagomeex.supabase.co/functions/v1/discord-notify',
        body := body,
        headers := '{"Content-Type": "application/json"}'::jsonb,
        timeout_milliseconds := 5000
      ) INTO req_id;
      INSERT INTO spawn_notifications (server_id, boss_id, spawn_time)
      VALUES (srv.id, boss.id, next_spawn);
    END LOOP;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."check_impending_spawns"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."checkin_with_code"("p_code" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_code     TEXT := upper(regexp_replace(COALESCE(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_session  RECORD;
  v_member   RECORD;
  v_boss     TEXT;
  v_death_at TIMESTAMPTZ;
  v_inserted INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in required';
  END IF;

  IF (SELECT count(*) FROM public.checkin_failures f
      WHERE f.user_id = v_uid AND f.created_at > now() - interval '10 minutes') >= 10 THEN
    RETURN jsonb_build_object('status', 'too_many_tries');
  END IF;

  SELECT cs.id, cs.server_id, cs.death_record_id INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  IF v_session.id IS NULL THEN
    INSERT INTO public.checkin_failures (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('status', 'invalid_code');
  END IF;

  -- the caller's claimed character on that server (active ones first)
  SELECT m.id, m.name INTO v_member
  FROM public.members m
  WHERE m.server_id = v_session.server_id AND m.user_id = v_uid
  ORDER BY m.is_active DESC NULLS LAST, m.created_at
  LIMIT 1;

  IF v_member.id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_linked');
  END IF;

  SELECT b.name, dr.death_time INTO v_boss, v_death_at
  FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id
  WHERE dr.id = v_session.death_record_id;

  INSERT INTO public.attendance_records (death_record_id, member_id, server_id, checkin_session_id)
  VALUES (v_session.death_record_id, v_member.id, v_session.server_id, v_session.id)
  ON CONFLICT (death_record_id, member_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted = 0 THEN
    RETURN jsonb_build_object('status', 'already', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at);
  END IF;

  -- DKP for this kill (idempotent: only members without an earn_kill row get one)
  PERFORM public.award_dkp_on_kill(v_session.death_record_id);

  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
  VALUES (v_uid, 'attendance_checkin', 'attendance', v_session.death_record_id::TEXT,
          jsonb_build_object('member_name', v_member.name, 'boss_name', v_boss, 'death_time', v_death_at),
          v_session.server_id);

  RETURN jsonb_build_object('status', 'ok', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at);
END;
$$;


ALTER FUNCTION "public"."checkin_with_code"("p_code" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."clear_distributed_for_auction"("p_auction_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID;
BEGIN
  SELECT server_id INTO v_server_id FROM public.dkp_auctions WHERE id = p_auction_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.server_members
    WHERE user_id = auth.uid() AND server_id = v_server_id AND role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Staff access required';
  END IF;

  DELETE FROM public.dkp_distributed WHERE auction_id = p_auction_id;
END;
$$;


ALTER FUNCTION "public"."clear_distributed_for_auction"("p_auction_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."close_checkin"("p_death_record_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);
  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL;
END;
$$;


ALTER FUNCTION "public"."close_checkin"("p_death_record_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_custom_activity"("p_server_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb" DEFAULT NULL::"jsonb", "p_points_per_participant" integer DEFAULT 1, "p_party_size" integer DEFAULT NULL::integer, "p_category" "text" DEFAULT NULL::"text", "p_tags" "text"[] DEFAULT '{}'::"text"[], "p_duration_minutes" integer DEFAULT NULL::integer, "p_image_url" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE v_id UUID;
BEGIN
  PERFORM public.assert_server_staff(p_server_id);
  INSERT INTO public.activities (
    server_id, template_id, name, schedule_type, schedule,
    points_per_participant, party_size, is_enabled, is_custom,
    category, tags, duration_minutes, image_url
  )
  VALUES (
    p_server_id, NULL, p_name, p_schedule_type, p_schedule,
    p_points_per_participant, p_party_size, true, true,
    p_category, p_tags, p_duration_minutes, p_image_url
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;


ALTER FUNCTION "public"."create_custom_activity"("p_server_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb", "p_points_per_participant" integer, "p_party_size" integer, "p_category" "text", "p_tags" "text"[], "p_duration_minutes" integer, "p_image_url" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_custom_boss"("p_server_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" integer DEFAULT NULL::integer, "p_schedule" "jsonb" DEFAULT NULL::"jsonb", "p_is_recurring" boolean DEFAULT true, "p_boss_points" integer DEFAULT 1, "p_category" "text" DEFAULT NULL::"text", "p_tags" "text"[] DEFAULT '{}'::"text"[], "p_image_url" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE v_id UUID; v_pts INTEGER;
BEGIN
  PERFORM public.assert_server_staff(p_server_id);
  v_pts := COALESCE(p_boss_points, 1);
  INSERT INTO public.bosses (server_id, template_id, name, spawn_type, respawn_hours, schedule, is_recurring, is_enabled, is_custom, boss_points, points, category, tags, image_url)
  VALUES (p_server_id, NULL, p_name, p_spawn_type, p_respawn_hours, p_schedule, p_is_recurring, true, true, v_pts, v_pts, p_category, p_tags, p_image_url)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;


ALTER FUNCTION "public"."create_custom_boss"("p_server_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" integer, "p_schedule" "jsonb", "p_is_recurring" boolean, "p_boss_points" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_moderator_permissions"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  IF NEW.role = 'moderator' THEN
    INSERT INTO public.moderator_permissions (server_id, user_id)
    VALUES (NEW.server_id, NEW.user_id)
    ON CONFLICT (server_id, user_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."create_moderator_permissions"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_server_with_bosses"("p_name" "text", "p_game_id" "uuid", "p_seed" boolean DEFAULT true, "p_guild_name" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_server_id UUID;
  v_user_id UUID;
  v_count INTEGER;
  v_guild_id UUID;
  v_guild_count INTEGER;
BEGIN
  v_user_id := auth.uid();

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
$$;


ALTER FUNCTION "public"."create_server_with_bosses"("p_name" "text", "p_game_id" "uuid", "p_seed" boolean, "p_guild_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_static_party"("p_server_id" "uuid", "p_name" "text", "p_guild_id" "uuid" DEFAULT NULL::"uuid", "p_boss_id" "uuid" DEFAULT NULL::"uuid", "p_activity_id" "uuid" DEFAULT NULL::"uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE v_id UUID;
BEGIN
  PERFORM public.assert_server_staff(p_server_id);
  INSERT INTO public.static_parties (server_id, guild_id, name, boss_id, activity_id)
  VALUES (p_server_id, p_guild_id, p_name, p_boss_id, p_activity_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;


ALTER FUNCTION "public"."create_static_party"("p_server_id" "uuid", "p_name" "text", "p_guild_id" "uuid", "p_boss_id" "uuid", "p_activity_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."credit_late_attendance"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id   UUID;
  v_tz          TEXT;
  v_server_created_at TIMESTAMPTZ;
  v_cutoff      TIMESTAMPTZ;
  v_death_time  TIMESTAMPTZ;
  v_boss_id     UUID;
  v_boss_name   TEXT;
  v_guild_id    UUID;
  v_guild_name  TEXT;
  v_points      NUMERIC;
BEGIN
  SELECT dr.death_time, dr.boss_id, COALESCE(NEW.server_id, dr.server_id)
  INTO v_death_time, v_boss_id, v_server_id
  FROM public.death_records dr WHERE dr.id = NEW.death_record_id;

  IF v_death_time IS NULL OR v_server_id IS NULL THEN RETURN NEW; END IF;

  SELECT m.guild_id INTO v_guild_id FROM public.members m WHERE m.id = NEW.member_id;
  SELECT g.name INTO v_guild_name FROM public.guilds g WHERE g.id = v_guild_id;

  SELECT COALESCE(s.timezone, 'UTC'), s.created_at
  INTO v_tz, v_server_created_at
  FROM public.servers s WHERE s.id = v_server_id;

  SELECT COALESCE(
    (SELECT a.value::timestamptz FROM public.app_settings a
      WHERE a.server_id = v_server_id
        AND a.key = 'leaderboard_reset_at:' || v_guild_name),
    v_server_created_at
  ) INTO v_cutoff;

  -- Not late: the kill is inside the open period and already scores normally.
  IF v_cutoff IS NULL OR v_death_time >= v_cutoff THEN RETURN NEW; END IF;

  SELECT
    COALESCE(bg.points, b.boss_points, 0) * COALESCE((
      SELECT MAX((pr.config->>'multiplier')::numeric) FROM public.point_rules pr
      WHERE pr.guild_id = v_guild_id AND pr.rule_type = 'time_multiplier' AND pr.enabled = true
        AND (((pr.config->>'start_hour')::int <= (pr.config->>'end_hour')::int
              AND EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
              AND EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) <  (pr.config->>'end_hour')::int)
          OR ((pr.config->>'start_hour')::int > (pr.config->>'end_hour')::int
              AND (EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
                OR EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) <  (pr.config->>'end_hour')::int)))
    ), 1),
    b.name
  INTO v_points, v_boss_name
  FROM public.bosses b
  LEFT JOIN (
    SELECT DISTINCT ON (boss_id, guild_id) boss_id, guild_id, points
    FROM public.boss_guilds WHERE points IS NOT NULL
    ORDER BY boss_id, guild_id, points DESC
  ) bg ON bg.boss_id = b.id AND bg.guild_id = v_guild_id
  WHERE b.id = v_boss_id;

  IF v_points IS NULL OR round(v_points) = 0 THEN RETURN NEW; END IF;

  -- created_at defaults to now(), so the credit lands on the current period.
  INSERT INTO public.point_adjustments
    (member_id, server_id, points, reason, adjusted_by, attendance_record_id)
  VALUES (
    NEW.member_id, v_server_id, round(v_points)::int,
    'Late attendance — ' || COALESCE(v_boss_name, 'boss kill') || ', killed ' ||
      to_char(v_death_time AT TIME ZONE v_tz, 'Mon DD HH12:MI AM'),
    auth.uid(), NEW.id
  )
  ON CONFLICT (attendance_record_id) WHERE attendance_record_id IS NOT NULL DO NOTHING;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."credit_late_attendance"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_auction"("p_auction_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID;
  v_item_id UUID;
  v_bid_ids UUID[];
  v_active_count INTEGER;
BEGIN
  SELECT server_id, item_id INTO v_server_id, v_item_id
  FROM public.dkp_auctions WHERE id = p_auction_id;

  IF NOT FOUND THEN RETURN; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.server_members
    WHERE user_id = auth.uid() AND server_id = v_server_id AND role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Staff access required';
  END IF;

  -- Scope every delete to this auction only.
  SELECT array_agg(id) INTO v_bid_ids FROM public.dkp_bids WHERE auction_id = p_auction_id;

  IF v_bid_ids IS NOT NULL THEN
    DELETE FROM public.dkp_transactions
    WHERE reference_type = 'bid' AND reference_id = ANY(v_bid_ids);
  END IF;

  DELETE FROM public.dkp_bids WHERE auction_id = p_auction_id;
  DELETE FROM public.dkp_distributed WHERE auction_id = p_auction_id;
  DELETE FROM public.dkp_auctions WHERE id = p_auction_id;

  -- Clear the item's bid flag only if it has no other active auctions.
  SELECT count(*) INTO v_active_count
  FROM public.dkp_auctions WHERE item_id = v_item_id AND status = 'active';

  IF v_active_count = 0 THEN
    UPDATE public.items SET is_up_for_bid = false, bid_end_time = NULL WHERE id = v_item_id;
  END IF;
END;
$$;


ALTER FUNCTION "public"."delete_auction"("p_auction_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_leaderboard_snapshot"("p_snapshot_id" "uuid", "p_server_id" "uuid", "p_period" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_reset_key TEXT;
  v_prev_reset TIMESTAMPTZ;
  v_snap_finalized TIMESTAMPTZ;
BEGIN
  PERFORM public.assert_server_staff(p_server_id);

  SELECT finalized_at INTO v_snap_finalized
  FROM public.leaderboard_snapshots
  WHERE id = p_snapshot_id;

  IF NOT FOUND THEN RETURN; END IF;

  v_reset_key := CASE WHEN p_period LIKE 'weekly:%'
    THEN 'leaderboard_reset_at:' || replace(p_period, 'weekly:', '')
    ELSE 'leaderboard_reset_at'
  END;

  SELECT finalized_at INTO v_prev_reset
  FROM public.leaderboard_snapshots
  WHERE server_id = p_server_id
    AND period = p_period
    AND finalized_at < v_snap_finalized
  ORDER BY finalized_at DESC
  LIMIT 1;

  DELETE FROM public.leaderboard_snapshots WHERE id = p_snapshot_id;

  IF v_prev_reset IS NOT NULL THEN
    INSERT INTO public.app_settings (key, value, server_id)
    VALUES (v_reset_key, v_prev_reset::text, p_server_id)
    ON CONFLICT (key, server_id) DO UPDATE SET value = EXCLUDED.value;
  ELSE
    DELETE FROM public.app_settings WHERE key = v_reset_key AND server_id = p_server_id;
  END IF;
END;
$$;


ALTER FUNCTION "public"."delete_leaderboard_snapshot"("p_snapshot_id" "uuid", "p_server_id" "uuid", "p_period" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_static_party"("p_party_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM public.assert_server_staff(
    (SELECT sp.server_id FROM public.static_parties sp WHERE sp.id = p_party_id));
  DELETE FROM public.static_parties WHERE id = p_party_id;
END;
$$;


ALTER FUNCTION "public"."delete_static_party"("p_party_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."dkp_broadcast"("p_server_id" "uuid", "p_event" "text", "p_payload" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM realtime.send(p_payload, p_event, 'dkp:' || p_server_id::text, true);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'dkp_broadcast failed for server % event %: %', p_server_id, p_event, SQLERRM;
END;
$$;


ALTER FUNCTION "public"."dkp_broadcast"("p_server_id" "uuid", "p_event" "text", "p_payload" "jsonb") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."death_records" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "boss_id" "uuid" NOT NULL,
    "user_id" "uuid",
    "death_time" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "rally_image_url" "text",
    "is_final" boolean DEFAULT false NOT NULL,
    "server_id" "uuid",
    "owner_guild_id" "uuid",
    "is_initial_spawn" boolean DEFAULT false,
    "display_owner_guild_id" "uuid",
    "party_leader_id" "uuid",
    "party_leaders" "jsonb",
    "scan_results" "jsonb",
    "looted_by" "uuid"
);

ALTER TABLE ONLY "public"."death_records" REPLICA IDENTITY FULL;


ALTER TABLE "public"."death_records" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."edit_death_record_time"("p_death_record_id" "uuid", "p_new_death_time" timestamp with time zone) RETURNS SETOF "public"."death_records"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- Allow authenticated users and viewers to edit
  UPDATE public.death_records 
  SET death_time = p_new_death_time
  WHERE id = p_death_record_id;
  RETURN QUERY SELECT * FROM public.death_records WHERE id = p_death_record_id;
END;
$$;


ALTER FUNCTION "public"."edit_death_record_time"("p_death_record_id" "uuid", "p_new_death_time" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."extend_server_subscription"("p_server_id" "uuid", "p_days" integer) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_sub_end timestamptz;
  v_trial_end timestamptz;
  v_base timestamptz;
BEGIN
  -- IS DISTINCT FROM, not !=: a NULL role (no JWT at all) must fail closed
  -- instead of evaluating to NULL and skipping the RAISE. is_admin() is an
  -- EXISTS, so it is never NULL either. Owners are deliberately excluded --
  -- this function grants paid time.
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Not authorized to extend subscription';
  END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > 366 THEN
    RAISE EXCEPTION 'p_days must be between 1 and 366';
  END IF;

  -- Row lock: two credits for the same server (e.g. the Smart Button call and
  -- the IPN for a different order landing together) must stack, not race.
  -- NO KEY UPDATE, not UPDATE: record_paypal_payment's payments INSERT holds a
  -- KEY SHARE lock on this row (the FK check), which FOR UPDATE would wait on
  -- -- two concurrent credits would deadlock. Only subscription_ends_at changes.
  SELECT subscription_ends_at, trial_ends_at
  INTO v_sub_end, v_trial_end
  FROM public.servers
  WHERE id = p_server_id
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Server not found';
  END IF;

  IF v_sub_end > now() THEN
    v_base := v_sub_end;          -- Active subscription: stack
  ELSIF v_trial_end > now() THEN
    v_base := v_trial_end;        -- Active trial: start from trial end
  ELSE
    v_base := now();              -- Neither active: start now
  END IF;

  UPDATE public.servers
  SET subscription_ends_at = v_base + make_interval(days => p_days)
  WHERE id = p_server_id;
END;
$$;


ALTER FUNCTION "public"."extend_server_subscription"("p_server_id" "uuid", "p_days" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fetch_activity_attendance"("p_activity_instance_id" "uuid") RETURNS TABLE("id" "uuid", "member_id" "uuid")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT aa.id, aa.member_id
  FROM public.activity_attendance aa
  WHERE aa.activity_instance_id = p_activity_instance_id
    AND aa.present = true;
$$;


ALTER FUNCTION "public"."fetch_activity_attendance"("p_activity_instance_id" "uuid") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."items" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid",
    "name" "text" NOT NULL,
    "image_url" "text",
    "description" "text",
    "rarity" "text" DEFAULT 'common'::"text",
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "game" "text",
    "created_by_username" "text",
    "category_id" "uuid",
    "status" "text" DEFAULT 'approved'::"text" NOT NULL,
    "approved_by" "uuid",
    "approved_at" timestamp with time zone,
    "is_up_for_bid" boolean DEFAULT false,
    "dkp_cost" integer,
    "dkp_min_bid" integer DEFAULT 1,
    "bid_end_time" timestamp with time zone,
    "auction_round" integer DEFAULT 1 NOT NULL,
    "dkp_guild_id" "uuid",
    "dkp_quantity" integer DEFAULT 1,
    CONSTRAINT "items_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'approved'::"text", 'rejected'::"text"])))
);


ALTER TABLE "public"."items" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fetch_pending_items"("p_game" "text" DEFAULT NULL::"text") RETURNS SETOF "public"."items"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT * FROM public.items
  WHERE status = 'pending'
    AND (p_game IS NULL OR game = p_game)
  ORDER BY created_at DESC;
$$;


ALTER FUNCTION "public"."fetch_pending_items"("p_game" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fetch_point_adjustments"("p_server_id" "uuid", "p_member_id" "uuid" DEFAULT NULL::"uuid") RETURNS TABLE("id" "uuid", "member_id" "uuid", "member_name" "text", "points" integer, "reason" "text", "adjusted_by_name" "text", "created_at" timestamp with time zone, "kill_time" timestamp with time zone)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT
    pa.id,
    pa.member_id,
    m.name AS member_name,
    pa.points,
    pa.reason,
    CASE WHEN pa.adjusted_by IS NULL AND pa.attendance_record_id IS NOT NULL THEN 'System'
         ELSE COALESCE(ur.raw_user_meta_data->>'name', ur.email, 'Unknown') END AS adjusted_by_name,
    pa.created_at,
    dr.death_time AS kill_time
  FROM public.point_adjustments pa
  JOIN public.members m ON m.id = pa.member_id
  LEFT JOIN auth.users ur ON ur.id = pa.adjusted_by
  LEFT JOIN public.attendance_records ar ON ar.id = pa.attendance_record_id
  LEFT JOIN public.death_records dr ON dr.id = ar.death_record_id
  WHERE pa.server_id = p_server_id
    AND (p_member_id IS NULL OR pa.member_id = p_member_id)
  ORDER BY pa.created_at DESC;
$$;


ALTER FUNCTION "public"."fetch_point_adjustments"("p_server_id" "uuid", "p_member_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fetch_static_parties"("p_server_id" "uuid") RETURNS TABLE("id" "uuid", "name" "text", "guild_id" "uuid", "guild_name" "text", "boss_id" "uuid", "boss_name" "text", "activity_id" "uuid", "activity_name" "text", "member_ids" "uuid"[], "member_names" "text"[])
    LANGUAGE "sql" SECURITY DEFINER
    AS $$
  SELECT
    sp.id, sp.name, sp.guild_id,
    g.name AS guild_name,
    sp.boss_id,
    b.name AS boss_name,
    sp.activity_id,
    a.name AS activity_name,
    COALESCE(array_agg(spm.member_id) FILTER (WHERE spm.member_id IS NOT NULL), '{}') AS member_ids,
    COALESCE(array_agg(m.name) FILTER (WHERE m.name IS NOT NULL), '{}') AS member_names
  FROM public.static_parties sp
  LEFT JOIN public.guilds g ON g.id = sp.guild_id
  LEFT JOIN public.bosses b ON b.id = sp.boss_id
  LEFT JOIN public.activities a ON a.id = sp.activity_id
  LEFT JOIN public.static_party_members spm ON spm.party_id = sp.id
  LEFT JOIN public.members m ON m.id = spm.member_id
  WHERE sp.server_id = p_server_id
  GROUP BY sp.id, sp.name, sp.guild_id, g.name, sp.boss_id, b.name, sp.activity_id, a.name
  ORDER BY sp.name;
$$;


ALTER FUNCTION "public"."fetch_static_parties"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."finalize_weekly_leaderboard"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  reset_at_val TIMESTAMPTZ;
  this_monday TIMESTAMPTZ;
  last_monday TIMESTAMPTZ;
  rankings JSONB;
BEGIN
  SELECT value::TIMESTAMPTZ INTO reset_at_val FROM app_settings WHERE key = 'leaderboard_reset_at';
  this_monday := date_trunc('week', NOW());
  IF reset_at_val >= this_monday THEN RETURN; END IF;
  last_monday := this_monday - INTERVAL '7 days';
  SELECT jsonb_agg(ranked ORDER BY points DESC)
  INTO rankings
  FROM (
    SELECT m.id AS "memberId", m.name AS "memberName", COUNT(ar.id)::int AS points
    FROM members m
    LEFT JOIN attendance_records ar ON ar.member_id = m.id
    WHERE ar.created_at >= COALESCE(reset_at_val, last_monday) OR ar.id IS NULL
    GROUP BY m.id, m.name
  ) ranked;
  INSERT INTO leaderboard_snapshots (finalized_at, period_start, period, rankings)
  VALUES (NOW(), COALESCE(reset_at_val, last_monday), 'weekly', COALESCE(rankings, '[]'::JSONB));
  UPDATE app_settings SET value = this_monday::TEXT, updated_at = NOW()
  WHERE key = 'leaderboard_reset_at';
END;
$$;


ALTER FUNCTION "public"."finalize_weekly_leaderboard"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."find_next_daily_slot"("p_last_time" timestamp with time zone, "p_time_str" "text") RETURNS timestamp with time zone
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  hh INTEGER;
  mm INTEGER;
  result TIMESTAMPTZ;
BEGIN
  hh := split_part(p_time_str, ':', 1)::INTEGER;
  mm := split_part(p_time_str, ':', 2)::INTEGER;
  -- Next day at the specified time
  result := date_trunc('day', p_last_time) + INTERVAL '1 day' + (hh || ' hours')::INTERVAL + (mm || ' minutes')::INTERVAL;
  RETURN result;
END;
$$;


ALTER FUNCTION "public"."find_next_daily_slot"("p_last_time" timestamp with time zone, "p_time_str" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_active_auctions"("p_server_id" "uuid") RETURNS TABLE("item_id" "uuid", "item_name" "text", "image_url" "text", "rarity" "text", "dkp_cost" integer, "bid_end_time" timestamp with time zone, "highest_bid" integer, "bid_count" bigint)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT
    i.id AS item_id,
    i.name AS item_name,
    i.image_url,
    i.rarity,
    i.dkp_cost,
    i.bid_end_time,
    COALESCE(MAX(b.bid_amount), 0) AS highest_bid,
    COUNT(b.id) AS bid_count
  FROM public.items i
  LEFT JOIN public.dkp_bids b ON b.item_id = i.id AND b.status = 'active'
  WHERE i.server_id = p_server_id
    AND i.is_up_for_bid = true
    AND i.bid_end_time > now()
  GROUP BY i.id, i.name, i.image_url, i.rarity, i.dkp_cost, i.bid_end_time
  ORDER BY i.bid_end_time ASC;
$$;


ALTER FUNCTION "public"."get_active_auctions"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_active_bids"("p_server_id" "uuid") RETURNS TABLE("id" "uuid", "item_id" "uuid", "item_name" "text", "auction_id" "uuid", "member_id" "uuid", "member_name" "text", "bid_amount" integer, "status" "text", "created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  -- Require server membership
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = p_server_id AND sm.user_id = auth.uid()
  ) AND NOT EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  RETURN QUERY
  SELECT 
    b.id, b.item_id, i.name AS item_name, b.auction_id,
    b.member_id, m.name AS member_name,
    b.bid_amount, b.status, b.created_at
  FROM public.dkp_bids b
  JOIN public.items i ON i.id = b.item_id
  JOIN public.members m ON m.id = b.member_id
  WHERE b.server_id = p_server_id AND b.status IN ('active', 'lost')
  ORDER BY b.created_at DESC;
END;
$$;


ALTER FUNCTION "public"."get_active_bids"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_admin_user_ids"() RETURNS TABLE("user_id" "uuid")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT ur.user_id FROM public.user_roles ur WHERE ur.role = 'admin';
$$;


ALTER FUNCTION "public"."get_admin_user_ids"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_all_admin_roles"() RETURNS TABLE("user_id" "uuid", "role" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT sm.user_id, sm.role
  FROM public.server_members sm
  WHERE sm.role IN ('owner', 'moderator')
    AND (public.is_admin() OR coalesce(auth.role(), '') = 'service_role');
$$;


ALTER FUNCTION "public"."get_all_admin_roles"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_all_servers_with_counts"() RETURNS TABLE("id" "uuid", "name" "text", "owner_id" "uuid", "created_at" timestamp with time zone, "member_count" bigint, "raid_member_count" bigint, "game_name" "text", "game_icon_url" "text", "subscription_ends_at" timestamp with time zone, "trial_ends_at" timestamp with time zone)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT
    s.id,
    s.name,
    s.owner_id,
    s.created_at,
    (SELECT COUNT(*) FROM public.server_members sm WHERE sm.server_id = s.id) AS member_count,
    (SELECT COUNT(*) FROM public.members m WHERE m.server_id = s.id) AS raid_member_count,
    g.name AS game_name,
    g.icon_url AS game_icon_url,
    s.subscription_ends_at,
    s.trial_ends_at
  FROM public.servers s
  LEFT JOIN public.games g ON g.id = s.game_id
  WHERE s.deleted_at IS NULL
    AND (public.is_admin() OR coalesce(auth.role(), '') = 'service_role')
  ORDER BY s.created_at DESC;
$$;


ALTER FUNCTION "public"."get_all_servers_with_counts"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_all_users"() RETURNS TABLE("user_id" "uuid", "email" "text", "email_confirmed_at" timestamp with time zone, "role" "text", "created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT public.is_admin() AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT
    au.id AS user_id,
    au.email::text,
    au.email_confirmed_at,
    COALESCE(ur.role, 'member') AS role,
    au.created_at
  FROM auth.users au
  LEFT JOIN public.user_roles ur ON ur.user_id = au.id
  ORDER BY au.created_at DESC;
END;
$$;


ALTER FUNCTION "public"."get_all_users"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_analytics"("since" "text", "s_id" "uuid" DEFAULT NULL::"uuid", "guild_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  result JSONB;
  death_filter TEXT := '';
BEGIN
  IF guild_id IS NOT NULL THEN
    death_filter := format(
      'AND dr.id IN (SELECT DISTINCT ar.death_record_id FROM public.attendance_records ar JOIN public.members m ON m.id = ar.member_id WHERE m.guild_id = %L)',
      guild_id
    );
  END IF;
  EXECUTE format('
    WITH filtered_deaths AS (
      SELECT dr.id, dr.death_time, dr.boss_id
      FROM public.death_records dr
      WHERE dr.death_time >= %L::timestamptz
        AND (%L::uuid IS NULL OR dr.server_id = %L::uuid)
        %s
    ),
    stats AS (
      SELECT
        COUNT(fd.id) AS total_kills,
        COUNT(ar.id) AS total_attendance,
        COUNT(DISTINCT ar.member_id) AS active_members
      FROM filtered_deaths fd
      LEFT JOIN public.attendance_records ar ON ar.death_record_id = fd.id
    ),
    kills_by_week AS (
      SELECT
        to_char(date_trunc(''week'', fd.death_time), ''Mon DD'') AS week_label,
        COUNT(*)::int AS count
      FROM filtered_deaths fd
      GROUP BY date_trunc(''week'', fd.death_time)
      ORDER BY date_trunc(''week'', fd.death_time) DESC
      LIMIT 12
    ),
    top_bosses AS (
      SELECT b.name, COUNT(*)::int AS kills
      FROM filtered_deaths fd
      JOIN public.bosses b ON b.id = fd.boss_id
      GROUP BY b.name
      ORDER BY kills DESC
      LIMIT 10
    ),
    top_hunters AS (
      SELECT m.name, COUNT(*)::int AS attended
      FROM filtered_deaths fd
      JOIN public.attendance_records ar ON ar.death_record_id = fd.id
      JOIN public.members m ON m.id = ar.member_id
      GROUP BY m.name
      ORDER BY attended DESC
      LIMIT 50
    ),
    kills_by_day AS (
      SELECT
        trim(to_char(fd.death_time, ''Day'')) AS day,
        COUNT(*)::int AS count
      FROM filtered_deaths fd
      GROUP BY date_part(''dow'', fd.death_time), to_char(fd.death_time, ''Day'')
      ORDER BY date_part(''dow'', fd.death_time)
    )
    SELECT jsonb_build_object(
      ''total_kills'', COALESCE((SELECT total_kills FROM stats), 0),
      ''total_attendance'', COALESCE((SELECT total_attendance FROM stats), 0),
      ''active_members'', COALESCE((SELECT active_members FROM stats), 0),
      ''kills_by_week'', COALESCE((SELECT jsonb_agg(row_to_json(kills_by_week.*)) FROM kills_by_week), ''[]''::jsonb),
      ''top_bosses'', COALESCE((SELECT jsonb_agg(row_to_json(top_bosses.*)) FROM top_bosses), ''[]''::jsonb),
      ''top_hunters'', COALESCE((SELECT jsonb_agg(row_to_json(top_hunters.*)) FROM top_hunters), ''[]''::jsonb),
      ''kills_by_day'', COALESCE((SELECT jsonb_agg(row_to_json(kills_by_day.*)) FROM kills_by_day), ''[]''::jsonb)
    )
  ', since, s_id, s_id, death_filter) INTO result;
  RETURN result;
END;
$$;


ALTER FUNCTION "public"."get_analytics"("since" "text", "s_id" "uuid", "guild_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_auction_bids"("p_auction_id" "uuid", "p_limit" integer DEFAULT 100, "p_before" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("id" "uuid", "item_id" "uuid", "item_name" "text", "auction_id" "uuid", "member_id" "uuid", "member_name" "text", "bid_amount" integer, "status" "text", "created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID;
BEGIN
  SELECT a.server_id INTO v_server_id FROM public.dkp_auctions a WHERE a.id = p_auction_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Auction not found'; END IF;

  -- Same gate as get_active_bids: server membership or admin.
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = v_server_id AND sm.user_id = (SELECT auth.uid())
  ) AND NOT EXISTS (
    SELECT 1 FROM public.user_roles ur WHERE ur.user_id = (SELECT auth.uid()) AND ur.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  RETURN QUERY
  SELECT b.id, b.item_id, i.name, b.auction_id, b.member_id, m.name,
         b.bid_amount, b.status, b.created_at
  FROM public.dkp_bids b
  JOIN public.items i ON i.id = b.item_id
  JOIN public.members m ON m.id = b.member_id
  WHERE b.auction_id = p_auction_id
    AND b.status IN ('active', 'lost', 'won')
    AND (p_before IS NULL OR b.created_at < p_before)
  ORDER BY b.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
END;
$$;


ALTER FUNCTION "public"."get_auction_bids"("p_auction_id" "uuid", "p_limit" integer, "p_before" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_audit_log"("p_server_id" "uuid" DEFAULT NULL::"uuid", "p_limit" integer DEFAULT 200, "p_cursor" bigint DEFAULT NULL::bigint, "p_action_filter" "text" DEFAULT NULL::"text", "p_since" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_until" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("id" bigint, "actor_id" "uuid", "actor_email" "text", "action" "text", "target_type" "text", "target_id" "text", "details" "jsonb", "server_id" "uuid", "viewer_key" "text", "created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  -- Authorization: admin sees all, owner/mod sees their server, others see nothing
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin'
  ) THEN
    IF p_server_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.server_members sm
      WHERE sm.server_id = p_server_id
        AND sm.user_id = auth.uid()
        AND sm.role IN ('owner', 'moderator')
    ) THEN
      -- Authorized: owner/moderator of the requested server
      NULL;
    ELSE
      -- Not authorized: return empty set
      RETURN;
    END IF;
  END IF;

  RETURN QUERY
    SELECT
      a.id,
      a.actor_id,
      public.get_user_email(a.actor_id) AS actor_email,
      a.action,
      a.target_type,
      a.target_id,
      a.details,
      a.server_id,
      a.viewer_key,
      a.created_at
    FROM public.admin_audit_log a
    WHERE (p_server_id IS NULL OR a.server_id = p_server_id)
      AND (p_cursor IS NULL OR a.id < p_cursor)
      AND (p_action_filter IS NULL OR a.action = p_action_filter)
      AND (p_since IS NULL OR a.created_at >= p_since)
      AND (p_until IS NULL OR a.created_at <= p_until)
    ORDER BY a.id DESC
    LIMIT p_limit;
END;
$$;


ALTER FUNCTION "public"."get_audit_log"("p_server_id" "uuid", "p_limit" integer, "p_cursor" bigint, "p_action_filter" "text", "p_since" timestamp with time zone, "p_until" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_boss_owner_guild"("b_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  kill_count INT;
  guild_count INT;
  next_guild UUID;
  spawn_dow INT;
  last_owner UUID;
  last_order INT;
  max_order INT;
  last_death TIMESTAMPTZ;
  spawn_time TIMESTAMPTZ;
  respawn_h INT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM boss_guilds WHERE boss_id = b_id) THEN
    RETURN NULL;
  END IF;
  -- Schedule mode: guild based on boss's SPAWN day of week
  IF EXISTS (SELECT 1 FROM boss_guilds WHERE boss_id = b_id AND mode = 'schedule') THEN
    SELECT b.respawn_hours, dr.death_time INTO respawn_h, last_death
    FROM bosses b
    LEFT JOIN LATERAL (
      SELECT death_time FROM death_records
      WHERE boss_id = b.id ORDER BY death_time DESC LIMIT 1
    ) dr ON true
    WHERE b.id = b_id;
    IF last_death IS NULL THEN
      spawn_time := now();
    ELSE
      spawn_time := last_death + (COALESCE(respawn_h, 0) * INTERVAL '1 hour');
    END IF;
    spawn_dow := EXTRACT(DOW FROM spawn_time)::INT;
    SELECT guild_id INTO next_guild
    FROM boss_guilds
    WHERE boss_id = b_id AND day_of_week = spawn_dow
    LIMIT 1;
    RETURN next_guild;
  END IF;
  -- Daily mode: advance guild only when spawn crosses into a new day
  IF EXISTS (SELECT 1 FROM boss_guilds WHERE boss_id = b_id AND mode = 'daily') THEN
    SELECT dr.death_time, dr.owner_guild_id INTO last_death, last_owner
    FROM death_records dr WHERE dr.boss_id = b_id
    ORDER BY dr.death_time DESC LIMIT 1;
    IF last_owner IS NULL THEN
      SELECT guild_id INTO next_guild
      FROM boss_guilds WHERE boss_id = b_id AND mode = 'daily'
      ORDER BY sort_order LIMIT 1;
      RETURN next_guild;
    END IF;
    SELECT b.respawn_hours INTO respawn_h FROM bosses b WHERE b.id = b_id;
    spawn_time := last_death + (COALESCE(respawn_h, 0) * INTERVAL '1 hour');
    IF last_death::DATE = spawn_time::DATE THEN
      RETURN last_owner;
    END IF;
    SELECT sort_order INTO last_order
    FROM boss_guilds
    WHERE boss_id = b_id AND guild_id = last_owner AND mode = 'daily'
    ORDER BY sort_order DESC LIMIT 1;
    SELECT MAX(sort_order) INTO max_order
    FROM boss_guilds WHERE boss_id = b_id AND mode = 'daily';
    SELECT guild_id INTO next_guild
    FROM boss_guilds
    WHERE boss_id = b_id AND mode = 'daily' AND sort_order = (last_order % max_order) + 1;
    RETURN next_guild;
  END IF;
  -- Rotation mode: advance by number of kills
  SELECT COUNT(*) INTO kill_count FROM death_records WHERE boss_id = b_id;
  SELECT COUNT(*) INTO guild_count FROM boss_guilds WHERE boss_id = b_id AND sort_order IS NOT NULL;
  SELECT guild_id INTO next_guild
  FROM boss_guilds
  WHERE boss_id = b_id AND sort_order IS NOT NULL
  ORDER BY sort_order
  LIMIT 1 OFFSET (kill_count % guild_count);
  RETURN next_guild;
END;
$$;


ALTER FUNCTION "public"."get_boss_owner_guild"("b_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_checkin_status"("p_death_record_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID;
  v_session   RECORD;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);

  SELECT cs.id, cs.code, cs.expires_at INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'code', v_session.code,
    'expires_at', v_session.expires_at,
    'server_time', now(),
    'attendees', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'member_id', m.id,
               'name', m.name,
               'by_code', ar.checkin_session_id IS NOT NULL,
               'at', ar.created_at)
             ORDER BY ar.created_at DESC)
      FROM public.attendance_records ar
      JOIN public.members m ON m.id = ar.member_id
      WHERE ar.death_record_id = p_death_record_id
    ), '[]'::jsonb)
  );
END;
$$;


ALTER FUNCTION "public"."get_checkin_status"("p_death_record_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_cron_test_status"() RETURNS json
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  status_row record;
  result json;
BEGIN
  SELECT last_run, active INTO status_row FROM public.test_cron_status WHERE id = 1;
  SELECT json_build_object(
    'active', COALESCE(status_row.active, false),
    'last_run', COALESCE(to_char(status_row.last_run AT TIME ZONE 'Asia/Manila', 'Mon DD, YYYY HH24:MI:SS'), 'Never'),
    'servers', COALESCE((
      SELECT json_agg(srv) FROM (
        SELECT s.name, COUNT(dr.id)::int as kills
        FROM public.servers s
        LEFT JOIN public.death_records dr ON dr.server_id = s.id
        WHERE s.deleted_at IS NULL AND lower(s.name) LIKE '%test%'
        GROUP BY s.id, s.name
        ORDER BY kills DESC
      ) srv
    ), '[]'::json),
    'total_kills', COALESCE((
      SELECT COUNT(*)::int FROM public.death_records dr
      JOIN public.servers s ON s.id = dr.server_id
      WHERE s.deleted_at IS NULL AND lower(s.name) LIKE '%test%'
    ), 0)
  ) INTO result;
  RETURN result;
END;
$$;


ALTER FUNCTION "public"."get_cron_test_status"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_database_stats"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  result JSONB;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Access denied: admin only';
  END IF;
  SELECT jsonb_build_object(
    'db_size', pg_size_pretty(pg_database_size(current_database())),
    'table_stats', (
      SELECT jsonb_agg(jsonb_build_object(
        'table_name', relname,
        'row_estimate', n_live_tup,
        'size', pg_size_pretty(pg_total_relation_size(schemaname || '.' || relname)),
        'size_bytes', pg_total_relation_size(schemaname || '.' || relname)
      ) ORDER BY pg_total_relation_size(schemaname || '.' || relname) DESC)
      FROM pg_stat_user_tables
      WHERE schemaname = 'public'
    ),
    'active_connections', (
      SELECT count(*) FROM pg_stat_activity WHERE state = 'active'
    ),
    'total_connections', (
      SELECT count(*) FROM pg_stat_activity
    ),
    'cache_hit_ratio', (
      SELECT round(
        sum(heap_blks_hit) * 100.0 / nullif(sum(heap_blks_hit) + sum(heap_blks_read), 0), 1
      ) FROM pg_statio_user_tables
    ),
    'timestamp', now()
  ) INTO result;
  RETURN result;
END;
$$;


ALTER FUNCTION "public"."get_database_stats"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_deaths_in_window"("p_server_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("id" "uuid", "boss_id" "uuid", "death_time" timestamp with time zone, "owner_guild_id" "uuid", "display_owner_guild_id" "uuid", "is_initial_spawn" boolean)
    LANGUAGE "sql" SECURITY DEFINER
    AS $$
  SELECT id, boss_id, death_time, owner_guild_id, display_owner_guild_id, is_initial_spawn
  FROM public.death_records
  WHERE server_id = p_server_id
    AND death_time >= p_since
    AND (p_until IS NULL OR death_time <= p_until)
    AND is_initial_spawn = false
  ORDER BY death_time DESC;
$$;


ALTER FUNCTION "public"."get_deaths_in_window"("p_server_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_distributed_status"("p_item_ids" "uuid"[]) RETURNS TABLE("item_id" "uuid", "auction_round" integer, "auction_id" "uuid")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT d.item_id, d.auction_round, d.auction_id
  FROM public.dkp_distributed d
  WHERE d.item_id = ANY(p_item_ids);
$$;


ALTER FUNCTION "public"."get_distributed_status"("p_item_ids" "uuid"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_gear_summary"("p_server_id" "uuid") RETURNS TABLE("member_id" "uuid", "gear_score" integer, "slots_filled" integer, "total_slots" integer, "completion_pct" numeric)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  WITH template AS (
    SELECT slots
    FROM public.gear_templates
    WHERE server_id = p_server_id
    ORDER BY created_at ASC
    LIMIT 1
  ),
  slot_count AS (
    SELECT COALESCE(SUM((jsonb_array_length(cat->'slots'))::int), 0) AS total
    FROM template t,
    jsonb_array_elements(t.slots) cat
  ),
  gear_data AS (
    SELECT
      mg.member_id,
      COUNT(*)::int AS slots_filled,
      COALESCE(SUM(
        CASE WHEN i.rarity = 'legendary' THEN 10
             WHEN i.rarity = 'epic' THEN 5
             WHEN i.rarity = 'rare' THEN 3
             WHEN i.rarity = 'uncommon' THEN 2
             ELSE 1
        END + mg.enhancement_level
      ), 0)::int AS gear_score
    FROM public.member_gear mg
    JOIN public.members m ON m.id = mg.member_id
    LEFT JOIN public.items i ON i.id = mg.catalog_item_id
    WHERE m.server_id = p_server_id
    GROUP BY mg.member_id
  )
  SELECT
    m.id AS member_id,
    COALESCE(gd.gear_score, 0) AS gear_score,
    COALESCE(gd.slots_filled, 0) AS slots_filled,
    sc.total AS total_slots,
    CASE WHEN sc.total > 0
      THEN ROUND(COALESCE(gd.slots_filled, 0)::numeric / sc.total * 100, 1)
      ELSE 0
    END AS completion_pct
  FROM public.members m
  CROSS JOIN slot_count sc
  LEFT JOIN gear_data gd ON gd.member_id = m.id
  WHERE m.server_id = p_server_id;
$$;


ALTER FUNCTION "public"."get_gear_summary"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_guild_weekly_totals"("p_server_id" "uuid", "p_since" timestamp with time zone) RETURNS TABLE("guild_id" "uuid", "total" bigint)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  -- Owned boss kills this week
  SELECT dr.owner_guild_id AS guild_id, COUNT(*)::BIGINT AS total
  FROM public.death_records dr
  WHERE dr.server_id = p_server_id AND dr.death_time >= p_since AND dr.owner_guild_id IS NOT NULL
  GROUP BY dr.owner_guild_id
  UNION ALL
  -- Assisted boss kills: guilds that assist bosses that died this week
  SELECT ba.assistant_guild_id AS guild_id, COUNT(*)::BIGINT AS total
  FROM public.boss_assists ba
  JOIN public.death_records dr ON dr.boss_id = ba.boss_id AND dr.server_id = p_server_id AND dr.death_time >= p_since
  WHERE ba.server_id = p_server_id
  GROUP BY ba.assistant_guild_id
  UNION ALL
  -- Activity instances completed this week
  SELECT ag.guild_id, COUNT(*)::BIGINT AS total
  FROM public.activity_instances ai
  JOIN public.activities a ON a.id = ai.activity_id AND a.server_id = p_server_id
  JOIN public.activity_guilds ag ON ag.activity_id = a.id
  WHERE ai.end_time >= p_since
  GROUP BY ag.guild_id
$$;


ALTER FUNCTION "public"."get_guild_weekly_totals"("p_server_id" "uuid", "p_since" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_infra_metrics"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  result jsonb;
BEGIN
  IF NOT public.is_admin() AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'db_size_bytes', pg_database_size(current_database()),
    'db_size_pretty', pg_size_pretty(pg_database_size(current_database())),
    'table_count', (SELECT count(*) FROM pg_stat_user_tables WHERE schemaname = 'public'),
    'table_counts', (
      SELECT jsonb_object_agg(relname, n_live_tup)
      FROM pg_stat_user_tables
      WHERE schemaname = 'public'
        AND relname IN ('servers', 'members', 'death_records', 'attendance_records', 'spawn_notifications', 'audit_log', 'items', 'bosses')
    ),
    'active_connections', (SELECT count(*) FROM pg_stat_activity WHERE state = 'active'),
    'total_connections', (SELECT count(*) FROM pg_stat_activity)
  ) INTO result;

  RETURN result;
END;
$$;


ALTER FUNCTION "public"."get_infra_metrics"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_item_bids"("p_item_id" "uuid") RETURNS TABLE("id" "uuid", "auction_id" "uuid", "member_name" "text", "bid_amount" integer, "status" "text", "created_at" timestamp with time zone)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT 
    b.id, b.auction_id, m.name AS member_name, b.bid_amount, b.status, b.created_at
  FROM public.dkp_bids b
  JOIN public.members m ON m.id = b.member_id
  WHERE b.item_id = p_item_id
  ORDER BY b.bid_amount DESC;
$$;


ALTER FUNCTION "public"."get_item_bids"("p_item_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_item_distribution_stats"("p_server_id" "uuid") RETURNS TABLE("item_id" "uuid", "item_name" "text", "total_quantity" bigint, "recipient_count" bigint, "last_distributed" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  RETURN QUERY
  SELECT
    d.item_id,
    i.name AS item_name,
    SUM(d.quantity)::BIGINT AS total_quantity,
    COUNT(DISTINCT d.member_id)::BIGINT AS recipient_count,
    MAX(d.distributed_at) AS last_distributed
  FROM public.distributions d
  JOIN public.items i ON i.id = d.item_id
  WHERE d.server_id = p_server_id
  GROUP BY d.item_id, i.name
  ORDER BY total_quantity DESC;
END;
$$;


ALTER FUNCTION "public"."get_item_distribution_stats"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_latest_deaths"("p_server_id" "uuid") RETURNS TABLE("id" "uuid", "boss_id" "uuid", "death_time" timestamp with time zone, "owner_guild_id" "uuid", "display_owner_guild_id" "uuid", "is_initial_spawn" boolean)
    LANGUAGE "sql" SECURITY DEFINER
    AS $$
  SELECT DISTINCT ON (boss_id)
    id, boss_id, death_time, owner_guild_id, display_owner_guild_id, is_initial_spawn
  FROM public.death_records
  WHERE server_id = p_server_id
  ORDER BY boss_id, death_time DESC;
$$;


ALTER FUNCTION "public"."get_latest_deaths"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_leaderboard"("p_server_id" "uuid", "p_since" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_until" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("member_id" "uuid", "member_name" "text", "boss_points" bigint, "activity_points" bigint, "total_points" bigint, "boss_kills" bigint, "activities_attended" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_guild_resets jsonb;
  v_tz text;
  v_server_created_at timestamptz;
BEGIN
  SELECT COALESCE(s.timezone, 'UTC'), s.created_at INTO v_tz, v_server_created_at FROM public.servers s WHERE s.id = p_server_id;

  SELECT COALESCE(jsonb_object_agg(g.id::text, s.value), '{}'::jsonb) INTO v_guild_resets
  FROM public.app_settings s
  JOIN public.guilds g ON g.server_id = s.server_id AND s.key = 'leaderboard_reset_at:' || g.name
  WHERE s.server_id = p_server_id;

  RETURN QUERY
  WITH boss_scores AS (
    SELECT m.id AS mid, m.name AS mname,
      COALESCE(SUM(COALESCE(bg.points, b.boss_points, 0) * COALESCE(
        (SELECT MAX((pr.config->>'multiplier')::numeric) FROM public.point_rules pr
         WHERE pr.guild_id = m.guild_id AND pr.rule_type = 'time_multiplier' AND pr.enabled = true
         AND (((pr.config->>'start_hour')::int <= (pr.config->>'end_hour')::int
               AND EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
               AND EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)
              OR ((pr.config->>'start_hour')::int > (pr.config->>'end_hour')::int
                  AND (EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
                       OR EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)))), 1)), 0) AS bp,
      COUNT(DISTINCT dr.id) AS bk
    FROM public.members m
    LEFT JOIN public.attendance_records ar ON ar.member_id = m.id
    LEFT JOIN public.death_records dr ON dr.id = ar.death_record_id
      AND dr.server_id = p_server_id
      AND dr.death_time >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
        v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
      AND (p_until IS NULL OR dr.death_time <= p_until)
    LEFT JOIN public.bosses b ON b.id = dr.boss_id
    LEFT JOIN (SELECT DISTINCT ON (boss_id, guild_id) boss_id, guild_id, points FROM public.boss_guilds WHERE points IS NOT NULL ORDER BY boss_id, guild_id, points DESC) bg ON bg.boss_id = b.id AND bg.guild_id = m.guild_id
    WHERE m.server_id = p_server_id GROUP BY m.id, m.name
  ),
  activity_scores AS (
    SELECT m.id AS mid,
      COALESCE(SUM(COALESCE(ag.points, a.points_per_participant, 0) * COALESCE(
        (SELECT MAX((pr.config->>'multiplier')::numeric) FROM public.point_rules pr
         WHERE pr.guild_id = m.guild_id AND pr.rule_type = 'time_multiplier' AND pr.enabled = true
         AND (((pr.config->>'start_hour')::int <= (pr.config->>'end_hour')::int
               AND EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
               AND EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)
              OR ((pr.config->>'start_hour')::int > (pr.config->>'end_hour')::int
                  AND (EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
                       OR EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)))), 1)), 0) AS ap,
      COUNT(DISTINCT aa.activity_instance_id) AS aa_count
    FROM public.members m
    LEFT JOIN public.activity_attendance aa ON aa.member_id = m.id AND aa.present = true
    LEFT JOIN public.activity_instances ai ON ai.id = aa.activity_instance_id
      AND ai.end_time >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
        v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
      AND (p_until IS NULL OR ai.end_time <= p_until)
    LEFT JOIN public.activities a ON a.id = ai.activity_id AND a.server_id = p_server_id
    LEFT JOIN (SELECT DISTINCT ON (activity_id, guild_id) activity_id, guild_id, points FROM public.activity_guilds WHERE points IS NOT NULL ORDER BY activity_id, guild_id, points DESC) ag ON ag.activity_id = a.id AND ag.guild_id = m.guild_id
    WHERE m.server_id = p_server_id GROUP BY m.id
  ),
  point_adjustments AS (
    SELECT pa.member_id AS mid, COALESCE(SUM(pa.points), 0) AS adj_pts
    FROM public.point_adjustments pa
    LEFT JOIN public.members m ON m.id = pa.member_id
    WHERE pa.server_id = p_server_id
      AND pa.created_at >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
        v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
      AND (p_until IS NULL OR pa.created_at <= p_until)
      -- A late-attendance credit stands down whenever its own kill is back inside
      -- the window and scoring on its own account.
      AND (pa.attendance_record_id IS NULL OR NOT EXISTS (
        SELECT 1
        FROM public.attendance_records ar2
        JOIN public.death_records dr2 ON dr2.id = ar2.death_record_id
        WHERE ar2.id = pa.attendance_record_id
          AND dr2.server_id = p_server_id
          AND dr2.death_time >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
            v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
          AND (p_until IS NULL OR dr2.death_time <= p_until)
      ))
    GROUP BY pa.member_id
  )
  SELECT bs.mid, bs.mname, bs.bp::bigint, COALESCE(ascores.ap, 0)::bigint,
    (bs.bp + COALESCE(ascores.ap, 0) + COALESCE(pa.adj_pts, 0))::bigint, bs.bk::bigint, COALESCE(ascores.aa_count, 0)::bigint
  FROM boss_scores bs LEFT JOIN activity_scores ascores ON ascores.mid = bs.mid LEFT JOIN point_adjustments pa ON pa.mid = bs.mid
  ORDER BY (bs.bp + COALESCE(ascores.ap, 0) + COALESCE(pa.adj_pts, 0)) DESC;
END;
$$;


ALTER FUNCTION "public"."get_leaderboard"("p_server_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_activity_attendance"("p_member_id" "uuid", "p_limit" integer DEFAULT 5000) RETURNS TABLE("activity_instance_id" "uuid", "created_at" timestamp with time zone, "present" boolean, "end_time" timestamp with time zone, "activity_id" "uuid", "activity_name" "text", "activity_image_url" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT aa.activity_instance_id, aa.created_at, aa.present,
         ai.end_time, ai.activity_id,
         a.name AS activity_name, a.image_url AS activity_image_url
  FROM public.activity_attendance aa
  JOIN public.activity_instances ai ON ai.id = aa.activity_instance_id
  JOIN public.activities a ON a.id = ai.activity_id
  WHERE aa.member_id = p_member_id
  ORDER BY aa.created_at DESC
  LIMIT p_limit
$$;


ALTER FUNCTION "public"."get_member_activity_attendance"("p_member_id" "uuid", "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_attendance_history"("p_member_id" "uuid", "p_limit" integer DEFAULT 5000) RETURNS TABLE("death_record_id" "uuid", "created_at" timestamp with time zone, "death_time" timestamp with time zone, "boss_id" "uuid", "boss_name" "text", "boss_image_url" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT ar.death_record_id, ar.created_at,
         dr.death_time, dr.boss_id,
         b.name AS boss_name, b.image_url AS boss_image_url
  FROM public.attendance_records ar
  JOIN public.death_records dr ON dr.id = ar.death_record_id
  JOIN public.bosses b ON b.id = dr.boss_id
  WHERE ar.member_id = p_member_id
  ORDER BY ar.created_at DESC
  LIMIT p_limit
$$;


ALTER FUNCTION "public"."get_member_attendance_history"("p_member_id" "uuid", "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_bids_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") RETURNS TABLE("id" "uuid", "item_name" "text", "bid_amount" integer, "status" "text", "created_at" timestamp with time zone)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT 
    b.id, i.name AS item_name, b.bid_amount, b.status, b.created_at
  FROM public.dkp_bids b
  JOIN public.members m ON m.id = b.member_id
  JOIN public.items i ON i.id = b.item_id
  WHERE m.discord_user_id = p_discord_user_id AND b.server_id = p_server_id AND b.status = 'active'
  ORDER BY b.created_at DESC;
$$;


ALTER FUNCTION "public"."get_member_bids_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_classes"("p_server_id" "uuid") RETURNS "text"[]
    LANGUAGE "sql" SECURITY DEFINER
    AS $$
  SELECT COALESCE(
    ARRAY(SELECT jsonb_array_elements_text((value::jsonb)->'classes')),
    ARRAY[]::TEXT[]
  ) FROM public.app_settings
  WHERE server_id = p_server_id AND key = 'member_classes';
$$;


ALTER FUNCTION "public"."get_member_classes"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_cp_growth"("p_member_id" "uuid", "p_days" integer DEFAULT 7) RETURNS TABLE("growth" integer, "first_cp" integer, "latest_cp" integer, "update_count" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  RETURN QUERY
  WITH latest AS (
    SELECT new_cp FROM public.cp_updates
    WHERE member_id = p_member_id AND status = 'approved'
    ORDER BY submitted_at DESC LIMIT 1
  ),
  baseline AS (
    SELECT new_cp FROM public.cp_updates
    WHERE member_id = p_member_id AND status = 'approved'
      AND submitted_at <= (NOW() - (p_days || ' days')::INTERVAL)
    ORDER BY submitted_at DESC LIMIT 1
  ),
  cnt AS (
    SELECT COUNT(*)::BIGINT FROM public.cp_updates
    WHERE member_id = p_member_id AND status = 'approved'
      AND submitted_at >= (NOW() - (p_days || ' days')::INTERVAL)
  )
  SELECT
    COALESCE((SELECT new_cp FROM latest), 0) - COALESCE((SELECT new_cp FROM baseline), (SELECT new_cp FROM latest), 0),
    (SELECT new_cp FROM baseline),
    (SELECT new_cp FROM latest),
    (SELECT * FROM cnt);
END;
$$;


ALTER FUNCTION "public"."get_member_cp_growth"("p_member_id" "uuid", "p_days" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid") RETURNS TABLE("balance" bigint, "earned_total" bigint, "spent_total" bigint)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT COALESCE(SUM(amount), 0)::BIGINT AS balance,
    COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0)::BIGINT AS earned_total,
    COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0)::BIGINT AS spent_total
  FROM public.dkp_transactions WHERE member_id = p_member_id AND server_id = p_server_id;
$$;


ALTER FUNCTION "public"."get_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_dkp_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") RETURNS TABLE("balance" bigint, "earned_this_week" bigint, "spent_this_week" bigint)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT 
    COALESCE(SUM(dt.amount), 0)::BIGINT AS balance,
    COALESCE(SUM(CASE WHEN dt.amount > 0 AND dt.created_at > now() - INTERVAL '7 days' THEN dt.amount ELSE 0 END), 0)::BIGINT AS earned_this_week,
    COALESCE(SUM(CASE WHEN dt.amount < 0 AND dt.created_at > now() - INTERVAL '7 days' THEN -dt.amount ELSE 0 END), 0)::BIGINT AS spent_this_week
  FROM public.members m
  LEFT JOIN public.dkp_transactions dt ON dt.member_id = m.id AND dt.server_id = p_server_id
  WHERE m.discord_user_id = p_discord_user_id AND m.server_id = p_server_id
  GROUP BY m.id;
$$;


ALTER FUNCTION "public"."get_member_dkp_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_dkp_history"("p_member_id" "uuid", "p_server_id" "uuid", "p_limit" integer DEFAULT 20, "p_cursor" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("id" "uuid", "amount" integer, "type" "text", "reason" "text", "created_at" timestamp with time zone, "boss_name" "text", "death_time" timestamp with time zone, "guild_name" "text", "item_name" "text", "item_rarity" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT dt.id, dt.amount, dt.type, dt.reason, dt.created_at,
    b.name AS boss_name, dr.death_time, g.name AS guild_name, i.name AS item_name, i.rarity AS item_rarity
  FROM public.dkp_transactions dt
  LEFT JOIN public.death_records dr ON dr.id = dt.reference_id AND dt.reference_type = 'death_record'
  LEFT JOIN public.bosses b ON b.id = dr.boss_id
  LEFT JOIN public.guilds g ON g.id = COALESCE(dr.display_owner_guild_id, dr.owner_guild_id)
  LEFT JOIN public.dkp_bids db ON db.id = dt.reference_id AND dt.reference_type = 'bid'
  LEFT JOIN public.items i ON i.id = db.item_id
  WHERE dt.member_id = p_member_id AND dt.server_id = p_server_id
    AND (p_cursor IS NULL OR dt.created_at < p_cursor)
  ORDER BY dt.created_at DESC LIMIT p_limit;
$$;


ALTER FUNCTION "public"."get_member_dkp_history"("p_member_id" "uuid", "p_server_id" "uuid", "p_limit" integer, "p_cursor" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_gear_summary"("p_member_ids" "uuid"[]) RETURNS TABLE("member_id" "uuid", "slot_id" "text", "catalog_item_id" "uuid", "enhancement_level" integer, "item_name" "text", "item_rarity" "text", "item_image_url" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT 
    mg.member_id,
    mg.slot_id,
    mg.catalog_item_id,
    mg.enhancement_level,
    i.name AS item_name,
    i.rarity AS item_rarity,
    i.image_url AS item_image_url
  FROM public.member_gear mg
  LEFT JOIN public.items i ON i.id = mg.catalog_item_id
  WHERE mg.member_id = ANY(p_member_ids);
$$;


ALTER FUNCTION "public"."get_member_gear_summary"("p_member_ids" "uuid"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_growth"("p_server_id" "uuid") RETURNS TABLE("member_id" "uuid", "growth_7d" bigint, "growth_30d" bigint, "growth_all" bigint)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  WITH before_7d AS (
    SELECT DISTINCT ON (cu.member_id) cu.member_id, cu.new_cp
    FROM cp_updates cu WHERE cu.server_id = p_server_id AND cu.status = 'approved'
      AND cu.submitted_at < NOW() - INTERVAL '7 days'
    ORDER BY cu.member_id, cu.submitted_at DESC
  ),
  in_7d AS (
    SELECT cu.member_id, MIN(cu.new_cp) AS min_cp
    FROM cp_updates cu WHERE cu.server_id = p_server_id AND cu.status = 'approved'
      AND cu.submitted_at >= NOW() - INTERVAL '7 days'
    GROUP BY cu.member_id
  ),
  before_30d AS (
    SELECT DISTINCT ON (cu.member_id) cu.member_id, cu.new_cp
    FROM cp_updates cu WHERE cu.server_id = p_server_id AND cu.status = 'approved'
      AND cu.submitted_at < NOW() - INTERVAL '30 days'
    ORDER BY cu.member_id, cu.submitted_at DESC
  ),
  in_30d AS (
    SELECT cu.member_id, MIN(cu.new_cp) AS min_cp
    FROM cp_updates cu WHERE cu.server_id = p_server_id AND cu.status = 'approved'
      AND cu.submitted_at >= NOW() - INTERVAL '30 days'
    GROUP BY cu.member_id
  ),
  in_all AS (
    SELECT cu.member_id, MIN(cu.new_cp) AS min_cp
    FROM cp_updates cu WHERE cu.server_id = p_server_id AND cu.status = 'approved'
    GROUP BY cu.member_id
  )
  SELECT
    m.id,
    GREATEST(0, m.combat_power - COALESCE(b7.new_cp, i7.min_cp, m.combat_power))::bigint,
    GREATEST(0, m.combat_power - COALESCE(b30.new_cp, i30.min_cp, m.combat_power))::bigint,
    GREATEST(0, m.combat_power - COALESCE(ia.min_cp, m.combat_power))::bigint
  FROM members m
  LEFT JOIN before_7d b7 ON b7.member_id = m.id
  LEFT JOIN in_7d i7 ON i7.member_id = m.id
  LEFT JOIN before_30d b30 ON b30.member_id = m.id
  LEFT JOIN in_30d i30 ON i30.member_id = m.id
  LEFT JOIN in_all ia ON ia.member_id = m.id
  WHERE m.server_id = p_server_id AND m.combat_power IS NOT NULL;
$$;


ALTER FUNCTION "public"."get_member_growth"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_loot_history"("p_member_id" "uuid", "p_limit" integer DEFAULT 5000) RETURNS TABLE("id" "uuid", "item_id" "uuid", "distributed_at" timestamp with time zone, "item_name" "text", "item_rarity" "text", "item_image_url" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT d.id, d.item_id, d.distributed_at,
         i.name AS item_name, i.rarity AS item_rarity, i.image_url AS item_image_url
  FROM public.distributions d
  LEFT JOIN public.items i ON i.id = d.item_id
  WHERE d.member_id = p_member_id
  ORDER BY d.distributed_at DESC
  LIMIT p_limit
$$;


ALTER FUNCTION "public"."get_member_loot_history"("p_member_id" "uuid", "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_scores"("p_server_id" "uuid") RETURNS TABLE("member_id" "uuid", "score" integer, "cp_growth_30d" integer, "cp_updated_at" timestamp with time zone)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  WITH latest_cp AS (
    SELECT DISTINCT ON (member_id)
      member_id,
      new_cp,
      submitted_at
    FROM public.cp_updates
    WHERE server_id = p_server_id
    ORDER BY member_id, submitted_at DESC
  ),
  cp_30d_growth AS (
    SELECT
      member_id,
      MAX(new_cp) - MIN(new_cp) AS growth
    FROM public.cp_updates
    WHERE server_id = p_server_id
      AND submitted_at >= NOW() - INTERVAL '30 days'
    GROUP BY member_id
  )
  SELECT
    m.id AS member_id,
    COALESCE(
      CASE
        WHEN COALESCE((lc.new_cp - m.combat_power), 0) > 0 THEN 100
        WHEN (lc.submitted_at IS NULL OR lc.submitted_at < NOW() - INTERVAL '14 days') THEN
          CASE WHEN m.combat_power IS NOT NULL THEN
            GREATEST(0, 100 - EXTRACT(DAY FROM NOW() - COALESCE(lc.submitted_at, m.created_at))::int)
          ELSE 0 END
        ELSE 100
      END,
      0
    )::int AS score,
    COALESCE(g.growth, 0)::int AS cp_growth_30d,
    lc.submitted_at AS cp_updated_at
  FROM public.members m
  LEFT JOIN latest_cp lc ON lc.member_id = m.id
  LEFT JOIN cp_30d_growth g ON g.member_id = m.id
  WHERE m.server_id = p_server_id;
$$;


ALTER FUNCTION "public"."get_member_scores"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_member_verification"("p_server_id" "uuid") RETURNS TABLE("user_id" "uuid", "email" "text", "is_verified" boolean)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT sm.user_id, au.email,
    CASE WHEN au.email_confirmed_at IS NOT NULL
      AND ABS(EXTRACT(EPOCH FROM (au.email_confirmed_at - au.created_at))) > 5
    THEN true ELSE false END
  FROM public.server_members sm
  JOIN auth.users au ON au.id = sm.user_id
  WHERE sm.server_id = p_server_id;
$$;


ALTER FUNCTION "public"."get_member_verification"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_my_claims"() RETURNS TABLE("id" "uuid", "server_id" "uuid", "server_name" "text", "requested_name" "text", "status" "text", "decline_reason" "text", "is_read" boolean, "created_at" timestamp with time zone, "resolved_at" timestamp with time zone)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT 
    cr.id, cr.server_id, s.name AS server_name,
    cr.requested_name, cr.status, cr.decline_reason, cr.is_read,
    cr.created_at, cr.resolved_at
  FROM public.member_claim_requests cr
  JOIN public.servers s ON s.id = cr.server_id
  WHERE cr.user_id = auth.uid()
  ORDER BY cr.created_at DESC;
$$;


ALTER FUNCTION "public"."get_my_claims"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_pending_claims"("p_server_id" "uuid") RETURNS TABLE("id" "uuid", "user_id" "uuid", "user_email" "text", "requested_name" "text", "status" "text", "created_at" timestamp with time zone)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT 
    cr.id, cr.user_id, u.email AS user_email, 
    cr.requested_name, cr.status, cr.created_at
  FROM public.member_claim_requests cr
  JOIN auth.users u ON u.id = cr.user_id
  WHERE cr.server_id = p_server_id AND cr.status = 'pending'
    AND EXISTS (
      SELECT 1 FROM public.server_members sm
      WHERE sm.server_id = p_server_id AND sm.user_id = auth.uid()
        AND sm.role IN ('owner', 'moderator')
    )
  ORDER BY cr.created_at ASC;
$$;


ALTER FUNCTION "public"."get_pending_claims"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_plan_usage"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_db_size_bytes BIGINT;
  v_db_size TEXT;
  v_cache_ratio NUMERIC;
  v_active_conns INT;
  v_idle_conns INT;
  v_total_conns INT;
  v_max_conns INT;
  v_auth_users INT;
  v_active_users_30d INT;
  v_storage_bytes BIGINT;
  v_storage_pretty TEXT;
  v_storage_objects INT;
  v_total_rows BIGINT;
  v_table_count INT;
BEGIN
  IF NOT public.is_admin() AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  -- Database size
  SELECT pg_database_size(current_database()) INTO v_db_size_bytes;
  v_db_size := pg_size_pretty(v_db_size_bytes);

  -- Cache hit ratio
  SELECT ROUND((sum(heap_blks_hit)::numeric / NULLIF(sum(heap_blks_hit) + sum(heap_blks_read), 0)) * 100, 1)
    INTO v_cache_ratio FROM pg_statio_user_tables;

  -- Connections
  SELECT count(*) INTO v_active_conns FROM pg_stat_activity WHERE state = 'active';
  SELECT count(*) INTO v_idle_conns FROM pg_stat_activity WHERE state = 'idle';
  SELECT count(*) INTO v_total_conns FROM pg_stat_activity;
  SELECT setting::int INTO v_max_conns FROM pg_settings WHERE name = 'max_connections';

  -- Auth users
  BEGIN
    SELECT count(*) INTO v_auth_users FROM auth.users;
    SELECT count(*) INTO v_active_users_30d
      FROM auth.users WHERE last_sign_in_at > now() - interval '30 days';
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN
    v_auth_users := 0;
    v_active_users_30d := 0;
  END;

  -- Storage (from storage schema — file size is in metadata JSON)
  BEGIN
    SELECT COALESCE(sum(COALESCE((o.metadata->>'size')::bigint, 0)), 0)
      INTO v_storage_bytes FROM storage.objects o;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN
    v_storage_bytes := 0;
  END;

  v_storage_pretty := pg_size_pretty(COALESCE(v_storage_bytes, 0));

  BEGIN
    SELECT count(*) INTO v_storage_objects FROM storage.objects;
  EXCEPTION WHEN insufficient_privilege OR undefined_table THEN
    v_storage_objects := 0;
  END;

  -- Total rows across all user tables
  SELECT COALESCE(sum(n_live_tup), 0) INTO v_total_rows FROM pg_stat_user_tables;
  SELECT count(*) INTO v_table_count FROM pg_stat_user_tables;

  RETURN jsonb_build_object(
    'db_size', v_db_size,
    'db_size_bytes', v_db_size_bytes,
    'cache_hit_ratio', v_cache_ratio,
    'active_connections', v_active_conns,
    'idle_connections', v_idle_conns,
    'total_connections', v_total_conns,
    'max_connections', v_max_conns,
    'auth_users', v_auth_users,
    'active_auth_users_30d', v_active_users_30d,
    'storage_size_bytes', v_storage_bytes,
    'storage_size_pretty', v_storage_pretty,
    'storage_objects', v_storage_objects,
    'total_rows', v_total_rows,
    'table_count', v_table_count,
    'timestamp', now()
  );
END;
$$;


ALTER FUNCTION "public"."get_plan_usage"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_point_multiplier"("p_guild_id" "uuid", "p_kill_time" timestamp with time zone, "p_server_id" "uuid") RETURNS numeric
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_multiplier NUMERIC := 1.0;
  v_rule RECORD;
  v_tz TEXT;
  v_local_hour INTEGER;
BEGIN
  -- Get server timezone
  SELECT COALESCE(timezone, 'Asia/Manila') INTO v_tz FROM servers WHERE id = p_server_id;
  -- Convert kill time to server local hour
  SELECT EXTRACT(HOUR FROM (p_kill_time AT TIME ZONE v_tz))::INTEGER INTO v_local_hour;
  -- Find highest matching multiplier rule
  FOR v_rule IN
    SELECT config FROM point_rules
    WHERE guild_id = p_guild_id
      AND server_id = p_server_id
      AND rule_type = 'time_multiplier'
      AND enabled = true
    ORDER BY (config->>'multiplier')::NUMERIC DESC
  LOOP
    DECLARE
      start_h INTEGER := (v_rule.config->>'start_hour')::INTEGER;
      end_h INTEGER := (v_rule.config->>'end_hour')::INTEGER;
      mult NUMERIC := (v_rule.config->>'multiplier')::NUMERIC;
    BEGIN
      -- Handle overnight ranges (e.g., 22-06)
      IF start_h <= end_h THEN
        IF v_local_hour >= start_h AND v_local_hour < end_h THEN
          v_multiplier := GREATEST(v_multiplier, mult);
        END IF;
      ELSE
        IF v_local_hour >= start_h OR v_local_hour < end_h THEN
          v_multiplier := GREATEST(v_multiplier, mult);
        END IF;
      END IF;
    END;
  END LOOP;
  RETURN v_multiplier;
END;
$$;


ALTER FUNCTION "public"."get_point_multiplier"("p_guild_id" "uuid", "p_kill_time" timestamp with time zone, "p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_public_stats"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  result JSONB;
BEGIN
  SELECT jsonb_build_object(
    'guilds', (SELECT COUNT(*) FROM public.guilds g JOIN public.servers s ON s.id = g.server_id WHERE s.deleted_at IS NULL),
    'kills', (SELECT COUNT(*) FROM public.death_records dr JOIN public.servers s ON s.id = dr.server_id WHERE s.deleted_at IS NULL),
    'players', (SELECT COUNT(*) FROM public.members m JOIN public.servers s ON s.id = m.server_id WHERE s.deleted_at IS NULL),
    'servers', (SELECT COUNT(*) FROM public.servers WHERE deleted_at IS NULL)
  ) INTO result;
  RETURN result;
END;
$$;


ALTER FUNCTION "public"."get_public_stats"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_resolved_bids"("p_server_id" "uuid") RETURNS TABLE("id" "uuid", "item_id" "uuid", "auction_id" "uuid", "member_id" "uuid", "member_name" "text", "bid_amount" integer, "status" "text", "created_at" timestamp with time zone, "resolved_at" timestamp with time zone, "auction_round" integer, "item_guild_name" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  RETURN QUERY
  SELECT
    b.id, b.item_id, b.auction_id, b.member_id, m.name AS member_name,
    b.bid_amount, b.status, b.created_at, b.resolved_at,
    COALESCE(b.auction_round, 1) AS auction_round,
    ig.name AS item_guild_name
  FROM public.dkp_bids b
  JOIN public.members m ON m.id = b.member_id
  LEFT JOIN public.items i ON i.id = b.item_id
  LEFT JOIN public.guilds ig ON ig.id = i.dkp_guild_id
  WHERE b.server_id = p_server_id AND b.status IN ('won', 'lost', 'cancelled')
  ORDER BY b.resolved_at DESC;
END;
$$;


ALTER FUNCTION "public"."get_resolved_bids"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_server_by_viewer_key"("v_key" "text") RETURNS TABLE("id" "uuid", "name" "text", "viewer_can_edit" boolean, "viewer_can_mark_died" boolean, "discord_webhook_url" "text", "timezone" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  RETURN QUERY
    SELECT s.id, s.name, s.viewer_can_edit, s.viewer_can_mark_died, s.discord_webhook_url, s.timezone
    FROM public.servers s
    WHERE s.viewer_key = v_key::uuid
      AND s.deleted_at IS NULL;
END;
$$;


ALTER FUNCTION "public"."get_server_by_viewer_key"("v_key" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_server_dkp_rankings"("p_server_id" "uuid") RETURNS TABLE("member_id" "uuid", "member_name" "text", "balance" bigint, "rank" integer, "guild_name" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT m.id AS member_id, m.name AS member_name, COALESCE(db.balance, 0)::BIGINT AS balance,
    ROW_NUMBER() OVER (ORDER BY COALESCE(db.balance, 0) DESC)::INTEGER AS rank, g.name AS guild_name
  FROM public.members m
  LEFT JOIN public.dkp_balances db ON db.member_id = m.id AND db.server_id = p_server_id
  LEFT JOIN public.guilds g ON g.id = m.guild_id
  WHERE m.server_id = p_server_id ORDER BY COALESCE(db.balance, 0) DESC;
$$;


ALTER FUNCTION "public"."get_server_dkp_rankings"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_server_members"("s_id" "uuid") RETURNS TABLE("user_id" "uuid", "role" "text", "email" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT sm.user_id, sm.role::text, au.email::text
  FROM server_members sm
  JOIN auth.users au ON au.id = sm.user_id
  WHERE sm.server_id = s_id
  AND can_access_server(s_id);
$$;


ALTER FUNCTION "public"."get_server_members"("s_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_server_stats"("p_server_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  result JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: admin only';
  END IF;
  SELECT jsonb_build_object(
    'member_count', (SELECT COUNT(*) FROM public.server_members WHERE server_id = p_server_id),
    'boss_count', (SELECT COUNT(*) FROM public.bosses WHERE server_id = p_server_id),
    'death_count', (SELECT COUNT(*) FROM public.death_records WHERE server_id = p_server_id),
    'has_webhook', (SELECT discord_webhook_url IS NOT NULL AND discord_webhook_url != '' FROM public.servers WHERE id = p_server_id),
    'guild_members', (
      SELECT jsonb_agg(row_to_json(t))
      FROM (
        SELECT COALESCE(g.name, 'No Guild') AS guild, COUNT(m.id) AS count
        FROM public.guilds g
        LEFT JOIN public.members m ON m.guild_id = g.id AND m.server_id = p_server_id
        WHERE g.server_id = p_server_id
        GROUP BY g.name
        UNION ALL
        SELECT 'No Guild', COUNT(*) FROM public.members 
        WHERE server_id = p_server_id AND guild_id IS NULL
        ORDER BY guild
      ) t
    ),
    'total_raid_members', (SELECT COUNT(*) FROM public.members WHERE server_id = p_server_id)
  ) INTO result;
  RETURN result;
END;
$$;


ALTER FUNCTION "public"."get_server_stats"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_server_time"() RETURNS timestamp with time zone
    LANGUAGE "sql" STABLE
    AS $$ SELECT now(); $$;


ALTER FUNCTION "public"."get_server_time"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_server_viewer_key"("s_id" "uuid") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_key text;
BEGIN
  PERFORM public.assert_viewer_link_manager(s_id);
  SELECT viewer_key::text INTO v_key FROM public.servers WHERE id = s_id;
  RETURN v_key;
END;
$$;


ALTER FUNCTION "public"."get_server_viewer_key"("s_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_top_cp_growth"("p_server_id" "uuid", "p_days" integer DEFAULT 30, "p_limit" integer DEFAULT 10) RETURNS TABLE("member_id" "uuid", "player_name" "text", "growth" bigint, "current_cp" bigint, "update_count" bigint)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  RETURN QUERY
  WITH member_updates AS (
    SELECT
      cu.member_id,
      cu.player_name,
      COALESCE(cu.new_cp, 0) - COALESCE(cu.old_cp, 0) AS cp_growth,
      cu.new_cp AS latest_cp,
      cu.submitted_at
    FROM cp_updates cu
    WHERE cu.server_id = p_server_id
      AND cu.status = 'approved'
      AND cu.old_cp IS NOT NULL
      AND (p_days <= 0 OR cu.submitted_at >= NOW() - (p_days || ' days')::INTERVAL)
  ),
  aggregated AS (
    SELECT
      mu.member_id,
      mu.player_name,
      SUM(mu.cp_growth)::bigint AS growth,
      COUNT(*)::bigint AS update_count
    FROM member_updates mu
    GROUP BY mu.member_id, mu.player_name
  ),
  ranked AS (
    SELECT
      a.member_id,
      a.player_name,
      a.growth,
      COALESCE(m.combat_power, 0)::bigint AS current_cp,
      a.update_count
    FROM aggregated a
    LEFT JOIN members m ON m.id = a.member_id
    ORDER BY a.growth DESC
    LIMIT p_limit
  )
  SELECT * FROM ranked;
END;
$$;


ALTER FUNCTION "public"."get_top_cp_growth"("p_server_id" "uuid", "p_days" integer, "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_top_recipients"("p_server_id" "uuid", "p_limit" integer DEFAULT 10) RETURNS TABLE("member_id" "uuid", "player_name" "text", "total_items" bigint, "unique_items" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  RETURN QUERY
  SELECT
    d.member_id,
    d.player_name,
    SUM(d.quantity)::BIGINT AS total_items,
    COUNT(DISTINCT d.item_id)::BIGINT AS unique_items
  FROM public.distributions d
  WHERE d.server_id = p_server_id
  GROUP BY d.member_id, d.player_name
  ORDER BY total_items DESC
  LIMIT p_limit;
END;
$$;


ALTER FUNCTION "public"."get_top_recipients"("p_server_id" "uuid", "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_user_email"("uid" "uuid") RETURNS "text"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT email FROM auth.users WHERE id = uid;
$$;


ALTER FUNCTION "public"."get_user_email"("uid" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_user_id_by_email"("user_email" "text") RETURNS "uuid"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT u.id FROM auth.users u
  WHERE u.email = user_email
    AND (public.is_admin()
         OR coalesce(auth.role(), '') = 'service_role'
         OR EXISTS (SELECT 1 FROM public.servers s WHERE s.owner_id = auth.uid())
         OR EXISTS (SELECT 1 FROM public.server_members sm WHERE sm.user_id = auth.uid() AND sm.role = 'owner'))
  LIMIT 1;
$$;


ALTER FUNCTION "public"."get_user_id_by_email"("user_email" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_user_servers"("user_id_input" "uuid") RETURNS TABLE("server_id" "uuid", "server_name" "text", "role" "text", "created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT public.is_admin() AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT
    s.id AS server_id,
    s.name AS server_name,
    sm.role,
    s.created_at
  FROM public.server_members sm
  JOIN public.servers s ON s.id = sm.server_id
  WHERE sm.user_id = user_id_input
  ORDER BY s.created_at DESC;
END;
$$;


ALTER FUNCTION "public"."get_user_servers"("user_id_input" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_weekly_attendance"("p_server_id" "uuid", "p_since" timestamp with time zone) RETURNS TABLE("member_id" "uuid", "count" bigint)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT ar.member_id, COUNT(*)::BIGINT
  FROM public.attendance_records ar
  JOIN public.death_records dr ON dr.id = ar.death_record_id
  WHERE dr.server_id = p_server_id AND dr.death_time >= p_since
  GROUP BY ar.member_id
  UNION ALL
  SELECT aa.member_id, COUNT(*)::BIGINT
  FROM public.activity_attendance aa
  JOIN public.activity_instances ai ON ai.id = aa.activity_instance_id
  JOIN public.activities a ON a.id = ai.activity_id
  WHERE a.server_id = p_server_id AND ai.end_time >= p_since AND ai.end_time IS NOT NULL
  GROUP BY aa.member_id
$$;


ALTER FUNCTION "public"."get_weekly_attendance"("p_server_id" "uuid", "p_since" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."guard_server_billing_columns"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.subscription_ends_at IS NOT NULL
       OR NEW.trial_ends_at IS NOT NULL
       OR NEW.paypal_subscription_id IS NOT NULL THEN
      RAISE EXCEPTION 'Billing fields cannot be set directly';
    END IF;
  ELSIF NEW.subscription_ends_at IS DISTINCT FROM OLD.subscription_ends_at
     OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
     OR NEW.paypal_subscription_id IS DISTINCT FROM OLD.paypal_subscription_id THEN
    RAISE EXCEPTION 'Billing fields cannot be changed directly';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."guard_server_billing_columns"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_admin"() RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND role = 'admin'
  );
END;
$$;


ALTER FUNCTION "public"."is_admin"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_member_of_server"("sid" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  -- Platform admins have full access to all servers
  IF public.is_admin() THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.server_members
    WHERE server_id = sid AND user_id = auth.uid()
  );
END;
$$;


ALTER FUNCTION "public"."is_member_of_server"("sid" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_owner_of_server"("sid" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.server_members
    WHERE server_id = sid AND user_id = auth.uid() AND role = 'owner'
  );
END;
$$;


ALTER FUNCTION "public"."is_owner_of_server"("sid" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_server_owner"("s_id" "uuid") RETURNS boolean
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM server_members sm
    WHERE sm.server_id = s_id AND sm.user_id = auth.uid() AND sm.role = 'owner'
  ) OR is_admin();
$$;


ALTER FUNCTION "public"."is_server_owner"("s_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."join_server_by_invite"("invite" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  srv servers%ROWTYPE;
BEGIN
  SELECT * INTO srv FROM servers WHERE invite_code = invite;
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
$$;


ALTER FUNCTION "public"."join_server_by_invite"("invite" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."log_admin_action"("p_action" "text", "p_target_type" "text" DEFAULT NULL::"text", "p_target_id" "text" DEFAULT NULL::"text", "p_details" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  INSERT INTO admin_audit_log (actor_id, action, target_type, target_id, details)
  VALUES (auth.uid(), p_action, p_target_type, p_target_id, p_details);
END;
$$;


ALTER FUNCTION "public"."log_admin_action"("p_action" "text", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."log_server_action"("p_server_id" "uuid", "p_action" "text", "p_target_type" "text" DEFAULT NULL::"text", "p_target_id" "text" DEFAULT NULL::"text", "p_details" "jsonb" DEFAULT '{}'::"jsonb", "p_viewer_key" "text" DEFAULT NULL::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
BEGIN
  INSERT INTO admin_audit_log (actor_id, server_id, viewer_key, action, target_type, target_id, details)
  VALUES (
    CASE WHEN auth.uid() IS NOT NULL THEN auth.uid() ELSE NULL END,
    p_server_id,
    p_viewer_key,
    p_action,
    p_target_type,
    p_target_id,
    p_details
  );
END;
$$;


ALTER FUNCTION "public"."log_server_action"("p_server_id" "uuid", "p_action" "text", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb", "p_viewer_key" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."make_bosses_alive"("s_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  boss_record RECORD;
BEGIN
  IF NOT public.can_access_server(s_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;
  FOR boss_record IN
    SELECT b.id, b.respawn_hours
    FROM public.bosses b
    WHERE b.server_id = s_id AND b.spawn_type = 'fixed_hours' AND b.respawn_hours IS NOT NULL
  LOOP
    -- Delete any existing override for this boss
    DELETE FROM public.boss_spawn_overrides
    WHERE boss_id = boss_record.id AND server_id = s_id;
    -- Insert override so the boss appears alive now
    INSERT INTO public.boss_spawn_overrides (boss_id, server_id, death_time)
    VALUES (
      boss_record.id,
      s_id,
      now() - (boss_record.respawn_hours || ' hours')::interval
    );
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."make_bosses_alive"("s_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."mark_activity_attendance"("p_activity_instance_id" "uuid", "p_member_id" "uuid", "p_present" boolean DEFAULT true) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF p_present THEN
    INSERT INTO public.activity_attendance (activity_instance_id, member_id, present)
    VALUES (p_activity_instance_id, p_member_id, true)
    ON CONFLICT (activity_instance_id, member_id)
    DO UPDATE SET present = true;
  ELSE
    DELETE FROM public.activity_attendance
    WHERE activity_instance_id = p_activity_instance_id
      AND member_id = p_member_id;
  END IF;
END;
$$;


ALTER FUNCTION "public"."mark_activity_attendance"("p_activity_instance_id" "uuid", "p_member_id" "uuid", "p_present" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."mark_item_for_bid"("p_item_id" "uuid", "p_dkp_cost" integer, "p_bid_end_time" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_duration_minutes" integer DEFAULT 30, "p_guild_id" "uuid" DEFAULT NULL::"uuid", "p_quantity" integer DEFAULT 1, "p_server_id" "uuid" DEFAULT NULL::"uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID;
  v_auction_id UUID;
BEGIN
  SELECT server_id INTO v_server_id FROM public.items WHERE id = p_item_id;
  IF v_server_id IS NULL THEN
    v_server_id := p_server_id;
  END IF;
  IF v_server_id IS NULL THEN
    RAISE EXCEPTION 'Cannot determine server for this item';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.server_members
    WHERE user_id = auth.uid() AND server_id = v_server_id AND role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Staff access required';
  END IF;

  INSERT INTO public.dkp_auctions (item_id, server_id, dkp_cost, bid_end_time, guild_id, quantity)
  VALUES (p_item_id, v_server_id, p_dkp_cost,
          COALESCE(p_bid_end_time, now() + (p_duration_minutes || ' minutes')::INTERVAL),
          p_guild_id, GREATEST(p_quantity, 1))
  RETURNING id INTO v_auction_id;

  UPDATE public.items SET is_up_for_bid = true WHERE id = p_item_id;

  PERFORM public.dkp_broadcast(v_server_id, 'sync',
    jsonb_build_object('kind', 'auction_created', 'auctionId', v_auction_id));

  RETURN v_auction_id;
END;
$$;


ALTER FUNCTION "public"."mark_item_for_bid"("p_item_id" "uuid", "p_dkp_cost" integer, "p_bid_end_time" timestamp with time zone, "p_duration_minutes" integer, "p_guild_id" "uuid", "p_quantity" integer, "p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."open_checkin"("p_death_record_id" "uuid", "p_minutes" integer DEFAULT 10) RETURNS TABLE("session_id" "uuid", "code" "text", "expires_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID;
  v_code      TEXT;
  v_alphabet  CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 10), 1), 120);
  v_id        UUID;
  v_expires   TIMESTAMPTZ;
  i           INTEGER;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);

  -- one open window per kill: close any earlier one
  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL;

  -- a code that no other open window is using
  LOOP
    v_code := '';
    FOR i IN 1..6 LOOP
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::INTEGER, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.checkin_sessions cs
      WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
    );
  END LOOP;

  v_expires := now() + make_interval(mins => v_minutes);
  INSERT INTO public.checkin_sessions (server_id, death_record_id, code, expires_at, created_by)
  VALUES (v_server_id, p_death_record_id, v_code, v_expires, auth.uid())
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires;
END;
$$;


ALTER FUNCTION "public"."open_checkin"("p_death_record_id" "uuid", "p_minutes" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."place_bid"("p_auction_id" "uuid", "p_amount" integer) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_member_id UUID;
  v_member_name TEXT;
  v_server_id UUID;
  v_auction RECORD;
  v_existing_bid RECORD;
  v_prev_highest RECORD;
  v_lock RECORD;
  v_balance BIGINT := NULL;
  v_required INTEGER;
  v_bid_id UUID;
  v_remaining_secs INTEGER;
  v_extend_secs INTEGER;
  v_new_end TIMESTAMPTZ;
  v_new_count INTEGER;
  v_outbid_user_id UUID;
  v_payload JSONB;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 100000000 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: bid amount must be between 1 and 100,000,000';
  END IF;

  -- Single auction lock: serializes every bid on this auction.
  SELECT a.id, a.item_id, a.dkp_cost, a.bid_end_time, a.server_id, a.guild_id,
         a.status, a.highest_bid, a.highest_bidder_id, a.bid_count,
         i.name AS item_name, i.image_url AS item_image_url
  INTO v_auction
  FROM public.dkp_auctions a
  JOIN public.items i ON i.id = a.item_id
  WHERE a.id = p_auction_id
  FOR UPDATE OF a;

  IF NOT FOUND THEN RAISE EXCEPTION 'AUCTION_NOT_FOUND: auction does not exist'; END IF;
  IF v_auction.status != 'active' OR v_auction.bid_end_time < now() THEN
    RAISE EXCEPTION 'AUCTION_CLOSED: bidding has ended';
  END IF;

  v_server_id := v_auction.server_id;

  SELECT m.id, m.name INTO v_member_id, v_member_name
  FROM public.members m
  WHERE m.user_id = v_user_id AND m.server_id = v_server_id
  LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_CLAIMED: claim your member profile before bidding'; END IF;

  IF v_auction.guild_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.members m WHERE m.id = v_member_id AND m.guild_id = v_auction.guild_id
  ) THEN
    RAISE EXCEPTION 'GUILD_RESTRICTED: this auction is restricted to guild members';
  END IF;

  v_required := CASE WHEN v_auction.highest_bid > 0
                     THEN v_auction.highest_bid + 1
                     ELSE GREATEST(COALESCE(v_auction.dkp_cost, 1), 1) END;
  IF p_amount < v_required THEN
    RAISE EXCEPTION 'BID_TOO_LOW: current highest is % — bid at least %',
      v_auction.highest_bid, v_required;
  END IF;

  -- The auction's bids cannot change while we hold its lock, so both of these
  -- are stable — and knowing them now lets us lock balance rows in one place.
  SELECT id, bid_amount INTO v_existing_bid
  FROM public.dkp_bids
  WHERE auction_id = p_auction_id AND member_id = v_member_id AND status = 'active'
  LIMIT 1;

  SELECT id, member_id, bid_amount INTO v_prev_highest
  FROM public.dkp_bids
  WHERE auction_id = p_auction_id AND status = 'active' AND member_id != v_member_id
  ORDER BY bid_amount DESC, created_at ASC
  LIMIT 1;

  -- Deterministic member-lock order: every balance row this transaction will
  -- touch (bidder's deduction, outbid member's refund) is locked here, in
  -- ascending member_id. All bid-path functions follow auction → members(asc),
  -- which admits no lock cycles.
  INSERT INTO public.dkp_balances (member_id, server_id, balance)
  VALUES (v_member_id, v_server_id, 0)
  ON CONFLICT (member_id, server_id) DO NOTHING;

  FOR v_lock IN
    SELECT b.member_id AS mid, b.balance
    FROM public.dkp_balances b
    WHERE b.server_id = v_server_id
      AND b.member_id IN (v_member_id, COALESCE(v_prev_highest.member_id, v_member_id))
    ORDER BY b.member_id
    FOR UPDATE
  LOOP
    IF v_lock.mid = v_member_id THEN v_balance := v_lock.balance; END IF;
  END LOOP;

  IF v_existing_bid.id IS NOT NULL THEN
    v_balance := v_balance + v_existing_bid.bid_amount;
  END IF;

  IF v_balance < p_amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_DKP: you have % DKP available', v_balance;
  END IF;

  IF v_existing_bid.id IS NOT NULL THEN
    INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
    VALUES (v_server_id, v_member_id, v_existing_bid.bid_amount, 'earn_refund', 'Bid changed', v_existing_bid.id, 'bid');
    UPDATE public.dkp_bids SET status = 'cancelled', resolved_at = now() WHERE id = v_existing_bid.id;
  END IF;

  IF v_prev_highest.id IS NOT NULL THEN
    INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
    VALUES (v_server_id, v_prev_highest.member_id, v_prev_highest.bid_amount, 'earn_refund', 'Outbid', v_prev_highest.id, 'bid');
    UPDATE public.dkp_bids SET status = 'lost', resolved_at = now() WHERE id = v_prev_highest.id;

    SELECT m.user_id INTO v_outbid_user_id FROM public.members m WHERE m.id = v_prev_highest.member_id;
    IF v_outbid_user_id IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, server_id, type, title, body, metadata)
      VALUES (v_outbid_user_id, v_server_id, 'dkp_outbid',
        'You were outbid!',
        'Your bid of ' || v_prev_highest.bid_amount || ' DKP on "' || COALESCE(v_auction.item_name, 'Unknown item')
          || '" was outbid by ' || p_amount || ' DKP. Your ' || v_prev_highest.bid_amount
          || ' DKP has been refunded — you can bid again.',
        jsonb_build_object('auction_id', p_auction_id, 'outbid_amount', v_prev_highest.bid_amount,
                           'new_bid_amount', p_amount, 'item_name', v_auction.item_name,
                           'image_url', v_auction.item_image_url));
    END IF;
  END IF;

  INSERT INTO public.dkp_bids (server_id, item_id, auction_id, member_id, bid_amount, status, auction_round)
  VALUES (v_server_id, v_auction.item_id, p_auction_id, v_member_id, p_amount, 'active', 1)
  RETURNING id INTO v_bid_id;

  INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
  VALUES (v_server_id, v_member_id, -p_amount, 'spend_bid', 'Bid ' || p_amount || ' DKP', v_bid_id, 'bid');

  v_remaining_secs := EXTRACT(EPOCH FROM (v_auction.bid_end_time - now()));
  IF v_remaining_secs < 180 THEN
    v_extend_secs := floor(random() * 121)::int + 180;
    v_new_end := now() + make_interval(secs => v_extend_secs);
  END IF;

  -- bid_count counts ladder rows (active/lost/won). A self-replacement swaps
  -- one row for another (old → cancelled), so the count moves only for a
  -- member's first standing bid.
  v_new_count := v_auction.bid_count + CASE WHEN v_existing_bid.id IS NULL THEN 1 ELSE 0 END;

  UPDATE public.dkp_auctions
  SET highest_bid = p_amount,
      highest_bidder_id = v_member_id,
      bid_count = v_new_count,
      bid_end_time = COALESCE(v_new_end, bid_end_time)
  WHERE id = p_auction_id;

  v_payload := jsonb_build_object(
    'auctionId', p_auction_id,
    'itemId', v_auction.item_id,
    'itemName', v_auction.item_name,
    'bidId', v_bid_id,
    'bidderId', v_member_id,
    'bidderName', v_member_name,
    'amount', p_amount,
    'highestBid', p_amount,
    'bidCount', v_new_count,
    'previousBidderId', v_prev_highest.member_id,
    'previousBidderRefund', v_prev_highest.bid_amount,
    'bidEndTime', COALESCE(v_new_end, v_auction.bid_end_time),
    'serverId', v_server_id,
    'ts', now()
  );

  PERFORM public.dkp_broadcast(v_server_id, 'bid', v_payload);

  RETURN v_payload;
END;
$$;


ALTER FUNCTION "public"."place_bid"("p_auction_id" "uuid", "p_amount" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."record_paypal_payment"("p_server_id" "uuid", "p_order_id" "text", "p_capture_id" "text", "p_amount" numeric, "p_days" integer, "p_payer_email" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_payment_id uuid;
  v_ends_at timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Not authorized to record payments';
  END IF;
  IF p_capture_id IS NULL OR p_capture_id = '' THEN
    RAISE EXCEPTION 'capture id is required';
  END IF;

  INSERT INTO public.payments
    (server_id, paypal_order_id, paypal_capture_id, amount, days_added, status, payer_email)
  VALUES
    (p_server_id, NULLIF(p_order_id, ''), p_capture_id, p_amount, p_days, 'completed', p_payer_email)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_payment_id;

  IF v_payment_id IS NOT NULL THEN
    PERFORM public.extend_server_subscription(p_server_id, p_days);
  END IF;

  SELECT subscription_ends_at INTO v_ends_at FROM public.servers WHERE id = p_server_id;

  RETURN jsonb_build_object(
    'credited', v_payment_id IS NOT NULL,
    'subscription_ends_at', v_ends_at
  );
END;
$$;


ALTER FUNCTION "public"."record_paypal_payment"("p_server_id" "uuid", "p_order_id" "text", "p_capture_id" "text", "p_amount" numeric, "p_days" integer, "p_payer_email" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."regenerate_invite_code"("s_id" "uuid") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  new_code TEXT;
BEGIN
  -- Only server owner can regenerate
  IF NOT EXISTS (
    SELECT 1 FROM server_members 
    WHERE server_id = s_id AND user_id = auth.uid() AND role = 'owner'
  ) THEN
    RAISE EXCEPTION 'Only the server owner can regenerate the invite code';
  END IF;
  new_code := upper(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 8));
  UPDATE servers SET invite_code = new_code WHERE id = s_id;
  RETURN new_code;
END;
$$;


ALTER FUNCTION "public"."regenerate_invite_code"("s_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."regenerate_viewer_key"("s_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  new_key uuid;
BEGIN
  PERFORM public.assert_viewer_link_manager(s_id);
  new_key := gen_random_uuid();
  UPDATE public.servers SET viewer_key = new_key WHERE id = s_id;
  RETURN new_key;
END;
$$;


ALTER FUNCTION "public"."regenerate_viewer_key"("s_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."reject_item"("p_item_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin') THEN
    RAISE EXCEPTION 'Only admins can reject items';
  END IF;
  UPDATE public.items
  SET status = 'rejected',
      approved_by = auth.uid(),
      approved_at = now()
  WHERE id = p_item_id;
END;
$$;


ALTER FUNCTION "public"."reject_item"("p_item_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."remove_member_from_party"("p_member_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  DELETE FROM public.static_party_members WHERE member_id = p_member_id;
END; $$;


ALTER FUNCTION "public"."remove_member_from_party"("p_member_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."reset_all_dkp"("p_server_id" "uuid", "p_guild_names" "text"[] DEFAULT NULL::"text"[]) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_guild_ids UUID[];
  v_member RECORD;
  v_balance INTEGER;
BEGIN
  -- Only owner/moderator can reset
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = p_server_id AND sm.user_id = auth.uid()
      AND sm.role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  -- Resolve guild names to IDs if provided
  IF p_guild_names IS NOT NULL AND array_length(p_guild_names, 1) > 0 THEN
    SELECT array_agg(id) INTO v_guild_ids
    FROM public.guilds
    WHERE server_id = p_server_id AND name = ANY(p_guild_names);

    IF v_guild_ids IS NULL OR array_length(v_guild_ids, 1) = 0 THEN
      RAISE EXCEPTION 'No matching guilds found';
    END IF;
  END IF;

  -- For each member in target guilds, insert an adjustment to zero out their balance
  FOR v_member IN
    SELECT m.id, m.name
    FROM public.members m
    WHERE m.server_id = p_server_id
      AND (v_guild_ids IS NULL OR m.guild_id = ANY(v_guild_ids))
  LOOP
    SELECT COALESCE(SUM(amount), 0) INTO v_balance
    FROM public.dkp_transactions
    WHERE member_id = v_member.id AND server_id = p_server_id;

    IF v_balance <> 0 THEN
      INSERT INTO public.dkp_transactions (member_id, server_id, amount, type, reason)
      VALUES (v_member.id, p_server_id, -v_balance, 'adjustment', 'DKP reset');
    END IF;
  END LOOP;

  -- NOTE: Active auctions, bids, and item bid flags are intentionally NOT touched.
  -- The reset only zeroes out DKP balances via adjustment transactions.
END;
$$;


ALTER FUNCTION "public"."reset_all_dkp"("p_server_id" "uuid", "p_guild_names" "text"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."resolve_auction"("p_auction_id" "uuid", "p_winner_bid_id" "uuid" DEFAULT NULL::"uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_bid RECORD;
  v_auction RECORD;
  v_server_id UUID;
  v_item_name TEXT;
  v_item_id UUID;
  v_winner_member_id UUID;
  v_winner_name TEXT;
  v_winner_user_id UUID;
  v_winner_amount INTEGER;
  v_active_count INTEGER;
  v_refunded UUID[] := '{}';
  v_cancelled BOOLEAN := false;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.dkp_auctions WHERE id = p_auction_id AND status = 'active') THEN
    RETURN;
  END IF;

  SELECT a.server_id, a.item_id, a.bid_count, i.name AS item_name
  INTO v_auction
  FROM public.dkp_auctions a JOIN public.items i ON i.id = a.item_id
  WHERE a.id = p_auction_id FOR UPDATE OF a;
  v_server_id := v_auction.server_id;
  v_item_id   := v_auction.item_id;
  v_item_name := v_auction.item_name;

  IF auth.role() != 'service_role' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.server_members
      WHERE user_id = auth.uid() AND server_id = v_server_id AND role IN ('owner', 'moderator')
    ) THEN
      RAISE EXCEPTION 'Staff access required';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.dkp_auctions WHERE id = p_auction_id AND status = 'active') THEN
    RETURN;
  END IF;

  -- A soft-close bid may have extended the deadline since the cron picked this
  -- auction up. Automated path only — staff ending early is deliberate.
  IF auth.role() = 'service_role'
     AND EXISTS (SELECT 1 FROM public.dkp_auctions WHERE id = p_auction_id AND bid_end_time > now()) THEN
    RETURN;
  END IF;

  -- Lock every balance row the refund loops below will touch, in ascending
  -- member_id — the same order place_bid uses, so the two cannot deadlock.
  PERFORM 1 FROM public.dkp_balances db
  WHERE db.server_id = v_server_id
    AND db.member_id IN (SELECT b.member_id FROM public.dkp_bids b
                         WHERE b.auction_id = p_auction_id AND b.status = 'active')
  ORDER BY db.member_id
  FOR UPDATE;

  IF p_winner_bid_id IS NULL THEN
    v_cancelled := true;
    FOR v_bid IN SELECT b.*, m.user_id FROM public.dkp_bids b JOIN public.members m ON m.id = b.member_id WHERE b.auction_id = p_auction_id AND b.status = 'active'
    LOOP
      INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
      VALUES (v_server_id, v_bid.member_id, v_bid.bid_amount, 'earn_refund', 'Auction cancelled', v_bid.id, 'bid');
      UPDATE public.dkp_bids SET status = 'cancelled', resolved_at = now() WHERE id = v_bid.id;
      v_refunded := array_append(v_refunded, v_bid.member_id);

      IF v_bid.user_id IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, server_id, type, title, body, metadata)
        VALUES (v_bid.user_id, v_server_id, 'dkp_lost',
          'Auction cancelled',
          'The auction for "' || COALESCE(v_item_name, 'Unknown item') || '" was cancelled. Your DKP has been refunded.',
          jsonb_build_object('auction_id', p_auction_id, 'item_name', v_item_name));
      END IF;
    END LOOP;
  ELSE
    SELECT b.bid_amount, b.member_id INTO v_winner_amount, v_winner_member_id
    FROM public.dkp_bids b
    WHERE b.id = p_winner_bid_id AND b.auction_id = p_auction_id AND b.status = 'active';

    IF NOT FOUND THEN
      -- Winner already processed by a concurrent call — cancel the remainder.
      v_cancelled := true;
      FOR v_bid IN SELECT b.*, m.user_id FROM public.dkp_bids b JOIN public.members m ON m.id = b.member_id WHERE b.auction_id = p_auction_id AND b.status = 'active'
      LOOP
        INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
        VALUES (v_server_id, v_bid.member_id, v_bid.bid_amount, 'earn_refund', 'Auction cancelled', v_bid.id, 'bid');
        UPDATE public.dkp_bids SET status = 'cancelled', resolved_at = now() WHERE id = v_bid.id;
        v_refunded := array_append(v_refunded, v_bid.member_id);

        IF v_bid.user_id IS NOT NULL THEN
          INSERT INTO public.notifications (user_id, server_id, type, title, body, metadata)
          VALUES (v_bid.user_id, v_server_id, 'dkp_lost',
            'Auction cancelled',
            'The auction for "' || COALESCE(v_item_name, 'Unknown item') || '" was cancelled. Your DKP has been refunded.',
            jsonb_build_object('auction_id', p_auction_id, 'item_name', v_item_name));
        END IF;
      END LOOP;
    ELSE
      UPDATE public.dkp_bids SET status = 'won', resolved_at = now()
      WHERE id = p_winner_bid_id AND auction_id = p_auction_id;

      SELECT m.user_id, m.name INTO v_winner_user_id, v_winner_name
      FROM public.members m WHERE m.id = v_winner_member_id;

      IF v_winner_user_id IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, server_id, type, title, body, metadata)
        VALUES (v_winner_user_id, v_server_id, 'dkp_won',
          'You won the auction!',
          'You won "' || COALESCE(v_item_name, 'Unknown item') || '" for ' || COALESCE(v_winner_amount, 0) || ' DKP.',
          jsonb_build_object('auction_id', p_auction_id, 'item_name', v_item_name, 'winning_bid', v_winner_amount));
      END IF;

      FOR v_bid IN SELECT b.*, m.user_id FROM public.dkp_bids b JOIN public.members m ON m.id = b.member_id WHERE b.auction_id = p_auction_id AND b.status = 'active' AND b.id != p_winner_bid_id
      LOOP
        INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
        VALUES (v_server_id, v_bid.member_id, v_bid.bid_amount, 'earn_refund', 'Bid lost', v_bid.id, 'bid');
        UPDATE public.dkp_bids SET status = 'lost', resolved_at = now() WHERE id = v_bid.id;
        v_refunded := array_append(v_refunded, v_bid.member_id);

        IF v_bid.user_id IS NOT NULL THEN
          INSERT INTO public.notifications (user_id, server_id, type, title, body, metadata)
          VALUES (v_bid.user_id, v_server_id, 'dkp_lost',
            'Auction ended — you did not win',
            'You did not win "' || COALESCE(v_item_name, 'Unknown item') || '". Your DKP has been refunded.',
            jsonb_build_object('auction_id', p_auction_id, 'item_name', v_item_name));
        END IF;
      END LOOP;
    END IF;
  END IF;

  UPDATE public.dkp_auctions SET status = 'resolved' WHERE id = p_auction_id;

  SELECT COUNT(*) INTO v_active_count FROM public.dkp_auctions WHERE item_id = v_item_id AND status = 'active';
  IF v_active_count = 0 THEN
    UPDATE public.items SET is_up_for_bid = false, bid_end_time = NULL WHERE id = v_item_id;
  END IF;

  -- Self-describing terminal event: enough for clients to patch caches without
  -- refetching. kind stays 'auction_resolved' for old-bundle compatibility;
  -- new clients branch on `cancelled`.
  PERFORM public.dkp_broadcast(v_server_id, 'sync', jsonb_build_object(
    'kind', 'auction_resolved',
    'auctionId', p_auction_id,
    'cancelled', v_cancelled,
    'winnerId', v_winner_member_id,
    'winnerName', v_winner_name,
    'winningBid', v_winner_amount,
    'bidCount', v_auction.bid_count,
    'refundedMemberIds', to_jsonb(v_refunded),
    'ts', now()
  ));
END;
$$;


ALTER FUNCTION "public"."resolve_auction"("p_auction_id" "uuid", "p_winner_bid_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."restore_server"("p_server_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT (public.is_admin()
          OR coalesce(auth.role(), '') = 'service_role'
          OR EXISTS (SELECT 1 FROM public.servers s WHERE s.id = p_server_id AND s.owner_id = auth.uid())
          OR EXISTS (SELECT 1 FROM public.server_members sm
                     WHERE sm.server_id = p_server_id AND sm.user_id = auth.uid() AND sm.role = 'owner')) THEN
    RAISE EXCEPTION 'Only the server owner or an admin can restore this server' USING ERRCODE = '42501';
  END IF;
  UPDATE public.servers SET deleted_at = NULL WHERE id = p_server_id;
END;
$$;


ALTER FUNCTION "public"."restore_server"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."review_claim_request"("p_request_id" "uuid", "p_action" "text", "p_reason" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID;
  v_user_id UUID;
  v_requested_name TEXT;
  v_member_id UUID;
  v_existing_user_id UUID;
BEGIN
  SELECT server_id, user_id, requested_name 
  INTO v_server_id, v_user_id, v_requested_name
  FROM public.member_claim_requests WHERE id = p_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Claim request not found';
  END IF;

  IF p_action = 'accept' THEN
    -- Find the member by name (case-insensitive, trimmed)
    SELECT id, user_id INTO v_member_id, v_existing_user_id
    FROM public.members
    WHERE server_id = v_server_id 
      AND LOWER(TRIM(name)) = LOWER(TRIM(v_requested_name))
    LIMIT 1;

    IF v_member_id IS NULL THEN
      RAISE EXCEPTION 'Member "%" not found in this server.', trim(v_requested_name);
    END IF;

    -- If member is already linked to a different user, reject
    IF v_existing_user_id IS NOT NULL AND v_existing_user_id != v_user_id THEN
      RAISE EXCEPTION 'Member "%" is already claimed by another user.', trim(v_requested_name);
    END IF;

    -- Link member to the claiming user
    UPDATE public.members SET user_id = v_user_id
    WHERE id = v_member_id AND user_id IS NULL;

    -- Add to server_members
    INSERT INTO public.server_members (server_id, user_id, role)
    VALUES (v_server_id, v_user_id, 'member')
    ON CONFLICT (server_id, user_id) DO NOTHING;

    -- Update claim status
    UPDATE public.member_claim_requests 
    SET status = 'accepted', reviewer_id = auth.uid(), resolved_at = now()
    WHERE id = p_request_id;

  ELSIF p_action = 'decline' THEN
    UPDATE public.member_claim_requests 
    SET status = 'declined', reviewer_id = auth.uid(), 
        decline_reason = p_reason, resolved_at = now()
    WHERE id = p_request_id;
  ELSE
    RAISE EXCEPTION 'Invalid action: %', p_action;
  END IF;

  RETURN v_member_id;
END;
$$;


ALTER FUNCTION "public"."review_claim_request"("p_request_id" "uuid", "p_action" "text", "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."rls_auto_enable"() RETURNS "event_trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."rls_auto_enable"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."run_test_cron"() RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  srv record;
  boss record;
  last_death timestamptz;
  spawn_time timestamptz;
  kill_time timestamptz;
  death_id uuid;
  member record;
  guild_ids uuid[];
  picked_guild_id uuid;
  total_kills int := 0;
BEGIN
  -- Mark as running
  UPDATE public.test_cron_status SET last_run = now(), active = true WHERE id = 1;
  FOR srv IN
    SELECT id, name FROM public.servers
    WHERE deleted_at IS NULL AND lower(name) LIKE '%test%'
  LOOP
    guild_ids := ARRAY(
      SELECT id FROM public.guilds WHERE server_id = srv.id ORDER BY name
    );
    FOR boss IN
      SELECT * FROM public.bosses
      WHERE server_id = srv.id AND is_enabled = true AND deleted_at IS NULL AND spawn_type = 'fixed_hours'
    LOOP
      SELECT death_time INTO last_death
      FROM public.death_records
      WHERE boss_id = boss.id AND server_id = srv.id
      ORDER BY death_time DESC LIMIT 1;
      IF last_death IS NOT NULL THEN
        spawn_time := last_death + (COALESCE(boss.respawn_hours, 24) || ' hours')::interval;
      ELSE
        spawn_time := now() - (COALESCE(boss.respawn_hours, 24) || ' hours')::interval;
      END IF;
      IF spawn_time <= now() THEN
        kill_time := spawn_time + (random() * extract(epoch from (now() - spawn_time)) || ' seconds')::interval;
        IF kill_time > now() THEN kill_time := now(); END IF;
        IF array_length(guild_ids, 1) > 0 THEN
          picked_guild_id := guild_ids[1 + floor(random() * array_length(guild_ids, 1))];
          INSERT INTO public.death_records (boss_id, server_id, death_time, owner_guild_id)
          VALUES (boss.id, srv.id, kill_time, picked_guild_id)
          RETURNING id INTO death_id;
        ELSE
          INSERT INTO public.death_records (boss_id, server_id, death_time)
          VALUES (boss.id, srv.id, kill_time)
          RETURNING id INTO death_id;
        END IF;
        FOR member IN
          SELECT id FROM public.members WHERE server_id = srv.id
          ORDER BY random() LIMIT (3 + floor(random() * 6))
        LOOP
          INSERT INTO public.attendance_records (death_record_id, member_id, server_id)
          VALUES (death_id, member.id, srv.id)
          ON CONFLICT (death_record_id, member_id) DO NOTHING;
        END LOOP;
        UPDATE public.bosses
        SET rotation_counter = COALESCE(rotation_counter, 0) + 1
        WHERE id = boss.id;
        total_kills := total_kills + 1;
      END IF;
    END LOOP;
  END LOOP;
  RETURN 'Simulated ' || total_kills || ' kills';
END;
$$;


ALTER FUNCTION "public"."run_test_cron"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."search_items_by_game"("p_game" "text", "p_query" "text" DEFAULT NULL::"text") RETURNS TABLE("id" "uuid", "name" "text", "game" "text", "image_url" "text", "description" "text", "rarity" "text", "created_by_username" "text", "created_at" timestamp with time zone, "server_count" bigint)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT
    i.id,
    i.name,
    i.game,
    i.image_url,
    i.description,
    i.rarity,
    i.created_by_username,
    i.created_at,
    (SELECT COUNT(DISTINCT d.server_id) FROM public.distributions d WHERE d.item_id = i.id) AS server_count
  FROM public.items i
  WHERE i.game = p_game
    AND (p_query IS NULL OR i.name ILIKE '%' || p_query || '%')
  ORDER BY i.name;
$$;


ALTER FUNCTION "public"."search_items_by_game"("p_game" "text", "p_query" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."seed_bosses_from_game"("p_server_id" "uuid", "p_game_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_count INTEGER;
BEGIN
  INSERT INTO public.bosses (server_id, template_id, name, spawn_type, respawn_hours, schedule, is_enabled, is_custom, boss_points, points)
  SELECT p_server_id, bt.id, bt.name, bt.spawn_type, bt.respawn_hours, bt.schedule, true, false, COALESCE(bt.points, 1), COALESCE(bt.points, 1)
  FROM public.boss_templates bt
  WHERE bt.game_id = p_game_id;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;


ALTER FUNCTION "public"."seed_bosses_from_game"("p_server_id" "uuid", "p_game_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_activity_parties"("p_activity_instance_id" "uuid", "p_parties" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  -- Delete existing parties for this instance
  DELETE FROM public.activity_parties WHERE activity_instance_id = p_activity_instance_id;
  -- Insert new parties
  FOR i IN 0..jsonb_array_length(p_parties) - 1 LOOP
    INSERT INTO public.activity_parties (activity_instance_id, party_number, member_ids)
    VALUES (
      p_activity_instance_id,
      (p_parties->i->>'party_number')::INTEGER,
      (SELECT array_agg(v::UUID) FROM jsonb_array_elements_text(p_parties->i->'member_ids') v)
    );
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."set_activity_parties"("p_activity_instance_id" "uuid", "p_parties" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_activity_party_leaders"("p_activity_instance_id" "uuid", "p_leaders" "jsonb") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  UPDATE public.activity_instances
  SET party_leaders = p_leaders
  WHERE id = p_activity_instance_id;
$$;


ALTER FUNCTION "public"."set_activity_party_leaders"("p_activity_instance_id" "uuid", "p_leaders" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_activity_rally_images"("p_activity_instance_id" "uuid", "p_images" "text"[]) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  UPDATE public.activity_instances
  SET rally_images = p_images
  WHERE id = p_activity_instance_id;
$$;


ALTER FUNCTION "public"."set_activity_rally_images"("p_activity_instance_id" "uuid", "p_images" "text"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_boss_points"("p_boss_id" "uuid", "p_points" integer) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_server_id UUID;
BEGIN
  SELECT server_id INTO v_server_id FROM public.bosses WHERE id = p_boss_id;
  IF v_server_id IS NULL THEN
    RAISE EXCEPTION 'Boss not found';
  END IF;
  -- Only moderators and owners of this server
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = v_server_id
      AND sm.user_id = auth.uid()
      AND sm.role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Only server moderators/owners can set boss points';
  END IF;
  IF p_points < 0 THEN
    RAISE EXCEPTION 'Boss points cannot be negative';
  END IF;
  UPDATE public.bosses SET boss_points = p_points, updated_at = now()
  WHERE id = p_boss_id;
END;
$$;


ALTER FUNCTION "public"."set_boss_points"("p_boss_id" "uuid", "p_points" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_boss_rotation"("p_boss_id" "uuid", "p_index" integer) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_counter INTEGER;
BEGIN
  UPDATE public.bosses
  SET rotation_counter = p_index + 1
  WHERE id = p_boss_id
  RETURNING rotation_counter INTO v_counter;

  RETURN v_counter;
END;
$$;


ALTER FUNCTION "public"."set_boss_rotation"("p_boss_id" "uuid", "p_index" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_boss_salary"("p_boss_id" "uuid", "p_has_salary" boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.bosses SET has_salary = p_has_salary WHERE id = p_boss_id;
END; $$;


ALTER FUNCTION "public"."set_boss_salary"("p_boss_id" "uuid", "p_has_salary" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_death_display_guild"("p_death_record_id" "uuid", "p_guild_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE public.death_records
  SET display_owner_guild_id = p_guild_id
  WHERE id = p_death_record_id;
END;
$$;


ALTER FUNCTION "public"."set_death_display_guild"("p_death_record_id" "uuid", "p_guild_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_member_classes"("p_server_id" "uuid", "p_classes" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  DELETE FROM public.app_settings WHERE server_id = p_server_id AND key = 'member_classes';
  INSERT INTO public.app_settings (server_id, key, value)
  VALUES (p_server_id, 'member_classes', jsonb_build_object('classes', p_classes));
END; $$;


ALTER FUNCTION "public"."set_member_classes"("p_server_id" "uuid", "p_classes" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_notification_prefix"("p_server_id" "uuid", "p_prefix" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = p_server_id
      AND sm.user_id = auth.uid()
      AND sm.role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Only server moderators/owners can set notification prefix';
  END IF;
  UPDATE public.servers SET notification_prefix = p_prefix WHERE id = p_server_id;
END;
$$;


ALTER FUNCTION "public"."set_notification_prefix"("p_server_id" "uuid", "p_prefix" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_server_webhook"("s_id" "uuid", "webhook_url" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.servers WHERE id = s_id AND owner_id = auth.uid()
  ) OR EXISTS (
    SELECT 1 FROM public.server_members WHERE server_id = s_id AND user_id = auth.uid() AND role = 'moderator'
  ) THEN
    UPDATE public.servers SET discord_webhook_url = set_server_webhook.webhook_url WHERE id = s_id;
  ELSE
    RAISE EXCEPTION 'Only server owners and moderators can configure the webhook';
  END IF;
END;
$$;


ALTER FUNCTION "public"."set_server_webhook"("s_id" "uuid", "webhook_url" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."snapshot_covering_kill"("p_server_id" "uuid", "p_guild_name" "text", "p_death_time" timestamp with time zone) RETURNS "uuid"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT ls.id
  FROM public.leaderboard_snapshots ls
  WHERE ls.server_id = p_server_id
    AND ls.period = 'weekly:' || p_guild_name
    AND p_death_time > COALESCE(ls.period_start, '-infinity'::timestamptz)
    AND p_death_time <= ls.finalized_at
  ORDER BY ls.finalized_at ASC
  LIMIT 1;
$$;


ALTER FUNCTION "public"."snapshot_covering_kill"("p_server_id" "uuid", "p_guild_name" "text", "p_death_time" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."soft_delete_boss"("p_boss_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.bosses SET is_enabled = false, deleted_at = now() WHERE id = p_boss_id;
END; $$;


ALTER FUNCTION "public"."soft_delete_boss"("p_boss_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."submit_claim_request"("p_server_id" "uuid", "p_requested_name" "text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_id UUID;
  v_member_exists BOOLEAN;
BEGIN
  -- Check if the requested name exists in the server
  SELECT EXISTS(
    SELECT 1 FROM public.members
    WHERE server_id = p_server_id
      AND LOWER(TRIM(name)) = LOWER(TRIM(p_requested_name))
  ) INTO v_member_exists;

  IF NOT v_member_exists THEN
    RAISE EXCEPTION 'Member "%" not found in this server. Make sure the name matches exactly.', trim(p_requested_name);
  END IF;

  -- H2 FIX: Prevent duplicate pending claims for same server
  IF EXISTS (
    SELECT 1 FROM public.member_claim_requests
    WHERE server_id = p_server_id AND user_id = auth.uid() AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'You already have a pending claim for this server.';
  END IF;

  INSERT INTO public.member_claim_requests (server_id, user_id, requested_name)
  VALUES (p_server_id, auth.uid(), trim(p_requested_name))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;


ALTER FUNCTION "public"."submit_claim_request"("p_server_id" "uuid", "p_requested_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_activity_template"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.activities
  SET name = NEW.name,
      schedule_type = NEW.schedule_type,
      schedule = NEW.schedule,
      duration_minutes = NEW.duration_minutes,
      points_per_participant = NEW.points_per_participant,
      party_size = NEW.party_size,
      category = NEW.category,
      tags = NEW.tags
  WHERE template_id = NEW.id;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."sync_activity_template"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_boss_template"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.bosses
  SET name = NEW.name,
      spawn_type = NEW.spawn_type,
      respawn_hours = NEW.respawn_hours,
      schedule = NEW.schedule,
      is_recurring = NEW.is_recurring,
      category = NEW.category,
      tags = NEW.tags,
      points = NEW.points
  WHERE template_id = NEW.id;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."sync_boss_template"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."toggle_activity_enabled"("p_activity_id" "uuid", "p_enabled" boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.activities SET is_enabled = p_enabled WHERE id = p_activity_id;
END; $$;


ALTER FUNCTION "public"."toggle_activity_enabled"("p_activity_id" "uuid", "p_enabled" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."toggle_boss_enabled"("p_boss_id" "uuid", "p_enabled" boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.bosses SET is_enabled = p_enabled WHERE id = p_boss_id;
END; $$;


ALTER FUNCTION "public"."toggle_boss_enabled"("p_boss_id" "uuid", "p_enabled" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."toggle_item_distributed"("p_item_id" "uuid", "p_auction_round" integer, "p_auction_id" "uuid", "p_distributed" boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF p_distributed THEN
    INSERT INTO public.dkp_distributed (item_id, auction_round, auction_id)
    VALUES (p_item_id, p_auction_round, p_auction_id)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.dkp_distributed
    WHERE item_id = p_item_id AND auction_round = p_auction_round AND auction_id = p_auction_id;
  END IF;
END;
$$;


ALTER FUNCTION "public"."toggle_item_distributed"("p_item_id" "uuid", "p_auction_round" integer, "p_auction_id" "uuid", "p_distributed" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."toggle_viewer_can_edit"("p_server_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_new_val boolean;
BEGIN
  PERFORM public.assert_viewer_link_manager(p_server_id);
  UPDATE public.servers
  SET viewer_can_edit = NOT COALESCE(viewer_can_edit, false)
  WHERE id = p_server_id
  RETURNING viewer_can_edit INTO v_new_val;
  RETURN v_new_val;
END;
$$;


ALTER FUNCTION "public"."toggle_viewer_can_edit"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."toggle_viewer_can_mark_died"("p_server_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_new_val boolean;
BEGIN
  PERFORM public.assert_viewer_link_manager(p_server_id);
  UPDATE public.servers
  SET viewer_can_mark_died = NOT COALESCE(viewer_can_mark_died, false)
  WHERE id = p_server_id
  RETURNING viewer_can_mark_died INTO v_new_val;
  RETURN v_new_val;
END;
$$;


ALTER FUNCTION "public"."toggle_viewer_can_mark_died"("p_server_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."transfer_server_ownership"("s_id" "uuid", "new_owner_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  old_owner_id UUID;
  server_name TEXT;
BEGIN
  -- Get current owner and name before change
  SELECT owner_id, name INTO old_owner_id, server_name FROM servers WHERE id = s_id;
  -- Verify caller is the current owner
  IF old_owner_id IS NULL OR old_owner_id != auth.uid() THEN
    RAISE EXCEPTION 'Only the server owner can transfer ownership';
  END IF;
  -- Verify new owner is a moderator of this server
  IF NOT EXISTS (SELECT 1 FROM server_members WHERE server_id = s_id AND user_id = new_owner_id AND role = 'moderator') THEN
    RAISE EXCEPTION 'New owner must be a moderator of this server';
  END IF;
  -- Transfer ownership
  UPDATE servers SET owner_id = new_owner_id WHERE id = s_id;
  -- Demote old owner to moderator
  UPDATE server_members SET role = 'moderator' WHERE server_id = s_id AND user_id = auth.uid();
  -- Promote new owner
  INSERT INTO server_members (server_id, user_id, role)
  VALUES (s_id, new_owner_id, 'owner')
  ON CONFLICT (server_id, user_id) DO UPDATE SET role = 'owner';
  -- Audit log
  PERFORM log_admin_action('transfer_ownership', 'server', s_id::text,
    jsonb_build_object(
      'server_name', server_name,
      'old_owner', old_owner_id,
      'new_owner', new_owner_id
    ));
END;
$$;


ALTER FUNCTION "public"."transfer_server_ownership"("s_id" "uuid", "new_owner_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."unlink_member"("p_member_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID;
  v_user_id UUID;
  v_member_name TEXT;
  v_other_members INTEGER;
BEGIN
  -- Get the member's server and linked user
  SELECT server_id, user_id, name INTO v_server_id, v_user_id, v_member_name
  FROM public.members WHERE id = p_member_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found'; END IF;
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Member is not claimed'; END IF;

  -- Only owner/moderator of that server can unlink
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members
    WHERE server_id = v_server_id AND user_id = auth.uid()
      AND role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  -- Clear the link
  UPDATE public.members SET user_id = NULL WHERE id = p_member_id;

  -- If the unlinked user has no other members in this server, remove from server_members
  SELECT COUNT(*) INTO v_other_members FROM public.members
  WHERE server_id = v_server_id AND user_id = v_user_id;

  IF v_other_members = 0 THEN
    DELETE FROM public.server_members
    WHERE server_id = v_server_id AND user_id = v_user_id AND role = 'member';
  END IF;

  -- Notify the unlinked user
  INSERT INTO public.notifications (user_id, server_id, type, title, body, metadata)
  VALUES (v_user_id, v_server_id, 'member_unlinked',
    'Member unlinked',
    '"' || v_member_name || '" has been unlinked from your account by a server moderator. You may submit a new claim if this was a mistake.',
    jsonb_build_object('member_id', p_member_id, 'member_name', v_member_name));

  -- Also mark any accepted claim requests for this member as "unlinked"
  UPDATE public.member_claim_requests
  SET status = 'declined', decline_reason = 'Claim unlinked by staff', resolved_at = now()
  WHERE server_id = v_server_id AND user_id = v_user_id
    AND requested_name ILIKE v_member_name
    AND status = 'accepted';
END;
$$;


ALTER FUNCTION "public"."unlink_member"("p_member_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."unlink_party"("p_party_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE public.static_parties
  SET boss_id = NULL, activity_id = NULL
  WHERE id = p_party_id;
END; $$;


ALTER FUNCTION "public"."unlink_party"("p_party_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."unmark_item_from_bid"("p_item_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_bid RECORD;
  v_server_id UUID;
BEGIN
  SELECT server_id INTO v_server_id FROM public.items WHERE id = p_item_id;

  -- H6 FIX: Staff-only check
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = v_server_id AND sm.user_id = auth.uid()
      AND sm.role IN ('owner', 'moderator')
  ) THEN
    RAISE EXCEPTION 'Only server staff can unmark items from bid';
  END IF;

  FOR v_bid IN
    SELECT id, member_id, bid_amount FROM public.dkp_bids
    WHERE item_id = p_item_id AND status = 'active'
  LOOP
    INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
    VALUES (v_server_id, v_bid.member_id, v_bid.bid_amount, 'earn_refund', 'Auction cancelled', v_bid.id, 'bid');
    UPDATE public.dkp_bids SET status = 'cancelled', resolved_at = now() WHERE id = v_bid.id;
  END LOOP;

  UPDATE public.items SET is_up_for_bid = false, dkp_cost = NULL, bid_end_time = NULL WHERE id = p_item_id;
END;
$$;


ALTER FUNCTION "public"."unmark_item_from_bid"("p_item_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_custom_activity"("p_activity_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb", "p_duration_minutes" integer, "p_points_per_participant" integer, "p_party_size" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM public.assert_server_staff(
    (SELECT a.server_id FROM public.activities a WHERE a.id = p_activity_id));
  UPDATE public.activities SET
    name = p_name, schedule_type = p_schedule_type,
    schedule = p_schedule, duration_minutes = p_duration_minutes,
    points_per_participant = p_points_per_participant,
    party_size = p_party_size, category = p_category,
    tags = p_tags, image_url = p_image_url
  WHERE id = p_activity_id;
END;
$$;


ALTER FUNCTION "public"."update_custom_activity"("p_activity_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb", "p_duration_minutes" integer, "p_points_per_participant" integer, "p_party_size" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_custom_boss"("p_boss_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" numeric, "p_schedule" "jsonb", "p_is_recurring" boolean, "p_boss_points" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM public.assert_server_staff(
    (SELECT b.server_id FROM public.bosses b WHERE b.id = p_boss_id));
  UPDATE public.bosses SET
    name = p_name, spawn_type = p_spawn_type,
    respawn_hours = p_respawn_hours, schedule = p_schedule,
    is_recurring = p_is_recurring, boss_points = p_boss_points,
    category = p_category, tags = p_tags,
    image_url = p_image_url
  WHERE id = p_boss_id;
END;
$$;


ALTER FUNCTION "public"."update_custom_boss"("p_boss_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" numeric, "p_schedule" "jsonb", "p_is_recurring" boolean, "p_boss_points" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_member_stats"("p_member_id" "uuid", "p_combat_power" integer, "p_class" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM public.assert_server_staff(
    (SELECT m.server_id FROM public.members m WHERE m.id = p_member_id));
  UPDATE public.members SET combat_power = p_combat_power, class = p_class
  WHERE id = p_member_id;
END;
$$;


ALTER FUNCTION "public"."update_member_stats"("p_member_id" "uuid", "p_combat_power" integer, "p_class" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "public"."update_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."upsert_boss_guild_points"("p_boss_id" "uuid", "p_guild_id" "uuid", "p_points" integer DEFAULT NULL::integer, "p_has_salary" boolean DEFAULT NULL::boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_count INT;
BEGIN
  -- Verify caller is a member of the boss's server (owner, moderator, or regular member)
  IF NOT EXISTS (
    SELECT 1 FROM public.bosses b
    JOIN public.server_members sm ON sm.server_id = b.server_id
    WHERE b.id = p_boss_id AND sm.user_id = auth.uid()
  ) THEN
    -- Also allow platform admins
    IF NOT coalesce(public.is_admin(), false) THEN
      RAISE EXCEPTION 'You are not a member of the server that owns this boss';
    END IF;
  END IF;
  -- Check if any rows exist for this boss+guild
  SELECT COUNT(*) INTO v_count FROM public.boss_guilds
  WHERE boss_id = p_boss_id AND guild_id = p_guild_id;
  IF v_count > 0 THEN
    -- Update ALL existing rows for this boss+guild
    UPDATE public.boss_guilds SET
      points = COALESCE(p_points, points),
      has_salary = COALESCE(p_has_salary, has_salary)
    WHERE boss_id = p_boss_id AND guild_id = p_guild_id;
  ELSE
    -- Insert a points/salary-only row (not a guild assignment)
    INSERT INTO public.boss_guilds (boss_id, guild_id, sort_order, day_of_week, mode, points, has_salary)
    VALUES (p_boss_id, p_guild_id, -1, NULL, 'rotation', p_points, COALESCE(p_has_salary, false));
  END IF;
END;
$$;


ALTER FUNCTION "public"."upsert_boss_guild_points"("p_boss_id" "uuid", "p_guild_id" "uuid", "p_points" integer, "p_has_salary" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean DEFAULT false, "p_can_manage_guilds" boolean DEFAULT false, "p_can_record_death" boolean DEFAULT false, "p_can_manage_spawns" boolean DEFAULT false, "p_can_manage_members" boolean DEFAULT false, "p_can_manage_points" boolean DEFAULT false, "p_can_manage_integrations" boolean DEFAULT false, "p_can_manage_server_content" boolean DEFAULT false) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = p_server_id
      AND sm.user_id = auth.uid()
      AND sm.role = 'owner'
  ) AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only server owners can manage moderator permissions';
  END IF;
  INSERT INTO public.moderator_permissions (
    server_id, user_id,
    can_access_settings, can_manage_guilds, can_record_death,
    can_manage_spawns, can_manage_members, can_manage_points,
    can_manage_integrations, can_manage_server_content
  ) VALUES (
    p_server_id, p_user_id,
    p_can_access_settings, p_can_manage_guilds, p_can_record_death,
    p_can_manage_spawns, p_can_manage_members, p_can_manage_points,
    p_can_manage_integrations, p_can_manage_server_content
  )
  ON CONFLICT (server_id, user_id) DO UPDATE SET
    can_access_settings = EXCLUDED.can_access_settings,
    can_manage_guilds = EXCLUDED.can_manage_guilds,
    can_record_death = EXCLUDED.can_record_death,
    can_manage_spawns = EXCLUDED.can_manage_spawns,
    can_manage_members = EXCLUDED.can_manage_members,
    can_manage_points = EXCLUDED.can_manage_points,
    can_manage_integrations = EXCLUDED.can_manage_integrations,
    can_manage_server_content = EXCLUDED.can_manage_server_content;
END;
$$;


ALTER FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean, "p_can_manage_guilds" boolean, "p_can_record_death" boolean, "p_can_manage_spawns" boolean, "p_can_manage_members" boolean, "p_can_manage_points" boolean, "p_can_manage_integrations" boolean, "p_can_manage_server_content" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean DEFAULT false, "p_can_manage_guilds" boolean DEFAULT false, "p_can_manage_viewer_key" boolean DEFAULT false, "p_can_change_timezone" boolean DEFAULT false, "p_can_manage_boss_guilds" boolean DEFAULT false, "p_can_manage_moderators" boolean DEFAULT false, "p_can_access_integrations" boolean DEFAULT false, "p_can_edit_participants" boolean DEFAULT false, "p_can_export_attendance" boolean DEFAULT false, "p_can_manage_raid_members" boolean DEFAULT false, "p_can_adjust_points" boolean DEFAULT false, "p_can_record_death" boolean DEFAULT false, "p_can_edit_death_records" boolean DEFAULT false, "p_can_set_spawn" boolean DEFAULT false, "p_can_rotate_guilds" boolean DEFAULT false, "p_can_announce_discord" boolean DEFAULT false) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  -- Verify caller is owner or admin
  IF NOT (
    EXISTS (SELECT 1 FROM public.server_members sm WHERE sm.server_id = p_server_id AND sm.user_id = auth.uid() AND sm.role = 'owner')
    OR coalesce(public.is_admin(), false)
  ) THEN
    RAISE EXCEPTION 'Only server owners and platform admins can update moderator permissions';
  END IF;
  -- Check if row exists; update or insert accordingly (avoids ON CONFLICT issues)
  IF EXISTS (SELECT 1 FROM public.moderator_permissions WHERE server_id = p_server_id AND user_id = p_user_id) THEN
    UPDATE public.moderator_permissions SET
      can_access_settings = p_can_access_settings,
      can_manage_guilds = p_can_manage_guilds,
      can_manage_viewer_key = p_can_manage_viewer_key,
      can_change_timezone = p_can_change_timezone,
      can_manage_boss_guilds = p_can_manage_boss_guilds,
      can_manage_moderators = p_can_manage_moderators,
      can_access_integrations = p_can_access_integrations,
      can_edit_participants = p_can_edit_participants,
      can_export_attendance = p_can_export_attendance,
      can_manage_raid_members = p_can_manage_raid_members,
      can_adjust_points = p_can_adjust_points,
      can_record_death = p_can_record_death,
      can_edit_death_records = p_can_edit_death_records,
      can_set_spawn = p_can_set_spawn,
      can_rotate_guilds = p_can_rotate_guilds,
      can_announce_discord = p_can_announce_discord
    WHERE server_id = p_server_id AND user_id = p_user_id;
  ELSE
    INSERT INTO public.moderator_permissions (
      server_id, user_id,
      can_access_settings, can_manage_guilds, can_manage_viewer_key,
      can_change_timezone, can_manage_boss_guilds, can_manage_moderators,
      can_access_integrations, can_edit_participants, can_export_attendance,
      can_manage_raid_members, can_adjust_points, can_record_death,
      can_edit_death_records, can_set_spawn, can_rotate_guilds,
      can_announce_discord
    )
    VALUES (
      p_server_id, p_user_id,
      p_can_access_settings, p_can_manage_guilds, p_can_manage_viewer_key,
      p_can_change_timezone, p_can_manage_boss_guilds, p_can_manage_moderators,
      p_can_access_integrations, p_can_edit_participants, p_can_export_attendance,
      p_can_manage_raid_members, p_can_adjust_points, p_can_record_death,
      p_can_edit_death_records, p_can_set_spawn, p_can_rotate_guilds,
      p_can_announce_discord
    );
  END IF;
END;
$$;


ALTER FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean, "p_can_manage_guilds" boolean, "p_can_manage_viewer_key" boolean, "p_can_change_timezone" boolean, "p_can_manage_boss_guilds" boolean, "p_can_manage_moderators" boolean, "p_can_access_integrations" boolean, "p_can_edit_participants" boolean, "p_can_export_attendance" boolean, "p_can_manage_raid_members" boolean, "p_can_adjust_points" boolean, "p_can_record_death" boolean, "p_can_edit_death_records" boolean, "p_can_set_spawn" boolean, "p_can_rotate_guilds" boolean, "p_can_announce_discord" boolean) OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."attendance_records" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "death_record_id" "uuid" NOT NULL,
    "member_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "server_id" "uuid",
    "checkin_session_id" "uuid"
);


ALTER TABLE "public"."attendance_records" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."viewer_add_attendance"("p_death_record_id" "uuid", "p_member_id" "uuid", "p_viewer_key" "text") RETURNS SETOF "public"."attendance_records"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_server_id uuid;
begin
  -- Validate viewer key against the death record's server
  select server_id into v_server_id from death_records where id = p_death_record_id;
  if not exists (select 1 from servers where invite_code = p_viewer_key and id = v_server_id) then
    raise exception 'Invalid viewer key';
  end if;
  return query
    insert into attendance_records (death_record_id, member_id, server_id)
    values (p_death_record_id, p_member_id, v_server_id)
    on conflict (death_record_id, member_id) do nothing
    returning *;
end;
$$;


ALTER FUNCTION "public"."viewer_add_attendance"("p_death_record_id" "uuid", "p_member_id" "uuid", "p_viewer_key" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."viewer_delete_death_record"("p_death_record_id" "uuid", "p_viewer_key" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_server_id uuid;
begin
  -- Validate viewer key against the death record's server
  select server_id into v_server_id from death_records where id = p_death_record_id;
  if not exists (select 1 from servers where invite_code = p_viewer_key and id = v_server_id) then
    raise exception 'Invalid viewer key';
  end if;
  delete from death_records where id = p_death_record_id;
end;
$$;


ALTER FUNCTION "public"."viewer_delete_death_record"("p_death_record_id" "uuid", "p_viewer_key" "text") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."activities" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "template_id" "uuid",
    "name" "text" NOT NULL,
    "schedule_type" "text" NOT NULL,
    "schedule" "jsonb",
    "duration_minutes" integer,
    "points_per_participant" integer DEFAULT 1 NOT NULL,
    "party_size" integer,
    "is_enabled" boolean DEFAULT true NOT NULL,
    "is_custom" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "category" "text",
    "tags" "text"[] DEFAULT '{}'::"text"[],
    "image_url" "text",
    "deleted_at" timestamp with time zone,
    "schedule_tz" "text",
    CONSTRAINT "activities_schedule_type_check" CHECK (("schedule_type" = ANY (ARRAY['fixed_hours'::"text", 'fixed_schedule'::"text", 'one_time'::"text"])))
);

ALTER TABLE ONLY "public"."activities" REPLICA IDENTITY FULL;


ALTER TABLE "public"."activities" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."viewer_get_activities"("v_server_id" "uuid", "v_key" "text") RETURNS SETOF "public"."activities"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.servers WHERE id = v_server_id AND viewer_key = v_key::UUID) THEN
    RAISE EXCEPTION 'Invalid viewer key';
  END IF;
  RETURN QUERY SELECT * FROM public.activities WHERE server_id = v_server_id AND is_enabled = true ORDER BY name;
END;
$$;


ALTER FUNCTION "public"."viewer_get_activities"("v_server_id" "uuid", "v_key" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."viewer_get_activity_instances"("v_server_id" "uuid", "v_key" "text") RETURNS TABLE("id" "uuid", "activity_id" "uuid", "start_time" timestamp with time zone, "end_time" timestamp with time zone, "created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.servers WHERE id = v_server_id AND viewer_key = v_key::UUID) THEN
    RAISE EXCEPTION 'Invalid viewer key';
  END IF;
  RETURN QUERY
  SELECT ai.id, ai.activity_id, ai.start_time, ai.end_time, ai.created_at
  FROM public.activity_instances ai
  JOIN public.activities a ON a.id = ai.activity_id
  WHERE a.server_id = v_server_id
  ORDER BY ai.start_time DESC
  LIMIT 200;
END;
$$;


ALTER FUNCTION "public"."viewer_get_activity_instances"("v_server_id" "uuid", "v_key" "text") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."activity_parties" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "activity_instance_id" "uuid" NOT NULL,
    "party_number" integer NOT NULL,
    "member_ids" "uuid"[] DEFAULT '{}'::"uuid"[] NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."activity_parties" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."viewer_get_activity_parties"("v_instance_id" "uuid", "v_key" "text") RETURNS SETOF "public"."activity_parties"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_server_id UUID;
BEGIN
  SELECT a.server_id INTO v_server_id
  FROM public.activity_instances ai
  JOIN public.activities a ON a.id = ai.activity_id
  WHERE ai.id = v_instance_id;
  IF NOT EXISTS (SELECT 1 FROM public.servers WHERE id = v_server_id AND viewer_key = v_key::UUID) THEN
    RAISE EXCEPTION 'Invalid viewer key';
  END IF;
  RETURN QUERY SELECT * FROM public.activity_parties WHERE activity_instance_id = v_instance_id ORDER BY party_number;
END;
$$;


ALTER FUNCTION "public"."viewer_get_activity_parties"("v_instance_id" "uuid", "v_key" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."viewer_insert_death_record"("p_boss_id" "uuid", "p_death_time" timestamp with time zone, "p_server_id" "uuid", "p_viewer_key" "text", "p_owner_guild_id" "uuid" DEFAULT NULL::"uuid") RETURNS SETOF "public"."death_records"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_server_id uuid;
begin
  -- Validate viewer key
  select id into v_server_id from servers where invite_code = p_viewer_key;
  if v_server_id is null or v_server_id <> p_server_id then
    raise exception 'Invalid viewer key';
  end if;
  return query
    insert into death_records (boss_id, user_id, death_time, server_id, owner_guild_id)
    values (p_boss_id, auth.uid(), p_death_time, p_server_id, p_owner_guild_id)
    returning *;
end;
$$;


ALTER FUNCTION "public"."viewer_insert_death_record"("p_boss_id" "uuid", "p_death_time" timestamp with time zone, "p_server_id" "uuid", "p_viewer_key" "text", "p_owner_guild_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."viewer_remove_attendance"("p_attendance_id" "uuid", "p_viewer_key" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_server_id uuid;
begin
  -- Validate viewer key against the attendance record's server
  select dr.server_id into v_server_id
  from attendance_records ar
  join death_records dr on dr.id = ar.death_record_id
  where ar.id = p_attendance_id;
  if not exists (select 1 from servers where invite_code = p_viewer_key and id = v_server_id) then
    raise exception 'Invalid viewer key';
  end if;
  delete from attendance_records where id = p_attendance_id;
end;
$$;


ALTER FUNCTION "public"."viewer_remove_attendance"("p_attendance_id" "uuid", "p_viewer_key" "text") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."members" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "server_id" "uuid",
    "guild_id" "uuid",
    "combat_power" integer,
    "class" "text",
    "discord_user_id" "text",
    "public_slug" "text" DEFAULT "substr"("md5"((("random"())::"text" || ("gen_random_uuid"())::"text")), 1, 12) NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "cp_updated_at" timestamp with time zone,
    "user_id" "uuid"
);


ALTER TABLE "public"."members" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."viewer_upsert_member"("p_name" "text", "p_server_id" "uuid", "p_viewer_key" "text") RETURNS SETOF "public"."members"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_server_id uuid;
  v_member_id uuid;
begin
  -- Validate viewer key
  select id into v_server_id from servers where invite_code = p_viewer_key;
  if v_server_id is null or v_server_id <> p_server_id then
    raise exception 'Invalid viewer key';
  end if;
  -- Upsert member
  select id into v_member_id from members where name = p_name;
  if v_member_id is null then
    return query insert into members (name) values (p_name) returning *;
  else
    return query select * from members where id = v_member_id;
  end if;
end;
$$;


ALTER FUNCTION "public"."viewer_upsert_member"("p_name" "text", "p_server_id" "uuid", "p_viewer_key" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."write_audit_entry"("p_action" "text", "p_server_id" "uuid", "p_target_type" "text" DEFAULT NULL::"text", "p_target_id" "text" DEFAULT NULL::"text", "p_details" "jsonb" DEFAULT '{}'::"jsonb", "p_viewer_key" "text" DEFAULT NULL::"text", "p_discord_actor" "text" DEFAULT NULL::"text") RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_id BIGINT;
  v_details JSONB;
BEGIN
  -- Service role (bot, seed scripts) bypasses auth checks entirely
  IF auth.role() = 'service_role' THEN
    v_details := p_details;
    IF p_discord_actor IS NOT NULL THEN
      v_details := v_details || jsonb_build_object('discord_user', p_discord_actor);
    END IF;
    INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details, viewer_key)
    VALUES (NULL, p_action, p_target_type, p_target_id, p_server_id, v_details, p_viewer_key)
    RETURNING id INTO v_id;
    RETURN v_id;
  END IF;

  -- Verify the caller is authorized for this server
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.server_members
    WHERE server_id = p_server_id
      AND user_id = auth.uid()
  ) THEN
    -- Viewer path: validate viewer_key belongs to this server
    IF p_viewer_key IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.servers
      WHERE id = p_server_id AND viewer_key = p_viewer_key
    ) THEN
      -- Valid viewer key — allow the write
      NULL;
    ELSE
      RAISE EXCEPTION 'You are not authorized to write audit entries for this server';
    END IF;
  END IF;

  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details, viewer_key)
  VALUES (auth.uid(), p_action, p_target_type, p_target_id, p_server_id, p_details, p_viewer_key)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;


ALTER FUNCTION "public"."write_audit_entry"("p_action" "text", "p_server_id" "uuid", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb", "p_viewer_key" "text", "p_discord_actor" "text") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."activity_assists" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "activity_id" "uuid" NOT NULL,
    "owner_guild_id" "uuid" NOT NULL,
    "assistant_guild_id" "uuid" NOT NULL,
    "server_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."activity_assists" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."activity_attendance" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "activity_instance_id" "uuid" NOT NULL,
    "member_id" "uuid" NOT NULL,
    "present" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."activity_attendance" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."activity_guilds" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "activity_id" "uuid" NOT NULL,
    "guild_id" "uuid" NOT NULL,
    "sort_order" integer,
    "day_of_week" integer,
    "mode" "text" DEFAULT 'rotation'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "points" integer,
    "has_salary" boolean DEFAULT false,
    CONSTRAINT "activity_guilds_mode_check" CHECK (("mode" = ANY (ARRAY['rotation'::"text", 'daily'::"text", 'schedule'::"text", 'all'::"text"])))
);


ALTER TABLE "public"."activity_guilds" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."activity_instances" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "activity_id" "uuid" NOT NULL,
    "start_time" timestamp with time zone NOT NULL,
    "end_time" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "rally_images" "text"[] DEFAULT '{}'::"text"[],
    "party_leaders" "jsonb" DEFAULT '{}'::"jsonb",
    "scan_results" "jsonb"
);

ALTER TABLE ONLY "public"."activity_instances" REPLICA IDENTITY FULL;


ALTER TABLE "public"."activity_instances" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."activity_templates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "game_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "schedule_type" "text" NOT NULL,
    "schedule" "jsonb",
    "duration_minutes" integer,
    "points_per_participant" integer DEFAULT 1 NOT NULL,
    "party_size" integer,
    "category" "text",
    "tags" "text"[] DEFAULT '{}'::"text"[],
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "image_url" "text",
    CONSTRAINT "activity_templates_schedule_type_check" CHECK (("schedule_type" = ANY (ARRAY['recurring'::"text", 'one_time'::"text"])))
);


ALTER TABLE "public"."activity_templates" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."admin_audit_log" (
    "id" bigint NOT NULL,
    "actor_id" "uuid",
    "action" "text" NOT NULL,
    "target_type" "text",
    "target_id" "text",
    "details" "jsonb" DEFAULT '{}'::"jsonb",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "server_id" "uuid",
    "viewer_key" "text"
);


ALTER TABLE "public"."admin_audit_log" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."admin_audit_log_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."admin_audit_log_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."admin_audit_log_id_seq" OWNED BY "public"."admin_audit_log"."id";



CREATE TABLE IF NOT EXISTS "public"."app_settings" (
    "key" "text" NOT NULL,
    "value" "text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "server_id" "uuid"
);


ALTER TABLE "public"."app_settings" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."boss_assists" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "boss_id" "uuid" NOT NULL,
    "owner_guild_id" "uuid" NOT NULL,
    "assistant_guild_id" "uuid" NOT NULL,
    "server_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."boss_assists" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."boss_guilds" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "boss_id" "uuid" NOT NULL,
    "guild_id" "uuid" NOT NULL,
    "sort_order" integer,
    "day_of_week" integer,
    "mode" "text" DEFAULT 'rotation'::"text",
    "has_salary" boolean DEFAULT false,
    "points" integer,
    CONSTRAINT "boss_guilds_day_of_week_check" CHECK ((("day_of_week" >= 0) AND ("day_of_week" <= 6))),
    CONSTRAINT "boss_guilds_mode_check" CHECK (("mode" = ANY (ARRAY['rotation'::"text", 'schedule'::"text", 'daily'::"text"])))
);


ALTER TABLE "public"."boss_guilds" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."boss_spawn_overrides" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "boss_id" "uuid" NOT NULL,
    "server_id" "uuid" NOT NULL,
    "death_time" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."boss_spawn_overrides" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."boss_templates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "game_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "spawn_type" "text" NOT NULL,
    "respawn_hours" integer,
    "schedule" "jsonb",
    "is_recurring" boolean DEFAULT true NOT NULL,
    "category" "text",
    "tags" "text"[] DEFAULT '{}'::"text"[],
    "points" integer DEFAULT 1 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "boss_templates_spawn_type_check" CHECK (("spawn_type" = ANY (ARRAY['fixed_hours'::"text", 'fixed_schedule'::"text"])))
);


ALTER TABLE "public"."boss_templates" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."bosses" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "spawn_type" "text" NOT NULL,
    "respawn_hours" integer,
    "schedule" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "template_id" "uuid",
    "is_recurring" boolean DEFAULT true NOT NULL,
    "is_enabled" boolean DEFAULT true NOT NULL,
    "category" "text",
    "tags" "text"[] DEFAULT '{}'::"text"[],
    "is_custom" boolean DEFAULT false NOT NULL,
    "points" integer DEFAULT 1 NOT NULL,
    "server_id" "uuid",
    "boss_points" integer DEFAULT 1,
    "rotation_counter" integer DEFAULT 1,
    "rotation_adjustment" integer,
    "has_salary" boolean DEFAULT false NOT NULL,
    "image_url" "text",
    "party_leader_id" "uuid",
    "deleted_at" timestamp with time zone,
    CONSTRAINT "bosses_spawn_type_check" CHECK (("spawn_type" = ANY (ARRAY['fixed_hours'::"text", 'fixed_schedule'::"text"])))
);

ALTER TABLE ONLY "public"."bosses" REPLICA IDENTITY FULL;


ALTER TABLE "public"."bosses" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."checkin_failures" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."checkin_failures" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."checkin_failures_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."checkin_failures_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."checkin_failures_id_seq" OWNED BY "public"."checkin_failures"."id";



CREATE TABLE IF NOT EXISTS "public"."checkin_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "death_record_id" "uuid" NOT NULL,
    "code" "text" NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "closed_at" timestamp with time zone,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."checkin_sessions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."cp_updates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "member_id" "uuid" NOT NULL,
    "player_name" "text" NOT NULL,
    "old_cp" integer,
    "new_cp" integer NOT NULL,
    "screenshot_url" "text",
    "discord_user_id" "text",
    "discord_username" "text",
    "discord_message_id" "text",
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "submitted_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "approved_by" "uuid",
    "approved_at" timestamp with time zone,
    "reviewed_by" "uuid",
    "reviewed_at" timestamp with time zone,
    CONSTRAINT "cp_updates_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'approved'::"text", 'rejected'::"text"])))
);


ALTER TABLE "public"."cp_updates" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."discord_configs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "discord_guild_id" "text" NOT NULL,
    "raidscout_server_id" "uuid" NOT NULL,
    "label" "text",
    "webhook_url" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "command_aliases" "jsonb" DEFAULT '{}'::"jsonb",
    "command_channel_id" "text",
    "command_prefix" "text",
    "notification_channel_id" "text",
    "thread_channel_id" "text",
    "thread_guilds" "text"[] DEFAULT '{}'::"text"[],
    "notification_prefix" "text",
    "progress_channel_id" "text"
);


ALTER TABLE "public"."discord_configs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."distributions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "item_id" "uuid" NOT NULL,
    "member_id" "uuid" NOT NULL,
    "player_name" "text" NOT NULL,
    "quantity" integer DEFAULT 1 NOT NULL,
    "reason" "text" DEFAULT ''::"text" NOT NULL,
    "distributed_by" "uuid" NOT NULL,
    "distributed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "auction_id" "uuid",
    CONSTRAINT "distributions_quantity_check" CHECK (("quantity" > 0))
);


ALTER TABLE "public"."distributions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."dkp_auctions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "item_id" "uuid" NOT NULL,
    "server_id" "uuid" NOT NULL,
    "dkp_cost" integer DEFAULT 1 NOT NULL,
    "bid_end_time" timestamp with time zone,
    "guild_id" "uuid",
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "quantity" integer DEFAULT 1,
    "highest_bid" integer DEFAULT 0 NOT NULL,
    "highest_bidder_id" "uuid",
    "bid_count" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "dkp_auctions_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'cancelled'::"text", 'resolved'::"text"])))
);


ALTER TABLE "public"."dkp_auctions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."dkp_balances" (
    "member_id" "uuid" NOT NULL,
    "server_id" "uuid" NOT NULL,
    "balance" bigint DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."dkp_balances" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."dkp_bids" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "item_id" "uuid" NOT NULL,
    "member_id" "uuid" NOT NULL,
    "discord_user_id" "text",
    "bid_amount" integer NOT NULL,
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "resolved_at" timestamp with time zone,
    "auction_round" integer DEFAULT 1 NOT NULL,
    "auction_id" "uuid"
);


ALTER TABLE "public"."dkp_bids" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."dkp_config" (
    "server_id" "uuid" NOT NULL,
    "enabled" boolean DEFAULT false,
    "dkp_multiplier" real DEFAULT 1.0,
    "bid_mode_default" "text" DEFAULT 'silent'::"text",
    "bid_duration_minutes" integer DEFAULT 30,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "hide_from_players" boolean DEFAULT false NOT NULL
);


ALTER TABLE "public"."dkp_config" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."dkp_distributed" (
    "item_id" "uuid" NOT NULL,
    "auction_round" integer DEFAULT 1 NOT NULL,
    "distributed_at" timestamp with time zone DEFAULT "now"(),
    "auction_id" "uuid" NOT NULL
);


ALTER TABLE "public"."dkp_distributed" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."dkp_transactions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "member_id" "uuid" NOT NULL,
    "amount" integer NOT NULL,
    "type" "text" NOT NULL,
    "reason" "text",
    "reference_id" "uuid",
    "reference_type" "text",
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."dkp_transactions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."games" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "slug" "text" NOT NULL,
    "icon_url" "text",
    "supported_spawn_types" "jsonb" DEFAULT '["fixed_hours", "fixed_schedule"]'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "is_visible" boolean DEFAULT true NOT NULL
);


ALTER TABLE "public"."games" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."gear_catalog" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "guild_id" "uuid" NOT NULL,
    "server_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "category" "text" DEFAULT ''::"text" NOT NULL,
    "rarity" "text" DEFAULT 'common'::"text" NOT NULL,
    "image_url" "text",
    "description" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid",
    CONSTRAINT "gear_catalog_rarity_check" CHECK (("rarity" = ANY (ARRAY['common'::"text", 'uncommon'::"text", 'rare'::"text", 'epic'::"text", 'legendary'::"text"])))
);


ALTER TABLE "public"."gear_catalog" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."gear_slot_categories" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "slot_id" "uuid" NOT NULL,
    "category_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."gear_slot_categories" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."gear_slots" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "game" "text" NOT NULL,
    "name" "text" NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."gear_slots" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."gear_templates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "name" "text" DEFAULT 'Default'::"text" NOT NULL,
    "slots" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."gear_templates" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."gear_upgrade_history" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "member_id" "uuid" NOT NULL,
    "slot_id" "text" NOT NULL,
    "old_item_id" "uuid",
    "new_item_id" "uuid",
    "old_enhancement" integer,
    "new_enhancement" integer,
    "changed_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."gear_upgrade_history" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."guilds" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "server_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE ONLY "public"."guilds" REPLICA IDENTITY FULL;


ALTER TABLE "public"."guilds" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."item_categories" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "game" "text" NOT NULL,
    "name" "text" NOT NULL,
    "parent_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."item_categories" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."item_collection_items" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "collection_id" "uuid" NOT NULL,
    "item_id" "uuid" NOT NULL,
    "added_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL
);


ALTER TABLE "public"."item_collection_items" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."item_collection_manual_ownership" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "collection_id" "uuid" NOT NULL,
    "item_id" "uuid" NOT NULL,
    "player_name" "text" NOT NULL,
    "owned" boolean DEFAULT true NOT NULL,
    "set_by" "text",
    "set_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "member_id" "uuid"
);


ALTER TABLE "public"."item_collection_manual_ownership" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."item_collections" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "created_by" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."item_collections" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."item_rarities" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "game" "text" NOT NULL,
    "name" "text" NOT NULL,
    "color" "text" DEFAULT '#71717a'::"text" NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."item_rarities" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."leaderboard_snapshots" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid",
    "finalized_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "period_start" timestamp with time zone,
    "period" "text" NOT NULL,
    "rankings" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "leaderboard_snapshots_period_check" CHECK ((("period" = ANY (ARRAY['all_time'::"text", 'weekly'::"text", 'monthly'::"text"])) OR ("period" ~~ 'weekly:%'::"text")))
);


ALTER TABLE "public"."leaderboard_snapshots" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."member_claim_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "requested_name" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "reviewer_id" "uuid",
    "decline_reason" "text",
    "is_read" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "resolved_at" timestamp with time zone
);

ALTER TABLE ONLY "public"."member_claim_requests" REPLICA IDENTITY FULL;


ALTER TABLE "public"."member_claim_requests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."member_classes" (
    "server_id" "uuid" NOT NULL,
    "classes" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."member_classes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."member_gear" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "member_id" "uuid" NOT NULL,
    "slot_id" "text" NOT NULL,
    "catalog_item_id" "uuid",
    "enhancement_level" integer DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_by" "uuid"
);


ALTER TABLE "public"."member_gear" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."member_notes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "member_id" "uuid" NOT NULL,
    "note" "text" NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."member_notes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."moderator_permissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "can_manage_bosses" boolean DEFAULT false NOT NULL,
    "can_manage_members" boolean DEFAULT false NOT NULL,
    "can_manage_guilds" boolean DEFAULT false NOT NULL,
    "can_manage_activities" boolean DEFAULT false NOT NULL,
    "can_manage_points" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "can_access_settings" boolean DEFAULT false NOT NULL,
    "can_record_death" boolean DEFAULT false NOT NULL,
    "can_manage_spawns" boolean DEFAULT false NOT NULL,
    "can_manage_integrations" boolean DEFAULT false NOT NULL,
    "can_manage_server_content" boolean DEFAULT false NOT NULL,
    "can_manage_dkp" boolean DEFAULT false
);


ALTER TABLE "public"."moderator_permissions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."notifications" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "server_id" "uuid",
    "type" "text" NOT NULL,
    "title" "text" NOT NULL,
    "body" "text",
    "read" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb"
);

ALTER TABLE ONLY "public"."notifications" REPLICA IDENTITY FULL;


ALTER TABLE "public"."notifications" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."payments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "paypal_order_id" "text",
    "amount" numeric(10,2) DEFAULT 9.99 NOT NULL,
    "days_added" integer DEFAULT 30 NOT NULL,
    "status" "text" DEFAULT 'completed'::"text" NOT NULL,
    "payer_email" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "paypal_capture_id" "text",
    CONSTRAINT "payments_status_check" CHECK (("status" = ANY (ARRAY['completed'::"text", 'refunded'::"text"])))
);


ALTER TABLE "public"."payments" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."point_adjustments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "member_id" "uuid" NOT NULL,
    "server_id" "uuid" NOT NULL,
    "points" integer NOT NULL,
    "reason" "text" DEFAULT ''::"text" NOT NULL,
    "adjusted_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "attendance_record_id" "uuid"
);


ALTER TABLE "public"."point_adjustments" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."point_rules" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "guild_id" "uuid",
    "rule_type" "text" DEFAULT 'time_multiplier'::"text" NOT NULL,
    "config" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "enabled" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."point_rules" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."server_classes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "icon" "text" DEFAULT 'Sword'::"text" NOT NULL,
    "color" "text" DEFAULT '#a1a1aa'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."server_classes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."server_members" (
    "server_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "role" "text" DEFAULT 'moderator'::"text" NOT NULL,
    "added_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "server_members_role_check" CHECK (("role" = ANY (ARRAY['owner'::"text", 'moderator'::"text", 'member'::"text"])))
);


ALTER TABLE "public"."server_members" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."servers" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "owner_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "invite_code" "text",
    "discord_webhook_url" "text",
    "viewer_key" "uuid" DEFAULT "gen_random_uuid"(),
    "timezone" "text" DEFAULT 'Asia/Manila'::"text",
    "notification_prefix" "text" DEFAULT '@everyone'::"text",
    "viewer_can_edit" boolean DEFAULT false NOT NULL,
    "viewer_can_mark_died" boolean DEFAULT false NOT NULL,
    "game_id" "uuid",
    "deleted_at" timestamp with time zone,
    "game" "text",
    "trial_ends_at" timestamp with time zone,
    "subscription_ends_at" timestamp with time zone,
    "paypal_subscription_id" "text"
);

ALTER TABLE ONLY "public"."servers" REPLICA IDENTITY FULL;


ALTER TABLE "public"."servers" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."spawn_notifications" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "boss_id" "uuid" NOT NULL,
    "event" "text" NOT NULL,
    "spawn_timestamp" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "activity_id" "uuid",
    CONSTRAINT "spawn_notifications_event_check" CHECK (("event" = ANY (ARRAY['boss_spawning'::"text", 'boss_spawned'::"text", 'boss_thread'::"text", 'activity_spawning'::"text", 'activity_started'::"text", 'activity_thread'::"text"]))),
    CONSTRAINT "spawn_notifs_one_target" CHECK (((("boss_id" IS NOT NULL) AND ("activity_id" IS NULL)) OR (("boss_id" IS NULL) AND ("activity_id" IS NOT NULL))))
);


ALTER TABLE "public"."spawn_notifications" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."static_parties" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "server_id" "uuid" NOT NULL,
    "guild_id" "uuid",
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "boss_id" "uuid",
    "activity_id" "uuid"
);


ALTER TABLE "public"."static_parties" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."static_party_members" (
    "party_id" "uuid" NOT NULL,
    "member_id" "uuid" NOT NULL
);


ALTER TABLE "public"."static_party_members" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."test_cron_status" (
    "id" integer DEFAULT 1 NOT NULL,
    "last_run" timestamp with time zone,
    "active" boolean DEFAULT true,
    CONSTRAINT "test_cron_status_id_check" CHECK (("id" = 1))
);


ALTER TABLE "public"."test_cron_status" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."tick_metrics" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "duration_ms" integer NOT NULL,
    "servers_checked" integer DEFAULT 0 NOT NULL,
    "bosses_checked" integer DEFAULT 0 NOT NULL
);


ALTER TABLE "public"."tick_metrics" OWNER TO "postgres";


ALTER TABLE "public"."tick_metrics" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."tick_metrics_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."user_roles" (
    "user_id" "uuid" NOT NULL,
    "role" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "user_roles_role_check" CHECK (("role" = 'admin'::"text"))
);


ALTER TABLE "public"."user_roles" OWNER TO "postgres";


ALTER TABLE ONLY "public"."admin_audit_log" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."admin_audit_log_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."checkin_failures" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."checkin_failures_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."activities"
    ADD CONSTRAINT "activities_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."activity_assists"
    ADD CONSTRAINT "activity_assists_activity_id_owner_guild_id_assistant_guild_key" UNIQUE ("activity_id", "owner_guild_id", "assistant_guild_id");



ALTER TABLE ONLY "public"."activity_assists"
    ADD CONSTRAINT "activity_assists_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."activity_attendance"
    ADD CONSTRAINT "activity_attendance_activity_instance_id_member_id_key" UNIQUE ("activity_instance_id", "member_id");



ALTER TABLE ONLY "public"."activity_attendance"
    ADD CONSTRAINT "activity_attendance_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."activity_guilds"
    ADD CONSTRAINT "activity_guilds_activity_id_guild_id_key" UNIQUE ("activity_id", "guild_id");



ALTER TABLE ONLY "public"."activity_guilds"
    ADD CONSTRAINT "activity_guilds_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."activity_instances"
    ADD CONSTRAINT "activity_instances_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."activity_parties"
    ADD CONSTRAINT "activity_parties_activity_instance_id_party_number_key" UNIQUE ("activity_instance_id", "party_number");



ALTER TABLE ONLY "public"."activity_parties"
    ADD CONSTRAINT "activity_parties_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."activity_templates"
    ADD CONSTRAINT "activity_templates_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."admin_audit_log"
    ADD CONSTRAINT "admin_audit_log_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."app_settings"
    ADD CONSTRAINT "app_settings_key_server_id_key" UNIQUE ("key", "server_id");



ALTER TABLE ONLY "public"."app_settings"
    ADD CONSTRAINT "app_settings_server_id_key_unique" UNIQUE ("server_id", "key");



ALTER TABLE ONLY "public"."attendance_records"
    ADD CONSTRAINT "attendance_records_death_record_id_member_id_key" UNIQUE ("death_record_id", "member_id");



ALTER TABLE ONLY "public"."attendance_records"
    ADD CONSTRAINT "attendance_records_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."boss_assists"
    ADD CONSTRAINT "boss_assists_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."boss_assists"
    ADD CONSTRAINT "boss_assists_unique_pair" UNIQUE ("boss_id", "owner_guild_id", "assistant_guild_id");



ALTER TABLE ONLY "public"."boss_guilds"
    ADD CONSTRAINT "boss_guilds_boss_id_guild_id_day_key" UNIQUE ("boss_id", "guild_id", "day_of_week");



ALTER TABLE ONLY "public"."boss_guilds"
    ADD CONSTRAINT "boss_guilds_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."boss_spawn_overrides"
    ADD CONSTRAINT "boss_spawn_overrides_boss_id_server_id_key" UNIQUE ("boss_id", "server_id");



ALTER TABLE ONLY "public"."boss_spawn_overrides"
    ADD CONSTRAINT "boss_spawn_overrides_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."boss_templates"
    ADD CONSTRAINT "boss_templates_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."bosses"
    ADD CONSTRAINT "bosses_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."checkin_failures"
    ADD CONSTRAINT "checkin_failures_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."checkin_sessions"
    ADD CONSTRAINT "checkin_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."cp_updates"
    ADD CONSTRAINT "cp_updates_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."death_records"
    ADD CONSTRAINT "death_records_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."discord_configs"
    ADD CONSTRAINT "discord_configs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."distributions"
    ADD CONSTRAINT "distributions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."dkp_auctions"
    ADD CONSTRAINT "dkp_auctions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."dkp_balances"
    ADD CONSTRAINT "dkp_balances_pkey" PRIMARY KEY ("member_id", "server_id");



ALTER TABLE ONLY "public"."dkp_bids"
    ADD CONSTRAINT "dkp_bids_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."dkp_config"
    ADD CONSTRAINT "dkp_config_pkey" PRIMARY KEY ("server_id");



ALTER TABLE ONLY "public"."dkp_distributed"
    ADD CONSTRAINT "dkp_distributed_pkey" PRIMARY KEY ("item_id", "auction_round", "auction_id");



ALTER TABLE ONLY "public"."dkp_transactions"
    ADD CONSTRAINT "dkp_transactions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."games"
    ADD CONSTRAINT "games_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."games"
    ADD CONSTRAINT "games_slug_key" UNIQUE ("slug");



ALTER TABLE ONLY "public"."gear_catalog"
    ADD CONSTRAINT "gear_catalog_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."gear_slot_categories"
    ADD CONSTRAINT "gear_slot_categories_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."gear_slot_categories"
    ADD CONSTRAINT "gear_slot_categories_slot_id_category_id_key" UNIQUE ("slot_id", "category_id");



ALTER TABLE ONLY "public"."gear_slots"
    ADD CONSTRAINT "gear_slots_game_name_key" UNIQUE ("game", "name");



ALTER TABLE ONLY "public"."gear_slots"
    ADD CONSTRAINT "gear_slots_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."gear_templates"
    ADD CONSTRAINT "gear_templates_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."gear_templates"
    ADD CONSTRAINT "gear_templates_server_id_name_key" UNIQUE ("server_id", "name");



ALTER TABLE ONLY "public"."gear_upgrade_history"
    ADD CONSTRAINT "gear_upgrade_history_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."guilds"
    ADD CONSTRAINT "guilds_name_server_id_key" UNIQUE ("name", "server_id");



ALTER TABLE ONLY "public"."guilds"
    ADD CONSTRAINT "guilds_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."item_categories"
    ADD CONSTRAINT "item_categories_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."item_collection_items"
    ADD CONSTRAINT "item_collection_items_collection_id_item_id_key" UNIQUE ("collection_id", "item_id");



ALTER TABLE ONLY "public"."item_collection_items"
    ADD CONSTRAINT "item_collection_items_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."item_collection_manual_ownership"
    ADD CONSTRAINT "item_collection_manual_owners_collection_id_item_id_player__key" UNIQUE ("collection_id", "item_id", "player_name");



ALTER TABLE ONLY "public"."item_collection_manual_ownership"
    ADD CONSTRAINT "item_collection_manual_ownership_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."item_collections"
    ADD CONSTRAINT "item_collections_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."item_rarities"
    ADD CONSTRAINT "item_rarities_game_name_key" UNIQUE ("game", "name");



ALTER TABLE ONLY "public"."item_rarities"
    ADD CONSTRAINT "item_rarities_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."leaderboard_snapshots"
    ADD CONSTRAINT "leaderboard_snapshots_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."member_claim_requests"
    ADD CONSTRAINT "member_claim_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."member_classes"
    ADD CONSTRAINT "member_classes_pkey" PRIMARY KEY ("server_id");



ALTER TABLE ONLY "public"."member_gear"
    ADD CONSTRAINT "member_gear_member_id_slot_id_key" UNIQUE ("member_id", "slot_id");



ALTER TABLE ONLY "public"."member_gear"
    ADD CONSTRAINT "member_gear_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."member_notes"
    ADD CONSTRAINT "member_notes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."members"
    ADD CONSTRAINT "members_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."members"
    ADD CONSTRAINT "members_public_slug_key" UNIQUE ("public_slug");



ALTER TABLE ONLY "public"."moderator_permissions"
    ADD CONSTRAINT "moderator_permissions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."payments"
    ADD CONSTRAINT "payments_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."point_adjustments"
    ADD CONSTRAINT "point_adjustments_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."point_rules"
    ADD CONSTRAINT "point_rules_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."server_classes"
    ADD CONSTRAINT "server_classes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."server_classes"
    ADD CONSTRAINT "server_classes_server_id_name_key" UNIQUE ("server_id", "name");



ALTER TABLE ONLY "public"."server_members"
    ADD CONSTRAINT "server_members_pkey" PRIMARY KEY ("server_id", "user_id");



ALTER TABLE ONLY "public"."servers"
    ADD CONSTRAINT "servers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."spawn_notifications"
    ADD CONSTRAINT "spawn_notifications_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."static_parties"
    ADD CONSTRAINT "static_parties_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."static_party_members"
    ADD CONSTRAINT "static_party_members_member_id_key" UNIQUE ("member_id");



ALTER TABLE ONLY "public"."static_party_members"
    ADD CONSTRAINT "static_party_members_pkey" PRIMARY KEY ("party_id", "member_id");



ALTER TABLE ONLY "public"."test_cron_status"
    ADD CONSTRAINT "test_cron_status_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."tick_metrics"
    ADD CONSTRAINT "tick_metrics_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_pkey" PRIMARY KEY ("user_id");



CREATE INDEX "activity_assists_activity_idx" ON "public"."activity_assists" USING "btree" ("activity_id");



CREATE INDEX "activity_assists_server_idx" ON "public"."activity_assists" USING "btree" ("server_id");



CREATE INDEX "activity_guilds_activity_idx" ON "public"."activity_guilds" USING "btree" ("activity_id");



CREATE INDEX "activity_guilds_guild_idx" ON "public"."activity_guilds" USING "btree" ("guild_id");



CREATE UNIQUE INDEX "app_settings_pkey" ON "public"."app_settings" USING "btree" ("key", COALESCE("server_id", '00000000-0000-0000-0000-000000000000'::"uuid"));



CREATE INDEX "attendance_death_record_idx" ON "public"."attendance_records" USING "btree" ("death_record_id");



CREATE INDEX "attendance_member_idx" ON "public"."attendance_records" USING "btree" ("member_id");



CREATE INDEX "attendance_records_server_idx" ON "public"."attendance_records" USING "btree" ("server_id");



CREATE INDEX "boss_assists_boss_id_idx" ON "public"."boss_assists" USING "btree" ("boss_id");



CREATE INDEX "boss_guilds_boss_idx" ON "public"."boss_guilds" USING "btree" ("boss_id");



CREATE INDEX "boss_guilds_guild_idx" ON "public"."boss_guilds" USING "btree" ("guild_id");



CREATE INDEX "boss_spawn_overrides_server_idx" ON "public"."boss_spawn_overrides" USING "btree" ("server_id");



CREATE INDEX "bosses_server_id_idx" ON "public"."bosses" USING "btree" ("server_id");



CREATE INDEX "bosses_spawn_type_idx" ON "public"."bosses" USING "btree" ("spawn_type");



CREATE INDEX "checkin_failures_user_idx" ON "public"."checkin_failures" USING "btree" ("user_id", "created_at");



CREATE INDEX "checkin_sessions_code_idx" ON "public"."checkin_sessions" USING "btree" ("code") WHERE ("closed_at" IS NULL);



CREATE INDEX "checkin_sessions_death_record_idx" ON "public"."checkin_sessions" USING "btree" ("death_record_id");



CREATE INDEX "death_records_boss_id_idx" ON "public"."death_records" USING "btree" ("boss_id");



CREATE INDEX "death_records_server_boss_deathtime_idx" ON "public"."death_records" USING "btree" ("server_id", "boss_id", "death_time" DESC) WHERE ("is_initial_spawn" IS NOT TRUE);



CREATE INDEX "death_records_server_deathtime_idx" ON "public"."death_records" USING "btree" ("server_id", "death_time" DESC);



CREATE INDEX "death_records_server_id_idx" ON "public"."death_records" USING "btree" ("server_id");



CREATE INDEX "death_records_user_boss_idx" ON "public"."death_records" USING "btree" ("user_id", "boss_id");



CREATE INDEX "death_records_user_id_idx" ON "public"."death_records" USING "btree" ("user_id");



CREATE INDEX "distributions_auction_id_idx" ON "public"."distributions" USING "btree" ("auction_id");



CREATE INDEX "guilds_server_idx" ON "public"."guilds" USING "btree" ("server_id");



CREATE INDEX "idx_activity_instances_activity_id" ON "public"."activity_instances" USING "btree" ("activity_id", "start_time" DESC);



CREATE INDEX "idx_audit_action" ON "public"."admin_audit_log" USING "btree" ("action");



CREATE INDEX "idx_audit_server_created" ON "public"."admin_audit_log" USING "btree" ("server_id", "created_at" DESC);



CREATE UNIQUE INDEX "idx_claim_req_unique" ON "public"."member_claim_requests" USING "btree" ("server_id", "user_id", "requested_name") WHERE ("status" = 'pending'::"text");



CREATE INDEX "idx_collection_items_sort" ON "public"."item_collection_items" USING "btree" ("collection_id", "sort_order");



CREATE INDEX "idx_cp_updates_member" ON "public"."cp_updates" USING "btree" ("member_id", "submitted_at" DESC);



CREATE INDEX "idx_cp_updates_status" ON "public"."cp_updates" USING "btree" ("status", "server_id");



CREATE INDEX "idx_distributions_item" ON "public"."distributions" USING "btree" ("item_id", "distributed_at" DESC);



CREATE INDEX "idx_distributions_member" ON "public"."distributions" USING "btree" ("member_id", "distributed_at" DESC);



CREATE INDEX "idx_dkp_auctions_item" ON "public"."dkp_auctions" USING "btree" ("item_id", "status");



CREATE INDEX "idx_dkp_auctions_server" ON "public"."dkp_auctions" USING "btree" ("server_id", "status");



CREATE INDEX "idx_dkp_bids_auction_active" ON "public"."dkp_bids" USING "btree" ("auction_id", "member_id") WHERE ("status" = 'active'::"text");



CREATE INDEX "idx_dkp_bids_auction_amount" ON "public"."dkp_bids" USING "btree" ("auction_id", "bid_amount" DESC);



CREATE INDEX "idx_dkp_bids_item" ON "public"."dkp_bids" USING "btree" ("item_id", "status");



CREATE INDEX "idx_dkp_bids_item_round" ON "public"."dkp_bids" USING "btree" ("item_id", "auction_round");



CREATE INDEX "idx_dkp_bids_member" ON "public"."dkp_bids" USING "btree" ("member_id");



CREATE INDEX "idx_dkp_txns_member" ON "public"."dkp_transactions" USING "btree" ("member_id", "created_at" DESC);



CREATE INDEX "idx_dkp_txns_ref" ON "public"."dkp_transactions" USING "btree" ("reference_id", "reference_type") WHERE ("reference_id" IS NOT NULL);



CREATE INDEX "idx_dkp_txns_server" ON "public"."dkp_transactions" USING "btree" ("server_id", "created_at" DESC);



CREATE INDEX "idx_gear_history_member" ON "public"."gear_upgrade_history" USING "btree" ("member_id", "created_at" DESC);



CREATE INDEX "idx_item_categories_game" ON "public"."item_categories" USING "btree" ("game");



CREATE UNIQUE INDEX "idx_item_categories_game_name_null_parent" ON "public"."item_categories" USING "btree" ("game", "name") WHERE ("parent_id" IS NULL);



CREATE UNIQUE INDEX "idx_item_categories_game_parent_name" ON "public"."item_categories" USING "btree" ("game", "parent_id", "name") WHERE ("parent_id" IS NOT NULL);



CREATE INDEX "idx_item_rarities_game" ON "public"."item_rarities" USING "btree" ("game");



CREATE UNIQUE INDEX "idx_items_game_name" ON "public"."items" USING "btree" ("game", "name") WHERE ("game" IS NOT NULL);



CREATE INDEX "idx_items_server" ON "public"."items" USING "btree" ("server_id", "name");



CREATE INDEX "idx_items_status_game" ON "public"."items" USING "btree" ("status", "game");



CREATE INDEX "idx_leaderboard_snapshots_server" ON "public"."leaderboard_snapshots" USING "btree" ("server_id");



CREATE INDEX "idx_manual_ownership_collection" ON "public"."item_collection_manual_ownership" USING "btree" ("collection_id");



CREATE INDEX "idx_manual_ownership_member" ON "public"."item_collection_manual_ownership" USING "btree" ("member_id");



CREATE INDEX "idx_member_gear_member" ON "public"."member_gear" USING "btree" ("member_id");



CREATE INDEX "idx_member_notes_member" ON "public"."member_notes" USING "btree" ("member_id", "created_at" DESC);



CREATE INDEX "idx_members_active" ON "public"."members" USING "btree" ("server_id", "is_active");



CREATE INDEX "idx_notifications_user_unread" ON "public"."notifications" USING "btree" ("user_id", "read", "created_at" DESC);



CREATE INDEX "idx_servers_deleted_at" ON "public"."servers" USING "btree" ("deleted_at") WHERE ("deleted_at" IS NOT NULL);



CREATE UNIQUE INDEX "idx_spawn_notifs_activity" ON "public"."spawn_notifications" USING "btree" ("server_id", "activity_id", "event", "spawn_timestamp") WHERE ("activity_id" IS NOT NULL);



CREATE UNIQUE INDEX "idx_spawn_notifs_boss" ON "public"."spawn_notifications" USING "btree" ("server_id", "boss_id", "event", "spawn_timestamp") WHERE ("boss_id" IS NOT NULL);



CREATE INDEX "idx_spawn_notifs_created_at" ON "public"."spawn_notifications" USING "btree" ("created_at");



CREATE INDEX "idx_static_parties_server" ON "public"."static_parties" USING "btree" ("server_id");



CREATE UNIQUE INDEX "idx_static_parties_unique" ON "public"."static_parties" USING "btree" ("server_id", COALESCE("guild_id", '00000000-0000-0000-0000-000000000000'::"uuid"), "name", COALESCE("boss_id", '00000000-0000-0000-0000-000000000000'::"uuid"), COALESCE("activity_id", '00000000-0000-0000-0000-000000000000'::"uuid"));



CREATE INDEX "idx_static_party_members_member" ON "public"."static_party_members" USING "btree" ("member_id");



CREATE UNIQUE INDEX "item_collection_manual_ownership_member_key" ON "public"."item_collection_manual_ownership" USING "btree" ("collection_id", "item_id", "member_id");



CREATE INDEX "leaderboard_snapshots_finalized_idx" ON "public"."leaderboard_snapshots" USING "btree" ("finalized_at" DESC);



CREATE INDEX "leaderboard_snapshots_period_idx" ON "public"."leaderboard_snapshots" USING "btree" ("period");



CREATE INDEX "members_guild_id_idx" ON "public"."members" USING "btree" ("guild_id");



CREATE INDEX "members_name_idx" ON "public"."members" USING "btree" ("name");



CREATE UNIQUE INDEX "members_name_server_idx" ON "public"."members" USING "btree" ("name", "server_id");



CREATE INDEX "members_server_id_idx" ON "public"."members" USING "btree" ("server_id");



CREATE UNIQUE INDEX "payments_paypal_capture_id_key" ON "public"."payments" USING "btree" ("paypal_capture_id") WHERE ("paypal_capture_id" IS NOT NULL);



CREATE UNIQUE INDEX "payments_paypal_order_id_key" ON "public"."payments" USING "btree" ("paypal_order_id") WHERE ("paypal_order_id" IS NOT NULL);



CREATE UNIQUE INDEX "point_adjustments_attendance_record_id_key" ON "public"."point_adjustments" USING "btree" ("attendance_record_id") WHERE ("attendance_record_id" IS NOT NULL);



CREATE INDEX "point_adjustments_server_idx" ON "public"."point_adjustments" USING "btree" ("server_id");



CREATE INDEX "servers_owner_idx" ON "public"."servers" USING "btree" ("owner_id");



CREATE INDEX "tick_metrics_created_at_idx" ON "public"."tick_metrics" USING "btree" ("created_at" DESC);



CREATE OR REPLACE TRIGGER "bosses_updated_at" BEFORE UPDATE ON "public"."bosses" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at"();



CREATE OR REPLACE TRIGGER "death_records_updated_at" BEFORE UPDATE ON "public"."death_records" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at"();



CREATE OR REPLACE TRIGGER "trg_create_moderator_permissions" AFTER INSERT ON "public"."server_members" FOR EACH ROW EXECUTE FUNCTION "public"."create_moderator_permissions"();



CREATE OR REPLACE TRIGGER "trg_credit_late_attendance" AFTER INSERT ON "public"."attendance_records" FOR EACH ROW EXECUTE FUNCTION "public"."credit_late_attendance"();



CREATE OR REPLACE TRIGGER "trg_dkp_txn_balance" AFTER INSERT OR DELETE OR UPDATE ON "public"."dkp_transactions" FOR EACH ROW EXECUTE FUNCTION "public"."apply_dkp_txn_to_balance"();



CREATE OR REPLACE TRIGGER "trg_guard_server_billing_columns" BEFORE INSERT OR UPDATE ON "public"."servers" FOR EACH ROW EXECUTE FUNCTION "public"."guard_server_billing_columns"();



CREATE OR REPLACE TRIGGER "trg_sync_activity_template" AFTER UPDATE ON "public"."activity_templates" FOR EACH ROW EXECUTE FUNCTION "public"."sync_activity_template"();



CREATE OR REPLACE TRIGGER "trg_sync_boss_template" AFTER UPDATE ON "public"."boss_templates" FOR EACH ROW EXECUTE FUNCTION "public"."sync_boss_template"();



ALTER TABLE ONLY "public"."activities"
    ADD CONSTRAINT "activities_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activities"
    ADD CONSTRAINT "activities_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "public"."activity_templates"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."activity_assists"
    ADD CONSTRAINT "activity_assists_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_assists"
    ADD CONSTRAINT "activity_assists_assistant_guild_id_fkey" FOREIGN KEY ("assistant_guild_id") REFERENCES "public"."guilds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_assists"
    ADD CONSTRAINT "activity_assists_owner_guild_id_fkey" FOREIGN KEY ("owner_guild_id") REFERENCES "public"."guilds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_assists"
    ADD CONSTRAINT "activity_assists_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_attendance"
    ADD CONSTRAINT "activity_attendance_activity_instance_id_fkey" FOREIGN KEY ("activity_instance_id") REFERENCES "public"."activity_instances"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_attendance"
    ADD CONSTRAINT "activity_attendance_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_guilds"
    ADD CONSTRAINT "activity_guilds_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_guilds"
    ADD CONSTRAINT "activity_guilds_guild_id_fkey" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_instances"
    ADD CONSTRAINT "activity_instances_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_parties"
    ADD CONSTRAINT "activity_parties_activity_instance_id_fkey" FOREIGN KEY ("activity_instance_id") REFERENCES "public"."activity_instances"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_templates"
    ADD CONSTRAINT "activity_templates_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."admin_audit_log"
    ADD CONSTRAINT "admin_audit_log_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."admin_audit_log"
    ADD CONSTRAINT "admin_audit_log_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."app_settings"
    ADD CONSTRAINT "app_settings_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."attendance_records"
    ADD CONSTRAINT "attendance_records_checkin_session_id_fkey" FOREIGN KEY ("checkin_session_id") REFERENCES "public"."checkin_sessions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."attendance_records"
    ADD CONSTRAINT "attendance_records_death_record_id_fkey" FOREIGN KEY ("death_record_id") REFERENCES "public"."death_records"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."attendance_records"
    ADD CONSTRAINT "attendance_records_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."attendance_records"
    ADD CONSTRAINT "attendance_records_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."boss_assists"
    ADD CONSTRAINT "boss_assists_assistant_guild_id_fkey" FOREIGN KEY ("assistant_guild_id") REFERENCES "public"."guilds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."boss_assists"
    ADD CONSTRAINT "boss_assists_boss_id_fkey" FOREIGN KEY ("boss_id") REFERENCES "public"."bosses"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."boss_assists"
    ADD CONSTRAINT "boss_assists_owner_guild_id_fkey" FOREIGN KEY ("owner_guild_id") REFERENCES "public"."guilds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."boss_assists"
    ADD CONSTRAINT "boss_assists_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."boss_guilds"
    ADD CONSTRAINT "boss_guilds_boss_id_fkey" FOREIGN KEY ("boss_id") REFERENCES "public"."bosses"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."boss_guilds"
    ADD CONSTRAINT "boss_guilds_guild_id_fkey" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."boss_spawn_overrides"
    ADD CONSTRAINT "boss_spawn_overrides_boss_id_fkey" FOREIGN KEY ("boss_id") REFERENCES "public"."bosses"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."boss_spawn_overrides"
    ADD CONSTRAINT "boss_spawn_overrides_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."boss_templates"
    ADD CONSTRAINT "boss_templates_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."bosses"
    ADD CONSTRAINT "bosses_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."bosses"
    ADD CONSTRAINT "bosses_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "public"."boss_templates"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."checkin_failures"
    ADD CONSTRAINT "checkin_failures_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."checkin_sessions"
    ADD CONSTRAINT "checkin_sessions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."checkin_sessions"
    ADD CONSTRAINT "checkin_sessions_death_record_id_fkey" FOREIGN KEY ("death_record_id") REFERENCES "public"."death_records"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."checkin_sessions"
    ADD CONSTRAINT "checkin_sessions_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."cp_updates"
    ADD CONSTRAINT "cp_updates_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."cp_updates"
    ADD CONSTRAINT "cp_updates_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."cp_updates"
    ADD CONSTRAINT "cp_updates_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."cp_updates"
    ADD CONSTRAINT "cp_updates_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."death_records"
    ADD CONSTRAINT "death_records_boss_id_fkey" FOREIGN KEY ("boss_id") REFERENCES "public"."bosses"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."death_records"
    ADD CONSTRAINT "death_records_display_owner_guild_id_fkey" FOREIGN KEY ("display_owner_guild_id") REFERENCES "public"."guilds"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."death_records"
    ADD CONSTRAINT "death_records_looted_by_fkey" FOREIGN KEY ("looted_by") REFERENCES "public"."members"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."death_records"
    ADD CONSTRAINT "death_records_owner_guild_id_fkey" FOREIGN KEY ("owner_guild_id") REFERENCES "public"."guilds"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."death_records"
    ADD CONSTRAINT "death_records_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."death_records"
    ADD CONSTRAINT "death_records_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."discord_configs"
    ADD CONSTRAINT "discord_configs_raidscout_server_id_fkey" FOREIGN KEY ("raidscout_server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."distributions"
    ADD CONSTRAINT "distributions_auction_id_fkey" FOREIGN KEY ("auction_id") REFERENCES "public"."dkp_auctions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."distributions"
    ADD CONSTRAINT "distributions_distributed_by_fkey" FOREIGN KEY ("distributed_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."distributions"
    ADD CONSTRAINT "distributions_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."distributions"
    ADD CONSTRAINT "distributions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."distributions"
    ADD CONSTRAINT "distributions_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_auctions"
    ADD CONSTRAINT "dkp_auctions_guild_id_fkey" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."dkp_auctions"
    ADD CONSTRAINT "dkp_auctions_highest_bidder_id_fkey" FOREIGN KEY ("highest_bidder_id") REFERENCES "public"."members"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."dkp_auctions"
    ADD CONSTRAINT "dkp_auctions_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_auctions"
    ADD CONSTRAINT "dkp_auctions_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_balances"
    ADD CONSTRAINT "dkp_balances_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_bids"
    ADD CONSTRAINT "dkp_bids_auction_id_fkey" FOREIGN KEY ("auction_id") REFERENCES "public"."dkp_auctions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_bids"
    ADD CONSTRAINT "dkp_bids_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_bids"
    ADD CONSTRAINT "dkp_bids_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_bids"
    ADD CONSTRAINT "dkp_bids_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_config"
    ADD CONSTRAINT "dkp_config_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_distributed"
    ADD CONSTRAINT "dkp_distributed_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_transactions"
    ADD CONSTRAINT "dkp_transactions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."dkp_transactions"
    ADD CONSTRAINT "dkp_transactions_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."gear_catalog"
    ADD CONSTRAINT "gear_catalog_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."gear_catalog"
    ADD CONSTRAINT "gear_catalog_guild_id_fkey" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."gear_catalog"
    ADD CONSTRAINT "gear_catalog_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."gear_slot_categories"
    ADD CONSTRAINT "gear_slot_categories_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."item_categories"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."gear_slot_categories"
    ADD CONSTRAINT "gear_slot_categories_slot_id_fkey" FOREIGN KEY ("slot_id") REFERENCES "public"."gear_slots"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."gear_templates"
    ADD CONSTRAINT "gear_templates_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."gear_upgrade_history"
    ADD CONSTRAINT "gear_upgrade_history_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."gear_upgrade_history"
    ADD CONSTRAINT "gear_upgrade_history_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."gear_upgrade_history"
    ADD CONSTRAINT "gear_upgrade_history_new_item_id_fkey" FOREIGN KEY ("new_item_id") REFERENCES "public"."items"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."gear_upgrade_history"
    ADD CONSTRAINT "gear_upgrade_history_old_item_id_fkey" FOREIGN KEY ("old_item_id") REFERENCES "public"."items"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."guilds"
    ADD CONSTRAINT "guilds_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."item_categories"
    ADD CONSTRAINT "item_categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."item_categories"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."item_collection_items"
    ADD CONSTRAINT "item_collection_items_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "public"."item_collections"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."item_collection_items"
    ADD CONSTRAINT "item_collection_items_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."item_collection_manual_ownership"
    ADD CONSTRAINT "item_collection_manual_ownership_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "public"."item_collections"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."item_collection_manual_ownership"
    ADD CONSTRAINT "item_collection_manual_ownership_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."item_collections"
    ADD CONSTRAINT "item_collections_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."item_categories"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_dkp_guild_id_fkey" FOREIGN KEY ("dkp_guild_id") REFERENCES "public"."guilds"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."leaderboard_snapshots"
    ADD CONSTRAINT "leaderboard_snapshots_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id");



ALTER TABLE ONLY "public"."member_claim_requests"
    ADD CONSTRAINT "member_claim_requests_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."member_claim_requests"
    ADD CONSTRAINT "member_claim_requests_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."member_claim_requests"
    ADD CONSTRAINT "member_claim_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."member_classes"
    ADD CONSTRAINT "member_classes_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."member_gear"
    ADD CONSTRAINT "member_gear_catalog_item_id_fkey" FOREIGN KEY ("catalog_item_id") REFERENCES "public"."items"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."member_gear"
    ADD CONSTRAINT "member_gear_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."member_gear"
    ADD CONSTRAINT "member_gear_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."member_notes"
    ADD CONSTRAINT "member_notes_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."member_notes"
    ADD CONSTRAINT "member_notes_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."member_notes"
    ADD CONSTRAINT "member_notes_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."members"
    ADD CONSTRAINT "members_guild_id_fkey" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."members"
    ADD CONSTRAINT "members_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."members"
    ADD CONSTRAINT "members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."moderator_permissions"
    ADD CONSTRAINT "moderator_permissions_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."moderator_permissions"
    ADD CONSTRAINT "moderator_permissions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."payments"
    ADD CONSTRAINT "payments_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."point_adjustments"
    ADD CONSTRAINT "point_adjustments_adjusted_by_fkey" FOREIGN KEY ("adjusted_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."point_adjustments"
    ADD CONSTRAINT "point_adjustments_attendance_record_id_fkey" FOREIGN KEY ("attendance_record_id") REFERENCES "public"."attendance_records"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."point_adjustments"
    ADD CONSTRAINT "point_adjustments_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."point_adjustments"
    ADD CONSTRAINT "point_adjustments_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."point_rules"
    ADD CONSTRAINT "point_rules_guild_id_fkey" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."point_rules"
    ADD CONSTRAINT "point_rules_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."server_classes"
    ADD CONSTRAINT "server_classes_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."server_members"
    ADD CONSTRAINT "server_members_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."server_members"
    ADD CONSTRAINT "server_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."servers"
    ADD CONSTRAINT "servers_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."spawn_notifications"
    ADD CONSTRAINT "spawn_notifications_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."spawn_notifications"
    ADD CONSTRAINT "spawn_notifications_boss_id_fkey" FOREIGN KEY ("boss_id") REFERENCES "public"."bosses"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."spawn_notifications"
    ADD CONSTRAINT "spawn_notifications_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."static_parties"
    ADD CONSTRAINT "static_parties_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "public"."activities"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."static_parties"
    ADD CONSTRAINT "static_parties_boss_id_fkey" FOREIGN KEY ("boss_id") REFERENCES "public"."bosses"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."static_parties"
    ADD CONSTRAINT "static_parties_guild_id_fkey" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."static_parties"
    ADD CONSTRAINT "static_parties_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."static_party_members"
    ADD CONSTRAINT "static_party_members_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."static_party_members"
    ADD CONSTRAINT "static_party_members_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "public"."static_parties"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



CREATE POLICY "Admins and server staff can read audit log" ON "public"."admin_audit_log" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))) OR (EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "admin_audit_log"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"])))))));



CREATE POLICY "Admins can manage activity templates" ON "public"."activity_templates" USING ("public"."is_admin"()) WITH CHECK ("public"."is_admin"());



CREATE POLICY "Admins can manage all activity_guilds" ON "public"."activity_guilds" TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Admins can manage boss templates" ON "public"."boss_templates" USING ("public"."is_admin"()) WITH CHECK ("public"."is_admin"());



CREATE POLICY "Admins can manage catalog items" ON "public"."items" USING ((("server_id" IS NULL) AND (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK ((("server_id" IS NULL) AND (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Admins can manage games" ON "public"."games" USING ("public"."is_admin"()) WITH CHECK ("public"."is_admin"());



CREATE POLICY "Admins can manage gear slot categories" ON "public"."gear_slot_categories" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Admins can manage gear slots" ON "public"."gear_slots" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Admins can manage item categories" ON "public"."item_categories" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Admins can manage item rarities" ON "public"."item_rarities" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Admins can read all activities" ON "public"."activities" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Admins can view all payments" ON "public"."payments" FOR SELECT TO "authenticated" USING ("public"."is_admin"());



CREATE POLICY "Anon users can read activities" ON "public"."activities" FOR SELECT USING (true);



CREATE POLICY "Anon users can read activity_instances" ON "public"."activity_instances" FOR SELECT USING (true);



CREATE POLICY "Anon users can read bosses" ON "public"."bosses" FOR SELECT USING (true);



CREATE POLICY "Anon users can read overrides" ON "public"."boss_spawn_overrides" FOR SELECT USING (true);



CREATE POLICY "Anyone can read activity templates" ON "public"."activity_templates" FOR SELECT USING (true);



CREATE POLICY "Anyone can read app settings" ON "public"."app_settings" FOR SELECT USING (true);



CREATE POLICY "Anyone can read boss templates" ON "public"."boss_templates" FOR SELECT USING (true);



CREATE POLICY "Anyone can read bosses" ON "public"."bosses" FOR SELECT USING (true);



CREATE POLICY "Anyone can read cp_updates" ON "public"."cp_updates" FOR SELECT USING (true);



CREATE POLICY "Anyone can read death records" ON "public"."death_records" FOR SELECT USING (true);



CREATE POLICY "Anyone can read distributions" ON "public"."distributions" FOR SELECT USING (true);



CREATE POLICY "Anyone can read dkp config" ON "public"."dkp_config" FOR SELECT USING (true);



CREATE POLICY "Anyone can read games" ON "public"."games" FOR SELECT USING (true);



CREATE POLICY "Anyone can read gear slot categories" ON "public"."gear_slot_categories" FOR SELECT USING (true);



CREATE POLICY "Anyone can read gear slots" ON "public"."gear_slots" FOR SELECT USING (true);



CREATE POLICY "Anyone can read guilds" ON "public"."guilds" FOR SELECT USING (true);



CREATE POLICY "Anyone can read item categories" ON "public"."item_categories" FOR SELECT USING (true);



CREATE POLICY "Anyone can read item rarities" ON "public"."item_rarities" FOR SELECT USING (true);



CREATE POLICY "Anyone can read items" ON "public"."items" FOR SELECT USING (true);



CREATE POLICY "Anyone can read member_notes" ON "public"."member_notes" FOR SELECT USING (true);



CREATE POLICY "Anyone can read members" ON "public"."members" FOR SELECT USING (true);



CREATE POLICY "Anyone can read server_classes" ON "public"."server_classes" FOR SELECT USING (true);



CREATE POLICY "Anyone can read servers" ON "public"."servers" FOR SELECT USING (true);



CREATE POLICY "Authenticated can read test_cron_status" ON "public"."test_cron_status" FOR SELECT USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Authenticated users can create servers" ON "public"."servers" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Authenticated users can delete death records" ON "public"."death_records" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Authenticated users can delete members" ON "public"."members" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Authenticated users can delete snapshots" ON "public"."leaderboard_snapshots" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Authenticated users can insert members" ON "public"."members" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Authenticated users can insert snapshots" ON "public"."leaderboard_snapshots" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Authenticated users can manage discord_configs" ON "public"."discord_configs" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Authenticated users can read death records" ON "public"."death_records" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Authenticated users can read server names" ON "public"."servers" FOR SELECT USING (("auth"."role"() = 'authenticated'::"text"));



CREATE POLICY "Authenticated users can read snapshots" ON "public"."leaderboard_snapshots" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Authenticated users can update members" ON "public"."members" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Members can insert items" ON "public"."items" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "items"."server_id") AND ("sm"."user_id" = "auth"."uid"())))));



CREATE POLICY "Members can read distributed status" ON "public"."dkp_distributed" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM ("public"."dkp_auctions" "a"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "a"."server_id")))
  WHERE (("a"."id" = "dkp_distributed"."auction_id") AND ("sm"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."dkp_auctions" "a"
  WHERE (("a"."id" = "dkp_distributed"."auction_id") AND "private"."server_has_viewer_link"("a"."server_id")))) OR (EXISTS ( SELECT 1
   FROM ("public"."items" "i"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "i"."server_id")))
  WHERE (("i"."id" = "dkp_distributed"."item_id") AND ("sm"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."items" "i"
  WHERE (("i"."id" = "dkp_distributed"."item_id") AND "private"."server_has_viewer_link"("i"."server_id"))))));



CREATE POLICY "Members can read server auctions" ON "public"."dkp_auctions" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "dkp_auctions"."server_id") AND ("server_members"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))) OR "private"."server_has_viewer_link"("server_id")));



CREATE POLICY "Members can read server or game items" ON "public"."items" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "items"."server_id") AND ("sm"."user_id" = "auth"."uid"())))) OR (("game" IS NOT NULL) AND ("status" = 'approved'::"text")) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Members read own balance" ON "public"."dkp_balances" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."members" "m"
  WHERE (("m"."id" = "dkp_balances"."member_id") AND ("m"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));



CREATE POLICY "Members read own bids" ON "public"."dkp_bids" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."members" "m"
  WHERE (("m"."id" = "dkp_bids"."member_id") AND ("m"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));



CREATE POLICY "Members read own dkp transactions" ON "public"."dkp_transactions" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."members" "m"
  WHERE (("m"."id" = "dkp_transactions"."member_id") AND ("m"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));



CREATE POLICY "Moderator can read own permissions" ON "public"."moderator_permissions" FOR SELECT USING (("user_id" = "auth"."uid"()));



CREATE POLICY "Moderators can delete app settings" ON "public"."app_settings" FOR DELETE USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "app_settings"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Moderators can insert gear history" ON "public"."gear_upgrade_history" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM ("public"."members" "m"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "m"."server_id")))
  WHERE (("m"."id" = "gear_upgrade_history"."member_id") AND ("sm"."user_id" = "auth"."uid"())))));



CREATE POLICY "Moderators can manage auctions" ON "public"."dkp_auctions" USING ((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "dkp_auctions"."server_id") AND ("sm"."user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))));



CREATE POLICY "Moderators can manage classes" ON "public"."member_classes" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "member_classes"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "member_classes"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Moderators can manage gear catalog" ON "public"."gear_catalog" USING ((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "gear_catalog"."server_id") AND ("sm"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "gear_catalog"."server_id") AND ("sm"."user_id" = "auth"."uid"())))));



CREATE POLICY "Moderators can manage gear templates" ON "public"."gear_templates" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "gear_templates"."server_id") AND ("sm"."user_id" = "auth"."uid"())))) OR ( SELECT ((("current_setting"('request.jwt.claims'::"text", true))::"jsonb" ->> 'role'::"text") = 'service_role'::"text")))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "gear_templates"."server_id") AND ("sm"."user_id" = "auth"."uid"())))) OR ( SELECT ((("current_setting"('request.jwt.claims'::"text", true))::"jsonb" ->> 'role'::"text") = 'service_role'::"text"))));



CREATE POLICY "Moderators can manage items" ON "public"."items" USING ((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "items"."server_id") AND ("sm"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "items"."server_id") AND ("sm"."user_id" = "auth"."uid"())))));



CREATE POLICY "Moderators can manage member gear" ON "public"."member_gear" USING ((EXISTS ( SELECT 1
   FROM ("public"."members" "m"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "m"."server_id")))
  WHERE (("m"."id" = "member_gear"."member_id") AND ("sm"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM ("public"."members" "m"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "m"."server_id")))
  WHERE (("m"."id" = "member_gear"."member_id") AND ("sm"."user_id" = "auth"."uid"())))));



CREATE POLICY "Moderators can manage server_classes" ON "public"."server_classes" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "server_classes"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "server_classes"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Moderators can update app settings" ON "public"."app_settings" FOR UPDATE USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "app_settings"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Moderators can write app settings" ON "public"."app_settings" FOR INSERT WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "app_settings"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Moderators manage classes" ON "public"."server_classes" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "server_classes"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "server_classes"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Only admins can insert audit entries" ON "public"."admin_audit_log" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Owner and mods can manage dkp config" ON "public"."dkp_config" USING ((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "dkp_config"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"])))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "dkp_config"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))));



CREATE POLICY "Owner can manage permissions" ON "public"."moderator_permissions" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "moderator_permissions"."server_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = 'owner'::"text")))) OR COALESCE("public"."is_admin"(), false))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "moderator_permissions"."server_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = 'owner'::"text")))) OR COALESCE("public"."is_admin"(), false)));



CREATE POLICY "Owners and moderators can manage activity attendance" ON "public"."activity_attendance" USING (((EXISTS ( SELECT 1
   FROM (("public"."activity_instances" "ai"
     JOIN "public"."activities" "a" ON (("a"."id" = "ai"."activity_id")))
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "a"."server_id")))
  WHERE (("ai"."id" = "activity_attendance"."activity_instance_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR "public"."is_admin"())) WITH CHECK (((EXISTS ( SELECT 1
   FROM (("public"."activity_instances" "ai"
     JOIN "public"."activities" "a" ON (("a"."id" = "ai"."activity_id")))
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "a"."server_id")))
  WHERE (("ai"."id" = "activity_attendance"."activity_instance_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR "public"."is_admin"()));



CREATE POLICY "Owners can manage members" ON "public"."server_members" USING ((EXISTS ( SELECT 1
   FROM "public"."servers"
  WHERE (("servers"."id" = "server_members"."server_id") AND ("servers"."owner_id" = "auth"."uid"())))));



CREATE POLICY "Server members can delete attendance" ON "public"."attendance_records" FOR DELETE USING (("server_id" IN ( SELECT "sm"."server_id"
   FROM "public"."server_members" "sm"
  WHERE ("sm"."user_id" = "auth"."uid"()))));



CREATE POLICY "Server members can delete boss assists" ON "public"."boss_assists" FOR DELETE USING ("public"."is_member_of_server"("server_id"));



CREATE POLICY "Server members can insert attendance" ON "public"."attendance_records" FOR INSERT WITH CHECK (("server_id" IN ( SELECT "sm"."server_id"
   FROM "public"."server_members" "sm"
  WHERE ("sm"."user_id" = "auth"."uid"()))));



CREATE POLICY "Server members can insert boss assists" ON "public"."boss_assists" FOR INSERT WITH CHECK ("public"."is_member_of_server"("server_id"));



CREATE POLICY "Server members can manage activity instances" ON "public"."activity_instances" USING (((EXISTS ( SELECT 1
   FROM ("public"."activities" "a"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "a"."server_id")))
  WHERE (("a"."id" = "activity_instances"."activity_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR COALESCE("public"."is_admin"(), false))) WITH CHECK (((EXISTS ( SELECT 1
   FROM ("public"."activities" "a"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "a"."server_id")))
  WHERE (("a"."id" = "activity_instances"."activity_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR COALESCE("public"."is_admin"(), false)));



CREATE POLICY "Server members can manage app settings" ON "public"."app_settings" USING ("public"."is_member_of_server"("server_id")) WITH CHECK ("public"."is_member_of_server"("server_id"));



CREATE POLICY "Server members can read activities" ON "public"."activities" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "activities"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))));



CREATE POLICY "Server members can read activity attendance" ON "public"."activity_attendance" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM (("public"."activity_instances" "ai"
     JOIN "public"."activities" "a" ON (("a"."id" = "ai"."activity_id")))
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "a"."server_id")))
  WHERE (("ai"."id" = "activity_attendance"."activity_instance_id") AND ("sm"."user_id" = "auth"."uid"())))) OR "public"."is_admin"()));



CREATE POLICY "Server members can read activity_assists" ON "public"."activity_assists" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "activity_assists"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))));



CREATE POLICY "Server members can read activity_guilds" ON "public"."activity_guilds" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."activities"
  WHERE (("activities"."id" = "activity_guilds"."activity_id") AND (EXISTS ( SELECT 1
           FROM "public"."server_members"
          WHERE (("server_members"."server_id" = "activities"."server_id") AND ("server_members"."user_id" = "auth"."uid"()))))))));



CREATE POLICY "Server members can read adjustments" ON "public"."point_adjustments" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "point_adjustments"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server members can read attendance" ON "public"."attendance_records" FOR SELECT USING ((("server_id" IN ( SELECT "sm"."server_id"
   FROM "public"."server_members" "sm"
  WHERE ("sm"."user_id" = "auth"."uid"()))) OR (("auth"."role"() = 'anon'::"text") AND (EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE ("sm"."server_id" = "attendance_records"."server_id"))))));



CREATE POLICY "Server members can read boss assists" ON "public"."boss_assists" FOR SELECT USING ("public"."is_member_of_server"("server_id"));



CREATE POLICY "Server members can read boss guilds" ON "public"."boss_guilds" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM ("public"."bosses" "b"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "b"."server_id")))
  WHERE (("b"."id" = "boss_guilds"."boss_id") AND ("sm"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server members can read classes" ON "public"."member_classes" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "member_classes"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server members can read cp_updates" ON "public"."cp_updates" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "cp_updates"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server members can read death records" ON "public"."death_records" FOR SELECT TO "authenticated" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "death_records"."server_id") AND ("sm"."user_id" = "auth"."uid"())))) OR ("auth"."uid"() = "user_id")));



CREATE POLICY "Server members can read distributions" ON "public"."distributions" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "distributions"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server members can read member_notes" ON "public"."member_notes" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "member_notes"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server members can read memberships" ON "public"."server_members" FOR SELECT USING ((("user_id" = "auth"."uid"()) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server members can read overrides" ON "public"."boss_spawn_overrides" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "boss_spawn_overrides"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server members can read party members" ON "public"."static_party_members" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM ("public"."static_parties" "sp"
     JOIN "public"."server_members" "sm" ON ((("sm"."server_id" = "sp"."server_id") AND ("sm"."user_id" = "auth"."uid"()))))
  WHERE ("sp"."id" = "static_party_members"."party_id"))) OR "public"."is_admin"()));



CREATE POLICY "Server members can read point rules" ON "public"."point_rules" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "point_rules"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server members can read static parties" ON "public"."static_parties" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "static_parties"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))) OR "public"."is_admin"()));



CREATE POLICY "Server members can update attendance" ON "public"."attendance_records" FOR UPDATE USING (("server_id" IN ( SELECT "sm"."server_id"
   FROM "public"."server_members" "sm"
  WHERE ("sm"."user_id" = "auth"."uid"())))) WITH CHECK (("server_id" IN ( SELECT "sm"."server_id"
   FROM "public"."server_members" "sm"
  WHERE ("sm"."user_id" = "auth"."uid"()))));



CREATE POLICY "Server members can update death records" ON "public"."death_records" FOR UPDATE USING ("public"."is_member_of_server"("server_id")) WITH CHECK ("public"."is_member_of_server"("server_id"));



CREATE POLICY "Server members can view gear catalog" ON "public"."gear_catalog" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "gear_catalog"."server_id") AND ("sm"."user_id" = "auth"."uid"())))) OR "private"."server_has_viewer_link"("server_id")));



CREATE POLICY "Server members can view gear history" ON "public"."gear_upgrade_history" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM ("public"."members" "m"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "m"."server_id")))
  WHERE (("m"."id" = "gear_upgrade_history"."member_id") AND ("sm"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."members" "m"
  WHERE (("m"."id" = "gear_upgrade_history"."member_id") AND "private"."server_has_viewer_link"("m"."server_id"))))));



CREATE POLICY "Server members can view gear templates" ON "public"."gear_templates" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "gear_templates"."server_id") AND ("sm"."user_id" = "auth"."uid"())))) OR "private"."server_has_viewer_link"("server_id")));



CREATE POLICY "Server members can view member gear" ON "public"."member_gear" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM ("public"."members" "m"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "m"."server_id")))
  WHERE (("m"."id" = "member_gear"."member_id") AND ("sm"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."members" "m"
  WHERE (("m"."id" = "member_gear"."member_id") AND "private"."server_has_viewer_link"("m"."server_id"))))));



CREATE POLICY "Server members read classes" ON "public"."server_classes" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "server_classes"."server_id") AND ("server_members"."user_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can delete cp_updates" ON "public"."cp_updates" FOR DELETE USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "cp_updates"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can insert cp_updates" ON "public"."cp_updates" FOR INSERT WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "cp_updates"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage activities" ON "public"."activities" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "activities"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR COALESCE("public"."is_admin"(), false))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "activities"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR COALESCE("public"."is_admin"(), false)));



CREATE POLICY "Server moderators can manage activity_assists" ON "public"."activity_assists" USING ((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "activity_assists"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))));



CREATE POLICY "Server moderators can manage activity_guilds" ON "public"."activity_guilds" TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM ("public"."activities" "a"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "a"."server_id")))
  WHERE (("a"."id" = "activity_guilds"."activity_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))));



CREATE POLICY "Server moderators can manage adjustments" ON "public"."point_adjustments" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "point_adjustments"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "point_adjustments"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage app settings" ON "public"."app_settings" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "app_settings"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "app_settings"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage boss guilds" ON "public"."boss_guilds" USING (((EXISTS ( SELECT 1
   FROM ("public"."bosses" "b"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "b"."server_id")))
  WHERE (("b"."id" = "boss_guilds"."boss_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM ("public"."bosses" "b"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "b"."server_id")))
  WHERE (("b"."id" = "boss_guilds"."boss_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage classes" ON "public"."member_classes" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "member_classes"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage distributions" ON "public"."distributions" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "distributions"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "distributions"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage guilds" ON "public"."guilds" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "guilds"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "guilds"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage items" ON "public"."items" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "items"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "items"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage member_notes" ON "public"."member_notes" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "member_notes"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "member_notes"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage overrides" ON "public"."boss_spawn_overrides" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "boss_spawn_overrides"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "boss_spawn_overrides"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can manage point rules" ON "public"."point_rules" USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "point_rules"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "point_rules"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server moderators can update cp_updates" ON "public"."cp_updates" FOR UPDATE USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "cp_updates"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "cp_updates"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server owners can delete their server" ON "public"."servers" FOR DELETE USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "servers"."id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = 'owner'::"text")))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server owners can manage memberships" ON "public"."server_members" USING (((EXISTS ( SELECT 1
   FROM "public"."servers"
  WHERE (("servers"."id" = "server_members"."server_id") AND ("servers"."owner_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."servers"
  WHERE (("servers"."id" = "server_members"."server_id") AND ("servers"."owner_id" = "auth"."uid"())))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server owners can update their server" ON "public"."servers" FOR UPDATE USING (((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "servers"."id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = 'owner'::"text")))) OR (EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text"))))));



CREATE POLICY "Server owners can view payments" ON "public"."payments" FOR SELECT USING ((("auth"."uid"() IN ( SELECT "s"."owner_id"
   FROM "public"."servers" "s"
  WHERE ("s"."id" = "payments"."server_id"))) OR ("auth"."uid"() IN ( SELECT "sm"."user_id"
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "payments"."server_id") AND ("sm"."role" = 'owner'::"text"))))));



CREATE POLICY "Service can insert notifications" ON "public"."notifications" FOR INSERT WITH CHECK (true);



CREATE POLICY "Service role can read discord_configs" ON "public"."discord_configs" FOR SELECT TO "authenticated", "anon" USING (true);



CREATE POLICY "Staff can manage claims" ON "public"."member_claim_requests" USING ((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "member_claim_requests"."server_id") AND ("server_members"."user_id" = "auth"."uid"()) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))));



CREATE POLICY "Staff manage bids" ON "public"."dkp_bids" USING ((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "dkp_bids"."server_id") AND ("server_members"."user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))));



CREATE POLICY "Staff manage distributed status" ON "public"."dkp_distributed" USING (((EXISTS ( SELECT 1
   FROM ("public"."dkp_auctions" "a"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "a"."server_id")))
  WHERE (("a"."id" = "dkp_distributed"."auction_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM ("public"."items" "i"
     JOIN "public"."server_members" "sm" ON (("sm"."server_id" = "i"."server_id")))
  WHERE (("i"."id" = "dkp_distributed"."item_id") AND ("sm"."user_id" = "auth"."uid"()) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"])))))));



CREATE POLICY "Staff manage dkp transactions" ON "public"."dkp_transactions" USING ((EXISTS ( SELECT 1
   FROM "public"."server_members"
  WHERE (("server_members"."server_id" = "dkp_transactions"."server_id") AND ("server_members"."user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("server_members"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))));



CREATE POLICY "Staff read server balances" ON "public"."dkp_balances" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."server_members" "sm"
  WHERE (("sm"."server_id" = "dkp_balances"."server_id") AND ("sm"."user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("sm"."role" = ANY (ARRAY['owner'::"text", 'moderator'::"text"]))))));



CREATE POLICY "Users can insert their own death records" ON "public"."death_records" FOR INSERT TO "authenticated" WITH CHECK (("user_id" = "auth"."uid"()));



CREATE POLICY "Users can join servers" ON "public"."server_members" FOR INSERT WITH CHECK (("user_id" = "auth"."uid"()));



CREATE POLICY "Users can manage discord_configs" ON "public"."discord_configs" USING (("auth"."uid"() IS NOT NULL)) WITH CHECK (("auth"."uid"() IS NOT NULL));



CREATE POLICY "Users can manage own claims" ON "public"."member_claim_requests" USING (("user_id" = "auth"."uid"())) WITH CHECK (("user_id" = "auth"."uid"()));



CREATE POLICY "Users can read own memberships" ON "public"."server_members" FOR SELECT USING (("user_id" = "auth"."uid"()));



CREATE POLICY "Users can read own role" ON "public"."user_roles" FOR SELECT USING (("user_id" = "auth"."uid"()));



CREATE POLICY "Users can update own notifications" ON "public"."notifications" FOR UPDATE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can update their own death records" ON "public"."death_records" FOR UPDATE TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id")) WITH CHECK ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



CREATE POLICY "Users can view own notifications" ON "public"."notifications" FOR SELECT USING (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."activities" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."activity_assists" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."activity_attendance" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."activity_guilds" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."activity_instances" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."activity_parties" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."activity_templates" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."admin_audit_log" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."app_settings" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."attendance_records" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."boss_assists" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."boss_guilds" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."boss_spawn_overrides" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."boss_templates" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."bosses" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."checkin_failures" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."checkin_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "collection_items_delete" ON "public"."item_collection_items" FOR DELETE USING (("collection_id" IN ( SELECT "item_collections"."id"
   FROM "public"."item_collections"
  WHERE ("item_collections"."server_id" IN ( SELECT "servers"."id"
           FROM "public"."servers")))));



CREATE POLICY "collection_items_insert" ON "public"."item_collection_items" FOR INSERT WITH CHECK (("collection_id" IN ( SELECT "item_collections"."id"
   FROM "public"."item_collections"
  WHERE ("item_collections"."server_id" IN ( SELECT "servers"."id"
           FROM "public"."servers")))));



CREATE POLICY "collection_items_select" ON "public"."item_collection_items" FOR SELECT USING (("collection_id" IN ( SELECT "item_collections"."id"
   FROM "public"."item_collections"
  WHERE ("item_collections"."server_id" IN ( SELECT "servers"."id"
           FROM "public"."servers")))));



CREATE POLICY "collection_items_update" ON "public"."item_collection_items" FOR UPDATE USING (("collection_id" IN ( SELECT "item_collections"."id"
   FROM "public"."item_collections"
  WHERE ("item_collections"."server_id" IN ( SELECT "servers"."id"
           FROM "public"."servers")))));



CREATE POLICY "collections_server_delete" ON "public"."item_collections" FOR DELETE USING (("server_id" IN ( SELECT "servers"."id"
   FROM "public"."servers")));



CREATE POLICY "collections_server_insert" ON "public"."item_collections" FOR INSERT WITH CHECK (("server_id" IN ( SELECT "servers"."id"
   FROM "public"."servers")));



CREATE POLICY "collections_server_select" ON "public"."item_collections" FOR SELECT USING (("server_id" IN ( SELECT "servers"."id"
   FROM "public"."servers")));



CREATE POLICY "collections_server_update" ON "public"."item_collections" FOR UPDATE USING (("server_id" IN ( SELECT "servers"."id"
   FROM "public"."servers")));



ALTER TABLE "public"."cp_updates" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."death_records" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."discord_configs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."distributions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."dkp_auctions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."dkp_balances" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."dkp_bids" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."dkp_config" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."dkp_distributed" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."dkp_transactions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."games" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."gear_catalog" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."gear_slot_categories" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."gear_slots" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."gear_templates" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."gear_upgrade_history" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."guilds" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."item_categories" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."item_collection_items" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."item_collection_manual_ownership" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."item_collections" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."item_rarities" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."items" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."leaderboard_snapshots" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "manual_ownership_delete" ON "public"."item_collection_manual_ownership" FOR DELETE USING (("collection_id" IN ( SELECT "item_collections"."id"
   FROM "public"."item_collections"
  WHERE ("item_collections"."server_id" IN ( SELECT "servers"."id"
           FROM "public"."servers")))));



CREATE POLICY "manual_ownership_insert" ON "public"."item_collection_manual_ownership" FOR INSERT WITH CHECK (("collection_id" IN ( SELECT "item_collections"."id"
   FROM "public"."item_collections"
  WHERE ("item_collections"."server_id" IN ( SELECT "servers"."id"
           FROM "public"."servers")))));



CREATE POLICY "manual_ownership_select" ON "public"."item_collection_manual_ownership" FOR SELECT USING (("collection_id" IN ( SELECT "item_collections"."id"
   FROM "public"."item_collections"
  WHERE ("item_collections"."server_id" IN ( SELECT "servers"."id"
           FROM "public"."servers")))));



CREATE POLICY "manual_ownership_update" ON "public"."item_collection_manual_ownership" FOR UPDATE USING (("collection_id" IN ( SELECT "item_collections"."id"
   FROM "public"."item_collections"
  WHERE ("item_collections"."server_id" IN ( SELECT "servers"."id"
           FROM "public"."servers")))));



ALTER TABLE "public"."member_claim_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."member_classes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."member_gear" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."member_notes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."members" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."moderator_permissions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."notifications" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."payments" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."point_adjustments" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."point_rules" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."server_classes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."server_members" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."servers" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."spawn_notifications" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."static_parties" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."static_party_members" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."test_cron_status" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_roles" ENABLE ROW LEVEL SECURITY;




ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";






ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."activities";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."activity_guilds";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."activity_instances";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."attendance_records";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."boss_guilds";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."boss_spawn_overrides";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."bosses";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."death_records";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."guilds";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."member_claim_requests";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."members";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."notifications";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."servers";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."static_parties";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."test_cron_status";



-- Realtime broadcast: members of a server may join its private "dkp:<server id>" topic
-- (live auction bids and lifecycle events sent by public.dkp_broadcast).
DROP POLICY IF EXISTS "Server members join dkp topics" ON "realtime"."messages";
CREATE POLICY "Server members join dkp topics" ON "realtime"."messages"
  FOR SELECT TO "authenticated"
  USING (
    "realtime"."messages"."extension" = 'broadcast'
    AND left("realtime"."topic"(), 4) = 'dkp:'
    AND EXISTS (
      SELECT 1 FROM "public"."server_members" sm
      WHERE sm."user_id" = (SELECT "auth"."uid"())
        AND sm."server_id"::text = split_part("realtime"."topic"(), ':', 2)
    )
  );






GRANT USAGE ON SCHEMA "private" TO "anon";
GRANT USAGE ON SCHEMA "private" TO "authenticated";
GRANT USAGE ON SCHEMA "private" TO "service_role";



GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";











































































































































































REVOKE ALL ON FUNCTION "private"."server_has_viewer_link"("p_server_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."server_has_viewer_link"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "private"."server_has_viewer_link"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "private"."server_has_viewer_link"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."add_member_to_party"("p_party_id" "uuid", "p_member_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."add_member_to_party"("p_party_id" "uuid", "p_member_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."add_member_to_party"("p_party_id" "uuid", "p_member_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."adjust_boss_rotation"("p_boss_id" "uuid", "p_direction" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."adjust_boss_rotation"("p_boss_id" "uuid", "p_direction" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."adjust_boss_rotation"("p_boss_id" "uuid", "p_direction" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."adjust_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid", "p_amount" integer, "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."adjust_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid", "p_amount" integer, "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."adjust_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid", "p_amount" integer, "p_reason" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."adjust_member_points"("p_member_id" "uuid", "p_server_id" "uuid", "p_points" integer, "p_reason" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."adjust_member_points"("p_member_id" "uuid", "p_server_id" "uuid", "p_points" integer, "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."adjust_member_points"("p_member_id" "uuid", "p_server_id" "uuid", "p_points" integer, "p_reason" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."admin_forcespawn_all"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."admin_forcespawn_all"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."admin_forcespawn_all"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."advance_boss_rotation"("p_boss_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."advance_boss_rotation"("p_boss_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."advance_boss_rotation"("p_boss_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."apply_dkp_txn_to_balance"() TO "anon";
GRANT ALL ON FUNCTION "public"."apply_dkp_txn_to_balance"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."apply_dkp_txn_to_balance"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."apply_snapshot_point_delta"("p_snapshot_id" "uuid", "p_member_id" "uuid", "p_member_name" "text", "p_delta" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."apply_snapshot_point_delta"("p_snapshot_id" "uuid", "p_member_id" "uuid", "p_member_name" "text", "p_delta" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."approve_item"("p_item_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."approve_item"("p_item_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."approve_item"("p_item_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."assert_server_staff"("p_server_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assert_server_staff"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."assert_server_staff"("p_server_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."assert_viewer_link_manager"("p_server_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assert_viewer_link_manager"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."assert_viewer_link_manager"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."assign_party_to_activity"("p_party_id" "uuid", "p_activity_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."assign_party_to_activity"("p_party_id" "uuid", "p_activity_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."assign_party_to_activity"("p_party_id" "uuid", "p_activity_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."assign_party_to_boss"("p_party_id" "uuid", "p_boss_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."assign_party_to_boss"("p_party_id" "uuid", "p_boss_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."assign_party_to_boss"("p_party_id" "uuid", "p_boss_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."audit_death_record_insert"() TO "anon";
GRANT ALL ON FUNCTION "public"."audit_death_record_insert"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."audit_death_record_insert"() TO "service_role";



GRANT ALL ON FUNCTION "public"."audit_member_insert"() TO "anon";
GRANT ALL ON FUNCTION "public"."audit_member_insert"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."audit_member_insert"() TO "service_role";



GRANT ALL ON FUNCTION "public"."audit_server_delete"() TO "anon";
GRANT ALL ON FUNCTION "public"."audit_server_delete"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."audit_server_delete"() TO "service_role";



GRANT ALL ON FUNCTION "public"."audit_server_update"() TO "anon";
GRANT ALL ON FUNCTION "public"."audit_server_update"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."audit_server_update"() TO "service_role";



GRANT ALL ON FUNCTION "public"."audit_user_roles_change"() TO "anon";
GRANT ALL ON FUNCTION "public"."audit_user_roles_change"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."audit_user_roles_change"() TO "service_role";



GRANT ALL ON FUNCTION "public"."auto_kill_test_servers"() TO "anon";
GRANT ALL ON FUNCTION "public"."auto_kill_test_servers"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."auto_kill_test_servers"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."auto_resolve_auction"("p_item_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."auto_resolve_auction"("p_item_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."award_dkp_on_kill"("p_death_record_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."award_dkp_on_kill"("p_death_record_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."award_dkp_on_kill"("p_death_record_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."batch_set_guild_salary"("p_guild_id" "uuid", "p_boss_ids" "text", "p_has_salary" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."batch_set_guild_salary"("p_guild_id" "uuid", "p_boss_ids" "text", "p_has_salary" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."batch_set_guild_salary"("p_guild_id" "uuid", "p_boss_ids" "text", "p_has_salary" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."bot_next_spawns"("p_server_id" "uuid", "p_tz" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."bot_next_spawns"("p_server_id" "uuid", "p_tz" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."bot_next_spawns"("p_server_id" "uuid", "p_tz" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."bot_server_snapshot"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."bot_server_snapshot"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."bot_server_snapshot"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."bulk_mark_bosses_alive"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."bulk_mark_bosses_alive"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."bulk_mark_bosses_alive"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."can_access_server"("s_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."can_access_server"("s_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."can_access_server"("s_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."can_kill_boss"("p_server_id" "uuid", "p_boss_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."can_kill_boss"("p_server_id" "uuid", "p_boss_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."can_kill_boss"("p_server_id" "uuid", "p_boss_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."cancel_bid"("p_bid_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cancel_bid"("p_bid_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."cancel_bid"("p_bid_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."check_and_announce_spawns"() TO "anon";
GRANT ALL ON FUNCTION "public"."check_and_announce_spawns"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."check_and_announce_spawns"() TO "service_role";



GRANT ALL ON FUNCTION "public"."check_impending_spawns"() TO "anon";
GRANT ALL ON FUNCTION "public"."check_impending_spawns"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."check_impending_spawns"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."checkin_with_code"("p_code" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."checkin_with_code"("p_code" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."checkin_with_code"("p_code" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."clear_distributed_for_auction"("p_auction_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."clear_distributed_for_auction"("p_auction_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."clear_distributed_for_auction"("p_auction_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."close_checkin"("p_death_record_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."close_checkin"("p_death_record_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."close_checkin"("p_death_record_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_custom_activity"("p_server_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb", "p_points_per_participant" integer, "p_party_size" integer, "p_category" "text", "p_tags" "text"[], "p_duration_minutes" integer, "p_image_url" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_custom_activity"("p_server_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb", "p_points_per_participant" integer, "p_party_size" integer, "p_category" "text", "p_tags" "text"[], "p_duration_minutes" integer, "p_image_url" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_custom_activity"("p_server_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb", "p_points_per_participant" integer, "p_party_size" integer, "p_category" "text", "p_tags" "text"[], "p_duration_minutes" integer, "p_image_url" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_custom_boss"("p_server_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" integer, "p_schedule" "jsonb", "p_is_recurring" boolean, "p_boss_points" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_custom_boss"("p_server_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" integer, "p_schedule" "jsonb", "p_is_recurring" boolean, "p_boss_points" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_custom_boss"("p_server_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" integer, "p_schedule" "jsonb", "p_is_recurring" boolean, "p_boss_points" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_moderator_permissions"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_moderator_permissions"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_moderator_permissions"() TO "service_role";



GRANT ALL ON FUNCTION "public"."create_server_with_bosses"("p_name" "text", "p_game_id" "uuid", "p_seed" boolean, "p_guild_name" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."create_server_with_bosses"("p_name" "text", "p_game_id" "uuid", "p_seed" boolean, "p_guild_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_server_with_bosses"("p_name" "text", "p_game_id" "uuid", "p_seed" boolean, "p_guild_name" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_static_party"("p_server_id" "uuid", "p_name" "text", "p_guild_id" "uuid", "p_boss_id" "uuid", "p_activity_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_static_party"("p_server_id" "uuid", "p_name" "text", "p_guild_id" "uuid", "p_boss_id" "uuid", "p_activity_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_static_party"("p_server_id" "uuid", "p_name" "text", "p_guild_id" "uuid", "p_boss_id" "uuid", "p_activity_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."credit_late_attendance"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."credit_late_attendance"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."credit_late_attendance"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."delete_auction"("p_auction_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_auction"("p_auction_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_auction"("p_auction_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."delete_leaderboard_snapshot"("p_snapshot_id" "uuid", "p_server_id" "uuid", "p_period" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_leaderboard_snapshot"("p_snapshot_id" "uuid", "p_server_id" "uuid", "p_period" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_leaderboard_snapshot"("p_snapshot_id" "uuid", "p_server_id" "uuid", "p_period" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."delete_static_party"("p_party_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_static_party"("p_party_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_static_party"("p_party_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."dkp_broadcast"("p_server_id" "uuid", "p_event" "text", "p_payload" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."dkp_broadcast"("p_server_id" "uuid", "p_event" "text", "p_payload" "jsonb") TO "service_role";



GRANT ALL ON TABLE "public"."death_records" TO "anon";
GRANT ALL ON TABLE "public"."death_records" TO "authenticated";
GRANT ALL ON TABLE "public"."death_records" TO "service_role";



GRANT ALL ON FUNCTION "public"."edit_death_record_time"("p_death_record_id" "uuid", "p_new_death_time" timestamp with time zone) TO "anon";
GRANT ALL ON FUNCTION "public"."edit_death_record_time"("p_death_record_id" "uuid", "p_new_death_time" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."edit_death_record_time"("p_death_record_id" "uuid", "p_new_death_time" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."extend_server_subscription"("p_server_id" "uuid", "p_days" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."extend_server_subscription"("p_server_id" "uuid", "p_days" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."extend_server_subscription"("p_server_id" "uuid", "p_days" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."fetch_activity_attendance"("p_activity_instance_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."fetch_activity_attendance"("p_activity_instance_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."fetch_activity_attendance"("p_activity_instance_id" "uuid") TO "service_role";



GRANT ALL ON TABLE "public"."items" TO "anon";
GRANT ALL ON TABLE "public"."items" TO "authenticated";
GRANT ALL ON TABLE "public"."items" TO "service_role";



GRANT ALL ON FUNCTION "public"."fetch_pending_items"("p_game" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."fetch_pending_items"("p_game" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."fetch_pending_items"("p_game" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."fetch_point_adjustments"("p_server_id" "uuid", "p_member_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."fetch_point_adjustments"("p_server_id" "uuid", "p_member_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."fetch_point_adjustments"("p_server_id" "uuid", "p_member_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."fetch_static_parties"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."fetch_static_parties"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."fetch_static_parties"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."finalize_weekly_leaderboard"() TO "anon";
GRANT ALL ON FUNCTION "public"."finalize_weekly_leaderboard"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."finalize_weekly_leaderboard"() TO "service_role";



GRANT ALL ON FUNCTION "public"."find_next_daily_slot"("p_last_time" timestamp with time zone, "p_time_str" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."find_next_daily_slot"("p_last_time" timestamp with time zone, "p_time_str" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."find_next_daily_slot"("p_last_time" timestamp with time zone, "p_time_str" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_active_auctions"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_active_auctions"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_active_auctions"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_active_bids"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_active_bids"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_active_bids"("p_server_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_admin_user_ids"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_admin_user_ids"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_admin_user_ids"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_all_admin_roles"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_all_admin_roles"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_all_admin_roles"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_all_servers_with_counts"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_all_servers_with_counts"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_all_servers_with_counts"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_all_users"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_all_users"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_all_users"() TO "service_role";



GRANT ALL ON FUNCTION "public"."get_analytics"("since" "text", "s_id" "uuid", "guild_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_analytics"("since" "text", "s_id" "uuid", "guild_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_analytics"("since" "text", "s_id" "uuid", "guild_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_auction_bids"("p_auction_id" "uuid", "p_limit" integer, "p_before" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_auction_bids"("p_auction_id" "uuid", "p_limit" integer, "p_before" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_auction_bids"("p_auction_id" "uuid", "p_limit" integer, "p_before" timestamp with time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_audit_log"("p_server_id" "uuid", "p_limit" integer, "p_cursor" bigint, "p_action_filter" "text", "p_since" timestamp with time zone, "p_until" timestamp with time zone) TO "anon";
GRANT ALL ON FUNCTION "public"."get_audit_log"("p_server_id" "uuid", "p_limit" integer, "p_cursor" bigint, "p_action_filter" "text", "p_since" timestamp with time zone, "p_until" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_audit_log"("p_server_id" "uuid", "p_limit" integer, "p_cursor" bigint, "p_action_filter" "text", "p_since" timestamp with time zone, "p_until" timestamp with time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_boss_owner_guild"("b_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_boss_owner_guild"("b_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_boss_owner_guild"("b_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_checkin_status"("p_death_record_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_checkin_status"("p_death_record_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_checkin_status"("p_death_record_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_cron_test_status"() TO "anon";
GRANT ALL ON FUNCTION "public"."get_cron_test_status"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_cron_test_status"() TO "service_role";



GRANT ALL ON FUNCTION "public"."get_database_stats"() TO "anon";
GRANT ALL ON FUNCTION "public"."get_database_stats"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_database_stats"() TO "service_role";



GRANT ALL ON FUNCTION "public"."get_deaths_in_window"("p_server_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone) TO "anon";
GRANT ALL ON FUNCTION "public"."get_deaths_in_window"("p_server_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_deaths_in_window"("p_server_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_distributed_status"("p_item_ids" "uuid"[]) TO "anon";
GRANT ALL ON FUNCTION "public"."get_distributed_status"("p_item_ids" "uuid"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_distributed_status"("p_item_ids" "uuid"[]) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_gear_summary"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_gear_summary"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_gear_summary"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_guild_weekly_totals"("p_server_id" "uuid", "p_since" timestamp with time zone) TO "anon";
GRANT ALL ON FUNCTION "public"."get_guild_weekly_totals"("p_server_id" "uuid", "p_since" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_guild_weekly_totals"("p_server_id" "uuid", "p_since" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_infra_metrics"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_infra_metrics"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_infra_metrics"() TO "service_role";



GRANT ALL ON FUNCTION "public"."get_item_bids"("p_item_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_item_bids"("p_item_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_item_bids"("p_item_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_item_distribution_stats"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_item_distribution_stats"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_item_distribution_stats"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_latest_deaths"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_latest_deaths"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_latest_deaths"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_leaderboard"("p_server_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone) TO "anon";
GRANT ALL ON FUNCTION "public"."get_leaderboard"("p_server_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_leaderboard"("p_server_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_activity_attendance"("p_member_id" "uuid", "p_limit" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_activity_attendance"("p_member_id" "uuid", "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_activity_attendance"("p_member_id" "uuid", "p_limit" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_attendance_history"("p_member_id" "uuid", "p_limit" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_attendance_history"("p_member_id" "uuid", "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_attendance_history"("p_member_id" "uuid", "p_limit" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_bids_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_bids_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_bids_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_classes"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_classes"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_classes"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_cp_growth"("p_member_id" "uuid", "p_days" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_cp_growth"("p_member_id" "uuid", "p_days" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_cp_growth"("p_member_id" "uuid", "p_days" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_dkp"("p_member_id" "uuid", "p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_dkp_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_dkp_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_dkp_by_discord"("p_discord_user_id" "text", "p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_dkp_history"("p_member_id" "uuid", "p_server_id" "uuid", "p_limit" integer, "p_cursor" timestamp with time zone) TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_dkp_history"("p_member_id" "uuid", "p_server_id" "uuid", "p_limit" integer, "p_cursor" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_dkp_history"("p_member_id" "uuid", "p_server_id" "uuid", "p_limit" integer, "p_cursor" timestamp with time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_gear_summary"("p_member_ids" "uuid"[]) TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_gear_summary"("p_member_ids" "uuid"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_gear_summary"("p_member_ids" "uuid"[]) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_growth"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_growth"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_growth"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_loot_history"("p_member_id" "uuid", "p_limit" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_loot_history"("p_member_id" "uuid", "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_loot_history"("p_member_id" "uuid", "p_limit" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_scores"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_scores"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_scores"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_member_verification"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_member_verification"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_member_verification"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_my_claims"() TO "anon";
GRANT ALL ON FUNCTION "public"."get_my_claims"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_my_claims"() TO "service_role";



GRANT ALL ON FUNCTION "public"."get_pending_claims"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_pending_claims"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_pending_claims"("p_server_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_plan_usage"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_plan_usage"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_plan_usage"() TO "service_role";



GRANT ALL ON FUNCTION "public"."get_point_multiplier"("p_guild_id" "uuid", "p_kill_time" timestamp with time zone, "p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_point_multiplier"("p_guild_id" "uuid", "p_kill_time" timestamp with time zone, "p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_point_multiplier"("p_guild_id" "uuid", "p_kill_time" timestamp with time zone, "p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_public_stats"() TO "anon";
GRANT ALL ON FUNCTION "public"."get_public_stats"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_public_stats"() TO "service_role";



GRANT ALL ON FUNCTION "public"."get_resolved_bids"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_resolved_bids"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_resolved_bids"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_server_by_viewer_key"("v_key" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."get_server_by_viewer_key"("v_key" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_server_by_viewer_key"("v_key" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_server_dkp_rankings"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_server_dkp_rankings"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_server_dkp_rankings"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_server_members"("s_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_server_members"("s_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_server_members"("s_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_server_stats"("p_server_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."get_server_stats"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_server_stats"("p_server_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_server_time"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_server_time"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_server_time"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_server_viewer_key"("s_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_server_viewer_key"("s_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_server_viewer_key"("s_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_top_cp_growth"("p_server_id" "uuid", "p_days" integer, "p_limit" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."get_top_cp_growth"("p_server_id" "uuid", "p_days" integer, "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_top_cp_growth"("p_server_id" "uuid", "p_days" integer, "p_limit" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_top_recipients"("p_server_id" "uuid", "p_limit" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."get_top_recipients"("p_server_id" "uuid", "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_top_recipients"("p_server_id" "uuid", "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_user_email"("uid" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_user_email"("uid" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_user_id_by_email"("user_email" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_user_id_by_email"("user_email" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_user_id_by_email"("user_email" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_user_servers"("user_id_input" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_user_servers"("user_id_input" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_user_servers"("user_id_input" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_weekly_attendance"("p_server_id" "uuid", "p_since" timestamp with time zone) TO "anon";
GRANT ALL ON FUNCTION "public"."get_weekly_attendance"("p_server_id" "uuid", "p_since" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_weekly_attendance"("p_server_id" "uuid", "p_since" timestamp with time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."guard_server_billing_columns"() TO "anon";
GRANT ALL ON FUNCTION "public"."guard_server_billing_columns"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."guard_server_billing_columns"() TO "service_role";



GRANT ALL ON FUNCTION "public"."is_admin"() TO "anon";
GRANT ALL ON FUNCTION "public"."is_admin"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_admin"() TO "service_role";



GRANT ALL ON FUNCTION "public"."is_member_of_server"("sid" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."is_member_of_server"("sid" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_member_of_server"("sid" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."is_owner_of_server"("sid" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."is_owner_of_server"("sid" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_owner_of_server"("sid" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."is_server_owner"("s_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."is_server_owner"("s_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_server_owner"("s_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."join_server_by_invite"("invite" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."join_server_by_invite"("invite" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."join_server_by_invite"("invite" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."log_admin_action"("p_action" "text", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_admin_action"("p_action" "text", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."log_server_action"("p_server_id" "uuid", "p_action" "text", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb", "p_viewer_key" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_server_action"("p_server_id" "uuid", "p_action" "text", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb", "p_viewer_key" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."make_bosses_alive"("s_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."make_bosses_alive"("s_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."make_bosses_alive"("s_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."mark_activity_attendance"("p_activity_instance_id" "uuid", "p_member_id" "uuid", "p_present" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."mark_activity_attendance"("p_activity_instance_id" "uuid", "p_member_id" "uuid", "p_present" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."mark_activity_attendance"("p_activity_instance_id" "uuid", "p_member_id" "uuid", "p_present" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."mark_item_for_bid"("p_item_id" "uuid", "p_dkp_cost" integer, "p_bid_end_time" timestamp with time zone, "p_duration_minutes" integer, "p_guild_id" "uuid", "p_quantity" integer, "p_server_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."mark_item_for_bid"("p_item_id" "uuid", "p_dkp_cost" integer, "p_bid_end_time" timestamp with time zone, "p_duration_minutes" integer, "p_guild_id" "uuid", "p_quantity" integer, "p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."mark_item_for_bid"("p_item_id" "uuid", "p_dkp_cost" integer, "p_bid_end_time" timestamp with time zone, "p_duration_minutes" integer, "p_guild_id" "uuid", "p_quantity" integer, "p_server_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."open_checkin"("p_death_record_id" "uuid", "p_minutes" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."open_checkin"("p_death_record_id" "uuid", "p_minutes" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."open_checkin"("p_death_record_id" "uuid", "p_minutes" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."place_bid"("p_auction_id" "uuid", "p_amount" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."place_bid"("p_auction_id" "uuid", "p_amount" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."place_bid"("p_auction_id" "uuid", "p_amount" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."record_paypal_payment"("p_server_id" "uuid", "p_order_id" "text", "p_capture_id" "text", "p_amount" numeric, "p_days" integer, "p_payer_email" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."record_paypal_payment"("p_server_id" "uuid", "p_order_id" "text", "p_capture_id" "text", "p_amount" numeric, "p_days" integer, "p_payer_email" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."regenerate_invite_code"("s_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."regenerate_invite_code"("s_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."regenerate_invite_code"("s_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."regenerate_viewer_key"("s_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."regenerate_viewer_key"("s_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."regenerate_viewer_key"("s_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."reject_item"("p_item_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."reject_item"("p_item_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."reject_item"("p_item_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."remove_member_from_party"("p_member_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."remove_member_from_party"("p_member_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."remove_member_from_party"("p_member_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."reset_all_dkp"("p_server_id" "uuid", "p_guild_names" "text"[]) TO "anon";
GRANT ALL ON FUNCTION "public"."reset_all_dkp"("p_server_id" "uuid", "p_guild_names" "text"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."reset_all_dkp"("p_server_id" "uuid", "p_guild_names" "text"[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."resolve_auction"("p_auction_id" "uuid", "p_winner_bid_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."resolve_auction"("p_auction_id" "uuid", "p_winner_bid_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."resolve_auction"("p_auction_id" "uuid", "p_winner_bid_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."restore_server"("p_server_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."restore_server"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."restore_server"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."review_claim_request"("p_request_id" "uuid", "p_action" "text", "p_reason" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."review_claim_request"("p_request_id" "uuid", "p_action" "text", "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."review_claim_request"("p_request_id" "uuid", "p_action" "text", "p_reason" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "anon";
GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "service_role";



GRANT ALL ON FUNCTION "public"."run_test_cron"() TO "anon";
GRANT ALL ON FUNCTION "public"."run_test_cron"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."run_test_cron"() TO "service_role";



GRANT ALL ON FUNCTION "public"."search_items_by_game"("p_game" "text", "p_query" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."search_items_by_game"("p_game" "text", "p_query" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."search_items_by_game"("p_game" "text", "p_query" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."seed_bosses_from_game"("p_server_id" "uuid", "p_game_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."seed_bosses_from_game"("p_server_id" "uuid", "p_game_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."seed_bosses_from_game"("p_server_id" "uuid", "p_game_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_activity_parties"("p_activity_instance_id" "uuid", "p_parties" "jsonb") TO "anon";
GRANT ALL ON FUNCTION "public"."set_activity_parties"("p_activity_instance_id" "uuid", "p_parties" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_activity_parties"("p_activity_instance_id" "uuid", "p_parties" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_activity_party_leaders"("p_activity_instance_id" "uuid", "p_leaders" "jsonb") TO "anon";
GRANT ALL ON FUNCTION "public"."set_activity_party_leaders"("p_activity_instance_id" "uuid", "p_leaders" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_activity_party_leaders"("p_activity_instance_id" "uuid", "p_leaders" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_activity_rally_images"("p_activity_instance_id" "uuid", "p_images" "text"[]) TO "anon";
GRANT ALL ON FUNCTION "public"."set_activity_rally_images"("p_activity_instance_id" "uuid", "p_images" "text"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_activity_rally_images"("p_activity_instance_id" "uuid", "p_images" "text"[]) TO "service_role";



GRANT ALL ON FUNCTION "public"."set_boss_points"("p_boss_id" "uuid", "p_points" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."set_boss_points"("p_boss_id" "uuid", "p_points" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_boss_points"("p_boss_id" "uuid", "p_points" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."set_boss_rotation"("p_boss_id" "uuid", "p_index" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."set_boss_rotation"("p_boss_id" "uuid", "p_index" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_boss_rotation"("p_boss_id" "uuid", "p_index" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."set_boss_salary"("p_boss_id" "uuid", "p_has_salary" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."set_boss_salary"("p_boss_id" "uuid", "p_has_salary" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_boss_salary"("p_boss_id" "uuid", "p_has_salary" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."set_death_display_guild"("p_death_record_id" "uuid", "p_guild_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."set_death_display_guild"("p_death_record_id" "uuid", "p_guild_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_death_display_guild"("p_death_record_id" "uuid", "p_guild_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_member_classes"("p_server_id" "uuid", "p_classes" "jsonb") TO "anon";
GRANT ALL ON FUNCTION "public"."set_member_classes"("p_server_id" "uuid", "p_classes" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_member_classes"("p_server_id" "uuid", "p_classes" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_notification_prefix"("p_server_id" "uuid", "p_prefix" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."set_notification_prefix"("p_server_id" "uuid", "p_prefix" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_notification_prefix"("p_server_id" "uuid", "p_prefix" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_server_webhook"("s_id" "uuid", "webhook_url" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."set_server_webhook"("s_id" "uuid", "webhook_url" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_server_webhook"("s_id" "uuid", "webhook_url" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."snapshot_covering_kill"("p_server_id" "uuid", "p_guild_name" "text", "p_death_time" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."snapshot_covering_kill"("p_server_id" "uuid", "p_guild_name" "text", "p_death_time" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."snapshot_covering_kill"("p_server_id" "uuid", "p_guild_name" "text", "p_death_time" timestamp with time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."soft_delete_boss"("p_boss_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."soft_delete_boss"("p_boss_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."soft_delete_boss"("p_boss_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."submit_claim_request"("p_server_id" "uuid", "p_requested_name" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."submit_claim_request"("p_server_id" "uuid", "p_requested_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."submit_claim_request"("p_server_id" "uuid", "p_requested_name" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."sync_activity_template"() TO "anon";
GRANT ALL ON FUNCTION "public"."sync_activity_template"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."sync_activity_template"() TO "service_role";



GRANT ALL ON FUNCTION "public"."sync_boss_template"() TO "anon";
GRANT ALL ON FUNCTION "public"."sync_boss_template"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."sync_boss_template"() TO "service_role";



GRANT ALL ON FUNCTION "public"."toggle_activity_enabled"("p_activity_id" "uuid", "p_enabled" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."toggle_activity_enabled"("p_activity_id" "uuid", "p_enabled" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."toggle_activity_enabled"("p_activity_id" "uuid", "p_enabled" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."toggle_boss_enabled"("p_boss_id" "uuid", "p_enabled" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."toggle_boss_enabled"("p_boss_id" "uuid", "p_enabled" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."toggle_boss_enabled"("p_boss_id" "uuid", "p_enabled" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."toggle_item_distributed"("p_item_id" "uuid", "p_auction_round" integer, "p_auction_id" "uuid", "p_distributed" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."toggle_item_distributed"("p_item_id" "uuid", "p_auction_round" integer, "p_auction_id" "uuid", "p_distributed" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."toggle_item_distributed"("p_item_id" "uuid", "p_auction_round" integer, "p_auction_id" "uuid", "p_distributed" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."toggle_viewer_can_edit"("p_server_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."toggle_viewer_can_edit"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."toggle_viewer_can_edit"("p_server_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."toggle_viewer_can_mark_died"("p_server_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."toggle_viewer_can_mark_died"("p_server_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."toggle_viewer_can_mark_died"("p_server_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."transfer_server_ownership"("s_id" "uuid", "new_owner_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."transfer_server_ownership"("s_id" "uuid", "new_owner_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."transfer_server_ownership"("s_id" "uuid", "new_owner_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."unlink_member"("p_member_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."unlink_member"("p_member_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."unlink_member"("p_member_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."unlink_party"("p_party_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."unlink_party"("p_party_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."unlink_party"("p_party_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."unmark_item_from_bid"("p_item_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."unmark_item_from_bid"("p_item_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."unmark_item_from_bid"("p_item_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_custom_activity"("p_activity_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb", "p_duration_minutes" integer, "p_points_per_participant" integer, "p_party_size" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_custom_activity"("p_activity_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb", "p_duration_minutes" integer, "p_points_per_participant" integer, "p_party_size" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_custom_activity"("p_activity_id" "uuid", "p_name" "text", "p_schedule_type" "text", "p_schedule" "jsonb", "p_duration_minutes" integer, "p_points_per_participant" integer, "p_party_size" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_custom_boss"("p_boss_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" numeric, "p_schedule" "jsonb", "p_is_recurring" boolean, "p_boss_points" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_custom_boss"("p_boss_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" numeric, "p_schedule" "jsonb", "p_is_recurring" boolean, "p_boss_points" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_custom_boss"("p_boss_id" "uuid", "p_name" "text", "p_spawn_type" "text", "p_respawn_hours" numeric, "p_schedule" "jsonb", "p_is_recurring" boolean, "p_boss_points" integer, "p_category" "text", "p_tags" "text"[], "p_image_url" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_member_stats"("p_member_id" "uuid", "p_combat_power" integer, "p_class" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_member_stats"("p_member_id" "uuid", "p_combat_power" integer, "p_class" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_member_stats"("p_member_id" "uuid", "p_combat_power" integer, "p_class" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."update_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."upsert_boss_guild_points"("p_boss_id" "uuid", "p_guild_id" "uuid", "p_points" integer, "p_has_salary" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."upsert_boss_guild_points"("p_boss_id" "uuid", "p_guild_id" "uuid", "p_points" integer, "p_has_salary" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."upsert_boss_guild_points"("p_boss_id" "uuid", "p_guild_id" "uuid", "p_points" integer, "p_has_salary" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean, "p_can_manage_guilds" boolean, "p_can_record_death" boolean, "p_can_manage_spawns" boolean, "p_can_manage_members" boolean, "p_can_manage_points" boolean, "p_can_manage_integrations" boolean, "p_can_manage_server_content" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean, "p_can_manage_guilds" boolean, "p_can_record_death" boolean, "p_can_manage_spawns" boolean, "p_can_manage_members" boolean, "p_can_manage_points" boolean, "p_can_manage_integrations" boolean, "p_can_manage_server_content" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean, "p_can_manage_guilds" boolean, "p_can_record_death" boolean, "p_can_manage_spawns" boolean, "p_can_manage_members" boolean, "p_can_manage_points" boolean, "p_can_manage_integrations" boolean, "p_can_manage_server_content" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean, "p_can_manage_guilds" boolean, "p_can_manage_viewer_key" boolean, "p_can_change_timezone" boolean, "p_can_manage_boss_guilds" boolean, "p_can_manage_moderators" boolean, "p_can_access_integrations" boolean, "p_can_edit_participants" boolean, "p_can_export_attendance" boolean, "p_can_manage_raid_members" boolean, "p_can_adjust_points" boolean, "p_can_record_death" boolean, "p_can_edit_death_records" boolean, "p_can_set_spawn" boolean, "p_can_rotate_guilds" boolean, "p_can_announce_discord" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean, "p_can_manage_guilds" boolean, "p_can_manage_viewer_key" boolean, "p_can_change_timezone" boolean, "p_can_manage_boss_guilds" boolean, "p_can_manage_moderators" boolean, "p_can_access_integrations" boolean, "p_can_edit_participants" boolean, "p_can_export_attendance" boolean, "p_can_manage_raid_members" boolean, "p_can_adjust_points" boolean, "p_can_record_death" boolean, "p_can_edit_death_records" boolean, "p_can_set_spawn" boolean, "p_can_rotate_guilds" boolean, "p_can_announce_discord" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."upsert_moderator_permissions"("p_server_id" "uuid", "p_user_id" "uuid", "p_can_access_settings" boolean, "p_can_manage_guilds" boolean, "p_can_manage_viewer_key" boolean, "p_can_change_timezone" boolean, "p_can_manage_boss_guilds" boolean, "p_can_manage_moderators" boolean, "p_can_access_integrations" boolean, "p_can_edit_participants" boolean, "p_can_export_attendance" boolean, "p_can_manage_raid_members" boolean, "p_can_adjust_points" boolean, "p_can_record_death" boolean, "p_can_edit_death_records" boolean, "p_can_set_spawn" boolean, "p_can_rotate_guilds" boolean, "p_can_announce_discord" boolean) TO "service_role";



GRANT ALL ON TABLE "public"."attendance_records" TO "anon";
GRANT ALL ON TABLE "public"."attendance_records" TO "authenticated";
GRANT ALL ON TABLE "public"."attendance_records" TO "service_role";



GRANT ALL ON FUNCTION "public"."viewer_add_attendance"("p_death_record_id" "uuid", "p_member_id" "uuid", "p_viewer_key" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."viewer_add_attendance"("p_death_record_id" "uuid", "p_member_id" "uuid", "p_viewer_key" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."viewer_add_attendance"("p_death_record_id" "uuid", "p_member_id" "uuid", "p_viewer_key" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."viewer_delete_death_record"("p_death_record_id" "uuid", "p_viewer_key" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."viewer_delete_death_record"("p_death_record_id" "uuid", "p_viewer_key" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."viewer_delete_death_record"("p_death_record_id" "uuid", "p_viewer_key" "text") TO "service_role";



GRANT ALL ON TABLE "public"."activities" TO "anon";
GRANT ALL ON TABLE "public"."activities" TO "authenticated";
GRANT ALL ON TABLE "public"."activities" TO "service_role";



GRANT ALL ON FUNCTION "public"."viewer_get_activities"("v_server_id" "uuid", "v_key" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."viewer_get_activities"("v_server_id" "uuid", "v_key" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."viewer_get_activities"("v_server_id" "uuid", "v_key" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."viewer_get_activity_instances"("v_server_id" "uuid", "v_key" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."viewer_get_activity_instances"("v_server_id" "uuid", "v_key" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."viewer_get_activity_instances"("v_server_id" "uuid", "v_key" "text") TO "service_role";



GRANT ALL ON TABLE "public"."activity_parties" TO "anon";
GRANT ALL ON TABLE "public"."activity_parties" TO "authenticated";
GRANT ALL ON TABLE "public"."activity_parties" TO "service_role";



GRANT ALL ON FUNCTION "public"."viewer_get_activity_parties"("v_instance_id" "uuid", "v_key" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."viewer_get_activity_parties"("v_instance_id" "uuid", "v_key" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."viewer_get_activity_parties"("v_instance_id" "uuid", "v_key" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."viewer_insert_death_record"("p_boss_id" "uuid", "p_death_time" timestamp with time zone, "p_server_id" "uuid", "p_viewer_key" "text", "p_owner_guild_id" "uuid") TO "anon";
GRANT ALL ON FUNCTION "public"."viewer_insert_death_record"("p_boss_id" "uuid", "p_death_time" timestamp with time zone, "p_server_id" "uuid", "p_viewer_key" "text", "p_owner_guild_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."viewer_insert_death_record"("p_boss_id" "uuid", "p_death_time" timestamp with time zone, "p_server_id" "uuid", "p_viewer_key" "text", "p_owner_guild_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."viewer_remove_attendance"("p_attendance_id" "uuid", "p_viewer_key" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."viewer_remove_attendance"("p_attendance_id" "uuid", "p_viewer_key" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."viewer_remove_attendance"("p_attendance_id" "uuid", "p_viewer_key" "text") TO "service_role";



GRANT ALL ON TABLE "public"."members" TO "anon";
GRANT ALL ON TABLE "public"."members" TO "authenticated";
GRANT ALL ON TABLE "public"."members" TO "service_role";



GRANT ALL ON FUNCTION "public"."viewer_upsert_member"("p_name" "text", "p_server_id" "uuid", "p_viewer_key" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."viewer_upsert_member"("p_name" "text", "p_server_id" "uuid", "p_viewer_key" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."viewer_upsert_member"("p_name" "text", "p_server_id" "uuid", "p_viewer_key" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."write_audit_entry"("p_action" "text", "p_server_id" "uuid", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb", "p_viewer_key" "text", "p_discord_actor" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."write_audit_entry"("p_action" "text", "p_server_id" "uuid", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb", "p_viewer_key" "text", "p_discord_actor" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."write_audit_entry"("p_action" "text", "p_server_id" "uuid", "p_target_type" "text", "p_target_id" "text", "p_details" "jsonb", "p_viewer_key" "text", "p_discord_actor" "text") TO "service_role";
























GRANT ALL ON TABLE "public"."activity_assists" TO "anon";
GRANT ALL ON TABLE "public"."activity_assists" TO "authenticated";
GRANT ALL ON TABLE "public"."activity_assists" TO "service_role";



GRANT ALL ON TABLE "public"."activity_attendance" TO "anon";
GRANT ALL ON TABLE "public"."activity_attendance" TO "authenticated";
GRANT ALL ON TABLE "public"."activity_attendance" TO "service_role";



GRANT ALL ON TABLE "public"."activity_guilds" TO "anon";
GRANT ALL ON TABLE "public"."activity_guilds" TO "authenticated";
GRANT ALL ON TABLE "public"."activity_guilds" TO "service_role";



GRANT ALL ON TABLE "public"."activity_instances" TO "anon";
GRANT ALL ON TABLE "public"."activity_instances" TO "authenticated";
GRANT ALL ON TABLE "public"."activity_instances" TO "service_role";



GRANT ALL ON TABLE "public"."activity_templates" TO "anon";
GRANT ALL ON TABLE "public"."activity_templates" TO "authenticated";
GRANT ALL ON TABLE "public"."activity_templates" TO "service_role";



GRANT ALL ON TABLE "public"."admin_audit_log" TO "anon";
GRANT ALL ON TABLE "public"."admin_audit_log" TO "authenticated";
GRANT ALL ON TABLE "public"."admin_audit_log" TO "service_role";



GRANT ALL ON SEQUENCE "public"."admin_audit_log_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."admin_audit_log_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."admin_audit_log_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."app_settings" TO "anon";
GRANT ALL ON TABLE "public"."app_settings" TO "authenticated";
GRANT ALL ON TABLE "public"."app_settings" TO "service_role";



GRANT ALL ON TABLE "public"."boss_assists" TO "anon";
GRANT ALL ON TABLE "public"."boss_assists" TO "authenticated";
GRANT ALL ON TABLE "public"."boss_assists" TO "service_role";



GRANT ALL ON TABLE "public"."boss_guilds" TO "anon";
GRANT ALL ON TABLE "public"."boss_guilds" TO "authenticated";
GRANT ALL ON TABLE "public"."boss_guilds" TO "service_role";



GRANT ALL ON TABLE "public"."boss_spawn_overrides" TO "anon";
GRANT ALL ON TABLE "public"."boss_spawn_overrides" TO "authenticated";
GRANT ALL ON TABLE "public"."boss_spawn_overrides" TO "service_role";



GRANT ALL ON TABLE "public"."boss_templates" TO "anon";
GRANT ALL ON TABLE "public"."boss_templates" TO "authenticated";
GRANT ALL ON TABLE "public"."boss_templates" TO "service_role";



GRANT ALL ON TABLE "public"."bosses" TO "anon";
GRANT ALL ON TABLE "public"."bosses" TO "authenticated";
GRANT ALL ON TABLE "public"."bosses" TO "service_role";



GRANT ALL ON TABLE "public"."checkin_failures" TO "anon";
GRANT ALL ON TABLE "public"."checkin_failures" TO "authenticated";
GRANT ALL ON TABLE "public"."checkin_failures" TO "service_role";



GRANT ALL ON SEQUENCE "public"."checkin_failures_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."checkin_failures_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."checkin_failures_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."checkin_sessions" TO "anon";
GRANT ALL ON TABLE "public"."checkin_sessions" TO "authenticated";
GRANT ALL ON TABLE "public"."checkin_sessions" TO "service_role";



GRANT ALL ON TABLE "public"."cp_updates" TO "anon";
GRANT ALL ON TABLE "public"."cp_updates" TO "authenticated";
GRANT ALL ON TABLE "public"."cp_updates" TO "service_role";



GRANT ALL ON TABLE "public"."discord_configs" TO "anon";
GRANT ALL ON TABLE "public"."discord_configs" TO "authenticated";
GRANT ALL ON TABLE "public"."discord_configs" TO "service_role";



GRANT ALL ON TABLE "public"."distributions" TO "anon";
GRANT ALL ON TABLE "public"."distributions" TO "authenticated";
GRANT ALL ON TABLE "public"."distributions" TO "service_role";



GRANT ALL ON TABLE "public"."dkp_auctions" TO "anon";
GRANT ALL ON TABLE "public"."dkp_auctions" TO "authenticated";
GRANT ALL ON TABLE "public"."dkp_auctions" TO "service_role";



GRANT ALL ON TABLE "public"."dkp_balances" TO "anon";
GRANT ALL ON TABLE "public"."dkp_balances" TO "authenticated";
GRANT ALL ON TABLE "public"."dkp_balances" TO "service_role";



GRANT ALL ON TABLE "public"."dkp_bids" TO "anon";
GRANT ALL ON TABLE "public"."dkp_bids" TO "authenticated";
GRANT ALL ON TABLE "public"."dkp_bids" TO "service_role";



GRANT ALL ON TABLE "public"."dkp_config" TO "anon";
GRANT ALL ON TABLE "public"."dkp_config" TO "authenticated";
GRANT ALL ON TABLE "public"."dkp_config" TO "service_role";



GRANT SELECT,MAINTAIN ON TABLE "public"."dkp_distributed" TO "authenticated";
GRANT ALL ON TABLE "public"."dkp_distributed" TO "service_role";



GRANT ALL ON TABLE "public"."dkp_transactions" TO "anon";
GRANT ALL ON TABLE "public"."dkp_transactions" TO "authenticated";
GRANT ALL ON TABLE "public"."dkp_transactions" TO "service_role";



GRANT ALL ON TABLE "public"."games" TO "anon";
GRANT ALL ON TABLE "public"."games" TO "authenticated";
GRANT ALL ON TABLE "public"."games" TO "service_role";



GRANT ALL ON TABLE "public"."gear_catalog" TO "anon";
GRANT ALL ON TABLE "public"."gear_catalog" TO "authenticated";
GRANT ALL ON TABLE "public"."gear_catalog" TO "service_role";



GRANT ALL ON TABLE "public"."gear_slot_categories" TO "anon";
GRANT ALL ON TABLE "public"."gear_slot_categories" TO "authenticated";
GRANT ALL ON TABLE "public"."gear_slot_categories" TO "service_role";



GRANT ALL ON TABLE "public"."gear_slots" TO "anon";
GRANT ALL ON TABLE "public"."gear_slots" TO "authenticated";
GRANT ALL ON TABLE "public"."gear_slots" TO "service_role";



GRANT ALL ON TABLE "public"."gear_templates" TO "anon";
GRANT ALL ON TABLE "public"."gear_templates" TO "authenticated";
GRANT ALL ON TABLE "public"."gear_templates" TO "service_role";



GRANT ALL ON TABLE "public"."gear_upgrade_history" TO "anon";
GRANT ALL ON TABLE "public"."gear_upgrade_history" TO "authenticated";
GRANT ALL ON TABLE "public"."gear_upgrade_history" TO "service_role";



GRANT ALL ON TABLE "public"."guilds" TO "anon";
GRANT ALL ON TABLE "public"."guilds" TO "authenticated";
GRANT ALL ON TABLE "public"."guilds" TO "service_role";



GRANT ALL ON TABLE "public"."item_categories" TO "anon";
GRANT ALL ON TABLE "public"."item_categories" TO "authenticated";
GRANT ALL ON TABLE "public"."item_categories" TO "service_role";



GRANT ALL ON TABLE "public"."item_collection_items" TO "anon";
GRANT ALL ON TABLE "public"."item_collection_items" TO "authenticated";
GRANT ALL ON TABLE "public"."item_collection_items" TO "service_role";



GRANT ALL ON TABLE "public"."item_collection_manual_ownership" TO "anon";
GRANT ALL ON TABLE "public"."item_collection_manual_ownership" TO "authenticated";
GRANT ALL ON TABLE "public"."item_collection_manual_ownership" TO "service_role";



GRANT ALL ON TABLE "public"."item_collections" TO "anon";
GRANT ALL ON TABLE "public"."item_collections" TO "authenticated";
GRANT ALL ON TABLE "public"."item_collections" TO "service_role";



GRANT ALL ON TABLE "public"."item_rarities" TO "anon";
GRANT ALL ON TABLE "public"."item_rarities" TO "authenticated";
GRANT ALL ON TABLE "public"."item_rarities" TO "service_role";



GRANT ALL ON TABLE "public"."leaderboard_snapshots" TO "anon";
GRANT ALL ON TABLE "public"."leaderboard_snapshots" TO "authenticated";
GRANT ALL ON TABLE "public"."leaderboard_snapshots" TO "service_role";



GRANT ALL ON TABLE "public"."member_claim_requests" TO "anon";
GRANT ALL ON TABLE "public"."member_claim_requests" TO "authenticated";
GRANT ALL ON TABLE "public"."member_claim_requests" TO "service_role";



GRANT ALL ON TABLE "public"."member_classes" TO "anon";
GRANT ALL ON TABLE "public"."member_classes" TO "authenticated";
GRANT ALL ON TABLE "public"."member_classes" TO "service_role";



GRANT ALL ON TABLE "public"."member_gear" TO "anon";
GRANT ALL ON TABLE "public"."member_gear" TO "authenticated";
GRANT ALL ON TABLE "public"."member_gear" TO "service_role";



GRANT ALL ON TABLE "public"."member_notes" TO "anon";
GRANT ALL ON TABLE "public"."member_notes" TO "authenticated";
GRANT ALL ON TABLE "public"."member_notes" TO "service_role";



GRANT ALL ON TABLE "public"."moderator_permissions" TO "anon";
GRANT ALL ON TABLE "public"."moderator_permissions" TO "authenticated";
GRANT ALL ON TABLE "public"."moderator_permissions" TO "service_role";



GRANT ALL ON TABLE "public"."notifications" TO "anon";
GRANT ALL ON TABLE "public"."notifications" TO "authenticated";
GRANT ALL ON TABLE "public"."notifications" TO "service_role";



GRANT SELECT,MAINTAIN ON TABLE "public"."payments" TO "authenticated";
GRANT ALL ON TABLE "public"."payments" TO "service_role";



GRANT ALL ON TABLE "public"."point_adjustments" TO "anon";
GRANT ALL ON TABLE "public"."point_adjustments" TO "authenticated";
GRANT ALL ON TABLE "public"."point_adjustments" TO "service_role";



GRANT ALL ON TABLE "public"."point_rules" TO "anon";
GRANT ALL ON TABLE "public"."point_rules" TO "authenticated";
GRANT ALL ON TABLE "public"."point_rules" TO "service_role";



GRANT ALL ON TABLE "public"."server_classes" TO "anon";
GRANT ALL ON TABLE "public"."server_classes" TO "authenticated";
GRANT ALL ON TABLE "public"."server_classes" TO "service_role";



GRANT ALL ON TABLE "public"."server_members" TO "anon";
GRANT ALL ON TABLE "public"."server_members" TO "authenticated";
GRANT ALL ON TABLE "public"."server_members" TO "service_role";



GRANT ALL ON TABLE "public"."servers" TO "anon";
GRANT ALL ON TABLE "public"."servers" TO "authenticated";
GRANT ALL ON TABLE "public"."servers" TO "service_role";



GRANT ALL ON TABLE "public"."spawn_notifications" TO "anon";
GRANT ALL ON TABLE "public"."spawn_notifications" TO "authenticated";
GRANT ALL ON TABLE "public"."spawn_notifications" TO "service_role";



GRANT ALL ON TABLE "public"."static_parties" TO "anon";
GRANT ALL ON TABLE "public"."static_parties" TO "authenticated";
GRANT ALL ON TABLE "public"."static_parties" TO "service_role";



GRANT ALL ON TABLE "public"."static_party_members" TO "anon";
GRANT ALL ON TABLE "public"."static_party_members" TO "authenticated";
GRANT ALL ON TABLE "public"."static_party_members" TO "service_role";



GRANT ALL ON TABLE "public"."test_cron_status" TO "anon";
GRANT ALL ON TABLE "public"."test_cron_status" TO "authenticated";
GRANT ALL ON TABLE "public"."test_cron_status" TO "service_role";



GRANT ALL ON TABLE "public"."tick_metrics" TO "anon";
GRANT ALL ON TABLE "public"."tick_metrics" TO "authenticated";
GRANT ALL ON TABLE "public"."tick_metrics" TO "service_role";



GRANT ALL ON SEQUENCE "public"."tick_metrics_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."tick_metrics_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."tick_metrics_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."user_roles" TO "anon";
GRANT ALL ON TABLE "public"."user_roles" TO "authenticated";
GRANT ALL ON TABLE "public"."user_roles" TO "service_role";









ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";


-- ════ supabase/migrations/20261208000000_checkin_screenshots_multiplier.sql ════

-- Player points multiplier and screenshots for check-in by code.
--
-- 1. members.points_multiplier is each player's share of a kill: for example 1 for players in a
--    constant party and 0.5 for solo players. Only server staff can change it
--    (set_member_multiplier, guarded by a trigger because the members table is writable by
--    any signed-in user).
-- 2. attendance_records / activity_attendance.points_multiplier keep the player's multiplier at
--    the moment they were marked (filled in by a trigger, whoever inserts the row), so changing a
--    player's multiplier later does not rewrite past kills.
-- 3. DKP (award_dkp_on_kill), the leaderboard (get_leaderboard) and late-attendance credits
--    multiply by it.
-- 4. A check-in window can require a screenshot: the player uploads it to the private
--    checkin-screenshots bucket under <user id>/ and passes its path to checkin_with_code; the
--    officer's panel (get_checkin_status) lists it next to the player.

ALTER TABLE public.members
  ADD COLUMN IF NOT EXISTS points_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1
    CHECK (points_multiplier >= 0 AND points_multiplier <= 10);
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS points_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1;
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS checkin_screenshot TEXT;
ALTER TABLE public.activity_attendance
  ADD COLUMN IF NOT EXISTS points_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1;
ALTER TABLE public.checkin_sessions
  ADD COLUMN IF NOT EXISTS require_screenshot BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS attendance_records_checkin_screenshot_idx
  ON public.attendance_records (checkin_screenshot) WHERE checkin_screenshot IS NOT NULL;

-- ── Only staff change a multiplier ───────────────────────────────────────────────────────────
-- Players may still insert or edit member rows elsewhere (claims), so a non-staff insert gets 1
-- and a non-staff update may not touch the multiplier. No JWT (database admin) or the service
-- role pass.
CREATE OR REPLACE FUNCTION public.guard_points_multiplier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR auth.role() = 'service_role' THEN RETURN NEW; END IF;
  IF EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = NEW.server_id AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator')
  ) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.points_multiplier := 1;
  ELSIF NEW.points_multiplier IS DISTINCT FROM OLD.points_multiplier THEN
    RAISE EXCEPTION 'Only server staff can change the points multiplier';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_points_multiplier ON public.members;
CREATE TRIGGER trg_guard_points_multiplier
  BEFORE INSERT OR UPDATE ON public.members
  FOR EACH ROW EXECUTE FUNCTION public.guard_points_multiplier();

-- ── Attendance keeps the multiplier the player had when marked ───────────────────────────────
CREATE OR REPLACE FUNCTION public.fill_points_multiplier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  NEW.points_multiplier := COALESCE(
    (SELECT m.points_multiplier FROM public.members m WHERE m.id = NEW.member_id), 1);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_attendance_points_multiplier ON public.attendance_records;
CREATE TRIGGER trg_attendance_points_multiplier
  BEFORE INSERT ON public.attendance_records
  FOR EACH ROW EXECUTE FUNCTION public.fill_points_multiplier();
DROP TRIGGER IF EXISTS trg_activity_attendance_points_multiplier ON public.activity_attendance;
CREATE TRIGGER trg_activity_attendance_points_multiplier
  BEFORE INSERT ON public.activity_attendance
  FOR EACH ROW EXECUTE FUNCTION public.fill_points_multiplier();

-- ── set_member_multiplier: officer sets a player's multiplier ───────────────────────────────
CREATE OR REPLACE FUNCTION public.set_member_multiplier(p_member_id UUID, p_multiplier NUMERIC)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_member RECORD;
  v_value  NUMERIC := round(p_multiplier, 2);
BEGIN
  SELECT m.server_id, m.name, m.points_multiplier INTO v_member
  FROM public.members m WHERE m.id = p_member_id;
  PERFORM public.assert_server_staff(v_member.server_id);
  IF v_value IS NULL OR v_value < 0 OR v_value > 10 THEN
    RAISE EXCEPTION 'Multiplier must be between 0 and 10';
  END IF;
  IF v_value = v_member.points_multiplier THEN RETURN; END IF;
  UPDATE public.members SET points_multiplier = v_value WHERE id = p_member_id;
  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
  VALUES (auth.uid(), 'member_multiplier_change', 'member', p_member_id::TEXT,
          jsonb_build_object('member_name', v_member.name, 'old', v_member.points_multiplier, 'new', v_value),
          v_member.server_id);
END;
$$;

-- ── Who may see a check-in screenshot ────────────────────────────────────────────────────────
-- Used by the storage policies: staff of the server whose kill the screenshot is attached to.
CREATE OR REPLACE FUNCTION public.can_view_checkin_screenshot(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.attendance_records ar
    JOIN public.server_members sm ON sm.server_id = ar.server_id
    WHERE ar.checkin_screenshot = p_name
      AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'));
$$;

-- A screenshot attached to attendance is evidence: its owner may no longer delete it.
CREATE OR REPLACE FUNCTION public.checkin_screenshot_in_use(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.attendance_records ar WHERE ar.checkin_screenshot = p_name);
$$;

-- ── DKP, late-attendance credit and leaderboard multiply by the attendance multiplier ─────────
CREATE OR REPLACE FUNCTION "public"."award_dkp_on_kill"("p_death_record_id" "uuid") RETURNS SETOF "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id UUID; v_boss_points INTEGER; v_multiplier REAL; v_amount INTEGER; v_member_amount INTEGER;
  v_attendee RECORD; v_existing RECORD; v_txn_id UUID;
BEGIN
  SELECT dr.server_id, COALESCE(b.boss_points, 1) INTO v_server_id, v_boss_points
  FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id WHERE dr.id = p_death_record_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT COALESCE(dkp_multiplier, 1.0) INTO v_multiplier FROM public.dkp_config WHERE server_id = v_server_id;
  IF NOT FOUND OR v_multiplier = 0 THEN RETURN; END IF;
  v_amount := ROUND(v_boss_points * v_multiplier);
  FOR v_attendee IN SELECT ar.member_id, COALESCE(ar.points_multiplier, 1) AS mult FROM public.attendance_records ar WHERE ar.death_record_id = p_death_record_id
  LOOP
    SELECT id INTO v_existing FROM public.dkp_transactions
    WHERE reference_id = p_death_record_id AND reference_type = 'death_record' AND member_id = v_attendee.member_id AND type = 'earn_kill' LIMIT 1;
    -- each player's share: boss points × DKP multiplier × the player's multiplier when marked
    v_member_amount := ROUND((v_boss_points * v_multiplier)::NUMERIC * v_attendee.mult);
    IF v_existing.id IS NULL AND v_member_amount > 0 THEN
      INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
      VALUES (v_server_id, v_attendee.member_id, v_member_amount, 'earn_kill', 'Boss kill', p_death_record_id, 'death_record') RETURNING id INTO v_txn_id;
      RETURN NEXT v_txn_id;
    END IF;
  END LOOP;
  FOR v_existing IN SELECT dt.id, dt.member_id, dt.amount FROM public.dkp_transactions dt
    WHERE dt.reference_id = p_death_record_id AND dt.reference_type = 'death_record' AND dt.type = 'earn_kill'
    AND dt.member_id NOT IN (SELECT ar.member_id FROM public.attendance_records ar WHERE ar.death_record_id = p_death_record_id)
  LOOP
    -- Idempotency guard: skip if a reversal for this member/kill was already recorded.
    IF NOT EXISTS (
      SELECT 1 FROM public.dkp_transactions
      WHERE reference_id = p_death_record_id AND reference_type = 'death_record'
        AND member_id = v_existing.member_id AND type = 'earn_adjustment' AND reason = 'Removed from attendance'
    ) THEN
      INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
      VALUES (v_server_id, v_existing.member_id, -v_existing.amount, 'earn_adjustment', 'Removed from attendance', p_death_record_id, 'death_record')
      RETURNING id INTO v_txn_id; RETURN NEXT v_txn_id;
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."credit_late_attendance"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_server_id   UUID;
  v_tz          TEXT;
  v_server_created_at TIMESTAMPTZ;
  v_cutoff      TIMESTAMPTZ;
  v_death_time  TIMESTAMPTZ;
  v_boss_id     UUID;
  v_boss_name   TEXT;
  v_guild_id    UUID;
  v_guild_name  TEXT;
  v_points      NUMERIC;
BEGIN
  SELECT dr.death_time, dr.boss_id, COALESCE(NEW.server_id, dr.server_id)
  INTO v_death_time, v_boss_id, v_server_id
  FROM public.death_records dr WHERE dr.id = NEW.death_record_id;

  IF v_death_time IS NULL OR v_server_id IS NULL THEN RETURN NEW; END IF;

  SELECT m.guild_id INTO v_guild_id FROM public.members m WHERE m.id = NEW.member_id;
  SELECT g.name INTO v_guild_name FROM public.guilds g WHERE g.id = v_guild_id;

  SELECT COALESCE(s.timezone, 'UTC'), s.created_at
  INTO v_tz, v_server_created_at
  FROM public.servers s WHERE s.id = v_server_id;

  SELECT COALESCE(
    (SELECT a.value::timestamptz FROM public.app_settings a
      WHERE a.server_id = v_server_id
        AND a.key = 'leaderboard_reset_at:' || v_guild_name),
    v_server_created_at
  ) INTO v_cutoff;

  -- Not late: the kill is inside the open period and already scores normally.
  IF v_cutoff IS NULL OR v_death_time >= v_cutoff THEN RETURN NEW; END IF;

  SELECT
    COALESCE(bg.points, b.boss_points, 0) * COALESCE((
      SELECT MAX((pr.config->>'multiplier')::numeric) FROM public.point_rules pr
      WHERE pr.guild_id = v_guild_id AND pr.rule_type = 'time_multiplier' AND pr.enabled = true
        AND (((pr.config->>'start_hour')::int <= (pr.config->>'end_hour')::int
              AND EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
              AND EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) <  (pr.config->>'end_hour')::int)
          OR ((pr.config->>'start_hour')::int > (pr.config->>'end_hour')::int
              AND (EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
                OR EXTRACT(HOUR FROM v_death_time AT TIME ZONE v_tz) <  (pr.config->>'end_hour')::int)))
    ), 1),
    b.name
  INTO v_points, v_boss_name
  FROM public.bosses b
  LEFT JOIN (
    SELECT DISTINCT ON (boss_id, guild_id) boss_id, guild_id, points
    FROM public.boss_guilds WHERE points IS NOT NULL
    ORDER BY boss_id, guild_id, points DESC
  ) bg ON bg.boss_id = b.id AND bg.guild_id = v_guild_id
  WHERE b.id = v_boss_id;

  v_points := v_points * COALESCE(NEW.points_multiplier, 1);
  IF v_points IS NULL OR round(v_points) = 0 THEN RETURN NEW; END IF;

  -- created_at defaults to now(), so the credit lands on the current period.
  INSERT INTO public.point_adjustments
    (member_id, server_id, points, reason, adjusted_by, attendance_record_id)
  VALUES (
    NEW.member_id, v_server_id, round(v_points)::int,
    'Late attendance — ' || COALESCE(v_boss_name, 'boss kill') || ', killed ' ||
      to_char(v_death_time AT TIME ZONE v_tz, 'Mon DD HH12:MI AM'),
    auth.uid(), NEW.id
  )
  ON CONFLICT (attendance_record_id) WHERE attendance_record_id IS NOT NULL DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."get_leaderboard"("p_server_id" "uuid", "p_since" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_until" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("member_id" "uuid", "member_name" "text", "boss_points" bigint, "activity_points" bigint, "total_points" bigint, "boss_kills" bigint, "activities_attended" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_guild_resets jsonb;
  v_tz text;
  v_server_created_at timestamptz;
BEGIN
  SELECT COALESCE(s.timezone, 'UTC'), s.created_at INTO v_tz, v_server_created_at FROM public.servers s WHERE s.id = p_server_id;

  SELECT COALESCE(jsonb_object_agg(g.id::text, s.value), '{}'::jsonb) INTO v_guild_resets
  FROM public.app_settings s
  JOIN public.guilds g ON g.server_id = s.server_id AND s.key = 'leaderboard_reset_at:' || g.name
  WHERE s.server_id = p_server_id;

  RETURN QUERY
  WITH boss_scores AS (
    SELECT m.id AS mid, m.name AS mname,
      COALESCE(SUM(COALESCE(bg.points, b.boss_points, 0) * COALESCE(ar.points_multiplier, 1) * COALESCE(
        (SELECT MAX((pr.config->>'multiplier')::numeric) FROM public.point_rules pr
         WHERE pr.guild_id = m.guild_id AND pr.rule_type = 'time_multiplier' AND pr.enabled = true
         AND (((pr.config->>'start_hour')::int <= (pr.config->>'end_hour')::int
               AND EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
               AND EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)
              OR ((pr.config->>'start_hour')::int > (pr.config->>'end_hour')::int
                  AND (EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
                       OR EXTRACT(HOUR FROM dr.death_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)))), 1)), 0) AS bp,
      COUNT(DISTINCT dr.id) AS bk
    FROM public.members m
    LEFT JOIN public.attendance_records ar ON ar.member_id = m.id
    LEFT JOIN public.death_records dr ON dr.id = ar.death_record_id
      AND dr.server_id = p_server_id
      AND dr.death_time >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
        v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
      AND (p_until IS NULL OR dr.death_time <= p_until)
    LEFT JOIN public.bosses b ON b.id = dr.boss_id
    LEFT JOIN (SELECT DISTINCT ON (boss_id, guild_id) boss_id, guild_id, points FROM public.boss_guilds WHERE points IS NOT NULL ORDER BY boss_id, guild_id, points DESC) bg ON bg.boss_id = b.id AND bg.guild_id = m.guild_id
    WHERE m.server_id = p_server_id GROUP BY m.id, m.name
  ),
  activity_scores AS (
    SELECT m.id AS mid,
      COALESCE(SUM(COALESCE(ag.points, a.points_per_participant, 0) * COALESCE(aa.points_multiplier, 1) * COALESCE(
        (SELECT MAX((pr.config->>'multiplier')::numeric) FROM public.point_rules pr
         WHERE pr.guild_id = m.guild_id AND pr.rule_type = 'time_multiplier' AND pr.enabled = true
         AND (((pr.config->>'start_hour')::int <= (pr.config->>'end_hour')::int
               AND EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
               AND EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)
              OR ((pr.config->>'start_hour')::int > (pr.config->>'end_hour')::int
                  AND (EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) >= (pr.config->>'start_hour')::int
                       OR EXTRACT(HOUR FROM ai.end_time AT TIME ZONE v_tz) < (pr.config->>'end_hour')::int)))), 1)), 0) AS ap,
      COUNT(DISTINCT aa.activity_instance_id) AS aa_count
    FROM public.members m
    LEFT JOIN public.activity_attendance aa ON aa.member_id = m.id AND aa.present = true
    LEFT JOIN public.activity_instances ai ON ai.id = aa.activity_instance_id
      AND ai.end_time >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
        v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
      AND (p_until IS NULL OR ai.end_time <= p_until)
    LEFT JOIN public.activities a ON a.id = ai.activity_id AND a.server_id = p_server_id
    LEFT JOIN (SELECT DISTINCT ON (activity_id, guild_id) activity_id, guild_id, points FROM public.activity_guilds WHERE points IS NOT NULL ORDER BY activity_id, guild_id, points DESC) ag ON ag.activity_id = a.id AND ag.guild_id = m.guild_id
    WHERE m.server_id = p_server_id GROUP BY m.id
  ),
  point_adjustments AS (
    SELECT pa.member_id AS mid, COALESCE(SUM(pa.points), 0) AS adj_pts
    FROM public.point_adjustments pa
    LEFT JOIN public.members m ON m.id = pa.member_id
    WHERE pa.server_id = p_server_id
      AND pa.created_at >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
        v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
      AND (p_until IS NULL OR pa.created_at <= p_until)
      -- A late-attendance credit stands down whenever its own kill is back inside
      -- the window and scoring on its own account.
      AND (pa.attendance_record_id IS NULL OR NOT EXISTS (
        SELECT 1
        FROM public.attendance_records ar2
        JOIN public.death_records dr2 ON dr2.id = ar2.death_record_id
        WHERE ar2.id = pa.attendance_record_id
          AND dr2.server_id = p_server_id
          AND dr2.death_time >= COALESCE(p_since, (v_guild_resets->>m.guild_id::text)::timestamptz,
            v_server_created_at, '2025-01-01T00:00:00Z'::timestamptz)
          AND (p_until IS NULL OR dr2.death_time <= p_until)
      ))
    GROUP BY pa.member_id
  )
  SELECT bs.mid, bs.mname, bs.bp::bigint, COALESCE(ascores.ap, 0)::bigint,
    (bs.bp + COALESCE(ascores.ap, 0) + COALESCE(pa.adj_pts, 0))::bigint, bs.bk::bigint, COALESCE(ascores.aa_count, 0)::bigint
  FROM boss_scores bs LEFT JOIN activity_scores ascores ON ascores.mid = bs.mid LEFT JOIN point_adjustments pa ON pa.mid = bs.mid
  ORDER BY (bs.bp + COALESCE(ascores.ap, 0) + COALESCE(pa.adj_pts, 0)) DESC;
END;
$$;

-- ── Check-in RPCs with screenshots and multipliers ───────────────────────────────────────────
DROP FUNCTION IF EXISTS public.open_checkin(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.checkin_with_code(TEXT);

-- open_checkin: officer starts (or restarts) the window for a kill
CREATE OR REPLACE FUNCTION public.open_checkin(
  p_death_record_id UUID,
  p_minutes INTEGER DEFAULT 10,
  p_require_screenshot BOOLEAN DEFAULT false
)
RETURNS TABLE (session_id UUID, code TEXT, expires_at TIMESTAMPTZ, require_screenshot BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_server_id UUID;
  v_code      TEXT;
  v_alphabet  CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 10), 1), 120);
  v_require   BOOLEAN := COALESCE(p_require_screenshot, false);
  v_id        UUID;
  v_expires   TIMESTAMPTZ;
  i           INTEGER;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);

  -- one open window per kill: close any earlier one
  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL;

  -- a code that no other open window is using
  LOOP
    v_code := '';
    FOR i IN 1..6 LOOP
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::INTEGER, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.checkin_sessions cs
      WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
    );
  END LOOP;

  v_expires := now() + make_interval(mins => v_minutes);
  INSERT INTO public.checkin_sessions (server_id, death_record_id, code, expires_at, created_by, require_screenshot)
  VALUES (v_server_id, p_death_record_id, v_code, v_expires, auth.uid(), v_require)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires, v_require;
END;
$$;

-- get_checkin_status: what the officer's check-in panel shows. The open window (code, expiry,
-- whether a screenshot is required, or nulls) and everyone on the kill's attendance with how
-- they got there, their screenshot and multiplier.
CREATE OR REPLACE FUNCTION public.get_checkin_status(p_death_record_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_server_id UUID;
  v_session   RECORD;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);

  SELECT cs.id, cs.code, cs.expires_at, cs.require_screenshot INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'code', v_session.code,
    'expires_at', v_session.expires_at,
    'require_screenshot', v_session.require_screenshot,
    'server_time', now(),
    'attendees', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'attendance_id', ar.id,
               'member_id', m.id,
               'name', m.name,
               'by_code', ar.checkin_session_id IS NOT NULL,
               'at', ar.created_at,
               'screenshot', ar.checkin_screenshot,
               'multiplier', ar.points_multiplier)
             ORDER BY ar.created_at DESC)
      FROM public.attendance_records ar
      JOIN public.members m ON m.id = ar.member_id
      WHERE ar.death_record_id = p_death_record_id
    ), '[]'::jsonb)
  );
END;
$$;

-- checkin_with_code: a player checks in, optionally with a screenshot already uploaded to
-- checkin-screenshots/<their user id>/...
-- Result: { status, ... } where status is one of
--   ok                   added to attendance (boss, member, death_time, multiplier, dkp)
--   already              was already on the attendance list (a screenshot is kept if it had none)
--   screenshot_required  this window needs a screenshot and none was given
--   bad_screenshot       the path is not the caller's own upload
--   invalid_code         no open window with that code
--   not_linked           the user has no claimed character on that server
--   too_many_tries       more than 10 wrong codes in the last 10 minutes
CREATE OR REPLACE FUNCTION public.checkin_with_code(p_code TEXT, p_screenshot TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_code     TEXT := upper(regexp_replace(COALESCE(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_shot     TEXT := NULLIF(btrim(COALESCE(p_screenshot, '')), '');
  v_session  RECORD;
  v_member   RECORD;
  v_existing RECORD;
  v_boss     TEXT;
  v_death_at TIMESTAMPTZ;
  v_att_id   UUID;
  v_mult     NUMERIC;
  v_dkp      INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in required';
  END IF;

  IF (SELECT count(*) FROM public.checkin_failures f
      WHERE f.user_id = v_uid AND f.created_at > now() - interval '10 minutes') >= 10 THEN
    RETURN jsonb_build_object('status', 'too_many_tries');
  END IF;

  SELECT cs.id, cs.server_id, cs.death_record_id, cs.require_screenshot INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  IF v_session.id IS NULL THEN
    INSERT INTO public.checkin_failures (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('status', 'invalid_code');
  END IF;

  -- the caller's claimed character on that server (active ones first)
  SELECT m.id, m.name INTO v_member
  FROM public.members m
  WHERE m.server_id = v_session.server_id AND m.user_id = v_uid
  ORDER BY m.is_active DESC NULLS LAST, m.created_at
  LIMIT 1;

  IF v_member.id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_linked');
  END IF;

  -- the screenshot must be the caller's own upload in the check-in bucket
  IF v_shot IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id = 'checkin-screenshots' AND o.name = v_shot
      AND (storage.foldername(o.name))[1] = v_uid::TEXT
  ) THEN
    RETURN jsonb_build_object('status', 'bad_screenshot');
  END IF;

  SELECT b.name, dr.death_time INTO v_boss, v_death_at
  FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id
  WHERE dr.id = v_session.death_record_id;

  SELECT ar.id, ar.checkin_screenshot INTO v_existing
  FROM public.attendance_records ar
  WHERE ar.death_record_id = v_session.death_record_id AND ar.member_id = v_member.id;

  IF v_existing.id IS NOT NULL THEN
    -- already marked (e.g. by an officer): keep the screenshot as proof if there was none
    IF v_shot IS NOT NULL AND v_existing.checkin_screenshot IS NULL THEN
      UPDATE public.attendance_records SET checkin_screenshot = v_shot WHERE id = v_existing.id;
    END IF;
    RETURN jsonb_build_object('status', 'already', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at);
  END IF;

  IF v_session.require_screenshot AND v_shot IS NULL THEN
    RETURN jsonb_build_object('status', 'screenshot_required', 'boss', v_boss);
  END IF;

  INSERT INTO public.attendance_records (death_record_id, member_id, server_id, checkin_session_id, checkin_screenshot)
  VALUES (v_session.death_record_id, v_member.id, v_session.server_id, v_session.id, v_shot)
  ON CONFLICT (death_record_id, member_id) DO NOTHING
  RETURNING id, points_multiplier INTO v_att_id, v_mult;

  IF v_att_id IS NULL THEN
    RETURN jsonb_build_object('status', 'already', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at);
  END IF;

  -- DKP for this kill (idempotent: only members without an earn_kill row get one)
  PERFORM public.award_dkp_on_kill(v_session.death_record_id);
  SELECT dt.amount INTO v_dkp FROM public.dkp_transactions dt
  WHERE dt.reference_id = v_session.death_record_id AND dt.reference_type = 'death_record'
    AND dt.member_id = v_member.id AND dt.type = 'earn_kill'
  LIMIT 1;

  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
  VALUES (v_uid, 'attendance_checkin', 'attendance', v_session.death_record_id::TEXT,
          jsonb_build_object('member_name', v_member.name, 'boss_name', v_boss, 'death_time', v_death_at,
                             'multiplier', v_mult, 'screenshot', v_shot IS NOT NULL),
          v_session.server_id);

  RETURN jsonb_build_object('status', 'ok', 'boss', v_boss, 'member', v_member.name, 'death_time', v_death_at,
                            'multiplier', v_mult, 'dkp', v_dkp);
END;
$$;

REVOKE ALL ON FUNCTION public.open_checkin(UUID, INTEGER, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_checkin_status(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.checkin_with_code(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_member_multiplier(UUID, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.guard_points_multiplier() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fill_points_multiplier() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_checkin(UUID, INTEGER, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_checkin_status(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_with_code(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_member_multiplier(UUID, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_view_checkin_screenshot(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_screenshot_in_use(TEXT) TO authenticated;


-- ════ supabase/migrations/20261209000000_activity_checkin.sql ════

-- Check-in by code for activities (sieges and other events), and DKP for activity attendance.
--
-- 1. A check-in window (checkin_sessions) now belongs either to a boss kill (death_record_id) or
--    to one held activity (activity_instance_id). Players use the same code page; for an
--    activity they are added to activity_attendance, with the same screenshot rule.
-- 2. Activity attendance earns DKP like a boss kill: activity points × the server's DKP
--    multiplier × the player's multiplier when marked. A trigger keeps it in step with the
--    attendance however it changes (officer, code, copy, removal), and an activity that is deleted
--    takes its DKP back.

-- ── Tables ───────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.checkin_sessions ALTER COLUMN death_record_id DROP NOT NULL;
ALTER TABLE public.checkin_sessions
  ADD COLUMN IF NOT EXISTS activity_instance_id UUID REFERENCES public.activity_instances(id) ON DELETE CASCADE;
ALTER TABLE public.checkin_sessions DROP CONSTRAINT IF EXISTS checkin_sessions_target_check;
ALTER TABLE public.checkin_sessions
  ADD CONSTRAINT checkin_sessions_target_check CHECK (num_nonnulls(death_record_id, activity_instance_id) = 1);
CREATE INDEX IF NOT EXISTS checkin_sessions_activity_instance_idx ON public.checkin_sessions (activity_instance_id);

ALTER TABLE public.activity_attendance
  ADD COLUMN IF NOT EXISTS checkin_session_id UUID REFERENCES public.checkin_sessions(id) ON DELETE SET NULL;
ALTER TABLE public.activity_attendance
  ADD COLUMN IF NOT EXISTS checkin_screenshot TEXT;
CREATE INDEX IF NOT EXISTS activity_attendance_checkin_screenshot_idx
  ON public.activity_attendance (checkin_screenshot) WHERE checkin_screenshot IS NOT NULL;

-- ── DKP for activity attendance ──────────────────────────────────────────────────────────────
-- Works on the member's net DKP for the activity, so removing and re-adding a player never
-- double-counts. Like award_dkp_on_kill: no dkp_config row or a 0 multiplier means no DKP.
CREATE OR REPLACE FUNCTION public.activity_attendance_dkp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_row       public.activity_attendance;
  v_present   BOOLEAN;
  v_server_id UUID;
  v_points    INTEGER;
  v_rate      REAL;
  v_net       INTEGER;
  v_amount    INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_row := OLD; v_present := false;
  ELSE
    v_row := NEW; v_present := COALESCE(NEW.present, false);
    IF TG_OP = 'UPDATE' AND NEW.present IS NOT DISTINCT FROM OLD.present THEN RETURN NULL; END IF;
  END IF;

  SELECT a.server_id, COALESCE(a.points_per_participant, 1) INTO v_server_id, v_points
  FROM public.activity_instances ai
  JOIN public.activities a ON a.id = ai.activity_id
  JOIN public.servers s ON s.id = a.server_id
  WHERE ai.id = v_row.activity_instance_id;
  -- the instance, its server or the member is being deleted: nothing to book
  -- (reverse_activity_dkp has already taken back the DKP of a deleted instance)
  IF v_server_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.members m WHERE m.id = v_row.member_id) THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(sum(dt.amount), 0) INTO v_net
  FROM public.dkp_transactions dt
  WHERE dt.reference_id = v_row.activity_instance_id AND dt.reference_type = 'activity_instance'
    AND dt.member_id = v_row.member_id;

  IF v_present AND v_net <= 0 THEN
    SELECT COALESCE(dc.dkp_multiplier, 1.0) INTO v_rate FROM public.dkp_config dc WHERE dc.server_id = v_server_id;
    IF NOT FOUND OR v_rate = 0 THEN RETURN NULL; END IF;
    v_amount := ROUND((v_points * v_rate)::NUMERIC * COALESCE(v_row.points_multiplier, 1)) - v_net;
    IF v_amount > 0 THEN
      INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
      VALUES (v_server_id, v_row.member_id, v_amount, 'earn_activity', 'Activity', v_row.activity_instance_id, 'activity_instance');
    END IF;
  ELSIF NOT v_present AND v_net > 0 THEN
    INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
    VALUES (v_server_id, v_row.member_id, -v_net, 'earn_adjustment', 'Removed from attendance', v_row.activity_instance_id, 'activity_instance');
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_activity_attendance_dkp ON public.activity_attendance;
CREATE TRIGGER trg_activity_attendance_dkp
  AFTER INSERT OR UPDATE OF present OR DELETE ON public.activity_attendance
  FOR EACH ROW EXECUTE FUNCTION public.activity_attendance_dkp();

-- Deleting a held activity takes its DKP back (its attendance goes with it by cascade).
CREATE OR REPLACE FUNCTION public.reverse_activity_dkp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  INSERT INTO public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
  SELECT dt.server_id, dt.member_id, -sum(dt.amount), 'earn_adjustment', 'Activity deleted', OLD.id, 'activity_instance'
  FROM public.dkp_transactions dt
  -- skip rows whose server or member is going away in the same delete
  JOIN public.servers s ON s.id = dt.server_id
  JOIN public.members m ON m.id = dt.member_id
  WHERE dt.reference_id = OLD.id AND dt.reference_type = 'activity_instance'
  GROUP BY dt.server_id, dt.member_id
  HAVING sum(dt.amount) > 0;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_reverse_activity_dkp ON public.activity_instances;
CREATE TRIGGER trg_reverse_activity_dkp
  BEFORE DELETE ON public.activity_instances
  FOR EACH ROW EXECUTE FUNCTION public.reverse_activity_dkp();

-- ── Screenshots attached to activity attendance count too ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.can_view_checkin_screenshot(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.attendance_records ar
    JOIN public.server_members sm ON sm.server_id = ar.server_id
    WHERE ar.checkin_screenshot = p_name
      AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'))
  OR EXISTS (
    SELECT 1 FROM public.activity_attendance aa
    JOIN public.activity_instances ai ON ai.id = aa.activity_instance_id
    JOIN public.activities a ON a.id = ai.activity_id
    JOIN public.server_members sm ON sm.server_id = a.server_id
    WHERE aa.checkin_screenshot = p_name
      AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'));
$$;

CREATE OR REPLACE FUNCTION public.checkin_screenshot_in_use(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.attendance_records ar WHERE ar.checkin_screenshot = p_name)
      OR EXISTS (SELECT 1 FROM public.activity_attendance aa WHERE aa.checkin_screenshot = p_name);
$$;

-- ── Officer side for activities ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.activity_instance_server(p_activity_instance_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT a.server_id FROM public.activity_instances ai
  JOIN public.activities a ON a.id = ai.activity_id
  WHERE ai.id = p_activity_instance_id;
$$;

-- open_activity_checkin: officer starts (or restarts) the window for one held activity
CREATE OR REPLACE FUNCTION public.open_activity_checkin(
  p_activity_instance_id UUID,
  p_minutes INTEGER DEFAULT 5,
  p_require_screenshot BOOLEAN DEFAULT false
)
RETURNS TABLE (session_id UUID, code TEXT, expires_at TIMESTAMPTZ, require_screenshot BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_server_id UUID := public.activity_instance_server(p_activity_instance_id);
  v_code      TEXT;
  v_alphabet  CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 5), 1), 120);
  v_require   BOOLEAN := COALESCE(p_require_screenshot, false);
  v_id        UUID;
  v_expires   TIMESTAMPTZ;
  i           INTEGER;
BEGIN
  PERFORM public.assert_server_staff(v_server_id);

  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.activity_instance_id = p_activity_instance_id AND cs.closed_at IS NULL;

  LOOP
    v_code := '';
    FOR i IN 1..6 LOOP
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::INTEGER, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.checkin_sessions cs
      WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
    );
  END LOOP;

  v_expires := now() + make_interval(mins => v_minutes);
  INSERT INTO public.checkin_sessions (server_id, activity_instance_id, code, expires_at, created_by, require_screenshot)
  VALUES (v_server_id, p_activity_instance_id, v_code, v_expires, auth.uid(), v_require)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires, v_require;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_activity_checkin(p_activity_instance_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  PERFORM public.assert_server_staff(public.activity_instance_server(p_activity_instance_id));
  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.activity_instance_id = p_activity_instance_id AND cs.closed_at IS NULL;
END;
$$;

-- get_activity_checkin_status: same shape as get_checkin_status, for one held activity
CREATE OR REPLACE FUNCTION public.get_activity_checkin_status(p_activity_instance_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_session RECORD;
BEGIN
  PERFORM public.assert_server_staff(public.activity_instance_server(p_activity_instance_id));

  SELECT cs.id, cs.code, cs.expires_at, cs.require_screenshot INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.activity_instance_id = p_activity_instance_id AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'code', v_session.code,
    'expires_at', v_session.expires_at,
    'require_screenshot', v_session.require_screenshot,
    'server_time', now(),
    'attendees', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'attendance_id', aa.id,
               'member_id', m.id,
               'name', m.name,
               'by_code', aa.checkin_session_id IS NOT NULL,
               'at', aa.created_at,
               'screenshot', aa.checkin_screenshot,
               'multiplier', aa.points_multiplier)
             ORDER BY aa.created_at DESC)
      FROM public.activity_attendance aa
      JOIN public.members m ON m.id = aa.member_id
      WHERE aa.activity_instance_id = p_activity_instance_id AND aa.present
    ), '[]'::jsonb)
  );
END;
$$;

-- ── checkin_with_code: boss kills and activities ─────────────────────────────────────────────
-- Result: { status, kind ('boss' | 'activity'), boss (kill or activity name), member, death_time
-- (kill or activity time), multiplier, dkp } where status is one of
--   ok, already, screenshot_required, bad_screenshot, invalid_code, not_linked, too_many_tries
CREATE OR REPLACE FUNCTION public.checkin_with_code(p_code TEXT, p_screenshot TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_code     TEXT := upper(regexp_replace(COALESCE(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_shot     TEXT := NULLIF(btrim(COALESCE(p_screenshot, '')), '');
  v_session  RECORD;
  v_member   RECORD;
  v_existing RECORD;
  v_kind     TEXT;
  v_name     TEXT;
  v_when     TIMESTAMPTZ;
  v_att_id   UUID;
  v_mult     NUMERIC;
  v_dkp      INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in required';
  END IF;

  IF (SELECT count(*) FROM public.checkin_failures f
      WHERE f.user_id = v_uid AND f.created_at > now() - interval '10 minutes') >= 10 THEN
    RETURN jsonb_build_object('status', 'too_many_tries');
  END IF;

  SELECT cs.id, cs.server_id, cs.death_record_id, cs.activity_instance_id, cs.require_screenshot INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  IF v_session.id IS NULL THEN
    INSERT INTO public.checkin_failures (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('status', 'invalid_code');
  END IF;

  -- the caller's claimed character on that server (active ones first)
  SELECT m.id, m.name INTO v_member
  FROM public.members m
  WHERE m.server_id = v_session.server_id AND m.user_id = v_uid
  ORDER BY m.is_active DESC NULLS LAST, m.created_at
  LIMIT 1;

  IF v_member.id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_linked');
  END IF;

  -- the screenshot must be the caller's own upload in the check-in bucket
  IF v_shot IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id = 'checkin-screenshots' AND o.name = v_shot
      AND (storage.foldername(o.name))[1] = v_uid::TEXT
  ) THEN
    RETURN jsonb_build_object('status', 'bad_screenshot');
  END IF;

  IF v_session.activity_instance_id IS NOT NULL THEN
    -- ── activity ──
    v_kind := 'activity';
    SELECT a.name, ai.start_time INTO v_name, v_when
    FROM public.activity_instances ai JOIN public.activities a ON a.id = ai.activity_id
    WHERE ai.id = v_session.activity_instance_id;

    SELECT aa.id, aa.present, aa.checkin_screenshot INTO v_existing
    FROM public.activity_attendance aa
    WHERE aa.activity_instance_id = v_session.activity_instance_id AND aa.member_id = v_member.id;

    IF v_existing.id IS NOT NULL AND v_existing.present THEN
      IF v_shot IS NOT NULL AND v_existing.checkin_screenshot IS NULL THEN
        UPDATE public.activity_attendance SET checkin_screenshot = v_shot WHERE id = v_existing.id;
      END IF;
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    IF v_session.require_screenshot AND v_shot IS NULL THEN
      RETURN jsonb_build_object('status', 'screenshot_required', 'kind', v_kind, 'boss', v_name);
    END IF;

    IF v_existing.id IS NOT NULL THEN
      UPDATE public.activity_attendance
      SET present = true, checkin_session_id = v_session.id, checkin_screenshot = v_shot
      WHERE id = v_existing.id
      RETURNING id, points_multiplier INTO v_att_id, v_mult;
    ELSE
      INSERT INTO public.activity_attendance (activity_instance_id, member_id, present, checkin_session_id, checkin_screenshot)
      VALUES (v_session.activity_instance_id, v_member.id, true, v_session.id, v_shot)
      ON CONFLICT (activity_instance_id, member_id) DO NOTHING
      RETURNING id, points_multiplier INTO v_att_id, v_mult;
    END IF;

    IF v_att_id IS NULL THEN
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    -- DKP comes from trg_activity_attendance_dkp; report the member's total for this activity
    SELECT NULLIF(sum(dt.amount), 0)::INTEGER INTO v_dkp FROM public.dkp_transactions dt
    WHERE dt.reference_id = v_session.activity_instance_id AND dt.reference_type = 'activity_instance'
      AND dt.member_id = v_member.id;

    INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
    VALUES (v_uid, 'attendance_checkin', 'activity', v_session.activity_instance_id::TEXT,
            jsonb_build_object('member_name', v_member.name, 'activity_name', v_name, 'death_time', v_when,
                               'multiplier', v_mult, 'screenshot', v_shot IS NOT NULL),
            v_session.server_id);
  ELSE
    -- ── boss kill ──
    v_kind := 'boss';
    SELECT b.name, dr.death_time INTO v_name, v_when
    FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id
    WHERE dr.id = v_session.death_record_id;

    SELECT ar.id, ar.checkin_screenshot INTO v_existing
    FROM public.attendance_records ar
    WHERE ar.death_record_id = v_session.death_record_id AND ar.member_id = v_member.id;

    IF v_existing.id IS NOT NULL THEN
      -- already marked (e.g. by an officer): keep the screenshot as proof if there was none
      IF v_shot IS NOT NULL AND v_existing.checkin_screenshot IS NULL THEN
        UPDATE public.attendance_records SET checkin_screenshot = v_shot WHERE id = v_existing.id;
      END IF;
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    IF v_session.require_screenshot AND v_shot IS NULL THEN
      RETURN jsonb_build_object('status', 'screenshot_required', 'kind', v_kind, 'boss', v_name);
    END IF;

    INSERT INTO public.attendance_records (death_record_id, member_id, server_id, checkin_session_id, checkin_screenshot)
    VALUES (v_session.death_record_id, v_member.id, v_session.server_id, v_session.id, v_shot)
    ON CONFLICT (death_record_id, member_id) DO NOTHING
    RETURNING id, points_multiplier INTO v_att_id, v_mult;

    IF v_att_id IS NULL THEN
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    -- DKP for this kill (idempotent: only members without an earn_kill row get one)
    PERFORM public.award_dkp_on_kill(v_session.death_record_id);
    SELECT dt.amount INTO v_dkp FROM public.dkp_transactions dt
    WHERE dt.reference_id = v_session.death_record_id AND dt.reference_type = 'death_record'
      AND dt.member_id = v_member.id AND dt.type = 'earn_kill'
    LIMIT 1;

    INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
    VALUES (v_uid, 'attendance_checkin', 'attendance', v_session.death_record_id::TEXT,
            jsonb_build_object('member_name', v_member.name, 'boss_name', v_name, 'death_time', v_when,
                               'multiplier', v_mult, 'screenshot', v_shot IS NOT NULL),
            v_session.server_id);
  END IF;

  RETURN jsonb_build_object('status', 'ok', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when,
                            'multiplier', v_mult, 'dkp', v_dkp);
END;
$$;

REVOKE ALL ON FUNCTION public.activity_attendance_dkp() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reverse_activity_dkp() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activity_instance_server(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.open_activity_checkin(UUID, INTEGER, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_activity_checkin(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_activity_checkin_status(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.checkin_with_code(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activity_instance_server(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.open_activity_checkin(UUID, INTEGER, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_activity_checkin(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_activity_checkin_status(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_with_code(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_view_checkin_screenshot(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_screenshot_in_use(TEXT) TO authenticated;


-- ════ supabase/migrations/20261210000000_selfhost_server_creation.sql ════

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


-- ════ supabase/migrations/20261211000000_selfhost_server_secrets.sql ════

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

-- ════ supabase/migrations/20261212000000_checkin_custom_code.sql ════

-- An officer may choose the check-in code (for example a word to announce in game) instead of a
-- random one. open_checkin and open_activity_checkin take it as p_code: 4 to 12 Latin letters or
-- digits, in any case, spaces and dashes ignored (the same way checkin_with_code reads what players
-- type). Empty or NULL gives a random 6-character code as before. A code that another open check-in
-- is using is refused, so a code always points at one kill or activity.

-- The code for a check-in that is about to open: the chosen one, checked, or a random unused one.
-- Called by the two functions below (which run as their owner); not callable by users.
CREATE OR REPLACE FUNCTION public.checkin_pick_code(p_code TEXT)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SET search_path TO ''
AS $$
DECLARE
  v_alphabet CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O, 1/I
  v_code     TEXT := upper(regexp_replace(COALESCE(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  i          INTEGER;
BEGIN
  IF btrim(COALESCE(p_code, '')) <> '' THEN
    IF p_code ~ '[^A-Za-z0-9 -]' OR length(v_code) NOT BETWEEN 4 AND 12 THEN
      RAISE EXCEPTION 'The code must be 4 to 12 Latin letters or digits.'
        USING ERRCODE = '22023', HINT = 'checkin_code_format';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.checkin_sessions cs
      WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
    ) THEN
      RAISE EXCEPTION 'This code is already used by another open check-in. Choose another one.'
        USING ERRCODE = '23505', HINT = 'checkin_code_taken';
    END IF;
    RETURN v_code;
  END IF;

  LOOP
    v_code := '';
    FOR i IN 1..6 LOOP
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::INTEGER, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.checkin_sessions cs
      WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
    );
  END LOOP;
  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.checkin_pick_code(TEXT) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.open_checkin(uuid, integer, boolean);
CREATE OR REPLACE FUNCTION public.open_checkin(p_death_record_id uuid, p_minutes integer DEFAULT 10,
  p_require_screenshot boolean DEFAULT false, p_code text DEFAULT NULL)
 RETURNS TABLE(session_id uuid, code text, expires_at timestamp with time zone, require_screenshot boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server_id UUID;
  v_code      TEXT;
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 10), 1), 120);
  v_require   BOOLEAN := COALESCE(p_require_screenshot, false);
  v_id        UUID;
  v_expires   TIMESTAMPTZ;
BEGIN
  SELECT dr.server_id INTO v_server_id FROM public.death_records dr WHERE dr.id = p_death_record_id;
  PERFORM public.assert_server_staff(v_server_id);

  -- one open window per kill: close any earlier one (its code is free again)
  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.death_record_id = p_death_record_id AND cs.closed_at IS NULL;

  v_code := public.checkin_pick_code(p_code);

  v_expires := now() + make_interval(mins => v_minutes);
  INSERT INTO public.checkin_sessions (server_id, death_record_id, code, expires_at, created_by, require_screenshot)
  VALUES (v_server_id, p_death_record_id, v_code, v_expires, auth.uid(), v_require)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires, v_require;
END;
$function$;

REVOKE ALL ON FUNCTION public.open_checkin(uuid, integer, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_checkin(uuid, integer, boolean, text) TO authenticated;

DROP FUNCTION IF EXISTS public.open_activity_checkin(uuid, integer, boolean);
CREATE OR REPLACE FUNCTION public.open_activity_checkin(p_activity_instance_id uuid, p_minutes integer DEFAULT 5,
  p_require_screenshot boolean DEFAULT false, p_code text DEFAULT NULL)
 RETURNS TABLE(session_id uuid, code text, expires_at timestamp with time zone, require_screenshot boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_server_id UUID := public.activity_instance_server(p_activity_instance_id);
  v_code      TEXT;
  v_minutes   INTEGER := LEAST(GREATEST(COALESCE(p_minutes, 5), 1), 120);
  v_require   BOOLEAN := COALESCE(p_require_screenshot, false);
  v_id        UUID;
  v_expires   TIMESTAMPTZ;
BEGIN
  PERFORM public.assert_server_staff(v_server_id);

  UPDATE public.checkin_sessions cs SET closed_at = now()
  WHERE cs.activity_instance_id = p_activity_instance_id AND cs.closed_at IS NULL;

  v_code := public.checkin_pick_code(p_code);

  v_expires := now() + make_interval(mins => v_minutes);
  INSERT INTO public.checkin_sessions (server_id, activity_instance_id, code, expires_at, created_by, require_screenshot)
  VALUES (v_server_id, p_activity_instance_id, v_code, v_expires, auth.uid(), v_require)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_code, v_expires, v_require;
END;
$function$;

REVOKE ALL ON FUNCTION public.open_activity_checkin(uuid, integer, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_activity_checkin(uuid, integer, boolean, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ════ supabase/migrations/20261213000000_checkin_open_list.sql ════

-- Players could not see that a check-in was open: the code is announced in game, and the site
-- showed nothing on the boss. get_open_checkins tells a player which kills and activities of their
-- clan have a check-in open right now, until when, whether a screenshot is needed and whether they
-- are on that attendance already. It never returns the code itself.
--
-- Only users with a claimed character on that server get the list (the same character
-- checkin_with_code would mark); everyone else gets an empty one.

CREATE OR REPLACE FUNCTION public.get_open_checkins(p_server_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_member UUID;
BEGIN
  IF v_uid IS NOT NULL THEN
    SELECT m.id INTO v_member
    FROM public.members m
    WHERE m.server_id = p_server_id AND m.user_id = v_uid
    ORDER BY m.is_active DESC NULLS LAST, m.created_at
    LIMIT 1;
  END IF;

  IF v_member IS NULL THEN
    RETURN jsonb_build_object('linked', false, 'server_time', now(), 'items', '[]'::jsonb);
  END IF;

  RETURN jsonb_build_object('linked', true, 'server_time', now(), 'items', COALESCE((
    SELECT jsonb_agg(x.item ORDER BY x.expires_at)
    FROM (
      SELECT cs.expires_at, jsonb_build_object(
        'kind', 'boss',
        'target_id', cs.death_record_id,
        'boss_id', dr.boss_id,
        'activity_id', NULL,
        'name', b.name,
        'expires_at', cs.expires_at,
        'require_screenshot', cs.require_screenshot,
        'checked_in', EXISTS (
          SELECT 1 FROM public.attendance_records ar
          WHERE ar.death_record_id = cs.death_record_id AND ar.member_id = v_member)
      ) AS item
      FROM public.checkin_sessions cs
      JOIN public.death_records dr ON dr.id = cs.death_record_id
      JOIN public.bosses b ON b.id = dr.boss_id
      WHERE cs.server_id = p_server_id AND cs.closed_at IS NULL AND cs.expires_at > now()
      UNION ALL
      SELECT cs.expires_at, jsonb_build_object(
        'kind', 'activity',
        'target_id', cs.activity_instance_id,
        'boss_id', NULL,
        'activity_id', ai.activity_id,
        'name', a.name,
        'expires_at', cs.expires_at,
        'require_screenshot', cs.require_screenshot,
        'checked_in', EXISTS (
          SELECT 1 FROM public.activity_attendance aa
          WHERE aa.activity_instance_id = cs.activity_instance_id AND aa.member_id = v_member AND aa.present)
      ) AS item
      FROM public.checkin_sessions cs
      JOIN public.activity_instances ai ON ai.id = cs.activity_instance_id
      JOIN public.activities a ON a.id = ai.activity_id
      WHERE cs.server_id = p_server_id AND cs.closed_at IS NULL AND cs.expires_at > now()
    ) x
  ), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public.get_open_checkins(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_open_checkins(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ════ supabase/migrations/20261214000000_checkin_target.sql ════

-- With two check-ins open at once (two bosses, or a boss and a siege) a player enters the code on
-- the card of the boss they were at. checkin_with_code takes that kill or activity run as p_target:
-- a code that belongs to another open check-in is refused with status 'other_target' (and the name
-- of the boss or activity it is for) instead of putting the player on the other attendance.
-- Without p_target (the «Check in» page) it works as before.

DROP FUNCTION IF EXISTS public.checkin_with_code(text, text);

CREATE OR REPLACE FUNCTION public.checkin_with_code(p_code text, p_screenshot text DEFAULT NULL::text, p_target uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid      UUID := auth.uid();
  v_code     TEXT := upper(regexp_replace(COALESCE(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_shot     TEXT := NULLIF(btrim(COALESCE(p_screenshot, '')), '');
  v_session  RECORD;
  v_member   RECORD;
  v_existing RECORD;
  v_kind     TEXT;
  v_name     TEXT;
  v_when     TIMESTAMPTZ;
  v_att_id   UUID;
  v_mult     NUMERIC;
  v_dkp      INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in required';
  END IF;

  IF (SELECT count(*) FROM public.checkin_failures f
      WHERE f.user_id = v_uid AND f.created_at > now() - interval '10 minutes') >= 10 THEN
    RETURN jsonb_build_object('status', 'too_many_tries');
  END IF;

  SELECT cs.id, cs.server_id, cs.death_record_id, cs.activity_instance_id, cs.require_screenshot INTO v_session
  FROM public.checkin_sessions cs
  WHERE cs.code = v_code AND cs.closed_at IS NULL AND cs.expires_at > now()
  ORDER BY cs.created_at DESC LIMIT 1;

  IF v_session.id IS NULL THEN
    INSERT INTO public.checkin_failures (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('status', 'invalid_code');
  END IF;

  -- entered on one boss's (or activity's) card, the code must be that one's
  IF p_target IS NOT NULL
     AND p_target IS DISTINCT FROM COALESCE(v_session.death_record_id, v_session.activity_instance_id) THEN
    RETURN jsonb_build_object('status', 'other_target', 'boss', COALESCE(
      (SELECT b.name FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id
       WHERE dr.id = v_session.death_record_id),
      (SELECT a.name FROM public.activity_instances ai JOIN public.activities a ON a.id = ai.activity_id
       WHERE ai.id = v_session.activity_instance_id)));
  END IF;

  -- the caller's claimed character on that server (active ones first)
  SELECT m.id, m.name INTO v_member
  FROM public.members m
  WHERE m.server_id = v_session.server_id AND m.user_id = v_uid
  ORDER BY m.is_active DESC NULLS LAST, m.created_at
  LIMIT 1;

  IF v_member.id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_linked');
  END IF;

  -- the screenshot must be the caller's own upload in the check-in bucket
  IF v_shot IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id = 'checkin-screenshots' AND o.name = v_shot
      AND (storage.foldername(o.name))[1] = v_uid::TEXT
  ) THEN
    RETURN jsonb_build_object('status', 'bad_screenshot');
  END IF;

  IF v_session.activity_instance_id IS NOT NULL THEN
    -- ── activity ──
    v_kind := 'activity';
    SELECT a.name, ai.start_time INTO v_name, v_when
    FROM public.activity_instances ai JOIN public.activities a ON a.id = ai.activity_id
    WHERE ai.id = v_session.activity_instance_id;

    SELECT aa.id, aa.present, aa.checkin_screenshot INTO v_existing
    FROM public.activity_attendance aa
    WHERE aa.activity_instance_id = v_session.activity_instance_id AND aa.member_id = v_member.id;

    IF v_existing.id IS NOT NULL AND v_existing.present THEN
      IF v_shot IS NOT NULL AND v_existing.checkin_screenshot IS NULL THEN
        UPDATE public.activity_attendance SET checkin_screenshot = v_shot WHERE id = v_existing.id;
      END IF;
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    IF v_session.require_screenshot AND v_shot IS NULL THEN
      RETURN jsonb_build_object('status', 'screenshot_required', 'kind', v_kind, 'boss', v_name);
    END IF;

    IF v_existing.id IS NOT NULL THEN
      UPDATE public.activity_attendance
      SET present = true, checkin_session_id = v_session.id, checkin_screenshot = v_shot
      WHERE id = v_existing.id
      RETURNING id, points_multiplier INTO v_att_id, v_mult;
    ELSE
      INSERT INTO public.activity_attendance (activity_instance_id, member_id, present, checkin_session_id, checkin_screenshot)
      VALUES (v_session.activity_instance_id, v_member.id, true, v_session.id, v_shot)
      ON CONFLICT (activity_instance_id, member_id) DO NOTHING
      RETURNING id, points_multiplier INTO v_att_id, v_mult;
    END IF;

    IF v_att_id IS NULL THEN
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    -- DKP comes from trg_activity_attendance_dkp; report the member's total for this activity
    SELECT NULLIF(sum(dt.amount), 0)::INTEGER INTO v_dkp FROM public.dkp_transactions dt
    WHERE dt.reference_id = v_session.activity_instance_id AND dt.reference_type = 'activity_instance'
      AND dt.member_id = v_member.id;

    INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
    VALUES (v_uid, 'attendance_checkin', 'activity', v_session.activity_instance_id::TEXT,
            jsonb_build_object('member_name', v_member.name, 'activity_name', v_name, 'death_time', v_when,
                               'multiplier', v_mult, 'screenshot', v_shot IS NOT NULL),
            v_session.server_id);
  ELSE
    -- ── boss kill ──
    v_kind := 'boss';
    SELECT b.name, dr.death_time INTO v_name, v_when
    FROM public.death_records dr JOIN public.bosses b ON b.id = dr.boss_id
    WHERE dr.id = v_session.death_record_id;

    SELECT ar.id, ar.checkin_screenshot INTO v_existing
    FROM public.attendance_records ar
    WHERE ar.death_record_id = v_session.death_record_id AND ar.member_id = v_member.id;

    IF v_existing.id IS NOT NULL THEN
      -- already marked (e.g. by an officer): keep the screenshot as proof if there was none
      IF v_shot IS NOT NULL AND v_existing.checkin_screenshot IS NULL THEN
        UPDATE public.attendance_records SET checkin_screenshot = v_shot WHERE id = v_existing.id;
      END IF;
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    IF v_session.require_screenshot AND v_shot IS NULL THEN
      RETURN jsonb_build_object('status', 'screenshot_required', 'kind', v_kind, 'boss', v_name);
    END IF;

    INSERT INTO public.attendance_records (death_record_id, member_id, server_id, checkin_session_id, checkin_screenshot)
    VALUES (v_session.death_record_id, v_member.id, v_session.server_id, v_session.id, v_shot)
    ON CONFLICT (death_record_id, member_id) DO NOTHING
    RETURNING id, points_multiplier INTO v_att_id, v_mult;

    IF v_att_id IS NULL THEN
      RETURN jsonb_build_object('status', 'already', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when);
    END IF;

    -- DKP for this kill (idempotent: only members without an earn_kill row get one)
    PERFORM public.award_dkp_on_kill(v_session.death_record_id);
    SELECT dt.amount INTO v_dkp FROM public.dkp_transactions dt
    WHERE dt.reference_id = v_session.death_record_id AND dt.reference_type = 'death_record'
      AND dt.member_id = v_member.id AND dt.type = 'earn_kill'
    LIMIT 1;

    INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
    VALUES (v_uid, 'attendance_checkin', 'attendance', v_session.death_record_id::TEXT,
            jsonb_build_object('member_name', v_member.name, 'boss_name', v_name, 'death_time', v_when,
                               'multiplier', v_mult, 'screenshot', v_shot IS NOT NULL),
            v_session.server_id);
  END IF;

  RETURN jsonb_build_object('status', 'ok', 'kind', v_kind, 'boss', v_name, 'member', v_member.name, 'death_time', v_when,
                            'multiplier', v_mult, 'dkp', v_dkp);
END;
$function$;

REVOKE ALL ON FUNCTION public.checkin_with_code(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkin_with_code(text, text, uuid) TO authenticated;

-- ════ supabase/migrations/20261215000000_characters_parties.sql ════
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

-- ════ supabase/migrations/20261216000000_party_multiplier.sql ════
-- The points multiplier follows the constant party: a player put into a party goes from
-- ×0.5 (solo) to ×1 (constant party), a player taken out of every party goes from ×1 to ×0.5.
-- Any other multiplier an officer set by hand (×2, ×0.75, ...) is left alone.
--
-- One trigger covers every way a party changes: add_member_to_party (also when it moves a player
-- from another party), remove_member_from_party and delete_static_party. It is deferred to the
-- end of the transaction and looks at where the player is then, so a move between parties does
-- not flip the multiplier to ×0.5 and back. Each change goes to the audit log like a change made
-- on the Members page, with the reason. As before, the multiplier is kept on each attendance
-- record when the player is marked, so past kills keep the points they had.

CREATE OR REPLACE FUNCTION public.sync_party_multiplier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_member_id UUID;
  v_member RECORD;
  v_party TEXT;
  v_in_party BOOLEAN;
  v_new NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN v_member_id := OLD.member_id; ELSE v_member_id := NEW.member_id; END IF;

  SELECT m.server_id, m.name, m.points_multiplier INTO v_member
  FROM public.members m WHERE m.id = v_member_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;  -- the member itself was deleted

  SELECT sp.name INTO v_party
  FROM public.static_party_members spm JOIN public.static_parties sp ON sp.id = spm.party_id
  WHERE spm.member_id = v_member_id LIMIT 1;
  v_in_party := FOUND;

  IF v_in_party AND v_member.points_multiplier = 0.5 THEN
    v_new := 1;
  ELSIF NOT v_in_party AND v_member.points_multiplier = 1 THEN
    v_new := 0.5;
  ELSE
    RETURN NULL;
  END IF;

  UPDATE public.members SET points_multiplier = v_new WHERE id = v_member_id;
  INSERT INTO public.admin_audit_log (actor_id, action, target_type, target_id, details, server_id)
  VALUES (auth.uid(), 'member_multiplier_change', 'member', v_member_id::TEXT,
          jsonb_build_object('member_name', v_member.name, 'old', v_member.points_multiplier, 'new', v_new,
                             'reason', CASE WHEN v_in_party THEN 'party_join' ELSE 'party_leave' END,
                             'party_name', v_party),
          v_member.server_id);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_party_multiplier() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_party_multiplier ON public.static_party_members;
CREATE CONSTRAINT TRIGGER trg_party_multiplier
  AFTER INSERT OR DELETE ON public.static_party_members
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.sync_party_multiplier();

-- ════ supabase/migrations/20261217000000_new_member_solo.sql ════
-- A new member starts solo: points multiplier ×0.5 until the clan leader or an officer puts them
-- into a constant party (that turns it into ×1, see 20261216000000_party_multiplier.sql) or sets
-- another value on the Members page. Members that already exist keep their multiplier.
--
-- Every way a member is created leaves the multiplier to the column default: the officer adding
-- one or many on the Members page, a player's request, viewer_upsert_member. A member created by
-- someone who is not the clan leader or an officer gets ×0.5 whatever they send (it was ×1).

ALTER TABLE public.members ALTER COLUMN points_multiplier SET DEFAULT 0.5;

CREATE OR REPLACE FUNCTION public.guard_points_multiplier()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR auth.role() = 'service_role' THEN RETURN NEW; END IF;
  IF EXISTS (
    SELECT 1 FROM public.server_members sm
    WHERE sm.server_id = NEW.server_id AND sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator')
  ) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.points_multiplier := 0.5;
  ELSIF NEW.points_multiplier IS DISTINCT FROM OLD.points_multiplier THEN
    RAISE EXCEPTION 'Only server staff can change the points multiplier';
  END IF;
  RETURN NEW;
END;
$$;

-- ════ supabase/migrations/20261218000000_leader_password_reset.sql ════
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

-- ════ supabase/migrations/20261219000000_member_avatars.sql ════
-- (the bucket and its storage.objects policies are in storage.sql)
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

-- ════ supabase/migrations/20261220000000_member_contacts.sql ════
-- Prime time and Telegram on the member profile: on which days and hours the player plays (in the
-- clan's time zone), a short note, and their Telegram username for getting in touch.
--
-- Kept apart from public.members, which anyone can read (guests, the public /m/ profile): a
-- Telegram username is for the clan only. member_contacts is readable by members of the same clan
-- (and site admins) and written only through set_member_contact: the player fills in their own,
-- the clan owner and officers anyone's. When the character passes to another account (unlinked,
-- claimed by someone else), the previous player's contacts are removed.
--
-- prime_time is a list of up to 3 ranges: {"days": [1..7, Monday = 1], "from": "HH:MM", "to": "HH:MM"};
-- "to" earlier than "from" means past midnight.

CREATE TABLE IF NOT EXISTS public.member_contacts (
  member_id uuid PRIMARY KEY REFERENCES public.members(id) ON DELETE CASCADE,
  server_id uuid NOT NULL,
  prime_time jsonb NOT NULL DEFAULT '[]'::jsonb,
  prime_note text,
  telegram text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.member_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.member_contacts FROM anon, authenticated;
GRANT SELECT ON public.member_contacts TO authenticated;

DROP POLICY IF EXISTS "Clan members read member contacts" ON public.member_contacts;
CREATE POLICY "Clan members read member contacts" ON public.member_contacts FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.server_members sm
      WHERE sm.server_id = member_contacts.server_id AND sm.user_id = (SELECT auth.uid())
    )
    OR public.is_admin()
  );

CREATE OR REPLACE FUNCTION public.set_member_contact(p_member_id uuid, p_prime_time jsonb, p_prime_note text, p_telegram text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_time constant text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
  v_server uuid;
  v_user uuid;
  v_slots jsonb := '[]'::jsonb;
  v_item jsonb;
  v_days jsonb;
  v_from text;
  v_to text;
  v_note text := nullif(btrim(coalesce(p_prime_note, '')), '');
  v_tg text := nullif(btrim(coalesce(p_telegram, '')), '');
BEGIN
  SELECT m.server_id, m.user_id INTO v_server, v_user FROM public.members m WHERE m.id = p_member_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Member not found';
  END IF;
  -- The player fills in their own; anyone else's needs the clan's owner or an officer
  IF auth.uid() IS NULL OR v_user IS DISTINCT FROM auth.uid() THEN
    PERFORM public.assert_server_staff(v_server);
  END IF;

  p_prime_time := coalesce(p_prime_time, '[]'::jsonb);
  IF jsonb_typeof(p_prime_time) <> 'array' OR jsonb_array_length(p_prime_time) > 3 THEN
    RAISE EXCEPTION 'Up to 3 time ranges';
  END IF;
  FOR v_item IN SELECT e.value FROM jsonb_array_elements(p_prime_time) e LOOP
    IF jsonb_typeof(v_item) <> 'object' OR jsonb_typeof(v_item->'days') IS DISTINCT FROM 'array'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_item->'days') d WHERE d.value::text !~ '^[1-7]$') THEN
      RAISE EXCEPTION 'Invalid days of the week';
    END IF;
    SELECT coalesce(jsonb_agg(x.d ORDER BY x.d), '[]'::jsonb) INTO v_days
    FROM (SELECT DISTINCT d.value::text::int AS d FROM jsonb_array_elements(v_item->'days') d) x;
    CONTINUE WHEN jsonb_array_length(v_days) = 0; -- a range with no day chosen is left out
    v_from := v_item->>'from';
    v_to := v_item->>'to';
    IF v_from IS NULL OR v_to IS NULL OR v_from !~ v_time OR v_to !~ v_time THEN
      RAISE EXCEPTION 'Time must be HH:MM';
    END IF;
    IF v_from = v_to THEN
      RAISE EXCEPTION 'The start and end time are the same';
    END IF;
    v_slots := v_slots || jsonb_build_array(jsonb_build_object('days', v_days, 'from', v_from, 'to', v_to));
  END LOOP;

  IF v_note IS NOT NULL AND length(v_note) > 120 THEN
    RAISE EXCEPTION 'The note is too long (up to 120 characters)';
  END IF;

  IF v_tg IS NOT NULL THEN
    -- @name, name or a t.me link
    v_tg := regexp_replace(v_tg, '^(https?://)?(www\.)?(t\.me|telegram\.me)/', '', 'i');
    v_tg := regexp_replace(v_tg, '^@', '');
    IF v_tg !~ '^[A-Za-z][A-Za-z0-9_]{3,31}$' THEN
      RAISE EXCEPTION 'Invalid Telegram username';
    END IF;
  END IF;

  IF jsonb_array_length(v_slots) = 0 AND v_note IS NULL AND v_tg IS NULL THEN
    DELETE FROM public.member_contacts WHERE member_id = p_member_id;
  ELSE
    INSERT INTO public.member_contacts (member_id, server_id, prime_time, prime_note, telegram, updated_at)
    VALUES (p_member_id, v_server, v_slots, v_note, v_tg, now())
    ON CONFLICT (member_id) DO UPDATE
      SET prime_time = excluded.prime_time, prime_note = excluded.prime_note,
          telegram = excluded.telegram, updated_at = excluded.updated_at;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.set_member_contact(uuid, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_contact(uuid, jsonb, text, text) TO authenticated;

-- The character passed to another account: the previous player's contacts go with them.
CREATE OR REPLACE FUNCTION public.clear_member_contact_on_relink()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF OLD.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    DELETE FROM public.member_contacts WHERE member_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_member_contact_relink ON public.members;
CREATE TRIGGER trg_member_contact_relink AFTER UPDATE OF user_id ON public.members
  FOR EACH ROW EXECUTE FUNCTION public.clear_member_contact_on_relink();

NOTIFY pgrst, 'reload schema';
