# Module 01 Follow-Up Backlog (Round B)

Tracked architectural and security enhancements deferred from Round A to Round B.

---

## 1. Item A: One-Time Set-Password Token Link (Replacing Plaintext Welcome Email Password)

### Current Architecture & Limitation
When a new user or clinician is provisioned (`POST /api/auth/users`), the system generates a random temporary password and delivers it in the body of a welcome email via SMTP (`backend/utils/sendEmail.ts`). While convenient, sending cleartext passwords over SMTP carries inherent risk (in transit and in recipient mailboxes).

### Proposed Round B Architecture Specification

#### 1. Data Model Changes (`backend/prisma/schema.prisma`)
Add two optional columns to the `User` model:
```prisma
model User {
  ...
  setPasswordTokenHash      String?   @map("set_password_token_hash") @db.VarChar(64)
  setPasswordTokenExpiresAt DateTime? @map("set_password_token_expires_at") @db.Timestamptz(6)
  ...
  @@index([setPasswordTokenHash])
}
```

#### 2. User Creation Flow (`backend/controllers/authController.ts`)
- During user provisioning, do NOT generate or store a random cleartext password.
- Generate a cryptographically secure random token:
  ```typescript
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000); // 48 hours expiry
  ```
- Store `setPasswordTokenHash = tokenHash` and `setPasswordTokenExpiresAt = expiresAt`.
- Set an un-usable placeholder for `password_hash` (e.g., `*LOCKED*`) until set.
- Send a welcome email containing an activation link:
  `https://<domain>/set-password?token=${rawToken}`
- Invariant: Cleartext token is only held in memory during request and sent via email; only SHA-256 digest is stored in PostgreSQL.

#### 3. Set-Password Endpoints (`backend/routes/authRoutes.ts`)
- `GET /api/auth/verify-set-password-token`: Validates token validity without mutating state (frontend uses this to render form or show expired banner).
- `POST /api/auth/set-password`:
  - Body: `{ token: string, password: string, confirmPassword: string }`
  - Validates password complexity against `authConfig.passwordPolicy`.
  - Hashes raw token with SHA-256 and looks up user by `setPasswordTokenHash`.
  - Validates `setPasswordTokenExpiresAt > new Date()` and `isActive === true`.
  - In a `prisma.$transaction`:
    - Updates `passwordHash = bcrypt.hash(password, 12)`.
    - Clears `setPasswordTokenHash = null` and `setPasswordTokenExpiresAt = null`.
    - Transactionally writes audit log `SET_PASSWORD_COMPLETED`.
- Rate Limiter: Apply strict rate limiting (`setPassLimiter: 5 attempts per 15 minutes per IP`).

---

## 2. Item B: Secure Session Defaults & Cookie Hardening

### Objectives
Ensure all session tokens, refresh tokens, and authentication cookies follow defense-in-depth secure defaults across local, staging, and production environments.

### Implementation Checklist
1. **Cookie Security Flags**:
   - `httpOnly: true` (strictly inaccessible via `document.cookie`).
   - `secure: process.env.NODE_ENV === "production"` (transmitted exclusively over HTTPS).
   - `sameSite: "lax"` (or `"strict"` for API endpoints) to prevent CSRF cross-origin leakage.
   - `domain` and `path: "/"` explicitly restricted.
2. **Cookie Name Prefixing**:
   - In production HTTPS, prefix cookies with `__Host-` (e.g., `__Host-cps_session`) to ensure cookies cannot be overwritten by subdomains or transmitted over insecure HTTP.
3. **Inactivity Session Expiry**:
   - Track `last_activity_at` on active sessions or refresh tokens.
   - Enforce automatic session termination after 30 minutes of rolling inactivity.
   - Enforce absolute maximum session lifetime (e.g., 8 hours or 24 hours), requiring explicit re-authentication.
4. **Concurrent Session Controls**:
   - Provide user session management UI allowing users to view and revoke other active sessions/devices.
