import ClinicianComplianceDoc from "../../models/ClinicianComplianceDoc.js";
import ComplianceCertificate from "../../models/ComplianceCertificate.js";
import { reviewVersion } from "../../lib/complianceReview.js";

/** The version of a document or certificate as it is now: what a reviewer who has just opened it sends back. */
export const versionOf = async (documentId: string, certificateId?: string): Promise<string> =>
  reviewVersion(await ((certificateId ? ComplianceCertificate : ClinicianComplianceDoc) as any).findById(certificateId ?? documentId).lean() ?? {});
