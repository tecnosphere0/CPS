/**
 * lib/prisma.ts
 *
 * Singleton Prisma Client extended with Module 01 & 14 Automatic Audit Trail extension.
 * Automatically records before and after values for all create, update, and delete operations.
 */

import { PrismaClient } from "@prisma/client";
import { v4 as uuidv4 } from "uuid";
import { hashEmail, encryptEmail } from "./crypto.js";

const globalForPrisma = globalThis as unknown as {
  prismaBase: PrismaClient;
};

const activeDbUrl =
  process.env.NODE_ENV === "test" && process.env.TEST_DATABASE_URL
    ? process.env.TEST_DATABASE_URL
    : process.env.DATABASE_URL;

export const basePrisma =
  globalForPrisma.prismaBase ||
  new PrismaClient({
    datasources: activeDbUrl ? { db: { url: activeDbUrl } } : undefined,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prismaBase = basePrisma;
}

/**
 * Redacts sensitive credentials (passwords, tokens, plain emails) from audit log payloads
 * to ensure plain text passwords and personal data never appear in the audit trail (AUTH 02, AUTH 09).
 */
export function sanitizeAuditPayload(data: any): any {
  if (!data || typeof data !== "object") return data;
  if (data instanceof Date) return data;
  if (Array.isArray(data)) return data.map(sanitizeAuditPayload);

  const copy: Record<string, any> = {};
  const sensitiveKeys = new Set([
    "password",
    "passwordHash",
    "password_hash",
    "token",
    "accessToken",
    "refreshToken",
    "jwt",
    "authorization",
    "cookie",
    "email",
    "emailHash",
    "email_hash",
    "emailEncrypted",
    "email_encrypted",
  ]);

  for (const [key, value] of Object.entries(data)) {
    if (sensitiveKeys.has(key)) {
      copy[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      const lowerKey = key.toLowerCase();
      if (lowerKey === "url" || lowerKey === "path" || lowerKey === "originalurl" || lowerKey === "endpoint" || lowerKey === "route") {
        copy[key] = value.split("?")[0].split("#")[0];
      } else {
        copy[key] = value.replace(/(\/[^\s\?#]+)\?[^\s]*/g, "$1");
      }
    } else if (value && typeof value === "object") {
      copy[key] = sanitizeAuditPayload(value);
    } else {
      copy[key] = value;
    }
  }
  return copy;
}

/**
 * Prisma Client Extension capturing before/after values for all mutations (AUTH 09)
 */
export const prisma = basePrisma.$extends({
  name: "cps-audit-extension",
  query: {
    user: {
      async create({ args, query }) {
        if ((args as any)?.data?.email && !(args as any)?.data?.emailHash) {
          (args as any).data.emailHash = hashEmail((args as any).data.email);
        }
        if ((args as any)?.data?.email && !(args as any)?.data?.emailEncrypted) {
          (args as any).data.emailEncrypted = encryptEmail((args as any).data.email);
        }
        return query(args);
      },
      async update({ args, query }) {
        if (typeof (args as any)?.data?.email === "string" && !(args as any)?.data?.emailHash) {
          (args as any).data.emailHash = hashEmail((args as any).data.email);
        }
        if (typeof (args as any)?.data?.email === "string" && !(args as any)?.data?.emailEncrypted) {
          (args as any).data.emailEncrypted = encryptEmail((args as any).data.email);
        }
        return query(args);
      },
      async upsert({ args, query }) {
        if ((args as any)?.create?.email && !(args as any)?.create?.emailHash) {
          (args as any).create.emailHash = hashEmail((args as any).create.email);
        }
        if ((args as any)?.create?.email && !(args as any)?.create?.emailEncrypted) {
          (args as any).create.emailEncrypted = encryptEmail((args as any).create.email);
        }
        if (typeof (args as any)?.update?.email === "string" && !(args as any)?.update?.emailHash) {
          (args as any).update.emailHash = hashEmail((args as any).update.email);
        }
        if (typeof (args as any)?.update?.email === "string" && !(args as any)?.update?.emailEncrypted) {
          (args as any).update.emailEncrypted = encryptEmail((args as any).update.email);
        }
        return query(args);
      },
    },
    $allModels: {
      async create({ model, query, args }) {
        const result = await query(args);
        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits") {
          try {
            await (basePrisma as any).auditLog.create({
              data: {
                id: uuidv4(),
                action: `${model.toUpperCase()}_CREATE`,
                entity: model,
                entityId: (result as any)?.id ? String((result as any).id) : ((result as any)?.key ? String((result as any).key) : null),
                before: null,
                after: sanitizeAuditPayload(result),
                createdAt: new Date(),
              },
            });
          } catch (e: any) {
            // Non-blocking background audit failure
          }
        }
        return result;
      },

      async update({ model, query, args }) {
        let beforeVal: any = null;
        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits" && (args as any)?.where) {
          try {
            beforeVal = await (basePrisma as any)[model].findUnique({
              where: (args as any).where,
            });
          } catch (e) {
            // Ignore pre-fetch error
          }
        }

        const result = await query(args);

        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits") {
          try {
            await (basePrisma as any).auditLog.create({
              data: {
                id: uuidv4(),
                action: `${model.toUpperCase()}_UPDATE`,
                entity: model,
                entityId: (result as any)?.id ? String((result as any).id) : ((result as any)?.key ? String((result as any).key) : null),
                before: sanitizeAuditPayload(beforeVal),
                after: sanitizeAuditPayload(result),
                createdAt: new Date(),
              },
            });
          } catch (e) {
            // Non-blocking
          }
        }
        return result;
      },

      async delete({ model, query, args }) {
        let beforeVal: any = null;
        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits" && (args as any)?.where) {
          try {
            beforeVal = await (basePrisma as any)[model].findUnique({
              where: (args as any).where,
            });
          } catch (e) {
            // Ignore pre-fetch error
          }
        }

        const result = await query(args);

        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits") {
          try {
            await (basePrisma as any).auditLog.create({
              data: {
                id: uuidv4(),
                action: `${model.toUpperCase()}_DELETE`,
                entity: model,
                entityId:
                  beforeVal?.id ? String(beforeVal.id) : (args as any)?.where?.id ? String((args as any).where.id) : null,
                before: sanitizeAuditPayload(beforeVal),
                after: null,
                createdAt: new Date(),
              },
            });
          } catch (e) {
            // Non-blocking
          }
        }
        return result;
      },

      async upsert({ model, query, args }) {
        let beforeVal: any = null;
        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits" && (args as any)?.where) {
          try {
            beforeVal = await (basePrisma as any)[model].findUnique({
              where: (args as any).where,
            });
          } catch (e) {}
        }
        const result = await query(args);
        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits") {
          try {
            await (basePrisma as any).auditLog.create({
              data: {
                id: uuidv4(),
                action: `${model.toUpperCase()}_UPSERT`,
                entity: model,
                entityId: (result as any)?.id ? String((result as any).id) : ((result as any)?.key ? String((result as any).key) : null),
                before: sanitizeAuditPayload(beforeVal),
                after: sanitizeAuditPayload(result),
                createdAt: new Date(),
              },
            });
          } catch (e) {}
        }
        return result;
      },

      async createMany({ model, query, args }) {
        const result = await query(args);
        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits") {
          try {
            await (basePrisma as any).auditLog.create({
              data: {
                id: uuidv4(),
                action: `${model.toUpperCase()}_CREATE_MANY`,
                entity: model,
                entityId: null,
                before: null,
                after: { count: result?.count },
                createdAt: new Date(),
              },
            });
          } catch (e) {}
        }
        return result;
      },

      async updateMany({ model, query, args }) {
        const result = await query(args);
        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits") {
          try {
            await (basePrisma as any).auditLog.create({
              data: {
                id: uuidv4(),
                action: `${model.toUpperCase()}_UPDATE_MANY`,
                entity: model,
                entityId: null,
                before: sanitizeAuditPayload((args as any)?.where),
                after: { count: result?.count, data: sanitizeAuditPayload((args as any)?.data) },
                createdAt: new Date(),
              },
            });
          } catch (e) {}
        }
        return result;
      },

      async deleteMany({ model, query, args }) {
        const result = await query(args);
        if (String(model) !== "AuditLog" && String(model) !== "audit_logs" && String(model) !== "AuthRateLimit" && String(model) !== "auth_rate_limits") {
          try {
            await (basePrisma as any).auditLog.create({
              data: {
                id: uuidv4(),
                action: `${model.toUpperCase()}_DELETE_MANY`,
                entity: model,
                entityId: null,
                before: sanitizeAuditPayload((args as any)?.where),
                after: { count: result?.count },
                createdAt: new Date(),
              },
            });
          } catch (e) {}
        }
        return result;
      },
    },
  },
});

export default prisma;
