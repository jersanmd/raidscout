-- 1) статы предмета для карточки при наведении, 2) лист ожидания на предметы.

-- ── статы ────────────────────────────────────────────────────
-- Копия предмета у клана не имеет своих статов: они у строки каталога,
-- на которую указывает catalog_item_id.
create or replace function public.get_item_stats(p_item_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_strip_nulls(jsonb_build_object(
    'name', i.name,
    'rarity', i.rarity,
    'slot', s.slot,
    'gear_type', s.gear_type,
    'weapon_class', s.weapon_class,
    'key_stat', s.key_stat,
    'pdef', s.pdef,
    'mdef', s.mdef,
    'patk', s.patk,
    'matk', s.matk,
    'mp_bonus', s.mp_bonus,
    'weight', s.weight,
    'set_name', s.set_name,
    'set_bonuses', s.set_bonuses,
    'rare_bonuses', s.rare_bonuses,
    'masterwork_bonuses', s.masterwork_bonuses,
    'enchant_stats', s.enchant_stats,
    'sa', s.sa,
    'recipes', case when s.recipes is null then null else jsonb_array_length(s.recipes) end,
    'from_catalog', c.id is not null
  )), 'null'::jsonb)
  from public.items i
  left join public.items c on c.id = coalesce(i.catalog_item_id, i.id)
  left join public.lu4_item_stats s on s.item_id = c.id
  where i.id = p_item_id;
$$;

-- ── лист ожидания ────────────────────────────────────────────
create table if not exists public.item_waitlist (
  id                uuid primary key default gen_random_uuid(),
  server_id         uuid not null references public.servers (id) on delete cascade,
  member_id         uuid not null references public.members (id) on delete cascade,
  catalog_item_id   uuid references public.items (id) on delete set null,
  item_name         text not null,
  note              text,
  quantity          integer not null default 1 check (quantity > 0),
  status            text not null default 'waiting' check (status in ('waiting', 'fulfilled', 'cancelled')),
  created_at        timestamptz not null default now(),
  closed_at         timestamptz,
  closed_by         uuid references auth.users (id) on delete set null,
  close_note        text,
  fulfilled_item_id uuid references public.items (id) on delete set null
);

create index if not exists item_waitlist_server_idx on public.item_waitlist (server_id, status, created_at desc);

alter table public.item_waitlist enable row level security;

drop policy if exists "members read own server waitlist" on public.item_waitlist;
create policy "members read own server waitlist" on public.item_waitlist
  for select to authenticated
  using (
    exists (
      select 1 from public.members m
      where m.server_id = item_waitlist.server_id and m.user_id = auth.uid()
    )
    or public.is_admin()
  );

revoke all on table public.item_waitlist from anon, authenticated;
grant select on table public.item_waitlist to authenticated;

-- боец сам кладёт желаемое в лист; повтор той же позиции не плодится
create or replace function public.add_to_waitlist(
  p_server_id uuid,
  p_item_name text,
  p_catalog_item_id uuid default null,
  p_note text default null,
  p_quantity integer default 1
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
  v_member public.members%rowtype;
  v_existing uuid;
  v_id uuid;
  v_name text := btrim(coalesce(p_item_name, ''));
begin
  if v_caller is null then
    raise exception 'Нужен вход в аккаунт' using errcode = '42501';
  end if;

  if v_name = '' then
    raise exception 'Напиши, какой предмет хочешь' using errcode = '22023';
  end if;
  if coalesce(p_quantity, 1) < 1 then
    raise exception 'Количество должно быть хотя бы 1' using errcode = '22023';
  end if;

  select * into v_member from public.members
   where server_id = p_server_id and user_id = v_caller and is_active;
  if not found then
    raise exception 'Ты не состоит в этом клане активным бойцом' using errcode = '42501';
  end if;

  if p_catalog_item_id is not null and not exists (
    select 1 from public.items where id = p_catalog_item_id and server_id is null
  ) then
    raise exception 'Указанная позиция не из каталога игры' using errcode = '22023';
  end if;

  select id into v_existing from public.item_waitlist
   where server_id = p_server_id and member_id = v_member.id
     and lower(item_name) = lower(v_name) and status = 'waiting';
  if v_existing is not null then
    return v_existing;
  end if;

  insert into public.item_waitlist (server_id, member_id, catalog_item_id, item_name, note, quantity)
  values (p_server_id, v_member.id, p_catalog_item_id, v_name, nullif(btrim(coalesce(p_note, '')), ''), coalesce(p_quantity, 1))
  returning id into v_id;

  insert into public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  values (v_caller, 'waitlist_add', 'item_waitlist', v_id::text, p_server_id,
          jsonb_build_object('item_name', v_name, 'quantity', coalesce(p_quantity, 1), 'member', v_member.name));

  return v_id;
end
$$;

-- закрыть может только администрация клана
create or replace function public.close_waitlist(
  p_waitlist_id uuid,
  p_status text,
  p_note text default null,
  p_fulfilled_item_id uuid default null
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
  v_row public.item_waitlist%rowtype;
begin
  if v_caller is null then
    raise exception 'Нужен вход в аккаунт' using errcode = '42501';
  end if;
  if p_status not in ('waiting', 'fulfilled', 'cancelled') then
    raise exception 'Неизвестный статус' using errcode = '22023';
  end if;

  select * into v_row from public.item_waitlist where id = p_waitlist_id;
  if not found then
    raise exception 'Заявка не найдена' using errcode = 'P0001';
  end if;

  if not exists (
       select 1 from public.server_members sm
       where sm.server_id = v_row.server_id and sm.user_id = v_caller and sm.role in ('owner', 'moderator')
     )
   and not exists (select 1 from public.user_roles ur where ur.user_id = v_caller and ur.role = 'admin') then
    raise exception 'Только владелец или офицер клана' using errcode = '42501';
  end if;

  update public.item_waitlist
     set status = p_status,
         closed_at = case when p_status = 'waiting' then null else now() end,
         closed_by = case when p_status = 'waiting' then null else v_caller end,
         close_note = nullif(btrim(coalesce(p_note, '')), ''),
         fulfilled_item_id = p_fulfilled_item_id
   where id = p_waitlist_id;

  insert into public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  values (v_caller, 'waitlist_close', 'item_waitlist', p_waitlist_id::text, v_row.server_id,
          jsonb_build_object('status', p_status, 'note', p_note, 'item_name', v_row.item_name));
end
$$;

grant execute on function public.get_item_stats(uuid) to anon, authenticated;
grant execute on function public.add_to_waitlist(uuid, text, uuid, text, integer) to authenticated;
grant execute on function public.close_waitlist(uuid, text, text, uuid) to authenticated;
revoke all on function public.add_to_waitlist(uuid, text, uuid, text, integer) from public;
revoke all on function public.close_waitlist(uuid, text, text, uuid) from public;
