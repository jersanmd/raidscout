-- Передача и продажа DKP между участниками: за что, чем оплачено, статус, доказательство.
-- Баланс не считается заново: он уже живёт в dkp_transactions (get_member_dkp суммирует amount),
-- поэтому перевод = заголовок сделки + две зеркальные записи ledger в одной транзакции.

create table if not exists public.dkp_transfers (
  id               uuid primary key default gen_random_uuid(),
  server_id        uuid not null references public.servers (id) on delete cascade,
  from_member_id   uuid not null references public.members (id) on delete restrict,
  to_member_id     uuid not null references public.members (id) on delete restrict,
  points           integer not null check (points > 0),
  kind             text not null check (kind in ('gift', 'game_currency', 'real_money')),
  currency         text,
  amount           numeric(14, 2),
  description      text not null,
  proof_url        text,
  status           text not null default 'completed' check (status in ('completed', 'cancelled')),
  idempotency_key  text,
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  cancelled_at     timestamptz,
  cancel_reason    text,
  check (from_member_id <> to_member_id),
  -- подарок не продают, продажу не дарят
  check ((kind = 'gift') or (currency is not null and amount is not null and amount > 0)),
  unique (server_id, idempotency_key)
);

create index if not exists dkp_transfers_server_idx on public.dkp_transfers (server_id, created_at desc);
create index if not exists dkp_transfers_members_idx
  on public.dkp_transfers (from_member_id, to_member_id);

alter table public.dkp_transfers enable row level security;

-- видят только участники того же клана; писать напрямую нельзя — только через transfer_dkp
drop policy if exists "members see own server transfers" on public.dkp_transfers;
create policy "members see own server transfers" on public.dkp_transfers
  for select to authenticated
  using (
    exists (
      select 1 from public.members m
      where m.server_id = dkp_transfers.server_id and m.user_id = auth.uid()
    )
    or public.is_admin()
  );

revoke all on table public.dkp_transfers from anon, authenticated;
grant select on table public.dkp_transfers to authenticated;

-- настройка включается админом: по умолчанию переводов нет
alter table public.dkp_config add column if not exists transfers_enabled boolean not null default false;
alter table public.dkp_config add column if not exists transfer_kinds jsonb not null default '["gift"]'::jsonb;
alter table public.dkp_config add column if not exists transfer_max_points integer not null default 500;
alter table public.dkp_config add column if not exists transfer_requires_proof boolean not null default false;

create or replace function public.transfer_dkp(
  p_server_id uuid,
  p_to_member_id uuid,
  p_points integer,
  p_kind text default 'gift',
  p_currency text default null,
  p_amount numeric default null,
  p_description text default null,
  p_proof_url text default null,
  p_idempotency_key text default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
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
$$;

-- отмена сделки: компенсационные записи, а не вычёркивание истории
create or replace function public.cancel_dkp_transfer(p_transfer_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
  v_t public.dkp_transfers%rowtype;
begin
  if v_caller is null then
    raise exception 'Нужен вход в аккаунт' using errcode = '42501';
  end if;

  select * into v_t from public.dkp_transfers where id = p_transfer_id;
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
$$;

grant execute on function public.transfer_dkp(uuid, uuid, integer, text, text, numeric, text, text, text) to authenticated;
grant execute on function public.cancel_dkp_transfer(uuid, text) to authenticated;
