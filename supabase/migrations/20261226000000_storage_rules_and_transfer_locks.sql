-- Security, second pass.
--
-- 1. Storage. rally-images: any signed-in account could upload, overwrite and delete the kill
--    screenshots of any clan. Now only members of the clan whose id is the file's first folder
--    (and site admins). game-icons (boss, activity and item pictures): any signed-in account could
--    upload and delete them. Now site admins and clan staff; items/<clan id>/ only that clan's staff.
-- 2. DKP transfers: two simultaneous transfers could both pass the balance check and spend the same
--    points twice, and two simultaneous cancels could refund a transfer twice. Both now lock the row.

CREATE OR REPLACE FUNCTION public.storage_folder_server(p_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
BEGIN
  RETURN split_part(p_name, '/', 1)::uuid;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_any_server_staff()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT public.is_admin() OR EXISTS (
    SELECT 1 FROM public.server_members sm WHERE sm.user_id = auth.uid() AND sm.role IN ('owner', 'moderator'));
$function$;
REVOKE ALL ON FUNCTION public.is_any_server_staff() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_any_server_staff() TO authenticated;

-- rally-images
DROP POLICY IF EXISTS "Authenticated insert rally images" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated update rally images" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated delete rally images" ON storage.objects;
CREATE POLICY "Clan members insert rally images" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'rally-images' AND public.is_member_of_server(public.storage_folder_server(name)));
CREATE POLICY "Clan members update rally images" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'rally-images' AND public.is_member_of_server(public.storage_folder_server(name)))
  WITH CHECK (bucket_id = 'rally-images' AND public.is_member_of_server(public.storage_folder_server(name)));
CREATE POLICY "Clan members delete rally images" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'rally-images' AND public.is_member_of_server(public.storage_folder_server(name)));

-- game-icons
DROP POLICY IF EXISTS "Allow authenticated uploads" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can upload game icons" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can delete game icons" ON storage.objects;
CREATE POLICY "Staff upload game icons" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'game-icons' AND (
    CASE WHEN split_part(name, '/', 1) = 'items' AND public.storage_folder_server(split_part(name, '/', 2) || '/') IS NOT NULL
         THEN public.is_server_staff(public.storage_folder_server(split_part(name, '/', 2) || '/'))
         ELSE public.is_any_server_staff() END));
CREATE POLICY "Staff update game icons" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'game-icons' AND public.is_any_server_staff())
  WITH CHECK (bucket_id = 'game-icons' AND public.is_any_server_staff());
CREATE POLICY "Staff delete game icons" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'game-icons' AND (
    CASE WHEN split_part(name, '/', 1) = 'items' AND public.storage_folder_server(split_part(name, '/', 2) || '/') IS NOT NULL
         THEN public.is_server_staff(public.storage_folder_server(split_part(name, '/', 2) || '/'))
         ELSE public.is_any_server_staff() END));

-- DKP transfers: row locks against simultaneous requests
CREATE OR REPLACE FUNCTION public.cancel_dkp_transfer(p_transfer_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_caller uuid := auth.uid();
  v_t public.dkp_transfers%rowtype;
begin
  if v_caller is null then
    raise exception 'Нужен вход в аккаунт' using errcode = '42501';
  end if;

  -- the row lock makes a second, simultaneous cancel wait and then see 'cancelled'
  select * into v_t from public.dkp_transfers where id = p_transfer_id for update;
  if not found then
    raise exception 'Сделка не найдена' using errcode = 'P0001';
  end if;

  if not exists (
       select 1 from public.server_members sm
       where sm.server_id = v_t.server_id and sm.user_id = v_caller and sm.role in ('owner', 'moderator')
     )
   and not exists (select 1 from public.user_roles ur where ur.user_id = v_caller and ur.role = 'admin') then
    raise exception 'Только владелец или офицер клана' using errcode = '42501';
  end if;

  if v_t.status = 'cancelled' then
    raise exception 'Сделка уже отменена' using errcode = 'P0001';
  end if;

  insert into public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
  values
    (v_t.server_id, v_t.from_member_id, v_t.points, 'transfer_undo', coalesce(nullif(btrim(p_reason), ''), 'отмена сделки'), v_t.id, 'dkp_transfer'),
    (v_t.server_id, v_t.to_member_id, -v_t.points, 'transfer_undo', coalesce(nullif(btrim(p_reason), ''), 'отмена сделки'), v_t.id, 'dkp_transfer');

  update public.dkp_transfers
     set status = 'cancelled', cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
   where id = p_transfer_id;

  insert into public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  values (v_caller, 'dkp_transfer_cancel', 'dkp_transfer', p_transfer_id::text, v_t.server_id,
          jsonb_build_object('reason', p_reason, 'points', v_t.points));
end
$function$
;

CREATE OR REPLACE FUNCTION public.transfer_dkp(p_server_id uuid, p_to_member_id uuid, p_points integer, p_kind text DEFAULT 'gift'::text, p_currency text DEFAULT NULL::text, p_amount numeric DEFAULT NULL::numeric, p_description text DEFAULT NULL::text, p_proof_url text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_caller uuid := auth.uid();
  v_from public.members%rowtype;
  v_to public.members%rowtype;
  v_cfg public.dkp_config%rowtype;
  v_balance bigint;
  v_existing uuid;
  v_id uuid;
  v_note text;
begin
  if v_caller is null then
    raise exception 'Нужен вход в аккаунт' using errcode = '42501';
  end if;

  select * into v_cfg from public.dkp_config where server_id = p_server_id;
  if not found or not v_cfg.transfers_enabled then
    raise exception 'Передача очков выключена в настройках DKP' using errcode = 'P0001';
  end if;

  if not (v_cfg.transfer_kinds ? p_kind) then
    raise exception 'Такой способ оплаты не разрешён' using errcode = '22023';
  end if;

  if p_points is null or p_points < 1 then
    raise exception 'Нужно указать хотя бы одно очко' using errcode = '22023';
  end if;
  if p_points > v_cfg.transfer_max_points then
    raise exception '%', format('За раз можно передать не больше %s очков', v_cfg.transfer_max_points)
      using errcode = '22023';
  end if;

  if p_kind <> 'gift' and (p_currency is null or p_amount is null or p_amount <= 0) then
    raise exception 'Укажи валюту и сумму: это продажа, а не подарок' using errcode = '22023';
  end if;
  if v_cfg.transfer_requires_proof and p_kind <> 'gift' and coalesce(p_proof_url, '') = '' then
    raise exception 'Нужна ссылка на подтверждение оплаты' using errcode = '22023';
  end if;

  select * into v_from from public.members
   where server_id = p_server_id and user_id = v_caller and is_active;
  if not found then
    raise exception 'Ты не состоит в этом клане активным бойцом' using errcode = '42501';
  end if;

  select * into v_to from public.members
   where id = p_to_member_id and server_id = p_server_id and is_active;
  if not found then
    raise exception 'Получатель не найден в этом клане' using errcode = '22023';
  end if;
  if v_to.id = v_from.id then
    raise exception 'Себе передавать нельзя' using errcode = '22023';
  end if;

  if p_idempotency_key is not null then
    select id into v_existing from public.dkp_transfers
     where server_id = p_server_id and idempotency_key = p_idempotency_key;
    if v_existing is not null then
      return v_existing;
    end if;
  end if;

  -- one transfer at a time per sender: two simultaneous transfers cannot both spend the same points
  perform 1 from public.members where id = v_from.id for update;

  select coalesce(sum(amount), 0) into v_balance from public.dkp_transactions
   where server_id = p_server_id and member_id = v_from.id;
  if v_balance < p_points then
    raise exception '%', format('Не хватает DKP: есть %s, нужно %s', v_balance, p_points)
      using errcode = 'P0001', hint = 'сначала заработай или продай меньше';
  end if;

  v_note := nullif(btrim(coalesce(p_description, '')), '');
  if v_note is null then
    raise exception 'Опиши, за что передаёшь очки' using errcode = '22023';
  end if;

  insert into public.dkp_transfers (
    server_id, from_member_id, to_member_id, points, kind, currency, amount,
    description, proof_url, created_by, idempotency_key
  ) values (
    p_server_id, v_from.id, v_to.id, p_points, p_kind, p_currency, p_amount,
    v_note, nullif(btrim(coalesce(p_proof_url, '')), ''), v_caller, p_idempotency_key
  ) returning id into v_id;

  -- две зеркальные записи: баланс считается по dkp_transactions, своей арифметики не заводим
  insert into public.dkp_transactions (server_id, member_id, amount, type, reason, reference_id, reference_type)
  values
    (p_server_id, v_from.id, -p_points, 'transfer_out', v_note, v_id, 'dkp_transfer'),
    (p_server_id, v_to.id, p_points, 'transfer_in', v_note, v_id, 'dkp_transfer');

  insert into public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  values (v_caller, 'dkp_transfer', 'dkp_transfer', v_id::text, p_server_id,
          jsonb_build_object('from', v_from.name, 'to', v_to.name, 'points', p_points,
                             'kind', p_kind, 'currency', p_currency, 'amount', p_amount,
                             'description', v_note));

  return v_id;
end
$function$;
