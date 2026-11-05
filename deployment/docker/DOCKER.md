# CPS Intranet — Local Docker Development Guide

This guide explains how to run and maintain the CPS Intranet application stack locally using Docker Compose.

---

## 1. Overview & Architecture

The Docker setup encapsulates the entire CPS Intranet stack into 3 isolated containers:

| Service | Container Name | Image / Base | Internal Port | Host Port | Purpose |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Database** | `cps-postgres-dev` | `postgres:18` | `5432` | **`5433`** | PostgreSQL database with persistence volume |
| **Backend** | `cps-backend-dev` | `node:20-slim` (multi-stage) | `5000` | **`5001`** | Express REST API & Prisma ORM, non-root user |
| **Frontend** | `cps-frontend-dev` | `nginx:alpine` (multi-stage) | `80` | **`8080`** | SPA production build served via Nginx |

### Simultaneous Host & Docker Development

The Docker ports are intentionally shifted to prevent any conflicts with your Windows host dev tools:

| Service | Host Bare-Metal Port | Docker Port | Coexistence |
| :--- | :--- | :--- | :--- |
| **PostgreSQL** | `5432` (`cps-dev`) | `5433` (`cps-dev`) | **No collision** — both can run at the same time |
| **Backend API** | `5000` (`npm run dev:backend`) | `5001` | **No collision** — independent processes |
| **Frontend Web** | `5173` (`npm run dev:frontend`) | `8080` | **No collision** — independent processes |

---

## 2. Prerequisites

1. **Docker Desktop** installed and running on Windows.
2. An environment file named `.env.docker` in the repository root.
   - A template is provided at `.env.docker.example`.
   - Copy the template:
     ```powershell
     Copy-Item .env.docker.example .env.docker
     ```
   - Customize passwords or secrets if necessary. Notice `.env.docker` is gitignored to protect sensitive credentials.

---

## 3. Starting and Stopping

All Docker commands should reference `--env-file .env.docker`:

### Start the Stack (in background)
```powershell
docker compose --env-file .env.docker up -d
```

### Check Container Status and Health
```powershell
docker compose --env-file .env.docker ps
```
All three containers should report `Up (healthy)`.

### View Live Logs
```powershell
# Follow all container logs
docker compose --env-file .env.docker logs -f

# Follow a specific service
docker compose --env-file .env.docker logs -f backend
docker compose --env-file .env.docker logs -f frontend
docker compose --env-file .env.docker logs -f db
```

### Stop the Stack
```powershell
docker compose --env-file .env.docker down
```

### Rebuild After Code or Dependency Changes
```powershell
docker compose --env-file .env.docker up -d --build
```

---

## 4. Endpoints & Access

Once started:
- **Frontend Web UI**: [http://localhost:8080](http://localhost:8080)
- **Backend Health Check**: [http://localhost:5001/health](http://localhost:5001/health) (or `/api/health`)
- **Backend API Root**: `http://localhost:5001/api`
- **PostgreSQL Connection**: `postgresql://postgres:<POSTGRES_PASSWORD>@localhost:5433/cps-dev`

---

## 5. Database Management & Migrations

### Automatic Migrations
The backend container runs `npx prisma migrate deploy` in its entrypoint (`backend/docker-entrypoint.sh`) before launching `node dist/server.js`. Any pending baseline or incremental Prisma migrations are automatically applied on container startup.

### Resetting the Database
To wipe container data and start from a clean state:
```powershell
# 1. Stop containers and destroy named volumes (postgres_data & uploads_data)
docker compose --env-file .env.docker down -v

# 2. Restart stack (creates fresh database and applies migrations)
docker compose --env-file .env.docker up -d
```

### Copying Fresh Data from Windows Host Postgres (5432) to Docker Postgres (5433)

If you have updated data on your Windows host PostgreSQL (`localhost:5432`, `cps-dev`) and want to replicate it into the Docker database (`localhost:5433`):

1. **Dump data from Windows Postgres:**
   ```powershell
   & "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe" -U postgres -h localhost -p 5432 -d cps-dev --no-owner --no-acl -F p -f docker-transfer.sql
   ```

2. **Restore data into Docker Postgres:**
   ```powershell
   $env:PGPASSWORD="<your_docker_postgres_password>"
   & "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -h localhost -p 5433 -d cps-dev -f docker-transfer.sql
   Remove-Item $env:PGPASSWORD
   Remove-Item docker-transfer.sql
   ```

3. **Copy uploaded files into Docker uploads volume:**
   ```powershell
   docker cp backend/uploads/. cps-backend-dev:/app/uploads/
   docker exec -u 0 cps-backend-dev chown -R 1000:1000 /app/uploads
   ```

---

## 6. Security & Development Safeguards

- **Third-Party Integrations**: In `.env.docker`, `DISABLE_INTEGRATIONS=true` prevents any live calls to Xero, HubSpot, or external email providers during local container execution.
- **reCAPTCHA**: `RECAPTCHA_ENABLED=false` disables captcha verification for local development logins.
- **Non-Root Execution**: `backend/Dockerfile` creates and runs as unprivileged user `node` (UID `1000`).
- **No Secrets in Images**: `.dockerignore` files prevent `.env*`, database dumps, certificates, or local node_modules from being copied into container build layers.
- **Secrets Management**: `.env.docker` is excluded via `.gitignore`. Never commit `.env.docker` or production credentials to git.
