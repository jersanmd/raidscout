-- Копия клана обязана наследовать признак стека: add_catalog_item_to_server его не копировал,
-- и броня/оружие попадали на склад как стакающиеся (замер на бою: Majestic Boots стек=true).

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
  v_stackable boolean;
  v_qty int;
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
    raise exception 'Только владелец или модератор клана' using errcode = '42501';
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

  -- не стакается — одна штука, сколько бы ни просили
  select coalesce(k.stackable, true) into v_stackable from public.items k where k.id = p_catalog_item_id;
  v_qty := case when v_stackable then greatest(1, coalesce(p_quantity, 1)) else 1 end;

  insert into public.items (
    server_id, game, catalog_item_id, lu4_id, name, image_url, description, rarity,
    grade, is_rare, stackable, category_id, status, dkp_cost, dkp_min_bid, dkp_quantity, created_by
  )
  select
    p_server_id, k.game, k.id, k.lu4_id, k.name, k.image_url, k.description, 'common',
    coalesce(upper(p_grade), k.grade), coalesce(p_is_rare, k.is_rare), v_stackable,
    coalesce(p_category_id, k.category_id),
    'approved', v_cost, greatest(1, coalesce(v_cost, 1)), v_qty, v_caller
  from public.items k
  where k.id = p_catalog_item_id
  returning id into v_item;

  insert into public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  values (v_caller, 'catalog_item_added', 'item', v_item::text, p_server_id,
          jsonb_build_object('catalog_item_id', p_catalog_item_id,
                             'name', (select name from public.items where id = v_item),
                             'grade', (select grade from public.items where id = v_item),
                             'is_rare', (select is_rare from public.items where id = v_item),
                             'stackable', v_stackable,
                             'dkp_cost', v_cost));

  return v_item;
end
$$;

-- уже созданные копии получают признак из своей строки каталога
update public.items c
   set stackable = g.stackable
  from public.items g
 where c.catalog_item_id = g.id and c.server_id is not null
   and c.stackable is distinct from g.stackable;

-- и не лежат количеством больше одного там, где стек запрещён
update public.items set dkp_quantity = 1
 where server_id is not null and not stackable and dkp_quantity > 1;

grant execute on function public.add_catalog_item_to_server(uuid, uuid, integer, integer, text, uuid, boolean) to authenticated;
revoke all on function public.add_catalog_item_to_server(uuid, uuid, integer, integer, text, uuid, boolean) from public;
