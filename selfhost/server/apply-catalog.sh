#!/bin/sh
# Выкладка каталога и новых фич на боевую базу. Только для selfhost-контура.
#
#   sh apply-catalog.sh /tmp/l2aes-rollout
#
# В папке стадии ждут:
#   migrations/20261211000009_lu4_item_stats.sql … 20261212000018_*.sql
#   migrations/20261212000019_catalog_import_reconcile.sql   (после импорта пакета)
#   0001_lu4_catalog.sql                                    (пакет lu4db-parser)
#
# Порядок: миграции → пакет каталога → сверка 19. Каждая в своей транзакции (-1), повторный
# прогон пропускает уже применённое по таблице public.applied_migrations. BEFORE — снимок базы
# (selfhost/server/backup-now.sh) и проверка, что он раскатывается.
set -eu

DB_CTR="${DB_CTR:-supabase-db}"
DB_USER="${DB_USER:-supabase_admin}"
STAGE="${1:?usage: apply-catalog.sh <stage-dir>}"

q() { docker exec "$DB_CTR" psql -U "$DB_USER" -d postgres -Atc "$1"; }
run() { docker exec -i "$DB_CTR" psql -U "$DB_USER" -d postgres -1 -q -v ON_ERROR_STOP=1 -f -; }

q "create table if not exists public.applied_migrations(name text primary key, applied_at timestamptz not null default now())" >/dev/null

apply_file() {
  name="$1"; file="$2"
  if [ "$(q "select 1 from public.applied_migrations where name = '$name'")" = "1" ]; then
    echo "пропуск  $name (уже применена)"
    return 0
  fi
  echo "применяю $name"
  run < "$file"
  q "insert into public.applied_migrations(name) values ('$name')" >/dev/null
}

[ -d "$STAGE/migrations" ] || { echo "нет $STAGE/migrations" >&2; exit 1; }

for f in "$STAGE"/migrations/*.sql; do
  case "$(basename "$f")" in
    *20261212000019_catalog_import_reconcile.sql) continue ;;   # после пакета
  esac
  apply_file "$(basename "$f")" "$f"
done

if [ -f "$STAGE/0001_lu4_catalog.sql" ]; then
  # пакет генерируется с created-by из другой базы — подставляем реального пользователя этой
  creator="$(q "select id from auth.users order by created_at limit 1")"
  [ -n "$creator" ] || { echo "в auth.users нет ни одного пользователя — импорт нечем привязать" >&2; exit 1; }
  if [ "$(q "select count(*) from public.items where server_id is null")" != "0" ]; then
    echo "пропуск  пакет каталога (items со server_id is null уже есть)"
  else
    echo "импортирую пакет каталога, created_by=$creator"
    sed "s/61c32a74-2bd8-4270-bc2d-3e3e0464c42a/$creator/g" "$STAGE/0001_lu4_catalog.sql" | run
    q "insert into public.applied_migrations(name) values ('0001_lu4_catalog.sql') on conflict do nothing" >/dev/null
  fi
  apply_file "20261212000019_catalog_import_reconcile.sql" "$STAGE/migrations/20261212000019_catalog_import_reconcile.sql"
else
  echo "нет $STAGE/0001_lu4_catalog.sql — каталог не импортирован, сверку 19 не запускаю" >&2
fi

echo "--- проверка ---"
q "select 'games=' || count(*) from public.games"
q "select 'item_categories=' || count(*) from public.item_categories"
q "select 'catalog_items=' || count(*) from public.items where server_id is null"
q "select 'with_grade=' || count(*) from public.items where server_id is null and grade is not null"
q "select 'stats=' || count(*) from public.lu4_item_stats"
q "select 'clan_items=' || count(*) from public.items where server_id is not null"
q "select 'nonstack_over1=' || count(*) from public.items where not stackable and coalesce(dkp_quantity,1) > 1"
q "select 'rare_in_catalog=' || count(*) from public.items where server_id is null and is_rare"
q "select 'servers_game=' || coalesce(string_agg(name || '=' || coalesce(nullif(game,''),'NULL'), ', '), 'нет') from public.servers"
q "select 'new_rpc=' || count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('search_game_catalog','get_item_stats','add_catalog_item_to_server','add_to_waitlist','close_waitlist','transfer_dkp','cancel_dkp_transfer','suggest_dkp_cost')"
q "select 'applied=' || count(*) from public.applied_migrations"
