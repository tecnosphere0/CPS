# ─── Stage 1: Build Stage ──────────────────────────────────────────────────
FROM node:20-slim AS builder

WORKDIR /app

# Install OpenSSL for Prisma CLI and engines
RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

# Copy dependency manifests
COPY backend/package*.json backend/tsconfig.json ./

# Install dependencies
RUN npm install

# Copy Prisma schema and generate Prisma client
COPY backend/prisma ./prisma
RUN npx prisma generate

# Copy source code and build TypeScript
COPY backend/ ./
RUN npm run build

# Prune devDependencies, leaving only production dependencies (including prisma)
RUN npm prune --omit=dev

# ─── Stage 2: Runtime Stage ────────────────────────────────────────────────
FROM node:20-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=5000

# Install OpenSSL (needed by Prisma runtime engine) and curl (for healthcheck)
RUN apt-get update -y && \
    apt-get install -y openssl curl && \
    rm -rf /var/lib/apt/lists/*

# Copy production node_modules from builder stage
COPY --from=builder /app/node_modules ./node_modules
COPY backend/package*.json ./
COPY backend/prisma ./prisma
COPY backend/scripts ./scripts
COPY --from=builder /app/dist ./dist

# Copy entrypoint script from deployment/docker
COPY deployment/docker/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh

# Create uploads directory and set permissions for non-root node user
RUN mkdir -p /app/uploads && chown -R node:node /app

# Switch to non-root user
USER node

EXPOSE 5000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -f http://localhost:5000/health || exit 1

ENTRYPOINT ["./docker-entrypoint.sh"]
