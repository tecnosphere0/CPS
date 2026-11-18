import { prisma } from "../lib/prisma.js";

/**
 * Revocation Service (AUTH 04 / R3).
 * Persists token jti into revoked_tokens table on logout so individual copied tokens
 * are revoked without invalidating concurrent sessions on other devices.
 */

export async function revokeToken(
  jti: string,
  expiresAt: Date,
  customPrisma: any = prisma
): Promise<void> {
  if (!jti) return;
  await customPrisma.revokedToken.upsert({
    where: { jti },
    create: {
      jti,
      expiresAt,
    },
    update: {
      expiresAt,
    },
  });
}

export async function isTokenRevoked(
  jti?: string,
  customPrisma: any = prisma
): Promise<boolean> {
  if (!jti) return false;
  const revoked = await customPrisma.revokedToken.findUnique({
    where: { jti },
  });
  return Boolean(revoked);
}

export async function cleanupRevokedTokens(
  customPrisma: any = prisma
): Promise<number> {
  const result = await customPrisma.revokedToken.deleteMany({
    where: {
      expiresAt: {
        lt: new Date(),
      },
    },
  });
  return result.count;
}
