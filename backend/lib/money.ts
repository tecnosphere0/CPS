/**
 * lib/money.ts — Module 04 money helper (fixed-point integer MINOR UNITS / pence).
 *
 * ASSUMPTION — pending Sir/CPS confirmation [A-money, §6.1 build note]:
 * Module 04 stores every monetary value as an INTEGER number of pence (minor units), not a
 * float/decimal, to avoid binary-floating rounding on contract values and spend.
 *
 * ⚠ DIVERGENCE FLAG (for Sir): this differs from Module 02, which stores money as plain
 * numbers (e.g. PCN.annualSpend, PCN.hourlyRate) / Prisma Decimal. This helper is M04-only
 * and does NOT refactor Module 02. All M04 monetary fields use the `…Pence` suffix to make the
 * unit explicit at the call site.
 */

/** Convert a pounds amount (number or numeric string) to integer pence. Rounds to nearest penny. */
export function poundsToPence(pounds: number | string | null | undefined): number | null {
  if (pounds === null || pounds === undefined || pounds === "") return null;
  const n = typeof pounds === "string" ? Number(pounds) : pounds;
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

/** Convert integer pence to a pounds number (2 dp). */
export function penceToPounds(pence: number | null | undefined): number | null {
  if (pence === null || pence === undefined) return null;
  if (!Number.isFinite(pence)) return null;
  return Math.round(pence) / 100;
}

/** True if the value is a valid integer pence amount (or null). */
export function isValidPence(pence: unknown): boolean {
  return pence === null || pence === undefined || (typeof pence === "number" && Number.isInteger(pence));
}

/** Format integer pence as a GBP string, e.g. 123456 → "£1,234.56". */
export function formatPence(pence: number | null | undefined, currency = "GBP"): string {
  if (pence === null || pence === undefined || !Number.isFinite(pence)) return "";
  const pounds = Math.round(pence) / 100;
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(pounds);
  } catch {
    return `£${pounds.toFixed(2)}`;
  }
}
