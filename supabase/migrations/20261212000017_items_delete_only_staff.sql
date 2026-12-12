-- Политика "Moderators can manage items" названа по роли, но проверки роли не содержит:
-- EXISTS (select 1 from server_members where server_id = items.server_id and user_id = auth.uid())
-- проходит для ЛЮБОГО участника клана. Так как политики OR-ятся, обычный игрок получал право
-- удалять и править любой предмет склада — в том числе теперь, когда кнопка удаления видна в UI.

drop policy if exists "Moderators can manage items" on public.items;

-- права склада остаются у владельца/модератора клана и админа сайта
-- (это уже делает политика "Server moderators can manage items");
-- участнику оставляем только правку собственной заявки до одобрения
drop policy if exists "Members can edit own pending items" on public.items;
create policy "Members can edit own pending items" on public.items
  for update to authenticated
  using (created_by = auth.uid() and status = 'pending')
  with check (created_by = auth.uid() and status = 'pending');
