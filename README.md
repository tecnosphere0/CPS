# Core Prescribing Solutions (CPS) — CRM & Intranet Platform

Enterprise CRM, Intranet, and Clinical Workforce Management platform for Core Prescribing Solutions (CPS).

---

## Architecture Overview

This project is organized as a unified monorepo managed via npm workspaces:

```
cps-intranet/
├── frontend/               # React 18 + Vite SPA client
├── backend/                # Node.js + Express REST API
├── package.json            # Unified workspace orchestrator
├── .gitignore              # Monorepo-wide ignore rules
└── .env.example            # Environment variables template
```

---

## Prerequisites

- **Node.js:** `v20+` (Tested on `v24.21.0`)
- **npm:** `v10+` (Tested on `v11.19.0`)
- **PostgreSQL / Supabase** instance

---

## Quick Start

### 1. Installation
Install all dependencies across the entire monorepo from the root:
```bash
npm install
```

### 2. Environment Configuration
Copy `.env.example` into both `backend/.env` and `frontend/.env`, filling in the appropriate credentials:
```bash
# Backend configuration
cp .env.example backend/.env

# Frontend configuration
cp .env.example frontend/.env
```

### 3. Development Mode
Run both frontend and backend concurrently:
```bash
npm run dev
```
- **Frontend SPA:** `http://localhost:5173`
- **Backend API:** `http://localhost:5000`
- **Swagger Docs:** `http://localhost:5000/api-docs`

To run either service independently:
```bash
npm run dev:frontend
npm run dev:backend
```

### 4. Production Build
Build both services:
```bash
npm run build
```
Or individually:
```bash
npm run build:frontend
npm run build:backend
```

---

## Project Structure Details

- `frontend/src/pages/`: Role-specific dashboards and portal pages (`super-admin`, `clinician`, `director`, `finance`, `ops_manager`, `training`, `workforce`).
- `backend/controllers/`: Express request handlers for authentication, rota, leave, clients, compliance, and timesheets.
- `backend/integrations/`: Third-party integration engines (HubSpot CRM, Xero Accounting).
- `backend/scripts/`: Operational tools, maintenance tasks, and seed scripts.
