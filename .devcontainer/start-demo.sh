#!/usr/bin/env bash
# Starts the demo (API + back office at / + till at /pos/) on port 8080 every
# time the codespace starts. Postgres runs in the "db" container. Logs: /tmp/furoo.log
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -d "$ROOT/www/web" ] && [ -f "$ROOT/apps/api/dist/deploy/start.js" ] || bash "$ROOT/.devcontainer/build-demo.sh"
SECRETS="$HOME/.furoo-demo.env"
if [ ! -f "$SECRETS" ]; then
  gen() { node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"; }
  umask 077
  {
    echo "APP_DB_PASSWORD=$(gen)"
    echo "PLATFORM_DB_PASSWORD=$(gen)"
    echo "JWT_ACCESS_SECRET=$(gen)$(gen)"
    echo "PLATFORM_ADMIN_TOKEN=$(gen)$(gen)"
  } > "$SECRETS"
fi
set -a; . "$SECRETS"; set +a
pkill -f "dist/deploy/start.js" 2>/dev/null || true
mkdir -p "$ROOT/var/storage"
cd "$ROOT/apps/api"
env NODE_ENV=production PORT=8080 HOST=0.0.0.0 STATIC_DIR="$ROOT/www" STORAGE_DIR="$ROOT/var/storage" \
  TRUST_PROXY=1 PLATFORM_API_ENABLED=false SEED_DEMO=true DATABASE_SSL=disable DATABASE_POOL_MAX=4 \
  DATABASE_ADMIN_URL=postgres://postgres:postgres@db:5432/furoo \
  nohup node dist/deploy/start.js > /tmp/furoo.log 2>&1 &
echo "[furoo] starting on port 8080 (log: /tmp/furoo.log)"
