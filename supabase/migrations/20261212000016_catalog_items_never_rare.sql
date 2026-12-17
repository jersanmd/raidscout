-- Редкость — только ручное решение клана. В каталоге игры все предметы обычные; предыдущие
-- миграции проставляли is_rare по наличию редких бонусов в данных LU4, из-за чего склад
-- получался раскрашен сам собой.

update public.items set is_rare = false where server_id is null and is_rare;
update public.items set is_rare = false where server_id is not null and is_rare;

-- на будущее: строка каталога не может быть «рарной», это свойство копии клана
-- (CHECK в Postgres не бывает DEFERRABLE — обычный)
alter table public.items drop constraint if exists items_catalog_not_rare;
alter table public.items add constraint items_catalog_not_rare
  check (server_id is not null or not is_rare);
