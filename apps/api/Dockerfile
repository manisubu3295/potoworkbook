# API and worker image (same image; the worker runs `node apps/api/dist/worker.js`).
# Chromium and Noto fonts (Latin + Tamil) are included for PDFs.
FROM node:20-bookworm-slim AS build
# openssl: Prisma picks its engine by the OpenSSL version, which must match the runtime image
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace packages/core --workspace apps/api --include-workspace-root
COPY packages/core packages/core
COPY apps/api apps/api
RUN npm run build -w packages/core && npm run build -w apps/api

FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-noto-core tini ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production CHROMIUM_PATH=/usr/bin/chromium
WORKDIR /repo
COPY --from=build /repo /repo
RUN useradd -r -u 10002 -m pow && mkdir -p /data/files && chown -R pow /data
USER pow
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --retries=5 CMD node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
# apply pending migrations, then start the API
CMD ["sh", "-c", "cd apps/api && npx prisma migrate deploy && node dist/main.js"]
