# Postgres backups to Cloudflare R2

`db-backup` is a small internal service in both `docker-compose.yml` and
`docker-stack.yml`. It takes a consistent logical backup of the whole `vendua`
database with `pg_dump --format=custom`, uploads it to R2, updates `latest.json`
with the object's checksum, and deletes backups older than the retention window.

Defaults: minute 17 of every sixth UTC hour (`17 */6 * * *`), one backup when the
service starts, 30 days of retention. These are **logical snapshots, not PITR**:
the worst-case data loss is the time since the latest successful backup.

## Setup

1. Create a private R2 bucket for backups, separate from the storefront artifact
   bucket — the edge holds the artifact credentials, and database dumps must not
   share that blast radius.
2. Create an R2 API token with **Object Read & Write** on only that bucket. Note
   the access key id, secret and endpoint `https://<account-id>.r2.cloudflarestorage.com`.
3. Set these in Dokploy's environment and redeploy:

   ```sh
   VENDUA_BACKUP_S3_URI=s3://<backup-bucket>/postgres
   BACKUP_S3_ACCESS_KEY_ID=<key-id>
   BACKUP_S3_SECRET_ACCESS_KEY=<secret>
   BACKUP_S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
   BACKUP_S3_REGION=auto
   ```

   `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY` may be omitted only
   when `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` already belong to a token that
   can write the backup bucket. The service idles with a clear log line while
   `VENDUA_BACKUP_S3_URI` is unset, so existing deployments do not break.

Optional tuning:

| Variable                | Default        | Meaning                                                  |
| ----------------------- | -------------- | -------------------------------------------------------- |
| `BACKUP_CRON`           | `17 */6 * * *` | UTC cron schedule                                        |
| `BACKUP_RETENTION_DAYS` | `30`           | age at which `vendua-*.dump` objects are deleted         |
| `BACKUP_ON_START`       | `1`            | run one backup before starting the scheduler (`0` = off) |

## Object layout

```text
postgres/vendua-20261209T051702Z.dump   # compressed custom-format pg_dump
postgres/latest.json                    # createdAt, key, bytes and sha256
```

A backup object is immutable; only `latest.json` is overwritten.

## Checking backups

Compose:

```sh
docker compose logs --tail=100 db-backup
docker compose exec db-backup /backup.sh      # manual backup
```

Stack:

```sh
docker service logs --tail=100 <stack>_db-backup
container=$(docker ps --filter name=<stack>_db-backup --format '{{.Names}}' | head -1)
docker exec "$container" /backup.sh           # manual backup
```

Every successful run logs the object URI, byte count, sha256 and number pruned.
For an external check, read `latest.json` from the bucket and alert when its
`createdAt` is older than the schedule plus slack (for the default, 7 hours).

## Restore drill

Never restore over production. Restore into a throwaway database first, and on a
new Postgres cluster create the application role before `pg_restore` because a
database dump does not include cluster roles:

```sh
aws --endpoint-url https://<account-id>.r2.cloudflarestorage.com \
  s3 cp s3://<backup-bucket>/postgres/<backup>.dump ./backup.dump

psql -U vendua -d postgres -c "CREATE ROLE vendua_app LOGIN PASSWORD '<new-password>'"
createdb -U vendua vendua_restore
pg_restore -U vendua -d vendua_restore ./backup.dump
```

Then compare row counts and critical invariants against production (tenants,
orders, carts and the migration tables), and only plan a cutover after the
restored copy boots Core and passes a checkout smoke test. Rehearse this restore
at least quarterly.
