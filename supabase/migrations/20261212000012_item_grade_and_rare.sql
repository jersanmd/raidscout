-- Грейд, признак «рарный» и категория у строк каталога.
-- Экспорт lu4db положил грейд (A/B/C/NG/S) в items.rarity, а приложение красит название
-- именно по rarity — от этого все шмотки стали цветными. Цвет теперь только у редких.

alter table public.items add column if not exists grade text;
alter table public.items add column if not exists is_rare boolean not null default false;
-- внешний ключ строки каталога на источник: нужен, чтобы дозаполнять категорию без пересборки
alter table public.items add column if not exists lu4_id text;

create index if not exists items_lu4_id_idx on public.items (lu4_id) where lu4_id is not null;

create index if not exists items_server_grade_idx on public.items (server_id, grade) where server_id is not null;
create index if not exists items_server_category_idx on public.items (server_id, category_id) where server_id is not null;

-- грейд берём из того, что экспортер записал в rarity, и чиним названия категорий:
-- справочник заполнен как 'jewelry-B' / 'Бижутерия B', а секции в данных — 'B-Jewelry'
do $$
begin
  update public.items i set grade = upper(i.rarity), rarity = 'common'
  where i.server_id is null and i.grade is null
    and upper(coalesce(i.rarity, '')) in ('NG','D','C','B','A','S','S-80','S80');
end
$$;

-- копия предмета у клана наследует из строки каталога ТОЛЬКО грейд: редкость — ручное решение клана
update public.items c
   set grade = g.grade
  from public.items g
 where c.catalog_item_id = g.id and c.server_id is not null and c.grade is null;

-- старые копии, у которых грейд до сих пор лежит в rarity: цвет названия по грейду неверен
update public.items c
   set grade = coalesce(c.grade, upper(c.rarity)), rarity = 'common'
  from public.items g
 where c.catalog_item_id = g.id
   and c.server_id is not null
   and upper(coalesce(c.rarity, '')) in ('NG','D','C','B','A','S','S-80','S80');

-- create or replace не умеет менять тип возврата и список аргументов
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('search_game_catalog', 'get_item_stats', 'add_catalog_item_to_server')
  loop
    execute 'drop function ' || r.sig::text || ' cascade';
  end loop;
end
$$;

-- поиск по базе отдаёт то, что нужно форме: грейд, категорию и группу
create or replace function public.search_game_catalog(
  p_game text,
  p_query text default null,
  p_slot text default null,
  p_grade text default null,
  p_group text default null,
  p_limit integer default 40
)
returns table (
  id uuid, name text, grade text, slot text, set_name text, gear_type text,
  image_url text, key_stat text, rarity text, category_id uuid, category text,
  group_id uuid, group_name text
)
language sql stable security definer set search_path = ''
as $$
  select i.id, i.name, i.grade, s.slot, s.set_name, s.gear_type,
         i.image_url, s.key_stat, i.rarity, i.category_id,
         c.name, pg.id, pg.name
  from public.items i
  left join public.lu4_item_stats s on s.item_id = i.id
  left join public.item_categories c on c.id = i.category_id
  left join public.item_categories pg on pg.id = c.parent_id
  where i.server_id is null
    and i.game = p_game
    and (p_query is null or i.name ilike '%' || p_query || '%')
    and (p_slot is null or s.slot = p_slot)
    and (p_grade is null or i.grade = upper(p_grade))
    and (p_group is null or pg.name ~* p_group or c.name ~* p_group)
  order by i.name
  limit greatest(1, least(coalesce(p_limit, 40), 100));
$$;

-- статы: добавлены грейд, категория и группа
create or replace function public.get_item_stats(p_item_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_strip_nulls(jsonb_build_object(
    'name', i.name,
    'grade', coalesce(c.grade, i.grade),
    'is_rare', coalesce(c.is_rare, i.is_rare),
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
    'set_variants', s.set_variants,
    'masterwork_bonuses', s.masterwork_bonuses,
    'enchant_stats', s.enchant_stats,
    'sa', s.sa,
    'category_id', c.id,
    'category', cc.name,
    'group', cg.name,
    'recipes', case when s.recipes is null then null else jsonb_array_length(s.recipes) end,
    'from_catalog', k.id is not null
  )), 'null'::jsonb)
  from public.items i
  left join public.items k on k.id = coalesce(i.catalog_item_id, i.id)
  left join public.lu4_item_stats s on s.item_id = k.id
  left join public.items c on c.id = k.id
  left join public.item_categories cc on cc.id = c.category_id
  left join public.item_categories cg on cg.id = cc.parent_id
  where i.id = p_item_id;
$$;

-- перенос позиции из каталога: грейд, категория и признак «рарный» можно переопределить из формы
create or replace function public.add_catalog_item_to_server(
  p_server_id uuid,
  p_catalog_item_id uuid,
  p_dkp_cost integer default null,
  p_quantity integer default 1,
  p_grade text default null,
  p_category_id uuid default null,
  p_is_rare boolean default null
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
    server_id, game, catalog_item_id, lu4_id, name, image_url, description, rarity,
    grade, is_rare, category_id, status, dkp_cost, dkp_min_bid, dkp_quantity, created_by
  )
  select
    p_server_id, k.game, k.id, k.lu4_id, k.name, k.image_url, k.description, 'common',
    coalesce(upper(p_grade), k.grade), coalesce(p_is_rare, k.is_rare),
    coalesce(p_category_id, k.category_id),
    'approved', v_cost, greatest(1, coalesce(v_cost, 1)), greatest(1, coalesce(p_quantity, 1)), v_caller
  from public.items k
  where k.id = p_catalog_item_id
  returning id into v_item;

  insert into public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  values (v_caller, 'catalog_item_added', 'item', v_item::text, p_server_id,
          jsonb_build_object('catalog_item_id', p_catalog_item_id,
                             'name', (select name from public.items where id = v_item),
                             'grade', (select grade from public.items where id = v_item),
                             'is_rare', (select is_rare from public.items where id = v_item),
                             'dkp_cost', v_cost));

  return v_item;
end
$$;

grant execute on function public.search_game_catalog(text, text, text, text, text, integer) to anon, authenticated;
grant execute on function public.add_catalog_item_to_server(uuid, uuid, integer, integer, text, uuid, boolean) to authenticated;
revoke all on function public.add_catalog_item_to_server(uuid, uuid, integer, integer, text, uuid, boolean) from public;
