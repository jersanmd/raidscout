-- Окружение Supabase, которого нет в дампе selfhost/db/schema.sql: роли, схемы auth/extensions,
-- таблицы auth.users/sessions/refresh_tokens и функции auth.uid()/auth.role()/auth.jwt().
-- Дамп снимался с управляемой базы, где это создаёт платформа. Файл нужен, чтобы поднять ту же
-- схему на ванильном Postgres 17 локально и в CI. На бою не применять.

create schema if not exists extensions;
create schema if not exists auth;
create schema if not exists storage;
create schema if not exists realtime;
create schema if not exists cron;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then create role supabase_auth_admin login nocreatedb nocreaterole; end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_storage_admin') then create role supabase_storage_admin login nocreatedb nocreaterole; end if;
end
$$;

create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;

-- планировщик: локально задачи не нужны, но схема их заводит
create or replace function cron.schedule(text, text, text) returns bigint language sql as
$$ select floor(random() * 100000)::bigint $$;
create or replace function cron.schedule(text, text) returns bigint language sql as
$$ select floor(random() * 100000)::bigint $$;
create or replace function cron.unschedule(bigint) returns boolean language sql as
$$ select true $$;

create table if not exists auth.users (
  instance_id           uuid,
  id                    uuid primary key,
  aud                   text,
  role                  text,
  email                 text,
  encrypted_password    text,
  email_confirmed_at    timestamptz,
  recovery_token        text,
  last_sign_in_at       timestamptz,
  raw_app_meta_data     jsonb,
  raw_user_meta_data    jsonb,
  created_at            timestamptz,
  updated_at            timestamptz,
  confirmation_token    text,
  email_change          text,
  is_sso_user           boolean not null default false,
  deleted_at            timestamptz
);

create table if not exists auth.sessions (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid,
  created_at timestamptz,
  updated_at timestamptz,
  factor_id uuid,
  not_after timestamptz
);

create table if not exists auth.refresh_tokens (
  token     text,
  user_id   text,
  created_at timestamptz,
  updated_at timestamptz,
  session_id text
);

-- семантика как в Supabase: читает request.jwt.claims, который ставит PostgREST или Go-фасад
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;

create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(auth.jwt() ->> 'sub', current_setting('request.jwt.claim.sub', true)), '')::uuid
$$;

create or replace function auth.role() returns text language sql stable as $$
  select coalesce(auth.jwt() ->> 'role', current_setting('request.jwt.claim.role', true), 'anon')
$$;

create or replace function auth.email() returns text language sql stable as $$
  select coalesce(auth.jwt() ->> 'email', current_setting('request.jwt.claim.email', true))
$$;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end
$$;

grant usage on schema public, extensions, auth, storage, realtime to anon, authenticated, service_role;
grant usage on schema public, extensions, auth to supabase_auth_admin, supabase_storage_admin;

-- права на объекты, которые дамп создаст дальше
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on functions to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
alter default privileges in schema auth grant all on tables to service_role;
alter default privileges in schema auth grant select on tables to authenticated;
