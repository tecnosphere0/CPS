import { prisma } from "./prisma.js";

/**
 * Boot guard for email_hash verification (R1).
 * In production, refuses to start if any user has NULL email_hash, with a clear message
 * to run the backfill. In other environments (dev/test), logs an error/warning.
 */
export async function verifyEmailHashBootGuard(
  customPrisma: any = prisma
): Promise<{ nullCount: number; ok: boolean }> {
  const nullCount = await customPrisma.user.count({
    where: {
      emailHash: null,
    },
  });

  if (nullCount > 0) {
    const message = `[BOOT GUARD] Refusing to start: ${nullCount} user(s) have NULL email_hash. Existing users cannot log in. Run 'npm run db:deploy' (or 'npm run backfill:email-hashes') to populate email hashes.`;
    if (process.env.NODE_ENV === "production") {
      throw new Error(message);
    } else {
      console.error(message);
    }
    return { nullCount, ok: false };
  }

  return { nullCount: 0, ok: true };
}
