-- Аукцион только со склада + редкость из базы данных игры.

-- 1) «Рарный» = у предмета есть редкие бонусы: сразу или в одном из вариантов сета.
do $$
begin
  update public.items i
     set is_rare = true
    from public.lu4_item_stats s
   where s.item_id = i.id
     and i.server_id is null
     and not i.is_rare
     and (
       (jsonb_typeof(s.rare_bonuses) = 'array' and jsonb_array_length(s.rare_bonuses) > 0)
       or case when jsonb_typeof(s.set_variants) = 'array' then exists (
              select 1
              from jsonb_array_elements(s.set_variants) v
              where jsonb_typeof(v -> 'rareBonuses') = 'array'
                and jsonb_array_length(v -> 'rareBonuses') > 0
            ) else false end
     );
end
$$;

-- копии клана наследуют редкость из своей строки каталога
update public.items c
   set is_rare = g.is_rare
  from public.items g
 where c.catalog_item_id = g.id and c.server_id is not null;

-- 2) поиск по базе отдаёт ещё и редкость — форма должна сразу поставить галочку
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'search_game_catalog'
  loop
    execute 'drop function ' || r.sig::text || ' cascade';
  end loop;
end
$$;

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
  image_url text, key_stat text, rarity text, is_rare boolean,
  category_id uuid, category text, group_id uuid, group_name text
)
language sql stable security definer set search_path = ''
as $$
  select i.id, i.name, i.grade, s.slot, s.set_name, s.gear_type,
         i.image_url, s.key_stat, i.rarity, i.is_rare, i.category_id,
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

-- 3) на аукцион ставим только предмет со склада клана, и только один раз
create or replace function public.mark_item_for_bid(
  p_item_id uuid,
  p_dkp_cost integer,
  p_bid_end_time timestamp with time zone default null,
  p_duration_minutes integer default 30,
  p_guild_id uuid default null,
  p_quantity integer default 1,
  p_server_id uuid default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_server_id uuid;
  v_name text;
  v_auction_id uuid;
begin
  select server_id, name into v_server_id, v_name
  from public.items where id = p_item_id;

  if v_server_id is null then
    raise exception 'Предмет не найден на складе' using errcode = '22023';
  end if;

  if not exists (
       select 1 from public.server_members
       where user_id = auth.uid() and server_id = v_server_id and role in ('owner', 'moderator')
     )
   and not exists (
       select 1 from public.user_roles ur where ur.user_id = auth.uid() and ur.role = 'admin'
     ) then
    raise exception 'Только владелец, модератор или админ' using errcode = '42501';
  end if;

  if exists (select 1 from public.items where id = p_item_id and is_up_for_bid)
    or exists (select 1 from public.dkp_auctions a
               where a.item_id = p_item_id and a.status = 'active') then
    raise exception '«%» уже выставлен на аукцион', v_name using errcode = '23505';
  end if;

  insert into public.dkp_auctions (item_id, server_id, dkp_cost, bid_end_time, guild_id, quantity)
  values (p_item_id, v_server_id, p_dkp_cost,
          coalesce(p_bid_end_time, now() + (p_duration_minutes || ' minutes')::interval),
          p_guild_id, greatest(p_quantity, 1))
  returning id into v_auction_id;

  update public.items set is_up_for_bid = true where id = p_item_id;

  perform public.dkp_broadcast(v_server_id, 'sync',
    jsonb_build_object('kind', 'auction_created', 'auctionId', v_auction_id));

  return v_auction_id;
end
$$;

grant execute on function public.search_game_catalog(text, text, text, text, text, integer) to anon, authenticated;
grant execute on function public.mark_item_for_bid(uuid, integer, timestamptz, integer, uuid, integer, uuid) to authenticated;
