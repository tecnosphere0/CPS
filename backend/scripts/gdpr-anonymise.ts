/**
 * scripts/gdpr-anonymise.ts
 *
 * AUTH 12: GDPR Anonymisation CLI Tool
 *
 * Implements GDPR Right to Erasure / Storage Limitation under UK GDPR Art. 17 & Art. 5(1)(e)
 * balancing employment/NHS statutory retention (e.g., 7 years / 2555 days) with data minimisation.
 *
 * Default mode: DRY-RUN (safe, non-destructive, outputs candidates).
 * Pass --execute flag to apply anonymisation.
 *
 * Usage:
 *   npm run gdpr:anonymise                  # Dry-run with default retention (2555 days / 7 years)
 *   npm run gdpr:anonymise -- --execute     # Execute anonymisation on eligible leavers
 *   npm run gdpr:anonymise -- --days=30     # Dry-run with custom 30-day retention window
 *   npm run gdpr:anonymise -- --days=30 --execute
 */

import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { hashEmail, encryptEmail } from "../lib/crypto.js";
import authConfig from "../config/authConfig.js";
import { invalidateUserStatusCache, setUserStatusCache } from "../middleware/auth.js";
import { logAudit } from "../middleware/auditLogger.js";

export interface AnonymiseOptions {
  execute?: boolean;
  retentionDays?: number;
  userId?: string;
  silent?: boolean;
}

export interface AnonymiseResult {
  dryRun: boolean;
  cutoffDate: Date;
  retentionDays: number;
  eligibleCount: number;
  anonymisedCount: number;
  users: Array<{
    id: string;
    role: string;
    deactivatedAt: Date | null;
  }>;
}

export async function runGdprAnonymise(options: AnonymiseOptions = {}): Promise<AnonymiseResult> {
  const isExecute = Boolean(options.execute);
  const retentionDays = options.retentionDays !== undefined
    ? options.retentionDays
    : authConfig.gdpr.retentionDays;

  const cutoffDate = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  const whereClause: any = {
    isActive: false,
    deactivatedAt: {
      not: null,
      lt: cutoffDate,
    },
    fullName: {
      not: authConfig.gdpr.anonymisedName,
    },
  };

  if (options.userId) {
    whereClause.id = options.userId;
  }

  // Find candidate leavers past retention period
  const eligibleUsers = await prisma.user.findMany({
    where: whereClause,
    select: {
      id: true,
      role: true,
      deactivatedAt: true,
      fullName: true,
    },
  });

  const result: AnonymiseResult = {
    dryRun: !isExecute,
    cutoffDate,
    retentionDays,
    eligibleCount: eligibleUsers.length,
    anonymisedCount: 0,
    users: eligibleUsers.map((u) => ({
      id: u.id,
      role: u.role,
      deactivatedAt: u.deactivatedAt,
    })),
  };

  if (!options.silent) {
    console.log("===============================================================");
    console.log(`[GDPR ANONYMISATION] Mode: ${isExecute ? "EXECUTE (MUTATING)" : "DRY-RUN (READ-ONLY)"}`);
    console.log(`[GDPR ANONYMISATION] Retention Period: ${retentionDays} days`);
    console.log(`[GDPR ANONYMISATION] Cutoff Date: ${cutoffDate.toISOString()}`);
    console.log(`[GDPR ANONYMISATION] Eligible Leavers Identified: ${eligibleUsers.length}`);
    console.log("===============================================================");
  }

  if (!isExecute) {
    if (!options.silent) {
      if (eligibleUsers.length > 0) {
        console.log("Eligible leaver IDs:");
        eligibleUsers.forEach((u) => {
          console.log(`  - ${u.id} (${u.role}, deactivated: ${u.deactivatedAt?.toISOString()})`);
        });
        console.log("\nNo changes made. To execute anonymisation, rerun with: npm run gdpr:anonymise -- --execute");
      } else {
        console.log("No leavers found past the retention cutoff date.");
      }
    }
    return result;
  }

  // Execute Anonymisation
  for (const u of eligibleUsers) {
    const shortId = u.id.replace(/-/g, "").substring(0, 8);
    const anonymisedEmail = `anonymised_${shortId}@${authConfig.gdpr.anonymisedEmailDomain}`;
    const encEmail = encryptEmail(anonymisedEmail);
    const hash = hashEmail(anonymisedEmail);

    // 1. Update user record
    await prisma.user.update({
      where: { id: u.id },
      data: {
        fullName: authConfig.gdpr.anonymisedName,
        email: anonymisedEmail,
        emailEncrypted: encEmail,
        emailHash: hash,
        passwordHash: "",
        isActive: false,
      },
    });

    // 2. Invalidate status cache
    invalidateUserStatusCache(u.id);
    setUserStatusCache(u.id, false);

    // 3. Update linked clinician personal identifiers if exists
    try {
      await query(
        `UPDATE clinicians
         SET full_name = $1,
             email = $2,
             phone = NULL,
             address_line1 = NULL,
             address_line2 = NULL,
             city = NULL,
             postcode = NULL,
             updated_at = NOW()
         WHERE user_id = $3::uuid`,
        [authConfig.gdpr.anonymisedName, anonymisedEmail, u.id]
      );
    } catch (_) {}

    // 4. Record audit entry for GDPR anonymisation
    try {
      await logAudit(
        {
          user: { id: "system", role: "system", fullName: "GDPR Retention Automation" },
          ip: "127.0.0.1",
        } as any,
        "GDPR_RETENTION_ANONYMISE",
        "User",
        {
          resourceId: u.id,
          detail: `User anonymised following expiration of ${retentionDays}-day retention period`,
          status: "success",
        }
      );
    } catch (_) {}

    result.anonymisedCount++;
    if (!options.silent) {
      console.log(`  [OK] Anonymised leaver ${u.id} (${u.role})`);
    }
  }

  if (!options.silent) {
    console.log(`\nSuccessfully anonymised ${result.anonymisedCount} leavers.`);
  }

  return result;
}

// Direct CLI Execution
if (process.argv[1]?.endsWith("gdpr-anonymise.ts") || process.argv[1]?.endsWith("gdpr-anonymise.js")) {
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const daysArg = args.find((a) => a.startsWith("--days="));
  const days = daysArg ? parseInt(daysArg.split("=")[1], 10) : undefined;
  const userArg = args.find((a) => a.startsWith("--user-id="));
  const userId = userArg ? userArg.split("=")[1] : undefined;

  runGdprAnonymise({
    execute,
    retentionDays: days,
    userId,
    silent: false,
  })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[GDPR ERROR]", err);
      process.exit(1);
    });
}
