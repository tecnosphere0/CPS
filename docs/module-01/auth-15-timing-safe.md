# AUTH 15: Timing-Safe Comparison for Secrets and Tokens

## 1. Specification Requirement
- **Requirement ID**: AUTH 15 Timing-safe secret comparison
- **Source**: Security Review Round A, Item 5
- **Spec Directives**:
  1. Helper `safeEqualSecret(provided, expected)` in a shared module that compares SHA-256 digests with `crypto.timingSafeEqual`.
  2. Eliminates length-leak timing side channels and never throws runtime errors on mismatched lengths.
  3. Rejects null, undefined, empty, or non-string inputs safely (returns `false`).
  4. Applied to secret and token verification endpoints including HubSpot cron sync route (`/api/hubspot/cron/sync`) where an unset `CRON_SECRET` must still reject.
  5. Applied to CSRF token validation (`backend/middleware/csrf.ts`).

---

## 2. Implementation Details

| Spec Directive | Implementation | File & Line References |
| :--- | :--- | :--- |
| **Shared Helper** | `safeEqualSecret(provided, expected)` hashes both values via SHA-256 to 32-byte buffers and evaluates `crypto.timingSafeEqual(hashProvided, hashExpected)`. | [`backend/lib/safeEqualSecret.ts`](file:///d:/CPS/cps-intranet/backend/lib/safeEqualSecret.ts#L17-L32) |
| **HubSpot Cron Route** | Checks `authHeader` against `Bearer ${process.env.CRON_SECRET}` using `safeEqualSecret`. When `CRON_SECRET` is unset, `expectedHeader` is undefined and rejects immediately with HTTP 401. | [`backend/integrations/hubspot/hubspot.routes.ts`](file:///d:/CPS/cps-intranet/backend/integrations/hubspot/hubspot.routes.ts#L23-L28) |
| **CSRF Validation** | Compares `providedToken` against `expectedToken` from cookie using `safeEqualSecret`. | [`backend/middleware/csrf.ts`](file:///d:/CPS/cps-intranet/backend/middleware/csrf.ts#L57-L69) |

---

## 3. Test Coverage

- **Unit Tests**: [`backend/tests/crypto.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/crypto.test.ts)
  - `returns true for identical secrets`
  - `returns false for different secrets of same length`
  - `returns false for different secrets of different length without throwing`
  - `returns false when provided or expected is undefined/empty/non-string`
  - `constant time comparison works without error`
- **Integration Tests**: [`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts)
  - `Hubspot cron sync route uses timing-safe secret check and rejects invalid secrets`
  - Verifies valid secret returns 200, invalid secret returns 401, missing header returns 401, unset secret returns 401.

---

## 4. Status
- **Status**: DONE
- **Assumptions**: None.
