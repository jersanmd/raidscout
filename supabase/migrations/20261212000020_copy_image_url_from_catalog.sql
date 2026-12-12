-- Копия клана берёт image_url из строки каталога в момент добавления, поэтому старые копии
-- остались с абсолютными URL локального сервера иконок. Подтягиваем актуальное значение.

update public.items c
   set image_url = g.image_url
  from public.items g
 where c.catalog_item_id = g.id
   and c.server_id is not null
   and g.image_url is not null
   and coalesce(c.image_url, '') <> g.image_url;
