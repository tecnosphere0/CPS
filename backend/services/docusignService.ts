/**
 * services/docusignService.ts — Module 04 CON 03 DocuSign signing SEAM (Step 4).
 *
 * A driver-by-env provider seam (mirrors storageService's STORAGE_DRIVER pattern). It lets the
 * send/poll flow, idempotency and resilience be built and TESTED with NO real DocuSign account:
 *   - MockDocuSignService  → deterministic; used in dev + tests. Never contacts DocuSign and never
 *                            fabricates a REAL send; it only exercises our own plumbing.
 *   - RealDocuSignService  → the LIVE driver STUB. Inert: every call throws a clear "pending CPS"
 *                            error until CPS provides the DocuSign account, credentials + templates
 *                            (§10 pt6). No SDK/REST calls are wired here yet — by design.
 *
 * Secrets are read ONLY from env/managed secret store; nothing is hardcoded or logged.
 */

import { CONTRACT_DOCUSIGN_DRIVER, CONTRACT_DOCUSIGN_RETRY } from "../config/contractConfig.js";

export interface DocuSignSendResult {
  envelopeId: string;
  status: "sent"; // a successful send always lands the envelope in "sent"
}

export interface DocuSignStatusResult {
  /** DocuSign-NATIVE envelope state; mapped onto the canonical set via mapDocusignStatus(). */
  status: "created" | "sent" | "delivered" | "completed" | "declined" | "voided" | "expired";
  signedAt?: string | null;
}

export interface IDocuSignService {
  readonly driver: string;
  /** Create (or return) a signing envelope for a contract. Throws DocuSignUnavailableError on a transient outage. */
  sendForSignature(contract: any): Promise<DocuSignSendResult>;
  /** Fetch the current envelope status from the provider. */
  getStatus(envelopeId: string): Promise<DocuSignStatusResult>;
}

/** Transient provider outage — the caller may retry (SOW 6). */
export class DocuSignUnavailableError extends Error {
  code = "DOCUSIGN_UNAVAILABLE";
  constructor(message = "DocuSign is temporarily unavailable") {
    super(message);
    this.name = "DocuSignUnavailableError";
  }
}

/** The provider is not configured (no CPS account/creds) or the live integration is not wired yet. */
export class DocuSignNotConfiguredError extends Error {
  code = "DOCUSIGN_NOT_CONFIGURED";
  constructor(message = "DocuSign is not configured") {
    super(message);
    this.name = "DocuSignNotConfiguredError";
  }
}

const contractId = (contract: any): string => String(contract?._id ?? contract?.id ?? "").trim();

/* ── MOCK driver (dev + tests) ──────────────────────────────────────── */

/**
 * Deterministic in-process driver. Behaviour is steered by env so tests stay hermetic:
 *   - DOCUSIGN_MOCK_FAIL_TIMES = N → the first N send attempts for a given contract throw
 *     DocuSignUnavailableError, then it recovers (exercises retry-with-backoff + idempotency).
 *   - DOCUSIGN_MOCK_COMPLETE = "1" → getStatus reports "completed" (drives the poll reconcile);
 *     otherwise it reports "sent" (still out for signature).
 */
class MockDocuSignService implements IDocuSignService {
  readonly driver = "mock";
  private remainingFailures = new Map<string, number>();

  async sendForSignature(contract: any): Promise<DocuSignSendResult> {
    const id = contractId(contract);
    if (!this.remainingFailures.has(id)) {
      this.remainingFailures.set(id, Math.max(0, Number(process.env.DOCUSIGN_MOCK_FAIL_TIMES || 0)));
    }
    const left = this.remainingFailures.get(id) || 0;
    if (left > 0) {
      this.remainingFailures.set(id, left - 1);
      throw new DocuSignUnavailableError("DocuSign send failed (simulated outage) — please retry");
    }
    // Deterministic envelope id so a replayed send maps to the same envelope (idempotency is
    // additionally enforced at the controller — a duplicate envelope is never persisted).
    return { envelopeId: `mock-env-${id}`, status: "sent" };
  }

  async getStatus(_envelopeId: string): Promise<DocuSignStatusResult> {
    if (String(process.env.DOCUSIGN_MOCK_COMPLETE || "") === "1") {
      return { status: "completed", signedAt: new Date().toISOString() };
    }
    return { status: "sent", signedAt: null };
  }
}

/* ── REAL driver STUB (inert until CPS provides the account) ─────────── */

const PENDING_CPS =
  "DocuSign live integration is pending CPS sign-off (§10 pt6): CPS DocuSign account, credentials and templates are required. No real envelope was sent.";
const NOT_CONFIGURED =
  "DocuSign is not configured — set the DocuSign credentials (pending CPS DocuSign account).";

/** Are the minimum live DocuSign credentials present in the environment? */
const hasDocuSignCreds = (): boolean =>
  Boolean(
    process.env.DOCUSIGN_INTEGRATION_KEY &&
      process.env.DOCUSIGN_USER_ID &&
      process.env.DOCUSIGN_ACCOUNT_ID &&
      (process.env.DOCUSIGN_PRIVATE_KEY || process.env.DOCUSIGN_SECRET_KEY)
  );

class RealDocuSignService implements IDocuSignService {
  readonly driver = "docusign";

  async sendForSignature(_contract: any): Promise<DocuSignSendResult> {
    // Inert without creds; and even WITH creds we refuse rather than fabricate — the real SDK/REST
    // wiring (templates, envelope definition) is intentionally not built this step.
    if (!hasDocuSignCreds()) throw new DocuSignNotConfiguredError(NOT_CONFIGURED);
    throw new DocuSignNotConfiguredError(PENDING_CPS);
  }

  async getStatus(_envelopeId: string): Promise<DocuSignStatusResult> {
    if (!hasDocuSignCreds()) throw new DocuSignNotConfiguredError(NOT_CONFIGURED);
    throw new DocuSignNotConfiguredError(PENDING_CPS);
  }
}

/* ── factory + singleton (driver by env, like storageService) ────────── */

function createDocuSignService(): IDocuSignService {
  const driver = CONTRACT_DOCUSIGN_DRIVER;
  if (driver === "mock" || driver === "dev") return new MockDocuSignService();
  return new RealDocuSignService();
}

export const docusignService: IDocuSignService = createDocuSignService();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Retry-with-backoff for a transient provider outage (SOW 6). ONLY DocuSignUnavailableError is
 * retried; a not-configured / programming error fails fast. Exponential backoff baseMs·2^i.
 */
export async function withDocuSignRetry<T>(
  fn: () => Promise<T>,
  cfg: { attempts: number; baseMs: number } = CONTRACT_DOCUSIGN_RETRY
): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < cfg.attempts; i++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      if (!(err instanceof DocuSignUnavailableError)) throw err; // non-transient → fail fast
      if (i < cfg.attempts - 1) await sleep(cfg.baseMs * Math.pow(2, i));
    }
  }
  throw lastErr;
}

export default docusignService;
