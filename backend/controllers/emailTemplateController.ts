/**
 * controllers/emailTemplateController.ts — Module 02 / CLI 08 (Email Templates)
 *
 * CRUD for reusable email templates (scope: PCN | Practice | Surgery) plus a
 * render endpoint that resolves the four supported merge fields for a given
 * client/contact context. Mirrors the validation + error-shape conventions of
 * the sibling client-management controllers ({ message } + status codes).
 */

import { Request, Response } from "express";
import EmailTemplate from "../models/EmailTemplate.js";
import { renderMergeFields, findUnknownPlaceholders } from "../lib/mergeFields.js";

export const createEmailTemplate = async (req: Request, res: Response) => {
  try {
    const { name, scope, subject, body } = req.body;
    const template = await EmailTemplate.create({
      name:    String(name).trim(),
      scope,
      subject: String(subject).trim(),
      body,
      // @ts-ignore — req.user populated by verifyToken
      createdBy: req.user._id,
    });
    return res.status(201).json({ template, message: "Template created" });
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({
      message: err.statusCode ? err.message : "Failed to create email template",
    });
  }
};

export const listEmailTemplates = async (req: Request, res: Response) => {
  try {
    const filter: Record<string, any> = {};
    if (typeof req.query.scope === "string" && req.query.scope) filter.scope = req.query.scope;

    const templates = await EmailTemplate.find(filter)
      .sort({ createdAt: -1 })
      .lean();

    return res.json({ templates: templates || [], total: (templates || []).length });
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({
      message: err.statusCode ? err.message : "Failed to list email templates",
    });
  }
};    

export const getEmailTemplate = async (req: Request, res: Response) => {
  try {
    const template = await EmailTemplate.findById(req.params.id).lean();
    if (!template) return res.status(404).json({ message: "Template not found" });
    return res.json({ template });
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({
      message: err.statusCode ? err.message : "Failed to fetch email template",
    });
  }
};

export const updateEmailTemplate = async (req: Request, res: Response) => {
  try {
    const { name, scope, subject, body } = req.body;
    const update: Record<string, any> = { updatedAt: new Date().toISOString() };
    if (name    !== undefined) update.name    = String(name).trim();
    if (scope   !== undefined) update.scope   = scope;
    if (subject !== undefined) update.subject = String(subject).trim();
    if (body    !== undefined) update.body    = body;

    const template = await EmailTemplate.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!template) return res.status(404).json({ message: "Template not found" });
    return res.json({ template, message: "Template updated" });
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({
      message: err.statusCode ? err.message : "Failed to update email template",
    });
  }
};

export const deleteEmailTemplate = async (req: Request, res: Response) => {
  try {
    const template = await EmailTemplate.findByIdAndDelete(req.params.id);
    if (!template) return res.status(404).json({ message: "Template not found" });
    return res.json({ message: "Template deleted" });
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({
      message: err.statusCode ? err.message : "Failed to delete email template",
    });
  }
};

/**
 * Resolve a template's subject + body against a client/contact context.
 * Used by the send flow to prefill the compose form. Rejects (400) if the stored
 * template somehow contains an unknown placeholder (defensive — create/update
 * already validate), so bad data can never silently flow into an outgoing email.
 */
export const renderEmailTemplate = async (req: Request, res: Response) => {
  try {
    const template = await EmailTemplate.findById(req.params.id).lean();
    if (!template) return res.status(404).json({ message: "Template not found" });

    const unknown = findUnknownPlaceholders(template.subject || "", template.body || "");
    if (unknown.length) {
      return res.status(400).json({
        message: `Template contains unknown placeholder(s): ${unknown.map((u) => `{{${u}}}`).join(", ")}`,
      });
    }

    // Only forward keys actually provided — absent keys leave their token intact so
    // the send step can resolve them per-recipient (e.g. {{contactName}}).
    const ctx: Record<string, string> = {};
    for (const key of ["clientName", "pcnName", "contactName", "date"] as const) {
      if (typeof (req.body as any)[key] === "string") ctx[key] = (req.body as any)[key];
    }

    return res.json({
      templateId: template._id,
      scope:      template.scope,
      subject:    renderMergeFields(template.subject || "", ctx),
      body:       renderMergeFields(template.body || "", ctx),
    });
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({
      message: err.statusCode ? err.message : "Failed to render email template",
    });
  }
};
