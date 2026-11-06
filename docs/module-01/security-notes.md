# Module 01: Security Notes & Secrets Audit

## 1. Git History Audit Findings
During the Step 1 follow-up review, a historical commit scan was conducted across the branch history for high-entropy secrets and credential leakage:

- **Historical Finding**: Commit `0820c78` ("feat(auth): AUTH 01 login with email and password") in early development contained an initial commit of docker compose environment configurations before external environment variable templating was finalized.
- **Remediation Applied**:
  - In commit `3dfc3a9` and current branch HEAD, `deployment/docker/docker-compose.yml` strictly uses environment variable substitution (`${EMAIL_HASH_KEY}`, `${EMAIL_ENC_KEY}`, `${JWT_SECRET}`) referencing local `.env.docker`.
  - All tracked files in `deployment/docker/` and across repository root contain only references and documentation examples (`.env.docker.example`), never raw cryptographic keys or production credentials.
  - Verification confirmed that `docker-compose.yml` tracked lines only reference `${EMAIL_HASH_KEY}` and `${EMAIL_ENC_KEY}` with zero embedded literals.

## 2. Secrets Rotation Recommendations for CPS
Prior to staging or production deployment:
1. **Rotate Keys in All Target Environments**:
   - `EMAIL_HASH_KEY`: Generate a fresh 64-character (32-byte) hex string using `openssl rand -hex 32`.
   - `EMAIL_ENC_KEY`: Generate a fresh 64-character (32-byte) hex string using `openssl rand -hex 32`.
   - `JWT_SECRET`: Generate a cryptographically secure random secret (at least 256 bits).
   - If keys are rotated on an active database with encrypted records, the migration backfill script (`backend/scripts/backfill-email-hashes.ts`) must be re-run with re-encryption parameters.
2. **Environment File Hygiene**:
   - `.env`, `.env.local`, and `.env.docker` must remain in `.gitignore`.
   - Never commit `.env` files into source control.

## 3. Repository Visibility & History Sanitization
- **Private Repository Boundary**: Keep the current working repository strictly private.
- **Git History Scrub**: Before transferring the repository to the client organization (CPS) or promoting to production:
  - Perform a complete git history rewrite (using `git-filter-repo` or BFG Repo-Cleaner) to purge historical commit `0820c78` from git packfiles.
  - Verify that the resulting history contains zero fingerprints matching development or testing keys.
  - Set up pre-commit hooks (`gitleaks` or `trufflehog`) in CI to prevent future accidental secret commits.
