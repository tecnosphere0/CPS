// @ts-nocheck
import { prisma } from "../lib/prisma.js";

class BasePattern {
  static async findByClinician(clinician_id) {
    const data = await prisma.base_patterns.findMany({
      where: {
        clinician_id: String(clinician_id),
        is_active: true,
      },
      orderBy: {
        day_of_week: "asc",
      },
    });
    return data || [];
  }

  static async findBySurgery(surgery_id) {
    const data = await prisma.base_patterns.findMany({
      where: {
        surgery_id: String(surgery_id),
        is_active: true,
      },
      orderBy: {
        day_of_week: "asc",
      },
    });
    return data || [];
  }

  static async create(payload) {
    const data = await prisma.base_patterns.create({
      data: payload,
    });
    return data;
  }

  static async update(id, patch) {
    const data = await prisma.base_patterns.update({
      where: { id: String(id) },
      data: {
        ...patch,
        updated_at: new Date(),
      },
    });
    return data;
  }

  static deactivate(id) {
    return this.update(id, { is_active: false });
  }
}

export default BasePattern;
