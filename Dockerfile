FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
RUN corepack enable && corepack prepare pnpm@10.18.3 --activate
COPY package.json pnpm-lock.yaml ./
COPY prisma/schema.prisma ./prisma/schema.prisma
# Keep dependency extraction from exhausting RAM on the small Lightsail host.
RUN NODE_OPTIONS="--max-old-space-size=256" pnpm install --frozen-lockfile \
    --network-concurrency=1 --child-concurrency=1
COPY tsconfig*.json ./
COPY src ./src
COPY public ./public
COPY seed ./seed
COPY scripts ./scripts
RUN pnpm db:generate && NODE_OPTIONS="--max-old-space-size=1024" pnpm build

FROM build AS tools
USER node
CMD ["pnpm", "exec", "tsx", "scripts/migrate-postgres-to-mongo.ts"]

FROM build AS production-deps
RUN pnpm prune --prod

FROM base AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 STRIP_CACHE_DIR=/tmp/fidelity-assets ASSET_STORAGE=database
COPY --from=production-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/dist-seed ./dist-seed
COPY --from=build --chown=node:node /app/public ./public
USER 1000:1000
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz',{signal:AbortSignal.timeout(4000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
