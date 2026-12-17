-- Сверка после импорта пакета каталога (lu4db-parser/out/export-raidscout).
-- Миграции 20261212000012 и 20261212000018 считают грейд/стек по данным, которых на момент их
-- прогона ещё нет: порядок выкладки такой — миграции, импорт пакета, этот файл.

-- 1) грейд из rarity, который положил экспортёр, и rarity обратно в 'common'
update public.items i set grade = upper(i.rarity), rarity = 'common'
where i.server_id is null and i.grade is null
  and upper(coalesce(i.rarity, '')) in ('NG','D','C','B','A','S','S-80','S80');

-- 2) копии клана получают грейд из своей строки каталога
update public.items c
   set grade = g.grade
  from public.items g
 where c.catalog_item_id = g.id and c.server_id is not null and c.grade is null;

-- 3) стек: броня и оружие не стакаются, остальное да
update public.items i
   set stackable = (s.gear_type is null or s.gear_type = 'Jewelry')
  from public.lu4_item_stats s
 where s.item_id = i.id and i.server_id is null;

update public.items c
   set stackable = g.stackable
  from public.items g
 where c.catalog_item_id = g.id and c.server_id is not null;

update public.items set dkp_quantity = 1 where not stackable and coalesce(dkp_quantity, 1) > 1;

-- 4) в каталоге игры редкости нет — всегда обычные
update public.items set is_rare = false where server_id is null and is_rare;

-- 5) клан без игры в настройках: берём ту, чей каталог загружен
update public.servers
   set game = (select g.game from public.items g
                where g.server_id is null and g.game is not null and g.game <> ''
                order by g.name limit 1)
 where (game is null or game = '')
   and exists (select 1 from public.items g
                where g.server_id is null and g.game is not null and g.game <> '');
