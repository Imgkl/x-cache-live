#!/usr/bin/env bash
# Fresh end-to-end run: mock providers + the built server on a temp DATA_DIR, then scripts/e2e-mock.mjs.
set -euo pipefail
cd "$(dirname "$0")/.."
DATA=${DATA_DIR:-/tmp/xc-e2e}; PORT=${PORT:-8080}; MPORT=${MOCK_PORT:-9990}; M=http://127.0.0.1:$MPORT
# stop only what this script starts: matching by name would also kill a live X-Cache on the same machine
up() { node -e 'const t=Date.now();(async()=>{for(;;){try{if((await fetch(process.argv[1],process.argv[2]?{method:"POST",headers:{"content-type":"application/json"},body:process.argv[2]}:{})).ok)return}catch{}if(Date.now()-t>60000){console.error("not up: "+process.argv[1]);process.exit(1)}await new Promise(r=>setTimeout(r,300))}})()' "$@"; }
PIDS=(); trap 'kill "${PIDS[@]}" 2>/dev/null || true' EXIT
rm -rf "$DATA"
node_modules/.bin/tsx mocks/run.ts --port $MPORT > /tmp/xc-mocks.log 2>&1 &
PIDS+=($!)
up $M/__control '{}'
SAMPLE=$(node_modules/.bin/tsx mocks/sample.ts)
DATA_DIR=$DATA SEED_DIR=$SAMPLE CONFIG_DIR=mocks/config PORT=$PORT HOST=127.0.0.1 DISABLE_SCHEDULER=1 DISABLE_LOGIN=1 X_API_BASE=$M X_AUTH_BASE=$M OPENAI_BASE=$M GEMINI_BASE=$M TYPESAFE_BASE=$M PBS_BASE=$M \
  RETRY_BASE_MS=100 node server/dist/index.js > /tmp/xc-app.log 2>&1 &
PIDS+=($!)
up http://127.0.0.1:$PORT/api/health
APP=http://127.0.0.1:$PORT MOCK=$M DATA_DIR=$DATA node scripts/e2e-mock.mjs
