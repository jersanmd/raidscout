-- Каталог предметов игры (строки items со server_id is null). Сама позиция и её характеристики
-- приходят из пакета lu4db-parser (out/export-raidscout/0001..0002), статы лежат в
-- lu4_item_stats — дублировать их колонками в items не нужно.
-- Здесь только связь «копия клана → позиция каталога», области уникальности и три RPC.

alter table public.items add column if not exists catalog_item_id uuid;

-- позиции каталога создаёт игра, а не пользователь
alter table public.items alter column created_by drop not null;

-- колонки первой версии миграции, которые дублировали lu4_item_stats.
-- grade здесь НЕ трогаем: его создаёт 20261212000012, и повторный прогон этого файла стёр бы
-- грейд со всей базы вместе с данными (проверено на копии боя 2026-12-12).
alter table public.items drop column if exists game_key;
alter table public.items drop column if exists slot;
alter table public.items drop column if exists set_name;
alter table public.items drop column if exists item_kind;
alter table public.items drop column if exists npc_price;
alter table public.items drop column if exists item_stats;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'items_catalog_item_id_fkey') then
    alter table public.items
      add constraint items_catalog_item_id_fkey foreign key (catalog_item_id)
      references public.items (id) on delete set null;
  end if;
end
$$;

-- idx_items_game_name был UNIQUE (game, name) WHERE game IS NOT NULL: название предмета
-- оказывалось занятым на все кланы, при этом аукционные поля (dkp_cost, is_up_for_bid,
-- auction_round) живут в той же строке и вышли бы общими между кланами.
drop index if exists public.idx_items_game_name;
create unique index if not exists idx_items_game_name_catalog
  on public.items (game, name) where game is not null and server_id is null;
create unique index if not exists idx_items_server_name
  on public.items (server_id, name) where server_id is not null;
create index if not exists items_catalog_link_idx
  on public.items (catalog_item_id) where catalog_item_id is not null;

-- сигнатуры менялись между прогонами, а create or replace не умеет менять тип возврата
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('search_game_catalog', 'suggest_dkp_cost', 'add_catalog_item_to_server')
  loop
    execute 'drop function ' || r.sig::text || ' cascade';
  end loop;
end
$$;

-- слот и грейд нужны фильтру picker'а — берём их из статов, а не дублируем в items
create or replace function public.search_game_catalog(
  p_game text,
  p_query text default null,
  p_slot text default null,
  p_grade text default null,
  p_limit integer default 40
)
returns table (
  id uuid, name text, grade text, slot text, set_name text, gear_type text,
  image_url text, key_stat text, rarity text
)
language sql stable security definer set search_path = ''
as $$
  select i.id, i.name, i.rarity, s.slot, s.set_name, s.gear_type,
         i.image_url, s.key_stat, i.rarity
  from public.items i
  left join public.lu4_item_stats s on s.item_id = i.id
  where i.server_id is null
    and i.game = p_game
    and (p_query is null or i.name ilike '%' || p_query || '%')
    and (p_slot is null or s.slot = p_slot)
    and (p_grade is null or lower(i.rarity) = lower(p_grade))
  order by i.name
  limit greatest(1, least(coalesce(p_limit, 40), 100));
$$;

-- цена в ДКП настраивается админом (point_rules.catalog_grade_cost), дефолт — последний вариант
create or replace function public.suggest_dkp_cost(p_server_id uuid, p_catalog_item_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  with c as (
    select i.rarity as grade
    from public.items i
    where i.id = p_catalog_item_id
  ),
  r as (
    select pr.config
    from public.point_rules pr
    where pr.rule_type = 'catalog_grade_cost'
      and pr.enabled
      and (pr.server_id = p_server_id or pr.server_id is null)
    order by (pr.server_id is not null) desc
    limit 1
  )
  select coalesce(
    (select (kv.value)::int
       from r, jsonb_each_text(r.config) as kv
      where lower(kv.key) = lower(c.grade)
      limit 1),
    case lower(c.grade)
      when 'ng' then 5
      when 'd' then 10
      when 'c' then 20
      when 'b' then 40
      when 'a' then 80
      when 's' then 140
    end
  )
  from c;
$$;

-- перенос позиции каталога в склад клана; повтор возвращает уже созданную копию
create or replace function public.add_catalog_item_to_server(
  p_server_id uuid,
  p_catalog_item_id uuid,
  p_dkp_cost integer default null,
  p_quantity integer default 1
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
  v_existing uuid;
  v_item uuid;
  v_cost int;
begin
  if v_caller is null then
    raise exception 'Нужен вход в аккаунт' using errcode = '42501';
  end if;

  if not exists (
       select 1 from public.server_members sm
       where sm.server_id = p_server_id and sm.user_id = v_caller and sm.role in ('owner', 'moderator')
     )
   and not exists (
       select 1 from public.user_roles ur where ur.user_id = v_caller and ur.role = 'admin'
     ) then
    raise exception 'Только владелец или офицер клана' using errcode = '42501';
  end if;

  if exists (select 1 from public.items where id = p_catalog_item_id and server_id is not null) then
    raise exception 'Указанная позиция не из каталога игры' using errcode = '22023';
  end if;

  select i.id into v_existing
  from public.items i
  where i.server_id = p_server_id and i.catalog_item_id = p_catalog_item_id;

  if v_existing is not null then
    return v_existing;
  end if;

  v_cost := coalesce(p_dkp_cost, public.suggest_dkp_cost(p_server_id, p_catalog_item_id));

  insert into public.items (
    server_id, game, catalog_item_id, name, image_url, description, rarity,
    status, dkp_cost, dkp_min_bid, dkp_quantity, created_by
  )
  select
    p_server_id, c.game, c.id, c.name, c.image_url, c.description, c.rarity,
    'approved', v_cost, greatest(1, coalesce(v_cost, 1)), greatest(1, coalesce(p_quantity, 1)), v_caller
  from public.items c
  where c.id = p_catalog_item_id
  returning id into v_item;

  insert into public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  values (v_caller, 'catalog_item_added', 'item', v_item::text, p_server_id,
          jsonb_build_object('catalog_item_id', p_catalog_item_id,
                             'name', (select name from public.items where id = v_item),
                             'dkp_cost', v_cost));

  return v_item;
end
$$;

grant execute on function public.search_game_catalog(text, text, text, text, integer) to anon, authenticated;
grant execute on function public.suggest_dkp_cost(uuid, uuid) to authenticated;
grant execute on function public.add_catalog_item_to_server(uuid, uuid, integer, integer) to authenticated;
revoke all on function public.add_catalog_item_to_server(uuid, uuid, integer, integer) from public;
