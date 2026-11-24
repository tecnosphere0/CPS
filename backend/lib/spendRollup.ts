/**
 * lib/spendRollup.ts — §10.1 / CLI 01 spend roll-up (rule b: own + children).
 *
 * Computed at READ time only (never stored — avoids staleness). Typed annualSpend
 * lives on PCN/INT and Practice (§10.12); ICB/Federation are roll-up-only.
 *
 * Rule (b):
 *   PCN total        = PCN.annualSpend + Σ its practices' annualSpend
 *   Federation total = Σ its PCNs' totals
 *   ICB total        = Σ its PCNs' totals + Σ its Direct practices' annualSpend
 */

/** Coerce a typed spend value to a safe non-negative number (blank/invalid → 0). */
export const toSpend = (v: any): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** PCN/INT roll-up: the PCN's own typed spend plus each child practice's typed spend. */
export const pcnSpendRollup = (pcn: any, practices: any[] = []): number =>
  toSpend(pcn?.annualSpend) +
  (Array.isArray(practices) ? practices : []).reduce((s, p) => s + toSpend(p?.annualSpend), 0);

/** ICB/Federation roll-up: Σ child PCN totals + Σ any Direct practices' typed spend. */
export const parentSpendRollup = (pcnTotals: number[], directPractices: any[] = []): number =>
  (pcnTotals || []).reduce((s, t) => s + (Number.isFinite(t) ? t : 0), 0) +
  (Array.isArray(directPractices) ? directPractices : []).reduce((s, p) => s + toSpend(p?.annualSpend), 0);
