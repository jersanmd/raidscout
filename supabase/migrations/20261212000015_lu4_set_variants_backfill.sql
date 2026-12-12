-- set_variants заполнены не для всех вещей множества: у Majestic Gauntlets список из трёх
-- сетов есть, а у Majestic Boots из тех же сетов — null, поэтому «Зависит от сета» не показывалось.
-- Дополняем из строк того же set_name, ничего не перезаписывая. Редкость от этого НЕ меняется:
-- в каталоге все предметы обычные, «рарный» ставит руками клан.

update public.lu4_item_stats t
   set set_variants = src.set_variants
  from (
    select distinct on (s.set_name) s.set_name, s.set_variants
    from public.lu4_item_stats s
    where jsonb_typeof(s.set_variants) = 'array' and jsonb_array_length(s.set_variants) > 0
    order by s.set_name, jsonb_array_length(s.set_variants) desc
  ) src
 where t.set_name = src.set_name
   and (t.set_variants is null or jsonb_typeof(t.set_variants) <> 'array' or jsonb_array_length(t.set_variants) = 0);
