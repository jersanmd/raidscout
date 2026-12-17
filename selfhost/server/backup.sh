#!/bin/sh
# Backups of the self-hosted DKP site, run daily by cron (/etc/cron.d/dkp-backup):
#   - the database: pg_dump in custom format, kept 14 days;
#   - uploaded files (check-in screenshots): once a week (Sunday), the last 2 kept.
# Backups live on the same server, in BACKUP_DIR: download them now and then
# (scp root@<server>:/opt/l2aes/backups/db-*.dump .), a dead disk takes both.
#
# Restore the database into a fresh instance:
#   docker exec -i supabase-db pg_restore -U supabase_admin -d postgres --clean --if-exists < db-YYYY-MM-DD.dump
set -eu

PROJECT_DIR="${PROJECT_DIR:-/opt/l2aes/supabase}"
BACKUP_DIR="${BACKUP_DIR:-/opt/l2aes/backups}"
DAY=$(date +%F)

umask 077
mkdir -p "$BACKUP_DIR"

# Database
docker exec supabase-db pg_dump -U supabase_admin -d postgres -Fc > "$BACKUP_DIR/db-$DAY.dump.part"
mv "$BACKUP_DIR/db-$DAY.dump.part" "$BACKUP_DIR/db-$DAY.dump"
find "$BACKUP_DIR" -name 'db-*.dump' -mtime +14 -delete

# Uploaded files, weekly
if [ "$(date +%u)" = 7 ] || [ ! -e "$BACKUP_DIR/storage-latest" ]; then
  tar -C "$PROJECT_DIR/volumes" -czf "$BACKUP_DIR/storage-$DAY.tar.gz.part" storage
  mv "$BACKUP_DIR/storage-$DAY.tar.gz.part" "$BACKUP_DIR/storage-$DAY.tar.gz"
  ln -sfn "storage-$DAY.tar.gz" "$BACKUP_DIR/storage-latest"
  ls -1t "$BACKUP_DIR"/storage-*.tar.gz | tail -n +3 | xargs -r rm -f
fi

echo "$(date -Is) backup ok: $(du -sh "$BACKUP_DIR" | cut -f1) in $BACKUP_DIR"
