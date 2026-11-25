/**
 * models/EmailTemplate.ts — Module 02 / CLI 08 (Email Templates)
 *
 * A reusable email template scoped to one of exactly three client levels
 * (PCN | Practice | Surgery). Follows the same createModel / app_records storage
 * pattern as every other entity; stored under model = "EmailTemplate".
 *
 * Shape: { id, name, scope, subject, body, createdBy, createdAt, updatedAt }
 * (createdAt / updatedAt are set automatically by the model layer on create,
 *  updatedAt is refreshed by the controller on update.)
 */

import { createModel } from "../lib/model.js";

const EmailTemplate = createModel({
  modelName: "EmailTemplate",
  refs: {
    createdBy: { model: "User" },
  },
  defaults: {
    name:      "",
    scope:     "PCN",   // "PCN" | "Practice" | "Surgery" — enforced by validation
    subject:   "",
    body:      "",
    createdBy: null,
  },
});

export default EmailTemplate;
