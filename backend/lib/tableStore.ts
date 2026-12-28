/**
 * lib/tableStore.ts: keeps a model's records in a real table instead of app_records.
 *
 * The model keeps its API (find, create, findByIdAndUpdate ...), so callers do not change. Each field
 * maps to one column; a field that has no column is not stored, unless the table has an `extra` column.
 *
 * A DATE is read and written as "YYYY-MM-DD", never through a Date object, so the day cannot move
 * with the server's time zone.
 */
import { query } from "../config/db.js";
import type { ModelStore } from "./model.js";

/**
 * text      NULL reads as ""
 * textNull  NULL stays null
 * uuid      a value that is not a UUID is refused
 * userRef   a user id; one that is not in `users` is stored as NULL, since the column refers to it
 * number    a NUMERIC column, which the driver returns as text
 */
export type ColumnType = "text" | "textNull" | "uuid" | "userRef" | "date" | "timestamp" | "boolean" | "integer" | "number" | "array";

export interface TableColumn {
  field: string;
  column: string;
  type: ColumnType;
  /** The column default applies when the record has no value. */
  notNull?: boolean;
  /** The only values the column takes. */
  values?: readonly string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_OR_TIME = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s?(Z|[+-]\d{2}(:?\d{2})?)?)?$/;
export const isUuid = (value: any): boolean => UUID.test(String(value ?? ""));

function badValue(field: string, what: string): Error {
  return Object.assign(new Error(`${field} is not a valid ${what}`), { statusCode: 400, code: "INVALID_VALUE" });
}

/** The calendar day of a date or an ISO time as "YYYY-MM-DD"; null when empty; throws (400) when it is not a date. */
export function toDateColumn(value: any, field = "date"): string | null {
  if (value == null || value === "") return null;
  const text = value instanceof Date ? (Number.isNaN(value.getTime()) ? "" : value.toISOString()) : String(value).trim();
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(text)?.[1];
  const parsed = day ? new Date(`${day}T00:00:00Z`) : null;
  // The second check refuses days that do not exist, such as 2027-02-31.
  if (!day || !parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) throw badValue(field, "date");
  return day;
}

function toColumn({ field, type, values }: TableColumn, value: any): any {
  if (value === undefined || value === null) return null;
  switch (type) {
    case "uuid":
    case "userRef": {
      const id = typeof value === "object" ? value._id ?? value.id : value;
      if (id == null || id === "") return null;
      if (isUuid(id)) return String(id);
      if (type === "userRef") return null;
      throw badValue(field, "id");
    }
    case "date": return toDateColumn(value, field);
    case "timestamp": {
      if (value === "") return null;
      const time = new Date(value);
      if (Number.isNaN(time.getTime())) throw badValue(field, "time");
      return time.toISOString();
    }
    case "boolean": return value === true || value === "true";
    case "integer":
    case "number": {
      if (value === "") return null;
      const n = Number(value);
      if (type === "integer" ? !Number.isInteger(n) : !Number.isFinite(n)) throw badValue(field, type === "integer" ? "whole number" : "number");
      return n;
    }
    case "array": return Array.isArray(value) ? value : [value];
    default:
      if (values && value === "") return null;
      if (values && !values.includes(String(value))) throw badValue(field, "value");
      return String(value);
  }
}

export interface TableStoreConfig {
  table: string;
  columns: TableColumn[];
  /** The primary key column, when it is not `id`. */
  key?: string;
  /**
   * A JSONB column for a field that has no column, and for a value its column cannot hold. Both are kept
   * as they were sent and read back under their own name, so nothing is refused and nothing is lost.
   */
  extra?: string;
  /** Fields a find() may narrow in SQL when it filters on one plain value. */
  indexed?: string[];
  /** Adds fields worked out from the stored ones. */
  read?: (record: any) => any;
  /** Prepares a record for writing. */
  write?: (record: any) => any | Promise<any>;
}

export function createTableStore({ table, columns, key = "id", extra, indexed = [], read = (r) => r, write = (r) => r }: TableStoreConfig): ModelStore {
  const select = [`${key} AS id`, ...columns.map((c) => (c.type === "date" ? `${c.column}::text AS ${c.column}` : c.column)), ...(extra ? [extra] : []), "created_at", "updated_at"].join(", ");
  const byField = new Map(columns.map((c) => [c.field, c]));
  const iso = (value: any) => value?.toISOString?.() ?? value ?? null;

  const fromRow = (row: any) => {
    const record: any = { _id: row.id };
    for (const { field, column, type } of columns) {
      const value = row[column];
      record[field] = type === "text" ? value ?? "" : type === "timestamp" ? iso(value) : type === "number" && value != null ? Number(value) : value ?? null;
    }
    if (extra) Object.assign(record, row[extra]);
    record.createdAt = iso(row.created_at);
    record.updatedAt = iso(row.updated_at);
    return read(record);
  };

  /** Does the column hold all of what was sent? A day followed by other text does not fit a date. */
  const holds = async (column: TableColumn, raw: any): Promise<boolean> => {
    if (column.type === "boolean") return typeof raw === "boolean";
    if (column.type === "date" && typeof raw === "string" && !DAY_OR_TIME.test(raw)) return false;
    let value: any;
    try { value = toColumn(column, raw); } catch { return false; }
    if (value === null || column.type !== "userRef") return value !== null;
    return (await query(`SELECT 1 FROM users WHERE id = $1`, [value])).rows.length > 0;
  };

  const extraFields = async (record: any): Promise<Record<string, any>> => {
    const kept: Record<string, any> = {};
    for (const [field, raw] of Object.entries(record)) {
      if (raw === undefined || field.startsWith("_") || field === "createdAt" || field === "updatedAt") continue;
      const column = byField.get(field);
      if (!column || (raw !== null && raw !== "" && !(await holds(column, raw)))) kept[field] = raw;
    }
    return kept;
  };

  return {
    async rows(filter = {}) {
      const params: any[] = [];
      const where: string[] = [];
      for (const field of indexed) {
        const value = filter?.[field];
        if (typeof value !== "string") continue;
        const column = byField.get(field)!;
        if (column.type === "uuid" && !isUuid(value)) return [];
        params.push(value);
        where.push(`${column.column} = $${params.length}`);
      }
      const result = await query(
        `SELECT ${select} FROM ${table}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id`, params);
      return result.rows.map(fromRow);
    },

    async record(id) {
      if (!isUuid(id)) return null;
      const result = await query(`SELECT ${select} FROM ${table} WHERE ${key} = $1`, [id]);
      return result.rows[0] ? fromRow(result.rows[0]) : null;
    },

    async persist(source) {
      const record = await write({ ...source });
      const kept = extra ? await extraFields(record) : {};
      const names = [key, "created_at"];
      const slots = ["$1", "$2"];
      const values: any[] = [record._id, new Date(record.createdAt ?? Date.now()).toISOString()];
      for (const column of columns) {
        const value = column.field in kept && column.type !== "boolean" ? null : toColumn(column, record[column.field]);
        if (value === null && column.notNull) continue;
        names.push(column.column);
        values.push(value);
        slots.push(column.type === "userRef" ? `(SELECT id FROM users WHERE id = $${values.length}::uuid)` : `$${values.length}`);
      }
      if (extra) {
        names.push(extra);
        values.push(JSON.stringify(kept));
        slots.push(`$${values.length}`);
      }
      const updates = names.slice(2).map((name) => `${name} = EXCLUDED.${name}`);
      const result = await query(
        `INSERT INTO ${table} (${names.join(", ")}, updated_at)
         VALUES (${slots.join(", ")}, NOW())
         ON CONFLICT (${key}) DO UPDATE SET ${[...updates, "updated_at = NOW()"].join(", ")}
         RETURNING ${select}`, values);
      return fromRow(result.rows[0]);
    },

    async remove(id) {
      if (isUuid(id)) await query(`DELETE FROM ${table} WHERE ${key} = $1`, [id]);
    },
  };
}
