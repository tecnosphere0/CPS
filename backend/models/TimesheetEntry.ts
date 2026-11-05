// @ts-nocheck
import { prisma } from "../lib/prisma.js";
import { calculateHours } from "../lib/timesheetCalc.js";

class TimesheetEntry {
  static async findByTimesheet(timesheet_id) {
    const data = await prisma.timesheet_entries.findMany({
      where: { timesheet_id: String(timesheet_id) },
      orderBy: { shift_date: "asc" },
    });
    return data || [];
  }

  static async upsert(payload) {
    const items = Array.isArray(payload) ? payload : [payload];
    const results = [];

    for (const item of items) {
      const shiftDate = item.shift_date instanceof Date ? item.shift_date : new Date(item.shift_date);
      const dataToSave = {
        timesheet_id: item.timesheet_id,
        clinician_id: item.clinician_id,
        surgery_id: item.surgery_id || null,
        shift_date: shiftDate,
        start_time: item.start_time ? new Date(item.start_time) : null,
        end_time: item.end_time ? new Date(item.end_time) : null,
        actual_hours: item.actual_hours !== undefined ? item.actual_hours : null,
        expected_hours: item.expected_hours !== undefined ? item.expected_hours : null,
        is_cover: item.is_cover !== undefined ? item.is_cover : false,
        project_code: item.project_code || null,
        service_code: item.service_code || null,
        notes: item.notes || null,
        updated_at: new Date(),
      };

      const result = await prisma.timesheet_entries.upsert({
        where: {
          timesheet_id_clinician_id_surgery_id_shift_date: {
            timesheet_id: item.timesheet_id,
            clinician_id: item.clinician_id,
            surgery_id: item.surgery_id || null,
            shift_date: shiftDate,
          },
        },
        update: dataToSave,
        create: dataToSave,
      });
      results.push(result);
    }

    return Array.isArray(payload) ? results : results[0];
  }

  static async updateHours(id, { start_time, end_time, notes }) {
    const actual_hours = calculateHours(start_time, end_time);
    const data = await prisma.timesheet_entries.update({
      where: { id: String(id) },
      data: {
        start_time: start_time ? new Date(start_time) : null,
        end_time: end_time ? new Date(end_time) : null,
        notes: notes !== undefined ? notes : null,
        actual_hours,
        updated_at: new Date(),
      },
    });
    return data;
  }

  static async calculateTotalHours(timesheet_id) {
    const entries = await this.findByTimesheet(timesheet_id);
    return Math.round(entries.reduce((sum, entry) => sum + Number(entry.actual_hours || 0), 0) * 100) / 100;
  }
}

export default TimesheetEntry;
