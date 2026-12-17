-- Жизненный цикл склада. Раньше выдача (public.distributions) только записывала факт, а остаток
-- items.dkp_quantity не менялся, и победа на аукционе вещь победителю не передавала вовсе —
-- только списывала DKP. Теперь: склад = dkp_quantity, выдача его уменьшает, выигрыш выдаёт
-- автоматически, отмена возвращает.

-- ── 1. выдача предмета клана: только персонал, не с аукциона, не больше остатка ──
create or replace function public.distribute_item(
  p_item_id uuid,
  p_member_id uuid,
  p_quantity integer default 1,
  p_reason text default null,
  p_auction_id uuid default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
  v_item public.items%rowtype;
  v_member public.members%rowtype;
  v_qty int;
  v_dist uuid;
begin
  if v_caller is null then
    raise exception 'Нужен вход в аккаунт' using errcode = '42501';
  end if;

  select * into v_item from public.items where id = p_item_id;
  if not found or v_item.server_id is null then
    raise exception 'Предмета нет на складе клана' using errcode = '22023';
  end if;

  if not exists (
       select 1 from public.server_members
       where server_id = v_item.server_id and user_id = v_caller and role in ('owner', 'moderator')
     )
   and not exists (select 1 from public.user_roles ur where ur.user_id = v_caller and ur.role = 'admin') then
    raise exception 'Только владелец, модератор или админ' using errcode = '42501';
  end if;

  -- предмет на аукционе выдать нельзя: он зарезервирован под ставку
  if v_item.is_up_for_bid then
    raise exception '«%» сейчас на аукционе — сначала закройте или отмените аукцион', v_item.name using errcode = '23514';
  end if;

  select * into v_member from public.members where id = p_member_id and server_id = v_item.server_id;
  if not found then
    raise exception 'Игрок не состоит в этом клане' using errcode = '22023';
  end if;

  v_qty := greatest(1, coalesce(p_quantity, 1));
  if not v_item.stackable then
    v_qty := 1;
  end if;
  if v_qty > coalesce(v_item.dkp_quantity, 1) then
    raise exception 'На складе «%»: % шт., а не %', v_item.name, coalesce(v_item.dkp_quantity, 0), v_qty using errcode = '22003';
  end if;

  insert into public.distributions
      (server_id, item_id, member_id, player_name, quantity, reason, distributed_by, auction_id)
  values (v_item.server_id, v_item.id, v_member.id, v_member.name, v_qty,
          coalesce(nullif(p_reason, ''), 'Выдано со склада'), v_caller, p_auction_id)
  returning id into v_dist;

  update public.items
     set dkp_quantity = greatest(0, coalesce(dkp_quantity, 1) - v_qty), updated_at = now()
   where id = v_item.id;

  insert into public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  values (v_caller, 'item_distributed', 'item', v_item.id::text, v_item.server_id,
          jsonb_build_object('item_name', v_item.name, 'member', v_member.name,
                             'quantity', v_qty, 'reason', coalesce(nullif(p_reason,''), 'Выдано со склада'),
                             'auction_id', p_auction_id));

  return v_dist;
end
$$;

-- ── 2. откат выдачи: вещь возвращается на склад, история остаётся ровно в dkp_transactions ──
create or replace function public.undistribute_item(p_distribution_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_caller uuid := auth.uid();
  v_d public.distributions%rowtype;
begin
  select * into v_d from public.distributions where id = p_distribution_id;
  if not found then
    raise exception 'Запись выдачи не найдена' using errcode = 'PGRST116';
  end if;

  if not exists (
       select 1 from public.server_members
       where server_id = v_d.server_id and user_id = v_caller and role in ('owner', 'moderator')
     )
   and not exists (select 1 from public.user_roles ur where ur.user_id = v_caller and ur.role = 'admin') then
    raise exception 'Только владелец, модератор или админ' using errcode = '42501';
  end if;

  update public.items
     set dkp_quantity = coalesce(dkp_quantity, 0) + v_d.quantity, updated_at = now()
   where id = v_d.item_id;

  if v_d.auction_id is not null then
    delete from public.dkp_distributed where auction_id = v_d.auction_id and item_id = v_d.item_id;
  end if;

  delete from public.distributions where id = p_distribution_id;

  insert into public.admin_audit_log (actor_id, action, target_type, target_id, server_id, details)
  values (v_caller, 'item_distribution_reverted', 'item', v_d.item_id::text, v_d.server_id,
          jsonb_build_object('distribution_id', p_distribution_id, 'quantity_returned', v_d.quantity));
end
$$;

-- ── 3. выигрыш аукциона выдаёт вещь автоматически ──
-- триггер, а не правка resolve_auction: тот же путь проходит и auto_resolve_auction, и ручное
-- закрытие, и сервисная роль из крона, а тело resolve_auction трогать опасно (там проводки DKP)
create or replace function public.tg_auction_resolved_issue()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_winner uuid;
  v_item public.items%rowtype;
  v_qty int;
begin
  if new.status <> 'resolved' or old.status = 'resolved' then
    return new;
  end if;

  select b.member_id into v_winner from public.dkp_bids b
   where b.auction_id = new.id and b.status = 'won'
   order by b.bid_amount desc limit 1;

  if v_winner is null then
    return new;   -- аукцион отменён: списывать нечего, вещь и так на складе
  end if;

  if exists (select 1 from public.distributions d
              where d.auction_id = new.id and d.item_id = new.item_id) then
    return new;   -- уже выдано (повторный прогон или ручная выдача)
  end if;

  select * into v_item from public.items where id = new.item_id;
  if not found then
    return new;
  end if;

  v_qty := greatest(1, least(coalesce(new.quantity, 1), coalesce(v_item.dkp_quantity, 1)));

  insert into public.distributions
      (server_id, item_id, member_id, player_name, quantity, reason, distributed_by, auction_id)
  -- distributed_by обязателен; у автоматической выдачи человека нет, поэтому автором пишется
  -- владелец клана (он же запускал аукцион), а не выдуманный uuid
  select new.server_id, new.item_id, v_winner, m.name, v_qty,
         'Выигран на аукционе', s.owner_id, new.id
  from public.members m
  join public.servers s on s.id = new.server_id
  where m.id = v_winner;

  update public.items
     set dkp_quantity = greatest(0, coalesce(dkp_quantity, 1) - v_qty), updated_at = now()
   where id = new.item_id;

  insert into public.dkp_distributed (item_id, auction_round, auction_id)
  values (new.item_id, 1, new.id)
  on conflict do nothing;

  return new;
end
$$;

drop trigger if exists auction_resolved_issue on public.dkp_auctions;
create trigger auction_resolved_issue
  after update of status on public.dkp_auctions
  for each row execute function public.tg_auction_resolved_issue();

-- ── 4. остаток не может быть отрицательным; NULL считался «есть», теперь это просто 1 ──
update public.items set dkp_quantity = 1 where dkp_quantity is null;
alter table public.items alter column dkp_quantity set default 1;
alter table public.items alter column dkp_quantity set not null;

alter table public.items drop constraint if exists items_quantity_non_negative;
alter table public.items add constraint items_quantity_non_negative
  check (dkp_quantity >= 0);

grant execute on function public.distribute_item(uuid, uuid, integer, text, uuid) to authenticated;
grant execute on function public.undistribute_item(uuid) to authenticated;
revoke all on function public.distribute_item(uuid, uuid, integer, text, uuid) from public;
revoke all on function public.undistribute_item(uuid) from public;
