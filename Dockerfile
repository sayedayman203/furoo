# Furoo / فروع — one container: NestJS API + back office (/) + till PWA (/pos/).
# Used by render.yaml (Render free web service); works on any Docker host.

# ---- build ------------------------------------------------------------------
FROM node:24-slim AS build
WORKDIR /app
ENV NODE_OPTIONS=--max-old-space-size=1536
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/pos/package.json apps/pos/
# embedded-postgres (tests only) is skipped at runtime anyway; ignore its binaries.
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build -w @mbr/shared \
 && npm run build -w @mbr/api \
 && (cd apps/web && npx vite build --outDir /app/www/web --emptyOutDir) \
 && (cd apps/pos && POS_BASE=/pos/ npx vite build --outDir /app/www/pos --emptyOutDir) \
 && npm prune --omit=dev --no-audit --no-fund

# ---- run --------------------------------------------------------------------
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    STATIC_DIR=/app/www \
    STORAGE_DIR=/app/var/storage \
    TRUST_PROXY=1 \
    PLATFORM_API_ENABLED=false \
    DATABASE_SSL=require \
    DATABASE_POOL_MAX=4 \
    NODE_OPTIONS=--max-old-space-size=320
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/api/package.json ./apps/api/
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/migrations ./apps/api/migrations
COPY --from=build /app/apps/api/assets ./apps/api/assets
COPY --from=build /app/www ./www
RUN mkdir -p /app/var/storage && chown -R node:node /app/var
USER node
WORKDIR /app/apps/api
EXPOSE 10000
CMD ["node", "dist/deploy/start.js"]
