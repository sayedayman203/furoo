#!/usr/bin/env bash
# Builds the production bundle once when the codespace is created.
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_OPTIONS=--max-old-space-size=1536
npm ci --no-audit --no-fund
npm run build -w @mbr/shared
npm run build -w @mbr/api
(cd apps/web && npx vite build --outDir ../../www/web --emptyOutDir)
(cd apps/pos && POS_BASE=/pos/ npx vite build --outDir ../../www/pos --emptyOutDir)
echo "[furoo] build done"
