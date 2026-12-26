import { Request, Response } from "express";
import Clinician from "../models/Clinician.js";
import { ok, replyHandler } from "../lib/apiReply.js";
import { activeCatalogue, documentsByClinician, documentState, evaluateCompliance, isCurrentClinician, requiredDocuments } from "../lib/clinicianCompliance.js";
import { logAudit } from "../middleware/auditLogger.js";

/**
 * GET /api/v1/external/compliance (CMP 14). The fields are those of section 10 pt18 and are listed one by one, so that
 * a field that is added to a clinician or a document is never given away: no files, no contents, no contact details.
 */
export const getExternalCompliance = replyHandler(async (req: Request, res: Response) => {
  const [everyone, docsOf, catalogue] = await Promise.all([(Clinician as any).find({}).lean(), documentsByClinician(), activeCatalogue()]);
  const clinicians = everyone
    .filter((c: any) => isCurrentClinician(c))
    .sort((a: any, b: any) => String(a.fullName).localeCompare(String(b.fullName)))
    .map((c: any) => {
      const docs = docsOf.get(String(c._id)) ?? [];
      return {
        clinician_name: c.fullName,
        clinician_type: c.clinicianType || null,
        compliance_percentage: evaluateCompliance(c.clinicianType, docs, catalogue).percentage,
        documents: requiredDocuments(catalogue, c.clinicianType).map((entry) => {
          const { status, current } = documentState(entry, docs);
          return { document_type: entry.name, status, expiry_date: current?.expiryDate ?? null };
        }),
      };
    });
  const account = (req as any).serviceAccount;
  await logAudit(req as any, "EXTERNAL_READ_COMPLIANCE", "Compliance", {
    detail: `${account} read the compliance of ${clinicians.length} clinicians`,
    after: { service_account: account, clinicians: clinicians.length },
  });
  return ok(res, { total: clinicians.length, clinicians });
});
