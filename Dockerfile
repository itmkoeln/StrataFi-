# syntax=docker/dockerfile:1.7

# =============================================================================
# Stage 1: Build Frontend (Vite React SPA) & Hardwired Backend Bundle (esbuild)
# =============================================================================
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY tsconfig.json vite.config.ts index.html server.ts version.json docker-compose.yml portainer-stack.yml Dockerfile CHANGELOG.md THIRD_PARTY_NOTICES.md README.md ./
COPY .github/workflows ./.github/workflows
COPY src ./src
COPY server ./server
COPY scripts ./scripts

# Hardwired 3-Level Anti-Regression, Anti-Stub & Anti-Mockup Audit Gate
RUN npm run audit:3level && npm run build && npm run build:server

# =============================================================================
# Stage 2: Minimal Production Container (Non-Root, Zero DevDependencies)
# =============================================================================
FROM node:22-alpine AS runtime
WORKDIR /app

# Install IANA timezone data for accurate server-side maintenance window schedules
RUN apk add --no-cache tzdata

COPY package.json version.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

# Copy compiled frontend & server daemon bundle
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server

# Copy read-only deployment manifests & compliance docs for the in-app inspector
COPY Dockerfile docker-compose.yml portainer-stack.yml .dockerignore .env.example CHANGELOG.md THIRD_PARTY_NOTICES.md README.md ./
COPY .github/workflows/controller-docker.yml ./.github/workflows/controller-docker.yml
COPY .github/workflows/controller-windows.yml ./.github/workflows/controller-windows.yml

# Prepare persistent controller data directory owned by non-root node user
RUN mkdir -p /app/data/backups && chown -R node:node /app/data && chmod 750 /app/data

ENV NODE_ENV=production \
    STRATAFI_DOCKER=1 \
    STRATAFI_HOST=0.0.0.0 \
    STRATAFI_PORT=3000 \
    STRATAFI_DATA_DIR=/app/data \
    TZ=Europe/Berlin

USER node

EXPOSE 3000
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${STRATAFI_PORT:-3000}/api/health || exit 1

CMD ["node", "dist-server/server.mjs"]
