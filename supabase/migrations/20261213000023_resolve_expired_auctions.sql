-- На самохосте истёкшие аукционы не закрывал никто: это делал крон Discord-бота
-- (scripts/bot/spawn-cron.ts → auto_resolve_auction), а бот в этом контуре не запускается.
-- Замер на бою 2026-12-13: cron.job пустой, лот «Majestic Boots» висит active при
-- bid_end_time 2026-12-12 21:12+00 и одной ставке.
--
-- Закрываем средствами самой базы: pg_cron в образе Supabase есть (shared_preload_libraries
-- включает pg_cron, cron.database_name = postgres).

-- Пакетная версия auto_resolve_auction: не по одному предмету, а по всем просроченным лотам.
create or replace function public.resolve_expired_auctions()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_auction record;
  v_winner_bid uuid;
  v_done int := 0;
begin
  -- resolve_auction требует либо персонал клана, либо auth.role() = 'service_role'.
  -- У крона нет JWT, поэтому права подставляются на время транзакции; без этого
  -- каждый лот падал бы на 'Staff access required'.
  perform set_config('request.jwt.claims', json_build_object(
    'role', 'service_role',
    'sub', coalesce((select s.owner_id from public.servers s order by s.created_at limit 1),
                    '00000000-0000-0000-0000-000000000000')
  )::text, true);

  for v_auction in
    select a.id from public.dkp_auctions a
     where a.status = 'active' and a.bid_end_time <= now()
     order by a.bid_end_time
  loop
    select b.id into v_winner_bid
    from public.dkp_bids b
    where b.auction_id = v_auction.id and b.status = 'active'
    order by b.bid_amount desc, b.created_at asc
    limit 1;

    begin
      -- есть ставка → победитель и выдача (триггер tg_auction_resolved_issue);
      -- нет ставки → отмена, возврат лота на склад и запись в историю
      perform public.resolve_auction(v_auction.id, v_winner_bid);
      v_done := v_done + 1;
    exception when others then
      raise warning 'resolve_expired_auctions: лот % не закрыт: %', v_auction.id, sqlerrm;
    end;
  end loop;

  return v_done;
end
$$;

-- самолечение: предмет может остаться помеченным «на аукционе», если лот удалили в обход
-- resolve_auction (замер на стенде: Armor of Nightmare — активных лотов ноль, флаг true)
create or replace function public.reconcile_auction_flags()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_fixed int;
begin
  update public.items i set is_up_for_bid = false
   where i.server_id is not null and i.is_up_for_bid
     and not exists (select 1 from public.dkp_auctions a
                      where a.item_id = i.id and a.status = 'active');

  get diagnostics v_fixed = row_count;
  return v_fixed;
end
$$;

-- одна команда на расписание: pg_cron исполняет command через SPI, и несколько
-- операторов через точку с запятой в его строке ненадёжны
create or replace function public.close_auction_cycle()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_closed int;
  v_fixed int;
begin
  v_closed := public.resolve_expired_auctions();
  v_fixed := public.reconcile_auction_flags();
  if v_fixed > 0 then
    raise notice 'close_auction_cycle: снят флаг «на аукционе» у % предметов без активного лота', v_fixed;
  end if;
  return v_closed;
end
$$;

-- функция меняет права на лету, поэтому звать её должен только крон и сервис
revoke all on function public.resolve_expired_auctions() from public, anon, authenticated;
grant execute on function public.resolve_expired_auctions() to service_role, postgres;
revoke all on function public.reconcile_auction_flags() from public, anon, authenticated;
grant execute on function public.reconcile_auction_flags() to service_role, postgres;
revoke all on function public.close_auction_cycle() from public, anon, authenticated;
grant execute on function public.close_auction_cycle() to service_role, postgres;

-- раз в минуту; повторный прогон миграции не создаёт дубль задания
do $$
declare
  v_job bigint;
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null then
    raise notice 'pg_cron недоступен в этом экземпляре — расписание не поставлено';
    return;
  end if;

  select jobid into v_job from cron.job where jobname = 'raidscout-auction-close';
  if v_job is not null then
    perform cron.unschedule(v_job);
  end if;

  perform cron.schedule('raidscout-auction-close', '* * * * *',
                        'select public.close_auction_cycle()');
  raise notice 'аукционы закрываются каждую минуту';
end
$$;
