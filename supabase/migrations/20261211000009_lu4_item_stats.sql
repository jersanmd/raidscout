-- Схема статов LU4 живёт здесь, а не в файле выгрузки: миграции каталога ссылаются на эту
-- таблицу, и на чистой копии боя (где выгрузки ещё нет) они падали на
-- «relation "public.lu4_item_stats" does not exist».
-- Пакет импорта lu4db делает ту же таблицу через create table if not exists — этот файл
-- становится первым, а его DDL совпадает, чтобы импорт остался просто вставкой данных.

create table if not exists public.lu4_item_stats (
  item_id     uuid primary key references public.items(id) on delete cascade,
  lu4_id      text unique not null,
  slot text, gear_type text, weapon_class text, key_stat text,
  pdef int, mdef int, patk int, matk int, mp_bonus int, weight int,
  mdef_calc int, pdef_calc int,
  set_name text, set_bonus text,
  set_bonuses jsonb, rare_bonuses jsonb, masterwork_bonuses jsonb,
  set_variants jsonb, sa jsonb, enchant_stats jsonb, wiki jsonb,
  recipes jsonb, fullbody boolean, grade_source text, stats_from text,
  manually_edited boolean not null default false,
  edited_at timestamptz,
  source text not null default 'lu4db.ru'
);

alter table public.lu4_item_stats enable row level security;

drop policy if exists "lu4 stats read" on public.lu4_item_stats;
create policy "lu4 stats read" on public.lu4_item_stats for select to authenticated using (true);

grant select on table public.lu4_item_stats to anon, authenticated;
grant select on table public.lu4_item_stats to service_role;
