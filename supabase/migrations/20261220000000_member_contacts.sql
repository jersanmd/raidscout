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
