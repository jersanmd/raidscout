-- Фикстура повторяет контракты Supabase, на которых стоит l2aes.ru:
-- auth.uid()/auth.role() читают request.jwt.claims, а изоляция кланов сделана политиками RLS.
-- Нужна затем, чтобы Go-фасад проверялся на тех же правилах, а не на имитации.

create schema if not exists auth;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end
$$;

drop table if exists probe_members cascade;
drop table if exists probe_servers cascade;

create table probe_servers (
  id        text primary key,
  name      text not null,
  owner_sub text not null
);

create table probe_members (
  id        text primary key,
  server_id text not null references probe_servers (id),
  nickname  text not null,
  tags      text[] not null default '{}'
);

alter table probe_servers enable row level security;
alter table probe_members enable row level security;

grant usage on schema public to anon, authenticated;
grant select on probe_servers, probe_members to anon, authenticated;

create or replace function auth.uid() returns text language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')
$$;

create or replace function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'role', ''), 'anon')
$$;

-- Владелец видит только свой клан; чужой клан для него отсутствует полностью.
create policy server_owner_read on probe_servers for select to authenticated
  using (owner_sub = auth.uid());

create policy member_of_my_server on probe_members for select to authenticated
  using (exists (select 1 from probe_servers s where s.id = server_id and s.owner_sub = auth.uid()));

insert into probe_servers (id, name, owner_sub) values
  ('aes', 'AES', 'sub-a'),
  ('other', 'Other', 'sub-b');

insert into probe_members (id, server_id, nickname, tags) values
  ('m1', 'aes', 'Warrior', array['main', 'alt']),
  ('m2', 'aes', 'Healer', array['main']),
  ('m3', 'other', 'Rogue', array['alt']);

-- скаляр
create or replace function public.probe_greet(p_name text) returns text language sql stable as $$
  select 'hello ' || p_name
$$;

-- набор строк таблицы: сюда же упирается RLS
create or replace function public.probe_members() returns setof probe_members language sql stable as $$
  select * from probe_members order by id
$$;

-- SETOF скаляра
create or replace function public.probe_nicknames() returns setof text language sql stable as $$
  select nickname from probe_members order by nickname
$$;

-- пустой набор при запрещённом RLS доступе
create or replace function public.probe_empty_set() returns setof text language sql stable as $$
  select nickname from probe_members where 1 = 0
$$;

-- дефолты параметров: последние аргументы можно не передавать
create or replace function public.probe_defaults(p_a text, p_b integer default 7, p_seed boolean default true)
returns jsonb language sql immutable as $$
  select jsonb_build_object('a', p_a, 'b', p_b, 'seed', p_seed)
$$;

-- массив, uuid и numeric одним вызовом
create or replace function public.probe_types(p_tags text[], p_id uuid, p_amount numeric)
returns jsonb language sql immutable as $$
  select jsonb_build_object('tags', p_tags, 'id', p_id::text, 'amount', p_amount::text)
$$;

-- OUT-параметры: они не передаются, но попадают в результат
create or replace function public.probe_out(p_id text, out v_name text, out v_owner text)
returns record language sql stable as $$
  select s.name, s.owner_sub from probe_servers s where s.id = p_id
$$;

-- void
create or replace function public.probe_void() returns void language plpgsql as $$
begin
  return;
end
$$;

-- ошибка прав (тот же код, что отдают боевые revoke)
create or replace function public.probe_denied() returns text language plpgsql as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'только сервисная роль' using errcode = '42501';
  end if;
  return 'ok';
end
$$;

-- бизнес-ошибка через RAISE с текстом для пользователя
create or replace function public.probe_biz_error() returns text language plpgsql as $$
begin
  raise exception 'уже открыта отметка' using errcode = 'P0001', hint = 'закрой предыдущую';
end
$$;

-- существует в схеме, но её нет в allowlist Go
create or replace function public.probe_forbidden() returns text language sql as $$
  select 'sekret'
$$;

-- две перегрузки, чтобы проверить выбор по набору аргументов
create or replace function public.probe_overload(p_id text) returns text language sql immutable as $$
  select 'by-id:' || p_id
$$;

create or replace function public.probe_overload(p_id text, p_extra integer) returns text language sql immutable as $$
  select 'with-extra:' || p_id || ':' || p_extra
$$;

-- имя с регистром букв: в Postgres такие функции требуют кавычек
create or replace function public."probe_MixedCase"() returns text language sql immutable as $$
  select 'mixed'
$$;

-- тот же путь и то же имя, что у фронта: POST /rest/v1/rpc/get_server_members
-- RETURNS TABLE даёт выходным параметрам режим 't' — на нём и ловится их ошибочная передача
create or replace function public.get_server_members(p_server_id text default null)
returns table (member_id text, nickname text) language sql stable as $$
  select m.id, m.nickname
  from probe_members m
  where p_server_id is null or m.server_id = p_server_id
  order by m.id
$$;
