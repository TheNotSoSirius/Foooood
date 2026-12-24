// Package sizes → a common unit, so prices compare fairly ("2 lb bag" vs "907 g" vs "5 lb").
// Weights → grams, volumes → millilitres, counts → each. Unit prices are per 1 kg, 1 l or 1 each.

export type SizeUnit = "g" | "ml" | "each";
export type UnitBasis = "kg" | "l" | "each";

export interface Size {
  qty: number;
  unit: SizeUnit;
}

const UNITS: [RegExp, number, SizeUnit][] = [
  [/^(fl\.?\s*oz|fluid\s*ounces?)$/, 29.5735, "ml"],
  [/^(lbs?|pounds?|#)$/, 453.592, "g"],
  [/^(oz|ounces?)$/, 28.3495, "g"],
  [/^(kg|kgs|kilos?|kilograms?)$/, 1000, "g"],
  [/^(g|gm|gms|grams?)$/, 1, "g"],
  [/^(mg)$/, 0.001, "g"],
  [/^(gal|gallons?)$/, 3785.41, "ml"],
  [/^(qt|quarts?)$/, 946.353, "ml"],
  [/^(pt|pints?)$/, 473.176, "ml"],
  [/^(l|ltr|liters?|litres?)$/, 1000, "ml"],
  [/^(ml|milliliters?|millilitres?)$/, 1, "ml"],
  [/^(ct|count|pk|pack|pcs?|pieces?|ea|each|eggs?|bunch|bunches|heads?)$/, 1, "each"],
  [/^(dozen|doz)$/, 12, "each"],
];

// "1 1/2", "1/2", "0.75" and ".75" (which was read as 75 until 2026-12-24)
const NUM = String.raw`(\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d*\.\d+|\d+)`;

function toNumber(s: string): number {
  const t = s.trim();
  const mixed = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(t);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const frac = /^(\d+)\s*\/\s*(\d+)$/.exec(t);
  if (frac) return Number(frac[1]) / Number(frac[2]);
  return Number(t);
}

function unitOf(word: string): [number, SizeUnit] | null {
  const w = word.toLowerCase().replace(/\.$/, "").trim();
  for (const [re, factor, unit] of UNITS) if (re.test(w)) return [factor, unit];
  return null;
}

// "26g Protein Shake": what's in it, not how much of it there is. Small gram amounts only ("2 lb protein powder" is a size).
const NUTRIENT_RE = /^\s*(?:of\s+)?(?:\w+\s+)?(?:protein|carbs?|fib(?:er|re)|sugars?|fat|sodium|caffeine|collagen)\b/;
const NUTRIENT_MAX_G = 60;
// One piece's container: "6 ct, 12 oz cans", "12 oz can, 6 ct".
const PIECES_RE = /^\s*(?:cans|bottles|cups|pouches|cartons|bars)\b/;
const PIECE_RE = /^\s*(?:cans?|bottles?|cups?|pouch(?:es)?|bars?|each|ea)\b/;

/**
 * Parse a package size: how much is in the whole package. Handles "2 lb", ".75 oz", "1 lb 4 oz", "16 fl oz", "1/2 gal",
 * "12 ct", "dozen", "4 x 100 g" / "4 pk 100g" multipacks, and sizes inside longer names ("Basmati Rice, 10 lb Bag").
 * A count next to a weight: the weight is the total ("12 ct, 24 oz") unless it's clearly one piece's (see oneOf).
 * Returns null when there's no size.
 */
export function parseSize(text: string | null | undefined): Size | null {
  if (!text) return null;
  const s = text.toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");

  // Multipack: "4 x 100 g", "6 × 8 fl oz", "4 pk 100 g"
  const multi = new RegExp(String.raw`(\d+)\s*(?:x|×|pk|pack)\s*${NUM}\s*([a-z.#]+(?:\s*oz)?)`).exec(s);
  if (multi) {
    const u = unitOf(multi[3]);
    if (u && u[1] !== "each") return { qty: Number(multi[1]) * toNumber(multi[2]) * u[0], unit: u[1] };
  }

  let count = null as { qty: number; at: number } | null;
  let amount = null as (Size & { at: number; end: number; pounds: boolean }) | null;
  const re = new RegExp(String.raw`${NUM}\s*(fl\.?\s*oz|fluid\s*ounces?|[a-z#]+\.?)`, "g");
  for (const m of s.matchAll(re)) {
    const u = unitOf(m[2]);
    if (!u) continue;
    const n = toNumber(m[1]);
    const qty = n * u[0];
    if (!(qty > 0) || !Number.isFinite(qty)) continue;
    const end = m.index + m[0].length;
    if (u[1] === "each") {
      count ??= { qty, at: m.index };
      continue;
    }
    if (/^m?g/.test(m[2]) && qty <= NUTRIENT_MAX_G && NUTRIENT_RE.test(s.slice(end))) continue;
    if (!amount) amount = { qty, unit: u[1], at: m.index, end, pounds: /^(lb|pound|#)/.test(m[2]) };
    // "1 lb 4 oz" is one size in two parts.
    else if (amount.pounds && /^(oz|ounce)/.test(m[2]) && n < 16 && s.slice(amount.end, m.index).trim() === "") {
      amount = { ...amount, qty: amount.qty + qty, end, pounds: false };
    }
  }
  if (amount) {
    const times = count && count.qty > 1 && oneOf(s.slice(amount.end), amount, count) ? count.qty : 1;
    return { qty: amount.qty * times, unit: amount.unit };
  }
  if (count) return { qty: count.qty, unit: "each" };
  if (/\b(dozen|doz)\b/.test(s)) return { qty: 12, unit: "each" };
  if (/\b(each|ea)\b/.test(s)) return { qty: 1, unit: "each" };
  return null;
}

/** Is this amount one piece's, not the whole package's? Said outright, or far too little for the number of pieces. */
function oneOf(after: string, amount: Size & { at: number }, count: { qty: number; at: number }): boolean {
  if (PIECES_RE.test(after)) return true;
  // "12 oz can, 6 ct" and "6 ct 12 fl oz can", but "8 ct, 16 oz can" is one can of 8 biscuits.
  if (PIECE_RE.test(after) && (amount.at < count.at || amount.unit === "ml")) return true;
  const each = amount.qty / count.qty;
  // 24 ct, 16.9 fl oz: bottles. (12 ct, 36 fl oz: ice pops, the total.)
  if (amount.unit === "ml") return each < 44;
  // 8 ct, 1.5 oz: bars. Bigger counts can really be that light (100 tea bags, 7 oz).
  return each < 8 && count.qty <= 12;
}

/** Price per 1 kg / 1 l / 1 each, rounded to cents. */
export function unitPrice(price: number, size: Size | null): { unit_price: number; unit_basis: UnitBasis } | null {
  if (!size || !(price > 0) || !(size.qty > 0)) return null;
  if (size.unit === "g") return { unit_price: round2((price / size.qty) * 1000), unit_basis: "kg" };
  if (size.unit === "ml") return { unit_price: round2((price / size.qty) * 1000), unit_basis: "l" };
  return { unit_price: round2(price / size.qty), unit_basis: "each" };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
