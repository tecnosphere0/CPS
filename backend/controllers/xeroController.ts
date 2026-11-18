import { Request, Response } from "express";
import * as xeroService from "../services/xeroService.js";
import { query } from "../config/db.js";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import authConfig from "../config/authConfig.js";
import { sendServerError } from "../lib/sendServerError.js";

// Helper for normalize
function normalizeName(name: string | null | undefined): string {
  if (!name) return "";
  return name.trim().toLowerCase();
}

export const xeroClientDelegate = {
  getAuthUrl: (state: string) => xeroService.getAuthUrl(state),
  exchangeCode: (code: string, userId: string) => xeroService.exchangeCode(code, userId),
};

export const XERO_OAUTH_COOKIE = "xero_oauth_nonce";
export const usedOAuthNonces = new Set<string>();

export async function connectXero(req: Request, res: Response) {
  try {
    const userId = (req as any).user?.id || (req as any).user?._id;
    if (!userId) {
      return res.status(401).json({ success: false, message: "Authentication required to connect Xero" });
    }

    const nonce = crypto.randomBytes(32).toString("hex");
    const state = jwt.sign(
      { nonce, userId, type: "xero_oauth" },
      (process.env.JWT_SECRET as string),
      { expiresIn: "10m" }
    );

    res.cookie(XERO_OAUTH_COOKIE, nonce, {
      httpOnly: true,
      secure: authConfig.cookies.secure,
      sameSite: "lax",
      signed: true,
      maxAge: 10 * 60 * 1000,
      path: "/",
    });

    const url = await xeroClientDelegate.getAuthUrl(state);
    return res.json({ url, state });
  } catch (error: any) {
    return sendServerError(req, res, error, "connectXero");
  }
}

export async function callbackXero(req: Request, res: Response) {
  try {
    const { code, state } = req.query;

    if (!state || typeof state !== "string") {
      return res.status(403).json({
        success: false,
        message: "Forbidden: Missing OAuth state parameter.",
      });
    }

    let decoded: any;
    try {
      decoded = jwt.verify(state, (process.env.JWT_SECRET as string));
    } catch (err: any) {
      return res.status(403).json({
        success: false,
        message: "Forbidden: Invalid or expired OAuth state.",
      });
    }

    if (!decoded || !decoded.nonce || !decoded.userId || decoded.type !== "xero_oauth") {
      return res.status(403).json({
        success: false,
        message: "Forbidden: Malformed OAuth state payload.",
      });
    }

    const cookieNonce =
      (req.signedCookies && req.signedCookies[XERO_OAUTH_COOKIE]) ||
      (req.cookies && req.cookies[XERO_OAUTH_COOKIE]);

    if (!cookieNonce || cookieNonce !== decoded.nonce) {
      return res.status(403).json({
        success: false,
        message: "Forbidden: OAuth state nonce mismatch or missing session cookie.",
      });
    }

    // Clear cookie immediately
    res.clearCookie(XERO_OAUTH_COOKIE, {
      httpOnly: true,
      secure: authConfig.cookies.secure,
      sameSite: "lax",
      path: "/",
    });

    // Enforce one-time use (replay protection)
    if (usedOAuthNonces.has(decoded.nonce)) {
      return res.status(403).json({
        success: false,
        message: "Forbidden: OAuth state has already been used (replay detected).",
      });
    }
    usedOAuthNonces.add(decoded.nonce);
    setTimeout(() => usedOAuthNonces.delete(decoded.nonce), 15 * 60 * 1000);

    // Bind flow to the authenticated user if present
    const loggedInUserId = (req as any).user?.id || (req as any).user?._id;
    if (loggedInUserId && loggedInUserId !== decoded.userId) {
      return res.status(403).json({
        success: false,
        message: "Forbidden: OAuth flow bound to a different user.",
      });
    }

    if (!code || typeof code !== "string") {
      return res.status(400).send("No code provided by Xero.");
    }

    const effectiveUserId = loggedInUserId || decoded.userId;
    await xeroClientDelegate.exchangeCode(code, effectiveUserId);

    return res.redirect(`${process.env.FRONTEND_URL || "http://localhost:5173"}/dashboard/xero`);
  } catch (error: any) {
    return sendServerError(req, res, error, "callbackXero");
  }
}

export async function getXeroStatus(req: Request, res: Response) {
  try {
    const conn = await xeroService.getConnection();
    if (!conn) {
      return res.json({ connected: false });
    }
    
    // Check if valid token
    const isValid = new Date(conn.expires_at).getTime() > Date.now();
    
    res.json({
      connected: true,
      tenantId: conn.tenant_id,
      tenantName: conn.tenant_name,
      updatedAt: conn.updated_at,
      isValid,
    });
  } catch (error: any) {
    return sendServerError(req, res, error, "getXeroStatus");
  }
}

export async function disconnectXero(req: Request, res: Response) {
  try {
    const userId = (req as any).user?.id || null;
    await xeroService.disconnectXero(userId);
    res.json({ success: true });
  } catch (error: any) {
    return sendServerError(req, res, error, "disconnectXero");
  }
}

export async function getContacts(req: Request, res: Response) {
  try {
    const contacts = await xeroService.getContacts();
    res.json(contacts);
  } catch (error: any) {
    return sendServerError(req, res, error, "getContacts");
  }
}

export async function getSyncStatus(req: Request, res: Response) {
  try {
    const practicesRes = await query(`SELECT id, name, xero_contact_id, data->>'xeroCode' as xero_code, data->>'xeroCategory' as xero_category, 'practice' as type FROM practices`);
    const pcnsRes = await query(`SELECT id, name, xero_contact_id, data->>'xeroCode' as xero_code, data->>'xeroCategory' as xero_category, 'pcn' as type FROM pcns`);
    const internalRecords = [...practicesRes.rows, ...pcnsRes.rows];

    let xeroContacts: any[] = [];
    let connected = false;
    try {
      xeroContacts = await xeroService.getContacts();
      connected = true;
    } catch (e) {
      // Not connected
    }

    // Process matching
    const mappedRecords = internalRecords.map((rec: any) => {
      let matchStatus = "Unsynced";
      let xeroContact = null;

      if (connected) {
        if (rec.xero_contact_id) {
          xeroContact = xeroContacts.find((c: any) => c.ContactID === rec.xero_contact_id);
          if (!xeroContact) {
            matchStatus = "Missing in Xero";
          } else {
            const localName = normalizeName(rec.name);
            const remoteName = normalizeName(xeroContact.Name);
            if (localName === remoteName) {
              matchStatus = "Matched";
            } else {
              matchStatus = "Out of Sync";
            }
          }
        } else {
          // Check if we can find by name
          const localName = normalizeName(rec.name);
          const potentialMatch = xeroContacts.find((c: any) => normalizeName(c.Name) === localName);
          if (potentialMatch) {
            // It's in Xero, but we don't have the contact ID saved.
            matchStatus = "Out of Sync"; 
            xeroContact = potentialMatch;
          }
        }
      }

      return {
        ...rec,
        matchStatus,
        xeroContactName: xeroContact ? xeroContact.Name : null,
      };
    });

    // Find Xero Only
    const localContactIds = new Set(internalRecords.map(r => r.xero_contact_id).filter(Boolean));
    const localNames = new Set(internalRecords.map(r => normalizeName(r.name)));
    const xeroOnly = xeroContacts.filter(c => 
      !localContactIds.has(c.ContactID) && !localNames.has(normalizeName(c.Name))
    ).map(c => ({
      id: c.ContactID,
      type: "xero_only",
      name: c.Name,
      xero_contact_id: c.ContactID,
      matchStatus: "Xero Only",
      xeroContactName: c.Name,
    }));

    const allRecords = [...mappedRecords, ...xeroOnly];

    res.json({
      records: allRecords,
      stats: {
        totalXeroContacts: xeroContacts.length,
        matched: mappedRecords.filter(r => r.matchStatus === "Matched").length,
        unmatched: mappedRecords.filter(r => r.matchStatus === "Out of Sync" || r.matchStatus === "Missing in Xero" || r.matchStatus === "Unsynced").length + xeroOnly.length,
      }
    });
  } catch (error: any) {
    return sendServerError(req, res, error, "getSyncStatus");
  }
}

export async function syncContact(req: Request, res: Response) {
  try {
    const { id, type, name, xeroCode } = req.body;
    if (!id || !type || !name) {
      return res.status(400).json({ message: "Missing required fields" });
    }

    const userId = (req as any).user?.id || null;
    const contact = await xeroService.syncContact({
      name,
      contactNumber: xeroCode, 
    }, userId);

    const contactId = contact.ContactID;

    if (type !== "xero_only") {
      const table = type === "pcn" ? "pcns" : "practices";
      await query(`UPDATE ${table} SET xero_contact_id = $1 WHERE id = $2`, [contactId, id]);
    }

    res.json({ success: true, contact });
  } catch (error: any) {
    return sendServerError(req, res, error, "syncContact");
  }
}

export async function getAuditLog(req: Request, res: Response) {
  try {
    const logRes = await query(`
      SELECT l.*, u.full_name 
      FROM xero_audit_log l
      LEFT JOIN users u ON l.performed_by = u.id
      ORDER BY l.created_at DESC 
      LIMIT 100
    `);
    
    const logs = logRes.rows.map(r => ({
      ...r,
      user_name: r.full_name ? r.full_name : "System"
    }));

    res.json(logs);
  } catch (error: any) {
    return sendServerError(req, res, error, "getAuditLog");
  }
}