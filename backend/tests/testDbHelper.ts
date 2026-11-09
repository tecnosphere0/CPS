import { prisma } from "../lib/prisma.js";

/**
 * Test-only cleanup helper (AUTH 09)
 * In cps_test, test cleanup may use a superuser session with session_replication_role = replica
 * to delete test fixtures and associated audit logs without triggering immutability or FK restrictions.
 * STRICT SECURITY REQUIREMENT: THIS HELPER MUST NOT EXIST IN APPLICATION CODE.
 */
export async function testOnlyCleanUsers(userIds: (string | undefined | null)[]): Promise<void> {
  const validIds = userIds.filter((id): id is string => Boolean(id && typeof id === "string"));
  if (validIds.length === 0) return;

  const inClause = validIds.map((id) => `'${id}'`).join(", ");

  await prisma.$executeRawUnsafe("SET session_replication_role = 'replica';");
  try {
    await prisma.$executeRawUnsafe(`DELETE FROM audit_logs WHERE user_id IN (${inClause});`);
    await prisma.$executeRawUnsafe(`DELETE FROM users WHERE id IN (${inClause});`);
  } finally {
    await prisma.$executeRawUnsafe("SET session_replication_role = 'origin';");
  }
}
