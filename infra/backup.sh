#!/bin/sh
# Daily backup: database (custom-format dump) and the stored files, kept BACKUP_KEEP_DAYS days (default 30).
# Restore the database:  pg_restore -h postgres -U "$PGUSER" -d "$PGDATABASE" --clean --if-exists /backups/db-YYYY-MM-DD.dump
# Restore the files:     tar -xzf /backups/files-YYYY-MM-DD.tar.gz -C /data/files
set -eu
DAY=$(date +%F)
KEEP=${BACKUP_KEEP_DAYS:-30}
mkdir -p /backups
pg_dump -h postgres -U "${PGUSER:-pow}" -d "${PGDATABASE:-pow}" -Fc -f "/backups/db-$DAY.dump.part"
mv "/backups/db-$DAY.dump.part" "/backups/db-$DAY.dump"
if [ -d /data/files ] && [ "$(ls -A /data/files 2>/dev/null)" ]; then
  tar -czf "/backups/files-$DAY.tar.gz.part" -C /data/files . && mv "/backups/files-$DAY.tar.gz.part" "/backups/files-$DAY.tar.gz"
fi
find /backups -name 'db-*.dump' -mtime +"$KEEP" -delete
find /backups -name 'files-*.tar.gz' -mtime +"$KEEP" -delete
echo "$(date -Iseconds) backup done: db-$DAY.dump"
