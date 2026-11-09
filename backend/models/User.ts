import { hashEmail, encryptEmail, decryptEmail } from "../lib/crypto.js";
import bcrypt from "bcryptjs";
// @ts-nocheck
import { prisma } from "../lib/prisma.js";

function formatUser(u: any) {
  if (!u) return null;
  let email = u.email;
  if (u.emailEncrypted) {
    try {
      email = decryptEmail(u.emailEncrypted, u.id, { fieldName: "emailEncrypted", recordId: u.id });
    } catch {
      email = u.email;
    }
  }
  return {
    _id: u.id,
    id: u.id,
    name: u.fullName,
    fullName: u.fullName,
    email,
    emailHash: u.emailHash,
    role: u.role,
    isActive: u.isActive,
    password: u.passwordHash,
    passwordHash: u.passwordHash,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
    lean() { return formatUser(u); },
  };
}

/**
 * User model backed by PostgreSQL `users` table via Prisma
 */
class UserModel {
  static findById(id: any) {
    const promise = (async () => {
      if (!id) return null;
      const user = await prisma.user.findUnique({
        where: { id: String(id) },
      });
      return formatUser(user);
    })();

    return Object.assign(promise, {
      lean: () => promise,
      populate: () => ({ lean: () => promise }),
      select: () => promise,
    });
  }

  static findOne(query: any = {}) {
    const promise = (async () => {
      const where: any = {};
      if (query.email) {
        const norm = String(query.email).trim().toLowerCase();
        const eHash = hashEmail(norm);
        where.emailHash = eHash;
      }
      if (query.id || query._id) where.id = String(query.id || query._id);
      if (query.role) where.role = query.role;

      const user = await prisma.user.findFirst({ where });
      return formatUser(user);
    })();

    return Object.assign(promise, {
      lean: () => promise,
      populate: () => ({ lean: () => promise }),
      select: () => promise,
    });
  }

  static find(query: any = {}) {
    const promise = (async () => {
      const where: any = {};
      if (query.role) where.role = query.role;
      if (query.isActive !== undefined) where.isActive = query.isActive;

      const users = await prisma.user.findMany({
        where,
        orderBy: { createdAt: "desc" },
      });
      return users.map(formatUser);
    })();

    return Object.assign(promise, {
      lean: () => promise,
      populate: () => ({ lean: () => promise }),
      select: () => promise,
      sort: () => promise,
    });
  }

  static async create(data: any) {
    const norm = String(data.email).trim().toLowerCase();
    const passwordHash = data.passwordHash || (data.password ? await bcrypt.hash(String(data.password), 10) : "");
    const user = await prisma.user.create({
      data: {
        id: data.id || undefined,
        fullName: data.fullName || data.name || "",
        email: norm,
        emailHash: hashEmail(norm),
        emailEncrypted: encryptEmail(norm),
        passwordHash,
        passwordResetTokenHash: data.passwordResetTokenHash || undefined,
        passwordResetTokenExpiresAt: data.passwordResetTokenExpiresAt || undefined,
        role: (data.role as any) || "clinician",
        isActive: data.isActive !== undefined ? data.isActive : true,
      },
    });
    return formatUser(user);
  }

  static async findByIdAndUpdate(id: any, update: any, _options?: any) {
    const data: any = {};
    if (update.fullName || update.name) data.fullName = update.fullName || update.name;
    if (update.email) {
      const norm = String(update.email).trim().toLowerCase();
      data.email = norm;
      data.emailHash = hashEmail(norm);
      data.emailEncrypted = encryptEmail(norm);
    }
    if (update.password) {
      data.passwordHash = await bcrypt.hash(String(update.password), 10);
    }
    if (update.passwordResetTokenHash !== undefined) data.passwordResetTokenHash = update.passwordResetTokenHash;
    if (update.passwordResetTokenExpiresAt !== undefined) data.passwordResetTokenExpiresAt = update.passwordResetTokenExpiresAt;
    if (update.role) data.role = update.role;
    if (update.isActive !== undefined) data.isActive = update.isActive;

    const user = await prisma.user.update({
      where: { id: String(id) },
      data,
    });
    return formatUser(user);
  }

  static async countDocuments(query: any = {}) {
    const where: any = {};
    if (query.role) where.role = query.role;
    return prisma.user.count({ where });
  }
}

export default UserModel;
