import { isInternallyStoredUrl } from "../services/storageService.js";

/**
 * Review F4 — isInternallyStoredUrl must accept ONLY files under a base we control and
 * reject arbitrary external buckets and path traversal. Pure function; mutates only
 * process.env for the storage driver/base and restores it.
 */
describe("Review F4: isInternallyStoredUrl provenance + traversal hardening", () => {
  const ENV_KEYS = ["STORAGE_DRIVER", "BLOB_PUBLIC_BASE_URL", "STORAGE_BASE_URL", "PORT"] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    for (const k of ENV_KEYS) delete process.env[k];
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  describe("object-store driver (blob/s3)", () => {
    beforeEach(() => {
      process.env.STORAGE_DRIVER = "blob";
      process.env.BLOB_PUBLIC_BASE_URL = "https://acme.public.blob.vercel-storage.com";
    });

    it("accepts a URL under the CONFIGURED store base", () => {
      expect(isInternallyStoredUrl("https://acme.public.blob.vercel-storage.com/dbs-2b7f.pdf")).toBe(true);
    });

    it("rejects an attacker bucket on the same cloud suffix (no bare host fallback)", () => {
      expect(isInternallyStoredUrl("https://evil.public.blob.vercel-storage.com/steal.pdf")).toBe(false);
      process.env.STORAGE_DRIVER = "s3";
      expect(isInternallyStoredUrl("https://attacker-bucket.s3.amazonaws.com/steal.pdf")).toBe(false);
    });

    it("rejects any object-store URL when no store base is configured (provenance unverifiable)", () => {
      delete process.env.BLOB_PUBLIC_BASE_URL;
      delete process.env.STORAGE_BASE_URL;
      expect(isInternallyStoredUrl("https://acme.public.blob.vercel-storage.com/dbs.pdf")).toBe(false);
    });

    it("rejects a traversal that escapes a path-scoped store base", () => {
      // A base scoped to a key prefix: a ".." must not climb out of that prefix.
      process.env.BLOB_PUBLIC_BASE_URL = "https://acme.public.blob.vercel-storage.com/cps-uploads";
      // normalises to …/evil-key.pdf — NOT under …/cps-uploads/ → rejected
      expect(isInternallyStoredUrl("https://acme.public.blob.vercel-storage.com/cps-uploads/../evil-key.pdf")).toBe(false);
      // a genuine key under the scoped base is still accepted
      expect(isInternallyStoredUrl("https://acme.public.blob.vercel-storage.com/cps-uploads/dbs.pdf")).toBe(true);
    });
  });

  describe("local disk driver (default)", () => {
    beforeEach(() => {
      process.env.PORT = "5000";
    });

    it("accepts a genuine internal upload URL", () => {
      expect(isInternallyStoredUrl("http://localhost:5000/uploads/1700-abc.pdf")).toBe(true);
    });

    it("rejects a path-traversal URL (…/uploads/../../etc/passwd)", () => {
      expect(isInternallyStoredUrl("http://localhost:5000/uploads/../../etc/passwd")).toBe(false);
    });

    it("rejects an arbitrary external URL", () => {
      expect(isInternallyStoredUrl("https://evil.example.com/steal.pdf")).toBe(false);
    });

    it("rejects a URL on the wrong host/port even with the /uploads prefix", () => {
      expect(isInternallyStoredUrl("http://localhost:5055/uploads/x.pdf")).toBe(false);
    });

    it("rejects empty / non-string input", () => {
      expect(isInternallyStoredUrl("")).toBe(false);
      expect(isInternallyStoredUrl(null as any)).toBe(false);
      expect(isInternallyStoredUrl(undefined as any)).toBe(false);
    });
  });
});
