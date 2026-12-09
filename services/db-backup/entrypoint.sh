#!/bin/sh
set -eu

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

if [ -z "${VENDUA_BACKUP_S3_URI:-}" ]; then
  log 'VENDUA_BACKUP_S3_URI is unset; automated Postgres backups are disabled'
  exec tail -f /dev/null
fi

schedule=${BACKUP_CRON:-17 */6 * * *}
set -f
set -- $schedule
if [ "$#" -ne 5 ]; then
  log "ERROR: BACKUP_CRON must be five UTC cron fields, got: $schedule"
  exit 1
fi

# Cron starts jobs with a sparse environment; export -p writes this container's
# configuration in shell-quoted form for the job to source.
export -p >/etc/vendua-backup.env
chmod 600 /etc/vendua-backup.env
printf '%s . /etc/vendua-backup.env; /backup.sh >>/proc/1/fd/1 2>&1\n' "$schedule" >/etc/crontabs/root
chmod 600 /etc/crontabs/root

if [ "${BACKUP_ON_START:-1}" != 0 ]; then
  log 'running the startup backup'
  /usr/local/bin/backup.sh
fi

log "backup scheduler running (UTC): $schedule"
exec crond -f -l 8
