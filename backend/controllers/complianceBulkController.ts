/**
 * controllers/complianceBulkController.ts: bulk upload by Compliance and Training (CMP 03).
 * Mounted at /api/v1/compliance/bulk-upload; the rules are in lib/complianceBulk.ts.
 */
import fs from "fs";
import { Request, Response, NextFunction } from "express";
import { inTransaction } from "../config/db.js";
import { logAuditInTransaction, type CustomRequest } from "../middleware/auditLogger.js";
import { markAuditActionLogged } from "../middleware/auditContext.js";
import { complianceFileRefusal } from "../middleware/upload.js";
import { planBulk, saveBulk, type BulkRow } from "../lib/complianceBulk.js";
import { userIdOf } from "../lib/complianceAccess.js";
import { adoptStoredFile } from "../lib/complianceFiles.js";
import { decision, removeStoredFile, storeFileContent } from "./clinicianComplianceController.js";

/** POST /bulk-upload/preview: what each row would do. Nothing is stored. */
export const previewBulkUpload = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = (await planBulk(req.body.documents)).map((p) => p.view);
    markAuditActionLogged(); // nothing changed, so there is nothing for the audit trail
    res.json({ ready: rows.every((r) => !r.problem), rows });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /bulk-upload: saves every row as an approved document, or none of them. The i-th file of a multipart
 * request belongs to the i-th document. Answers 400 with the same rows as the preview when one must be corrected.
 */
export const bulkUploadCompliance = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows: BulkRow[] = req.body.documents;
    const files = ((req as any).files ?? []) as Express.Multer.File[];
    if (files.length ? files.length !== rows.length || rows.some((r) => r.fileUrl) : rows.some((r) => !r.fileUrl)) {
      return res.status(400).json({ message: "Each document needs its file" });
    }

    const plans = await planBulk(rows);
    const addresses = new Set<string>();
    const adopted: any[] = [];
    for (const [i, { view }] of plans.entries()) {
      if (view.problem) continue;
      if (files.length) { view.problem = complianceFileRefusal(await fs.promises.readFile(files[i].path), view.fileName); continue; }
      const { fileUrl, fileName, clinicianId } = rows[i];
      const found = addresses.has(fileUrl!) ? { refused: "This file is already used in another row" } : await adoptStoredFile(fileUrl!, fileName, clinicianId, false);
      addresses.add(fileUrl!);
      if ("refused" in found) view.problem = found.refused; else adopted[i] = found.file;
    }
    const wrong = plans.filter((p) => p.view.problem).length;
    if (wrong) {
      return res.status(400).json({ message: `Nothing was saved: ${wrong} of ${plans.length} documents must be corrected first`, rows: plans.map((p) => p.view) });
    }

    const stored: any[] = [];
    let result;
    try {
      for (const [i, row] of rows.entries()) {
        if (!files.length) { stored.push(adopted[i]); continue; }
        const content = await storeFileContent(await fs.promises.readFile(files[i].path), row.fileName, files[i].mimetype);
        if ("refused" in content) throw Object.assign(new Error(content.refused), { statusCode: 400 });
        stored.push(content.file);
      }
      result = await inTransaction(async () => {
        const saved = await saveBulk(plans, stored, decision(req, "approved"), userIdOf((req as any).user));
        // One entry for the whole upload (section 10 pt8), with what each document was before.
        await logAuditInTransaction(req as CustomRequest, "BULK_UPLOAD_COMPLIANCE", "ClinicianComplianceDoc", {
          detail: `Bulk compliance upload: ${saved.documents.length} approved documents for ${saved.clinicians} clinicians`,
          before: null,
          after: { saved: saved.documents.length, clinicians: saved.clinicians, documents: saved.documents, ...(saved.gphcExpiry.length && { gphcExpiry: saved.gphcExpiry }) },
        });
        return saved;
      });
    } catch (err) {
      if (files.length) for (const file of stored) await removeStoredFile(file);
      throw err;
    }

    const { documents, clinicians } = result;
    res.status(201).json({
      saved: documents.length, clinicians,
      documents: documents.map(({ clinicianId, docId, certificateId, document }) => ({ clinicianId, docId, certificateId, document })),
    });
  } catch (err) {
    next(err);
  }
};
