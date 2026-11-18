# CPS Intranet — AWS Infrastructure & Rollout Plan

This document outlines architectural decisions, operational prerequisites, and rollout procedures for deploying the CPS Intranet onto AWS in the London region (`eu-west-2`).

---

## 1. Scope & Status

Terraform infrastructure modules (`network`, `rds_postgres`, `secrets`, `waf`, `acm`, `monitoring`) are defined in `deployment/terraform/`. 

Before conducting the initial production deployment (`terraform apply`), several architectural decisions and account setup steps must be confirmed with the CPS governance team.

---

## 2. Open Decisions & Confirmations (CPS Sign-Off Required)

### 2.1 AWS Secrets Manager vs Parameter Store
- **Current Architecture**: Terraform module `secrets` provisions AWS Secrets Manager secret `cps-intranet/<env>/app-secrets`.
- **Items to Populate**:
  - `DATABASE_URL`: Production RDS PostgreSQL connection string with SSL (`sslmode=require`).
  - `JWT_SECRET`: High-entropy 256-bit random cryptographic secret.
  - `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET`: Production CPS Xero App credentials.
  - `HUBSPOT_ACCESS_TOKEN`: Production CPS HubSpot Private App token.
  - `SMTP_USER`, `SMTP_PASS`: Transactional email service credentials (e.g. AWS SES or SendGrid).
  - `RECAPTCHA_SECRET_KEY`: Production Google reCAPTCHA v2/v3 enterprise key.
- **Action Required**: Confirm who has administrative access to populate these values in AWS Secrets Manager upon secret creation.

### 2.2 Application Hosting Decision (ECS Fargate vs App Runner vs EKS)
- **Proposed Default**: **AWS ECS with Fargate** behind an Application Load Balancer (ALB).
  - Multi-AZ task placement (minimum 2 backend replicas, 2 frontend replicas).
  - Non-root container execution matching `deployment/docker/*.Dockerfile`.
  - Native integration with AWS Secrets Manager (`secrets` task definition block).
- **Alternative**: AWS App Runner (lower operational overhead, but less custom VPC routing flexibility).
- **Action Required**: CPS to confirm ECS Fargate as the target container platform.

### 2.3 File Uploads & Object Storage (S3 vs Volume)
- **Current State**: Local development utilizes Docker volume `cps_uploads_data` mapped to `/app/uploads` via `storageService.ts`.
- **AWS Target**: Amazon S3 bucket with server-side encryption (`aws:kms`), bucket versioning, and private access via VPC Gateway Endpoint or CloudFront signed URLs.
- **Action Required**: Activate S3 driver branch in `backend/services/storageService.ts` when migrating to AWS.

### 2.4 Caching & Session Storage (Redis / ElastiCache)
- **Current State**: In-memory rate limiting and token invalidation.
- **AWS Target**: Amazon ElastiCache for Redis (Cluster mode disabled, Multi-AZ) for shared session store across auto-scaled ECS backend tasks.
- **Action Required**: Determine whether Redis is required for initial MVP launch or Phase 2 scaling.

### 2.5 Security, Governance & Compliance
- **KMS Customer Managed Keys (CMK)**: Confirm whether RDS, S3, and Secrets Manager require a CPS-managed CMK or AWS-managed keys (`aws/rds`, `aws/secretsmanager`).
- **AWS CloudTrail & GuardDuty**: Verify organizational CloudTrail logging is enabled across `eu-west-2` with log file validation.
- **WAF Ruleset**: Confirm IP rate-limiting threshold (currently 2,000 requests per 5 minutes in `deployment/terraform/modules/waf/main.tf`).

---

## 3. Recommended AWS Rollout Order

When provisioning to AWS for the first time:

1. **Phase 1: AWS Organization & IAM Setup**
   - Create IAM deployment role with scoped least-privilege permissions.
   - Configure S3 bucket for Terraform remote state locking (`cps-terraform-state-*` + DynamoDB `cps-terraform-locks`).

2. **Phase 2: Network & Security Foundation (Terraform)**
   - Apply `deployment/terraform/envs/dev` network module (VPC, private/public subnets, NAT Gateway).
   - Apply Secrets Manager module; populate initial secrets.

3. **Phase 3: Database Provisioning & Baseline Migration**
   - Apply RDS PostgreSQL module (Multi-AZ, encrypted storage, private DB subnet).
   - Run `npm run db:deploy` (prisma migrate deploy + email hash backfill) via temporary bastion or ECS migration task.

4. **Phase 4: Container Platform Deployment**
   - Push container images to Amazon ECR.
   - Launch ECS Fargate tasks behind Application Load Balancer with ACM certificate and WAF WebACL.

5. **Phase 5: Verification & Penetration Testing**
   - Healthcheck verification via ALB endpoint.
   - Run automated test suite against staging environment.
   - Authorize external penetration test before cutover.
