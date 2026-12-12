-- Срок аукциона: mark_item_for_bid брал длительность из p_duration_minutes, а склад передаёт null
-- (там есть только стартовая цена). now() + (null || ' minutes') = null, поэтому аукцион
-- создавался с bid_end_time is null и обратный отсчёт стоял на 00:00:00.

create or replace function public.mark_item_for_bid(
  p_item_id uuid,
  p_dkp_cost integer,
  p_bid_end_time timestamp with time zone default null,
  p_duration_minutes integer default null,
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
  v_minutes int;
  v_end timestamptz;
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

  -- длительность: явная > настройка клана > полчаса
  v_minutes := coalesce(
    nullif(p_duration_minutes, 0),
    (select c.bid_duration_minutes from public.dkp_config c where c.server_id = v_server_id),
    30
  );
  v_end := coalesce(p_bid_end_time, now() + make_interval(mins => v_minutes));

  insert into public.dkp_auctions (item_id, server_id, dkp_cost, bid_end_time, guild_id, quantity)
  values (p_item_id, v_server_id, p_dkp_cost, v_end, p_guild_id, greatest(p_quantity, 1))
  returning id into v_auction_id;

  update public.items set is_up_for_bid = true where id = p_item_id;

  perform public.dkp_broadcast(v_server_id, 'sync',
    jsonb_build_object('kind', 'auction_created', 'auctionId', v_auction_id));

  return v_auction_id;
end
$$;

grant execute on function public.mark_item_for_bid(uuid, integer, timestamptz, integer, uuid, integer, uuid) to authenticated;

-- чиним активные аукционы, созданные сломанной версией: без срока они не закрываются никогда
update public.dkp_auctions
   set bid_end_time = created_at + make_interval(mins => 30)
 where bid_end_time is null and status = 'active';

update public.items i
   set bid_end_time = a.created_at + make_interval(mins => 30)
  from public.dkp_auctions a
 where a.item_id = i.id and i.bid_end_time is null and a.bid_end_time is not null;
