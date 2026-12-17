#!/bin/sh
# Восстановление базы из дампа backup-now.sh / backup.sh.
#
#   restore-db.sh /path/db.dump            # только проверка: поднимет копию в базу verify_restore
#   restore-db.sh --apply /path/db.dump    # боевое восстановление в postgres
#
# Боевое восстановление сначала само снимает текущую базу в
# /opt/l2aes/backups/pre-restore-*.dump — без этого скрипт отказывается работать.
set -eu

DB_CTR="${DB_CTR:-supabase-db}"
DB_USER="${DB_USER:-supabase_admin}"
BACKUP_DIR="${BACKUP_DIR:-/opt/l2aes/backups}"
APPLY=0
DUMP="${1:-}"
[ "$DUMP" = "--apply" ] && { APPLY=1; DUMP="${2:-}"; }
[ -n "$DUMP" ] || { echo "usage: restore-db.sh [--apply] <db.dump>" >&2; exit 2; }
[ -f "$DUMP" ] || { echo "нет файла $DUMP" >&2; exit 1; }

docker exec -i "$DB_CTR" pg_restore --list < "$DUMP" > /dev/null || {
  echo "дамп не читается, восстанавливаться не буду" >&2; exit 1; }

if [ "$APPLY" -eq 0 ]; then
  echo "проверочная раскатка в базу verify_restore (боевая не тронута)"
  docker exec "$DB_CTR" psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
    -c "drop database if exists verify_restore" -c "create database verify_restore"
  # дамп идёт в stdin контейнера: pg_restore читает его прямо оттуда
  docker exec -i "$DB_CTR" pg_restore -U "$DB_USER" -d verify_restore --no-owner < "$DUMP"
  echo "--- сверка строк ---"
  for t in auth.users public.members public.servers public.items public.dkp_transactions; do
    a=$(docker exec "$DB_CTR" psql -U "$DB_USER" -d postgres -Atc "select count(*) from $t" 2>/dev/null || echo "-")
    b=$(docker exec "$DB_CTR" psql -U "$DB_USER" -d verify_restore -Atc "select count(*) from $t" 2>/dev/null || echo "-")
    printf '%-28s боевая=%s дамп=%s\n' "$t" "$a" "$b"
  done
  docker exec "$DB_CTR" psql -U "$DB_USER" -d postgres -c "drop database verify_restore"
  echo "проверка пройдена; для боевой раскатки: $0 --apply $DUMP"
  exit 0
fi

mkdir -p "$BACKUP_DIR"
SAFE="$BACKUP_DIR/pre-restore-$(date +%Y-%m-%d_%H%M%S).dump"
echo "страховочный дамп текущей базы: $SAFE"
docker exec "$DB_CTR" pg_dump -U "$DB_USER" -d postgres -Fc > "$SAFE.part"
mv "$SAFE.part" "$SAFE"
[ -s "$SAFE" ] || { echo "страховочный дамп пуст — останавливаюсь" >&2; exit 1; }

echo "восстанавливаю боевую базу postgres"
docker exec "$DB_CTR" psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "alter database postgres disable transaction" >/dev/null 2>&1 || true
# обрываем чужие соединения, иначе DROP DATABASE не пройдёт
docker exec "$DB_CTR" psql -U "$DB_USER" -d postgres -c \
  "select pg_terminate_backend(pid) from pg_stat_activity
    where datname='postgres' and pid <> pg_backend_pid() and usename <> '$DB_USER'" >/dev/null
docker exec -i "$DB_CTR" pg_restore -U "$DB_USER" -d postgres --clean --if-exists --no-owner < "$DUMP" \
  || { echo "pg_restore вернул ошибку — откат: $SAFE" >&2; exit 1; }
echo "готово. откат, если что-то не так: restore-db.sh --apply $SAFE"
