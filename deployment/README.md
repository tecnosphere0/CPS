# CPS Intranet — Deployment Directory

This directory centralizes all deployment, containerization, and infrastructure assets for the CPS Intranet platform.

---

## Directory Structure

```
deployment/
├── README.md                 # This overview document
├── docker/                   # Local container development stack
│   ├── docker-compose.yml    # Compose file for db, backend, and frontend
│   ├── backend.Dockerfile    # Node 20 slim multi-stage image for Express API
│   ├── frontend.Dockerfile   # Nginx Alpine multi-stage image for Vite SPA
│   ├── nginx.conf            # Nginx SPA fallback and security header configuration
│   ├── docker-entrypoint.sh  # Backend entrypoint running Prisma migrations
│   ├── .env.docker.example   # Template for local container environment
│   ├── .env.docker           # (Gitignored) Local container credentials
│   └── DOCKER.md             # Complete Docker developer and operations guide
├── terraform/                # Infrastructure as Code (AWS eu-west-2)
│   ├── envs/                 # Environment configurations
│   │   ├── dev/              # Development environment
│   │   ├── testing/          # Testing environment
│   │   ├── staging/          # Staging environment
│   │   └── production/       # Production environment
│   └── modules/              # Reusable Terraform modules
│       ├── network/          # VPC, Subnets, Route Tables, NAT Gateway
│       ├── rds_postgres/     # PostgreSQL RDS instance, parameter group, subnets
│       ├── secrets/          # AWS Secrets Manager
│       ├── waf/              # AWS WAFv2 WebACL & rate limiting
│       ├── acm/              # AWS Certificate Manager SSL/TLS
│       └── monitoring/       # CloudWatch alarms, metric alarms, SNS topics
└── aws/                      # AWS cloud rollout planning & governance
    └── README.md             # Rollout sequence, open decisions & CPS confirmations
```

---

## Quick Reference Commands

### Docker (Local Development)

Run from repository root using npm convenience scripts:
```powershell
npm run docker:up        # Start db, backend, and frontend in background
npm run docker:down      # Stop and remove all containers
npm run docker:logs      # Follow live container logs
npm run docker:rebuild   # Rebuild images and restart stack
```

Or run directly via Docker Compose:
```powershell
docker compose -f deployment/docker/docker-compose.yml --env-file deployment/docker/.env.docker up -d
```

### Terraform (AWS Infrastructure)

```powershell
# Validate all Terraform environments
npm run tf:validate

# Run manual validation for a specific environment
cd deployment/terraform/envs/dev
terraform fmt -check
terraform init -backend=false
terraform validate
```

For full setup and operational guides, see:
- Docker operations: [`deployment/docker/DOCKER.md`](file:///d:/CPS/cps-intranet/deployment/docker/DOCKER.md)
- AWS rollout decisions: [`deployment/aws/README.md`](file:///d:/CPS/cps-intranet/deployment/aws/README.md)
