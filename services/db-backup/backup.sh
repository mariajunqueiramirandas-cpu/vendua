#!/bin/sh
# One consistent logical Postgres backup, uploaded to the configured S3/R2 prefix.
set -eu

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
fail() {
  log "ERROR: $*"
  exit 1
}

[ -n "${VENDUA_BACKUP_S3_URI:-}" ] || fail 'VENDUA_BACKUP_S3_URI is unset'
if [ -z "${BACKUP_DATABASE_URL:-}" ]; then
  [ -n "${PGHOST:-}" ] || fail 'BACKUP_DATABASE_URL or PGHOST is unset'
  [ -n "${PGUSER:-}" ] || fail 'BACKUP_DATABASE_URL or PGUSER is unset'
  [ -n "${PGDATABASE:-}" ] || fail 'BACKUP_DATABASE_URL or PGDATABASE is unset'
fi

case $VENDUA_BACKUP_S3_URI in
  s3://*/*) ;;
  s3://*) ;;
  *) fail 'VENDUA_BACKUP_S3_URI must be an s3://bucket[/prefix] uri' ;;
esac

access_key=${BACKUP_S3_ACCESS_KEY_ID:-${S3_ACCESS_KEY_ID:-}}
secret_key=${BACKUP_S3_SECRET_ACCESS_KEY:-${S3_SECRET_ACCESS_KEY:-}}
endpoint=${BACKUP_S3_ENDPOINT:-${S3_ENDPOINT:-}}
region=${BACKUP_S3_REGION:-${S3_REGION:-auto}}
retention_days=${BACKUP_RETENTION_DAYS:-30}

[ -n "$access_key" ] || fail 'BACKUP_S3_ACCESS_KEY_ID (or S3_ACCESS_KEY_ID) is unset'
[ -n "$secret_key" ] || fail 'BACKUP_S3_SECRET_ACCESS_KEY (or S3_SECRET_ACCESS_KEY) is unset'
case $retention_days in
  '' | *[!0-9]*) fail 'BACKUP_RETENTION_DAYS must be a positive integer' ;;
esac
[ "$retention_days" -gt 0 ] || fail 'BACKUP_RETENTION_DAYS must be a positive integer'

export AWS_ACCESS_KEY_ID=$access_key
export AWS_SECRET_ACCESS_KEY=$secret_key
export AWS_DEFAULT_REGION=$region
export AWS_REGION=$region
# aws-cli v2 otherwise sends CRC64NVME chunks some S3-compatible stores reject.
export AWS_REQUEST_CHECKSUM_CALCULATION=${AWS_REQUEST_CHECKSUM_CALCULATION:-when_required}
export AWS_RESPONSE_CHECKSUM_VALIDATION=${AWS_RESPONSE_CHECKSUM_VALIDATION:-when_required}

awscli() {
  if [ -n "$endpoint" ]; then
    aws --endpoint-url "$endpoint" "$@"
  else
    aws "$@"
  fi
}

path=${VENDUA_BACKUP_S3_URI#s3://}
path=${path%/}
bucket=${path%%/*}
case $path in
  */*) prefix=${path#*/} ;;
  *) prefix= ;;
esac
[ -n "$bucket" ] || fail 'VENDUA_BACKUP_S3_URI has no bucket'

lock=/tmp/vendua-db-backup.lock
# flock dies with the process; a stale lock file must never skip backups.
exec 9>"$lock"
if ! flock -n 9; then
  log 'backup already running; skipping this trigger'
  exit 0
fi
tmp=$(mktemp /tmp/vendua-backup.XXXXXX)
meta=$(mktemp /tmp/vendua-backup-meta.XXXXXX)
keys_file=$(mktemp /tmp/vendua-backup-keys.XXXXXX)
listing=$(mktemp /tmp/vendua-backup-listing.XXXXXX)
cleanup() {
  rm -f "$tmp" "$meta" "$keys_file" "$listing"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

started=$(date -u +%Y%m%dT%H%M%SZ)
name="vendua-$started.dump"
key="${prefix:+$prefix/}$name"

log "dumping postgres to $name"
if [ -n "${BACKUP_DATABASE_URL:-}" ]; then
  pg_dump \
    --dbname="$BACKUP_DATABASE_URL" \
    --format=custom \
    --compress=6 \
    --file="$tmp" || fail 'pg_dump failed'
else
  pg_dump \
    --host="$PGHOST" \
    --username="$PGUSER" \
    --dbname="$PGDATABASE" \
    --format=custom \
    --compress=6 \
    --file="$tmp" || fail 'pg_dump failed'
fi

bytes=$(wc -c <"$tmp" | tr -d ' ')
[ "$bytes" -gt 0 ] || fail 'pg_dump produced an empty backup'
sha256=$(sha256sum "$tmp" | awk '{print $1}')

log "uploading s3://$bucket/$key ($bytes bytes)"
awscli s3 cp "$tmp" "s3://$bucket/$key" --only-show-errors || fail 'backup upload failed'

created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
printf '{"createdAt":"%s","key":"%s","bytes":%s,"sha256":"%s"}\n' \
  "$created_at" "$key" "$bytes" "$sha256" >"$meta"
awscli s3 cp "$meta" "s3://$bucket/${prefix:+$prefix/}latest.json" \
  --content-type application/json --only-show-errors || fail 'latest.json upload failed'

cutoff_epoch=$(( $(date -u +%s) - retention_days * 86400 ))
cutoff=$(date -u -d "@$cutoff_epoch" +%Y%m%dT%H%M%SZ | tr -d 'TZ')
list_prefix=${prefix:+$prefix/}
awscli s3api list-objects-v2 \
  --bucket "$bucket" \
  --prefix "$list_prefix" \
  --output json >"$listing" || fail 'listing old backups failed'
jq -r '.Contents[]?.Key' <"$listing" >"$keys_file" || fail 'reading old backups failed'

deleted=0
while IFS= read -r old_key; do
  relative_key=${old_key#"$list_prefix"}
  case $relative_key in
    */*) continue ;;
  esac
  base=${relative_key##*/}
  case $base in
    vendua-*.dump) ;;
    *) continue ;;
  esac
  stamp=${base#vendua-}
  stamp=${stamp%.dump}
  echo "$stamp" | grep -Eq '^[0-9]{8}T[0-9]{6}Z$' || continue
  stamp_num=$(printf '%s' "$stamp" | tr -d 'TZ')
  if [ "$stamp_num" -lt "$cutoff" ]; then
    awscli s3api delete-object --bucket "$bucket" --key "$old_key" || fail "failed to delete $old_key"
    deleted=$((deleted + 1))
  fi
done <"$keys_file"

log "backup complete: s3://$bucket/$key sha256=$sha256 bytes=$bytes pruned=$deleted"
