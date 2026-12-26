#!/usr/bin/env bash
# Empty database + empty workstations, keep PKI/keys. usage: bash reset.sh
set -euo pipefail
cd "$(dirname "$0")"; HERE="$(pwd -W 2>/dev/null || pwd)"; REPO="$(cd ../.. && (pwd -W 2>/dev/null || pwd))"
rm -rf ws
docker exec dev-postgres-1 psql -q -U nfclab -d postgres -c 'DROP DATABASE IF EXISTS load_test WITH (FORCE)' -c 'CREATE DATABASE load_test'
export DATABASE_URL=postgres://nfclab:nfclab-dev@127.0.0.1:15432/load_test
(cd "$REPO/server" && node "$HERE/server/dist/infra/database/migrate-cli.js" up)
printf 'load-test-pass-1' | node server/dist/identity/create-admin-cli.js --username load --display-name load
docker exec load-test-mosquitto rm -f /mosquitto/data/mosquitto.db; docker kill load-test-mosquitto >/dev/null; docker start load-test-mosquitto >/dev/null  # forget retained snapshots of old keys
