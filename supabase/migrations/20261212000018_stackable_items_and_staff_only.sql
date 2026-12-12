-- Стек на складе. Броня и оружие не стакаются, всё остальное — да (сказано заказчиком 2026-12-12).
-- В данных LU4 это ровно gear_type: Armor/Weapon/Shield и подтипы оружия не стакаются,
-- null (зелья, ресурсы, рецепты, куски, книги) и Jewelry — стакаются.

alter table public.items add column if not exists stackable boolean not null default true;

update public.items i
   set stackable = (s.gear_type is null or s.gear_type = 'Jewelry')
  from public.lu4_item_stats s
 where s.item_id = i.id and i.server_id is null;

update public.items c
   set stackable = g.stackable
  from public.items g
 where c.catalog_item_id = g.id and c.server_id is not null;

-- то, что не стакается, не может лежать на складе количеством больше одного
update public.items set dkp_quantity = 1 where not stackable and coalesce(dkp_quantity, 1) > 1;

alter table public.items drop constraint if exists items_stack_quantity;
alter table public.items add constraint items_stack_quantity
  check (stackable or coalesce(dkp_quantity, 1) <= 1);

-- склад и аукцион ведёт только администрация клана (владелец/модератор) и админ сайта;
-- остальные склад видят и ставят ставки. Право вставлять предмет участнику не нужно:
-- "Server moderators can manage items" покрывает запись персоналом
drop policy if exists "Members can insert items" on public.items;
