#!/bin/sh
# Разовый бэкап перед выкладкой: /opt/l2aes/supabase/selfhost/server/backup-now.sh
# Ничего не меняет в базе — только читает. Кладёт всё в $OUT отдельной папкой,
# чтобы не смешивать с ежедневными копиями из backup.sh.
#
# Что внутри:
#   db.dump          — вся база (custom format), восстанавливается pg_restore
#   schema.sql       — схемы и политики, текстом, для диффа
#   row-counts.txt   — точные count(*) по каждой таблице: этим доказывается,
#                      что после выкладки данные пользователей не пропали
#   db.dump.toc      — список содержимого дампа (дамп не битый)
#   SHA256SUMS       — контрольные суммы всех файлов
set -eu

DB_CTR="${DB_CTR:-supabase-db}"
DB_USER="${DB_USER:-supabase_admin}"
BACKUP_DIR="${BACKUP_DIR:-/opt/l2aes/backups}"
STAMP=$(date +%Y-%m-%d_%H%M%S)
OUT="$BACKUP_DIR/manual-$STAMP"

umask 077
mkdir -p "$OUT"
say() { echo "[$(date -Is)] $*"; }

say "дамп базы в $OUT/db.dump"
docker exec "$DB_CTR" pg_dump -U "$DB_USER" -d postgres -Fc > "$OUT/db.dump.part"
mv "$OUT/db.dump.part" "$OUT/db.dump"

say "схемы и политики текстом"
docker exec "$DB_CTR" pg_dump -U "$DB_USER" -d postgres --schema-only --no-owner \
  | sed 's/\r$//' > "$OUT/schema.sql.part"
mv "$OUT/schema.sql.part" "$OUT/schema.sql"

# точные счётчики, а не оценка планировщика: только так видно «стало меньше строк»
say "точные count(*) по таблицам"
tables=$(docker exec "$DB_CTR" psql -U "$DB_USER" -d postgres -Atc \
  "select n.nspname||'.'||c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','auth') and c.relkind in ('r','p') order by 1")
: > "$OUT/row-counts.txt.part"
for t in $tables; do
  n=$(docker exec "$DB_CTR" psql -U "$DB_USER" -d postgres -Atc "select count(*) from $t")
  printf '%s %s\n' "$n" "$t" >> "$OUT/row-counts.txt.part"
done
mv "$OUT/row-counts.txt.part" "$OUT/row-counts.txt"

say "проверка, что дамп читается"
docker exec -i "$DB_CTR" pg_restore --list < "$OUT/db.dump" > "$OUT/db.dump.toc.part"
mv "$OUT/db.dump.toc.part" "$OUT/db.dump.toc"
[ -s "$OUT/db.dump.toc" ] || { echo "pg_restore --list пустой — дамп битый" >&2; exit 1; }

say "контрольные суммы"
( cd "$OUT" && sha256sum db.dump schema.sql row-counts.txt db.dump.toc > SHA256SUMS )

say "готово: $(du -sh "$OUT" | cut -f1) в $OUT"
echo "OUT=$OUT"
