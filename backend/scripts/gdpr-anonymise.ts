/**
 * scripts/gdpr-anonymise.ts
 *
 * AUTH 12: GDPR Anonymisation CLI Tool
 *
 * Implements the CPS specification requirement: "data of leavers is anonymised after 7 years".
 * Anonymisation operates on calendar years based on GDPR_ANONYMISE_AFTER_YEARS (default 7).
 *
 * Default mode: DRY-RUN (safe, non-destructive, outputs candidate counts).
 * Pass --execute flag to apply anonymisation.
 *
 * Usage:
 *   npm run gdpr:anonymise                  # Dry-run with default 7 calendar years
 *   npm run gdpr:anonymise -- --execute     # Execute anonymisation on eligible leavers
 *   npm run gdpr:anonymise -- --years=7     # Dry-run specifying calendar years
 *   npm run gdpr:anonymise -- --years=7 --execute
 */

import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { hashEmail, encryptEmail } from "../lib/crypto.js";
import authConfig from "../config/authConfig.js";
import { logAudit, logAuditTx } from "../middleware/auditLogger.js";

export interface AnonymiseOptions {
  execute?: boolean;
  dryRun?: boolean;
  anonymiseAfterYears?: number;
  userId?: string;
  silent?: boolean;
}

export interface AnonymiseResult {
  dryRun: boolean;
  cutoffDate: Date;
  anonymiseAfterYears: number;
  eligibleCount: number;
  anonymisedCount: number;
  users: Array<{
    id: string;
    role: string;
    deactivatedAt: Date | null;
  }>;
}

export async function runGdprAnonymise(options: AnonymiseOptions = {}): Promise<AnonymiseResult> {
  const isExecute = Boolean(options.execute) && !Boolean(options.dryRun);
  const anonymiseAfterYears = options.anonymiseAfterYears !== undefined
    ? options.anonymiseAfterYears
    : authConfig.gdpr.anonymiseAfterYears;

  const now = new Date();
  const cutoffDate = new Date(now);
  cutoffDate.setFullYear(now.getFullYear() - anonymiseAfterYears);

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

  // Find candidate leavers past retention period (7 calendar years)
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
    anonymiseAfterYears,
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
    console.log(`[GDPR ANONYMISATION] Retention Period: ${anonymiseAfterYears} calendar years`);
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
        console.log("No leavers found past the 7-year retention cutoff date.");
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

    // 1. Transactional update of user record and audit log (AUTH 09)
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: u.id },
        data: {
          fullName: authConfig.gdpr.anonymisedName,
          email: anonymisedEmail,
          emailEncrypted: encEmail,
          emailHash: hash,
          passwordHash: "",
          isActive: false,
          tokenVersion: { increment: 1 },
        },
      });

      await logAuditTx(
        tx,
        {
          user: { id: "system", role: "system", fullName: "GDPR Retention Automation" },
          ip: "127.0.0.1",
        } as any,
        "GDPR_RETENTION_ANONYMISE",
        "User",
        {
          resourceId: u.id,
          detail: `User anonymised following expiration of ${anonymiseAfterYears}-year retention period`,
          status: "success",
        }
      );
    });

    // 3. Update linked clinician personal identifiers if exists
    // (columns anonymised: full_name, email, phone, address_line1, address_line2, city, postcode)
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
if (
  process.argv[1]?.endsWith("gdpr-anonymise.ts") ||
  process.argv[1]?.endsWith("gdpr-anonymise.js") ||
  process.argv[1]?.includes("gdpr-anonymise")
) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const execute = args.includes("--execute") && !dryRun;
  const yearsArg = args.find((a) => a.startsWith("--years="));
  const years = yearsArg ? parseInt(yearsArg.split("=")[1], 10) : undefined;
  const userArg = args.find((a) => a.startsWith("--user-id="));
  const userId = userArg ? userArg.split("=")[1] : undefined;

  runGdprAnonymise({
    execute,
    dryRun,
    anonymiseAfterYears: years,
    userId,
    silent: false,
  })
    .then((res) => {
      if (dryRun || !execute) {
        console.log(`[DRY-RUN COMPLETE] ${res.eligibleCount} users eligible for anonymisation (0 modified).`);
      }
      process.exit(0);
    })
    .catch((err) => {
      console.error("[GDPR ERROR]", err);
      process.exit(1);
    });
}
