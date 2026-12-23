// Cleaning ingredient lines (2026-12-22). Descriptions often write "URAD DAL | उड़द दाल 1/2 CUP": shouting capitals,
// the Hindi name after a bar, the amount stuck on the end. The app shows the line and adds the name to the list, so
// both are tidied: "Urad dal 1/2 cup" and "urad dal", and the amount filled in when Claude left it empty.
// Used for new readings (claude.ts normalize) and for recipes already stored (recipes.ts), so old ones look right too.

const NON_LATIN = /[^\u0000-\u024F\u2000-\u206F\u00BC-\u00BE\u2150-\u215F]/g; // keep Latin, punctuation, ½ ¼ ¾ ⅓…

const UNITS: [RegExp, string][] = [
  [/^cups?$/i, "cup"],
  [/^(tbsp|tbsps|tbs|tablespoons?)$/i, "tbsp"],
  [/^(tsp|tsps|teaspoons?)$/i, "tsp"],
  [/^inch(es)?$/i, "inch"],
  [/^(nos?|nos\.|no\.|pcs?|pieces?)$/i, "piece"],
  [/^(g|gm|gms|grams?)$/i, "g"],
  [/^(kg|kgs|kilograms?)$/i, "kg"],
  [/^ml$/i, "ml"],
  [/^(l|ltr|litres?|liters?)$/i, "l"],
  [/^pinch(es)?$/i, "pinch"],
];
const FRACTIONS: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3 };

/** "URAD DAL | उड़द दाल 1/2 CUP" → "URAD DAL 1/2 CUP": non-Latin script and the bar out, spaces tidied. */
function stripScript(s: string): string {
  return s
    .replace(NON_LATIN, " ")
    .split("|")
    .map((p) => p.trim())
    .filter((p) => /[A-Za-z0-9½¼¾⅓⅔]/.test(p))
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.)])/g, "$1")
    .replace(/\(\s*\)/g, "")
    .trim();
}

/** ALL CAPS → "Sentence case" (lines with some lowercase are left as written). */
function unshout(s: string): string {
  if (!/[A-Z]/.test(s) || /[a-z]/.test(s)) return s;
  const lower = s.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** The amount in a line: "1/2 cup", "2 nos.", "1 inch", "½ tsp" (the first one). */
export function parseAmount(s: string): { quantity: number; unit: string | null } | null {
  const re = /(\d+\s*\/\s*\d+|\d+(?:\.\d+)?|[½¼¾⅓⅔])(?:\s*[-–]\s*\d+(?:\.\d+)?)?\s*([A-Za-z.]+)?/g;
  let first: { quantity: number; unit: string | null } | null = null;
  for (const m of s.matchAll(re)) {
    const raw = m[1].replace(/\s/g, "");
    const quantity = raw.includes("/") ? Number(raw.split("/")[0]) / Number(raw.split("/")[1]) : FRACTIONS[raw] ?? Number(raw);
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    const word = (m[2] ?? "").replace(/\.$/, "");
    const unit = UNITS.find(([u]) => u.test(word))?.[1] ?? null;
    const amount = { quantity: Math.round(quantity * 1000) / 1000, unit };
    if (unit) return amount; // an amount with a unit wins ("5 spice powder 1 tsp" → 1 tsp)
    first ??= amount;
  }
  return first;
}

/** The item's name for the list: no script, no bar, no amount or "(chopped)" notes, lowercase. */
export function cleanName(name: string): string {
  const s = stripScript(name)
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(as required|to taste|as needed|a large pinch|a pinch)\b/gi, " ")
    // Amounts out ("1/2 cup", "2 nos."), but a number that's part of the name stays ("5 spice powder").
    .replace(/(\d+\s*\/\s*\d+|\d+(?:\.\d+)?|[½¼¾⅓⅔])(\s*[-–]\s*\d+(?:\.\d+)?)?(\s*([A-Za-z.]+))?/g, (match, _n, _r, _w, word) => {
      const w = (word ?? "").replace(/\.$/, "");
      return !w || UNITS.some(([re]) => re.test(w)) ? " " : match;
    })
    .replace(/[,:;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return s || name.trim().toLowerCase();
}

export interface CleanIngredient {
  name: string;
  text: string;
  quantity: number | null;
  unit: string | null;
}

export function cleanIngredient(i: CleanIngredient): CleanIngredient {
  const text = unshout(stripScript(i.text)) || unshout(stripScript(i.name)) || i.text;
  const name = cleanName(i.name);
  let quantity = i.quantity;
  let unit = i.unit;
  if (quantity == null) {
    const a = parseAmount(stripScript(i.text));
    if (a) {
      quantity = a.quantity;
      unit = unit ?? a.unit;
    }
  }
  return { name, text, quantity, unit };
}
