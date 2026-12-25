#!/usr/bin/env sh
# Nightly encrypted PostgreSQL backup shipped off-box (FR-NFR-13, SRS 11.4).
# Run from cron on the host: 30 1 * * * /opt/fnv/deploy/backup.sh
# Requires: deploy/.env with PG_*, BACKUP_PASSPHRASE, S3_* (off-box bucket in a different location).
set -eu

cd "$(dirname "$0")"
. ./.env

STAMP="$(date +%Y%m%d-%H%M%S)"
ARTIFACT="fnv-pg-${STAMP}.sql.gz.enc"

docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U "${PG_USER}" "${PG_DB}" \
  | gzip \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE \
  > "/tmp/${ARTIFACT}"

# Ship off-box (S3-compatible bucket in a different location), then verify checksum remotely.
mc alias set offbox "${S3_ENDPOINT}" "${S3_ACCESS_KEY}" "${S3_SECRET_KEY}" >/dev/null
mc cp "/tmp/${ARTIFACT}" "offbox/${S3_BACKUP_BUCKET}/pg/${ARTIFACT}"
LOCAL_SUM="$(shasum -a 256 "/tmp/${ARTIFACT}" | cut -d' ' -f1)"
REMOTE_SUM="$(mc cat "offbox/${S3_BACKUP_BUCKET}/pg/${ARTIFACT}" | shasum -a 256 | cut -d' ' -f1)"
rm -f "/tmp/${ARTIFACT}"

if [ "${LOCAL_SUM}" != "${REMOTE_SUM}" ]; then
  echo "backup checksum mismatch for ${ARTIFACT}" >&2
  exit 1
fi

# Retention: 30 daily, 12 monthly (SRS 11.4) — pruning handled by bucket lifecycle rules.
echo "backup ok: ${ARTIFACT} (${LOCAL_SUM})"
