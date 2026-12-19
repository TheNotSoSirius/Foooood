// Phase 3 / S4: "buy what from where".
//   POST /v1/plan { items: [{ key, name, amounts: [{ quantity, unit }] }], threshold }
// For each list item and each store, the cheapest way to get the amount needed there, counting what you'd actually
// pay: whole packs (need 1.5 kg, rice comes in 2 lb bags → 2 bags), per-lb produce by weight, multi-buys ("3 for $1",
// "2 for $6 when you buy 2"). Then the set of stores with the lowest total, where every extra store must save more
// than `threshold` dollars to be worth the trip. Items no store has are listed as missing.
// Matching (which products ARE the item) comes from S2 (src/shop.ts): same verdicts, same daily Claude cap.

import { FlyerError } from "./flyer";
import { Candidate, matchItems } from "./shop";
import { parseSize } from "./units";

const MAX_STORES_IN_SEARCH = 8; // 2^8 subsets: instant
const MISSING_PENALTY = 1000; // a plan that covers more items always wins

export interface PlanItemIn {
  key?: unknown;
  name?: unknown;
  amounts?: unknown;
}

/** What the list says is needed, in grams, millilitres and/or a count. */
export interface Need {
  g?: number;
  ml?: number;
  each?: number;
}

const TO_ML: Record<string, number> = { ml: 1, l: 1000, tsp: 4.93, tbsp: 14.79, cup: 236.6 };

export function needFrom(amounts: unknown): Need {
  const need: Need = {};
  for (const a of Array.isArray(amounts) ? (amounts as { quantity?: unknown; unit?: unknown }[]) : []) {
    const q = typeof a?.quantity === "number" && a.quantity > 0 && a.quantity < 1e6 ? a.quantity : null;
    if (q === null) continue;
    const unit = typeof a.unit === "string" ? a.unit.toLowerCase().trim() : null;
    if (unit === "g" || unit === "kg") need.g = (need.g ?? 0) + q * (unit === "kg" ? 1000 : 1);
    else if (unit && TO_ML[unit]) need.ml = (need.ml ?? 0) + q * TO_ML[unit];
    else if (unit === null || unit === "" || unit === "piece" || unit === "pieces") need.each = (need.each ?? 0) + q;
    // inch, pinch, clove…: unknown → one pack
  }
  return need;
}

export interface Option {
  cost: number;
  /** "2 × $3.49", "≈ 1.2 lb at $0.59/lb", "4 for $5 (must buy 4)" */
  buy: string;
  /** true when the amount couldn't be worked out from the list (bought one pack / one lb) */
  estimate: boolean;
}

const money = (n: number) => `$${n.toFixed(2)}`;
const round2 = (n: number) => Math.round(n * 100) / 100;
const LB_G = 453.592;

/** Minimum units a deal's note requires: "when you buy 4", "must buy 2", "in multiples of 2". */
export function mustBuy(note: string | null): number {
  const m = note && /(?:when you buy|must buy|buy|multiples of)\s+(?:in multiples of\s+)?(\d+|two|three|four|five|six)\b/i.exec(note);
  if (!m) return 1;
  const words: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6 };
  return Number(m[1]) || words[m[1].toLowerCase()] || 1;
}

/** The cheapest way to get `need` from one candidate product. */
export function optionFor(c: Candidate, need: Need): Option {
  // Sold by weight (deals per lb/kg).
  if (c.per === "lb" || c.per === "kg") {
    const perKg = c.unit_price ?? (c.per === "lb" ? (c.price / c.quantity / LB_G) * 1000 : c.price / c.quantity);
    if (need.g) {
      const cost = round2((need.g / 1000) * perKg);
      return { cost, buy: `≈ ${(need.g / LB_G).toFixed(1)} lb at ${money((perKg * LB_G) / 1000)}/lb`, estimate: false };
    }
    const cost = round2((perKg * LB_G) / 1000);
    return { cost, buy: `1 lb at ${money(cost)}/lb`, estimate: true };
  }
  const perUnit = c.price / Math.max(c.quantity, 1);
  const minimum = mustBuy(c.note);
  const size = c.per === "each" || c.per === "bunch" ? null : parseSize(c.size_text) ?? parseSize(c.name);
  let units = 1;
  let estimate = false;
  if (size && size.unit === "g" && need.g) units = Math.ceil(need.g / size.qty - 1e-9);
  else if (size && size.unit === "ml" && need.ml) units = Math.ceil(need.ml / size.qty - 1e-9);
  else if (size && size.unit === "each" && need.each) units = Math.ceil(need.each / size.qty - 1e-9);
  else if (!size && need.each && !need.g && !need.ml) units = Math.ceil(need.each - 1e-9); // 3 cucumbers at $0.99 each
  else estimate = !!(need.g || need.ml || need.each);
  units = Math.max(units, minimum, 1);
  const cost = round2(units * perUnit);
  const multi = c.quantity > 1 ? ` (${c.quantity} for ${money(c.price)})` : "";
  const must = minimum > 1 ? ` (must buy ${minimum})` : "";
  return { cost, buy: `${units} × ${money(perUnit)}${multi}${must}`, estimate };
}

export interface PlanLine extends Option {
  key: string;
  name: string;
  product: string;
  size_text: string | null;
  source: Candidate["source"];
  note: string | null;
  valid_to: string | null;
  unit_price: number | null;
  unit_basis: string | null;
  /** When the price was seen (S5: shown as "3 days ago", flagged when old). */
  observed_at: string;
}

interface Choice {
  stores: string[];
  lines: Map<string, PlanLine>; // by item key
  total: number;
  missing: string[];
}

/** Lowest-total set of stores; each store beyond the first must save more than `threshold`. */
export function choosePlan(best: Map<string, Map<string, PlanLine>>, keys: string[], threshold: number, only?: string[]): Choice {
  const storeCost = new Map<string, number>();
  for (const perStore of best.values()) for (const [s, l] of perStore) storeCost.set(s, (storeCost.get(s) ?? 0) + l.cost);
  // Stores that carry the most of the list first, if there are too many to try every combination.
  const stores = (only ?? [...storeCost.keys()])
    .sort((a, b) => countFor(best, b) - countFor(best, a))
    .slice(0, MAX_STORES_IN_SEARCH);
  let bestChoice: Choice = { stores: [], lines: new Map(), total: 0, missing: [...keys] };
  let bestScore = keys.length * MISSING_PENALTY;
  for (let mask = 1; mask < 1 << stores.length; mask++) {
    const chosen = stores.filter((_, i) => mask & (1 << i));
    const lines = new Map<string, PlanLine>();
    const missing: string[] = [];
    let total = 0;
    for (const key of keys) {
      let pick: PlanLine | null = null;
      for (const s of chosen) {
        const l = best.get(key)?.get(s);
        if (l && (!pick || l.cost < pick.cost)) pick = l;
      }
      if (pick) {
        lines.set(key, pick);
        total += pick.cost;
      } else missing.push(key);
    }
    // A store that ends up with nothing to buy isn't a stop.
    const used = new Set([...lines.values()].map((l) => storeOf(best, l)));
    if (used.size < chosen.length) continue;
    const score = missing.length * MISSING_PENALTY + total + threshold * (chosen.length - 1);
    if (score < bestScore - 1e-9 || (Math.abs(score - bestScore) < 1e-9 && chosen.length < bestChoice.stores.length)) {
      bestScore = score;
      bestChoice = { stores: chosen, lines, total: round2(total), missing };
    }
  }
  return bestChoice;
}

const countFor = (best: Map<string, Map<string, PlanLine>>, store: string) => [...best.values()].filter((m) => m.has(store)).length;
const storeOf = (best: Map<string, Map<string, PlanLine>>, line: PlanLine) => {
  for (const perStore of best.values()) for (const [s, l] of perStore) if (l === line) return s;
  return "";
};

export async function makePlan(
  db: D1Database,
  body: { items?: unknown; threshold?: unknown },
  cfg: { key: string; model?: string; dailyCap?: string | number }
) {
  const threshold = typeof body.threshold === "number" && body.threshold >= 0 && body.threshold <= 100 ? body.threshold : 5;
  if (!Array.isArray(body.items) || body.items.length === 0) throw new FlyerError(400, "items are required");
  const input = body.items as PlanItemIn[];
  const matched = await matchItems(db, { items: input.map((i) => ({ key: i.key, name: i.name })) }, cfg);
  const byKey = new Map(input.map((i) => [String(i.key ?? "").toLowerCase().replace(/\s+/g, " ").trim(), i]));

  // Cheapest option per item per store.
  const best = new Map<string, Map<string, PlanLine>>();
  const names = new Map<string, string>();
  const storeNames = new Map<string, string>();
  for (const item of matched.items) {
    const src = byKey.get(item.key);
    const name = typeof src?.name === "string" && src.name.trim() ? src.name.trim() : item.key;
    names.set(item.key, name);
    const need = needFrom(src?.amounts);
    const perStore = new Map<string, PlanLine>();
    for (const c of item.matches) {
      storeNames.set(c.store_id, c.store_name);
      const o = optionFor(c, need);
      const seen = perStore.get(c.store_id);
      if (!seen || o.cost < seen.cost) {
        perStore.set(c.store_id, {
          ...o, key: item.key, name, product: c.focus ?? c.name, size_text: c.size_text, source: c.source, note: c.note,
          valid_to: c.valid_to, unit_price: c.unit_price, unit_basis: c.unit_basis, observed_at: c.observed_at,
        });
      }
    }
    best.set(item.key, perStore);
  }
  const keys = matched.items.map((i) => i.key);
  const plan = choosePlan(best, keys, threshold);

  // The cheapest single store, to show what the extra stops save.
  let single: { store_id: string; store_name: string; total: number; missing: number } | null = null;
  for (const s of storeNames.keys()) {
    const c = choosePlan(best, keys, 0, [s]);
    if (!c.stores.length) continue;
    const better = !single || c.missing.length < single.missing || (c.missing.length === single.missing && c.total < single.total);
    if (better) single = { store_id: s, store_name: storeNames.get(s) ?? s, total: c.total, missing: c.missing.length };
  }

  const stores = plan.stores
    .map((s) => {
      const items = [...plan.lines.values()].filter((l) => storeOf(best, l) === s).sort((a, b) => a.name.localeCompare(b.name));
      return { store_id: s, store_name: storeNames.get(s) ?? s, subtotal: round2(items.reduce((t, l) => t + l.cost, 0)), items };
    })
    .sort((a, b) => b.items.length - a.items.length);
  const savings = single && plan.stores.length > 1 && single.missing === plan.missing.length ? round2(single.total - plan.total) : null;
  return {
    threshold,
    total: plan.total,
    stores,
    missing: plan.missing.map((k) => ({ key: k, name: names.get(k) ?? k })),
    single_store: single,
    savings,
    estimates: [...plan.lines.values()].filter((l) => l.estimate).length,
    capped: matched.capped,
  };
}
