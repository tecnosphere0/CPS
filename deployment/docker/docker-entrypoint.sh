#!/bin/sh
set -e

echo "[DOCKER ENTRYPOINT] Checking database connection..."
until npx prisma migrate status > /dev/null 2>&1; do
  echo "[DOCKER ENTRYPOINT] Waiting for database to be ready for migrations..."
  sleep 2
done

echo "[DOCKER ENTRYPOINT] Applying database migrations and email backfill with npm run db:deploy..."
npm run db:deploy

echo "[DOCKER ENTRYPOINT] Starting backend server..."
exec node dist/server.js
