#!/usr/bin/env bash
# One-time setup. Everything lands in this directory except database load_test and container load-test-mosquitto.
# usage: bash setup.sh      (Git Bash; dev-postgres-1 must be running)
set -euo pipefail
cd "$(dirname "$0")"; HERE="$(pwd -W 2>/dev/null || pwd)"; REPO="$(cd ../.. && (pwd -W 2>/dev/null || pwd))"
# server built from the current sources, outside the repo
cat > tsconfig.json <<T
{ "extends": "$REPO/server/tsconfig.build.json",
  "compilerOptions": { "rootDir": "$REPO/server/src", "outDir": "$HERE/server/dist", "typeRoots": ["$REPO/server/node_modules/@types"] },
  "include": ["$REPO/server/src"], "exclude": ["$REPO/server/src/**/*.spec.ts"] }
T
node "$REPO/server/node_modules/typescript/bin/tsc" -p tsconfig.json
node -e "const fs=require('fs');if(!fs.existsSync('server/node_modules'))fs.symlinkSync(process.argv[1],'server/node_modules','junction')" "$REPO/server/node_modules"
# own PKI: same script as deploy/dev, run on a copy
mkdir -p pki mosq out; cp "$REPO/deploy/dev/gen-dev-certs.sh" pki/; # Python 3.13 (this host) refuses a CA without keyUsage; the workstation (Python 3.10) does not check
sed -i 's/-days 3650 -subj/-days 3650 -addext keyUsage=critical,keyCertSign,cRLSign -subj/' pki/gen-dev-certs.sh; bash pki/gen-dev-certs.sh
cp "$REPO/deploy/dev/mosquitto/"*.conf mosq/
printf "\nuser ws-dev-01\ntopic read lab/workstation/+/snapshot\n" >> mosq/acl.conf  # the observer of scale.js
docker exec dev-postgres-1 psql -U nfclab -d postgres -c 'CREATE DATABASE load_test'
export KEYS_DIR="$HERE/keys" DATABASE_URL=postgres://nfclab:nfclab-dev@127.0.0.1:15432/load_test
mkdir -p keys; node server/dist/shared/crypto/keys-cli.js
(cd "$REPO/server" && node "$HERE/server/dist/infra/database/migrate-cli.js" up)
printf 'load-test-pass-1' | node server/dist/identity/create-admin-cli.js --username load --display-name load
MSYS_NO_PATHCONV=1 docker run -d --name load-test-mosquitto -p 127.0.0.1:18883:8883 \
  -v "$HERE/mosq/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" -v "$HERE/mosq/acl.conf:/mosquitto/config/acl.conf:ro" \
  -v "$HERE/pki/certs:/mosquitto/certs:ro" eclipse-mosquitto:2.0.18-openssl
