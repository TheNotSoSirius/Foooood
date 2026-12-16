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

const NUM = String.raw`(\d+(?:\.\d+)?|\d+\s*\/\s*\d+|\d+\s+\d+\s*\/\s*\d+)`;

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

/**
 * Parse a package size. Handles "2 lb", "16 oz", "16 fl oz", "1/2 gal", "1.5 L", "12 ct", "dozen",
 * "4 x 100 g" / "4 pk 100g" multipacks, and sizes inside longer names ("Basmati Rice, 10 lb Bag").
 * Weight beats count when both appear ("12 ct, 24 oz" → 24 oz). Returns null when there's no size.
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

  let best: Size | null = null;
  const re = new RegExp(String.raw`${NUM}\s*(fl\.?\s*oz|fluid\s*ounces?|[a-z#]+\.?)`, "g");
  for (const m of s.matchAll(re)) {
    const u = unitOf(m[2]);
    if (!u) continue;
    const size: Size = { qty: toNumber(m[1]) * u[0], unit: u[1] };
    if (!(size.qty > 0)) continue;
    if (!best || (best.unit === "each" && size.unit !== "each")) best = size;
  }
  if (!best && /\b(dozen|doz)\b/.test(s)) best = { qty: 12, unit: "each" };
  if (!best && /\b(each|ea)\b/.test(s)) best = { qty: 1, unit: "each" };
  return best;
}

/** Price per 1 kg / 1 l / 1 each, rounded to cents. */
export function unitPrice(price: number, size: Size | null): { unit_price: number; unit_basis: UnitBasis } | null {
  if (!size || !(price > 0) || !(size.qty > 0)) return null;
  if (size.unit === "g") return { unit_price: round2((price / size.qty) * 1000), unit_basis: "kg" };
  if (size.unit === "ml") return { unit_price: round2((price / size.qty) * 1000), unit_basis: "l" };
  return { unit_price: round2(price / size.qty), unit_basis: "each" };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
