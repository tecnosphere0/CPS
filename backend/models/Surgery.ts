// @ts-nocheck
import { prisma } from "../lib/prisma.js";

class Surgery {
  static async findAll(filters = {}) {
    const where: any = {};
    if (filters.is_active !== undefined) {
      where.is_active = Boolean(filters.is_active);
    }
    const data = await prisma.surgeries.findMany({
      where,
      orderBy: { name: "asc" },
    });
    return data || [];
  }

  static async findById(id) {
    const data = await prisma.surgeries.findUnique({
      where: { id: String(id) },
    });
    return data;
  }

  static async findByPCN(pcn_id) {
    const data = await prisma.surgeries.findMany({
      where: { pcn_id: String(pcn_id) },
      orderBy: { name: "asc" },
    });
    return data || [];
  }
}

export default Surgery;
