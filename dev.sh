#!/usr/bin/env bash
# Start both services: MPT engine + web UI (:3000).
# The engine port is read from web/.env.local (set by setup.sh).
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d engine ] || [ ! -d web/node_modules ]; then
  echo "Run ./setup.sh first"; exit 1
fi

MPT_API_URL=$(grep '^MPT_API_URL=' web/.env.local 2>/dev/null | cut -d= -f2 || true)
ENGINE_URL="${MPT_API_URL:-http://127.0.0.1:8081}"
ENGINE_PORT="${ENGINE_URL##*:}"

cleanup() {
  echo; echo "==> Stopping services"
  kill $(jobs -p) 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "==> Starting MPT engine on :${ENGINE_PORT} (logs: /tmp/mpt-engine.log)"
(cd engine && uv run python main.py) >/tmp/mpt-engine.log 2>&1 &

echo "==> Starting web UI on :${WEB_PORT:-3000}"
if command -v pnpm >/dev/null 2>&1; then
  (cd web && exec pnpm exec next dev -p "${WEB_PORT:-3000}") &
else
  (cd web && exec npx next dev -p "${WEB_PORT:-3000}") &
fi

if command -v open >/dev/null; then
  (sleep 6 && open http://localhost:3000) &
fi

wait -n 2>/dev/null || wait
echo "A service exited — see logs above. Stopping all."
