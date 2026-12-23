// Phase 4 (brought forward): use-by reminders.
//   POST /v1/shelf-life { items: [{ key, name }] } → { items: [{ key, days, storage, tip, section }] }
// Also the store section ("produce", "spices"…), so the shopping list can be walked aisle by aisle.
// How long a freshly bought item usually stays good at home, the way it's normally stored. Claude suggests it once per
// item; the answer is kept for everyone after. The app lets the owner change the number (kept on the device).

import { callTool, FlyerError } from "./flyer";
import { addQuota, quotaToday } from "./quota";
import { isWriteLimit } from "./writes";
import { cleanKey } from "./shop";

const MAX_ITEMS = 60;
const DEFAULT_SHELF_CAP = 20; // Claude calls per day
const STORAGE = ["counter", "fridge", "freezer", "pantry"] as const;
/** Store sections, in the order a shopper usually walks a store. */
export const SECTIONS = ["produce", "bakery", "dairy", "frozen", "grains", "lentils", "spices", "oils", "pantry", "snacks", "drinks", "household", "other"] as const;

export interface ShelfLife {
  key: string;
  days: number;
  storage: (typeof STORAGE)[number];
  tip: string | null;
  section: (typeof SECTIONS)[number] | null;
}

const TOOL = {
  name: "save_shelf_life",
  description: "Save how long each grocery item stays good after buying it.",
  input_schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            key: { type: "string", description: "The item key, exactly as given." },
            days: { type: "integer", description: "Days it stays good from the day it's bought, stored the usual way (whole, unopened). Be practical, not the longest possible." },
            storage: { type: "string", enum: [...STORAGE], description: "Where it's normally kept at home." },
            tip: { type: ["string", "null"], description: "One short practical line, max 12 words (e.g. 'Ripen on the counter, then refrigerate.'). Or null." },
            section: {
              type: "string",
              enum: [...SECTIONS],
              description:
                "Store section: produce (fruit, vegetables, fresh herbs), bakery (bread, roti, naan), dairy (milk, yogurt, paneer, eggs, butter), frozen, grains (rice, atta, flours, poha, semolina), lentils (dals, beans, chickpeas), spices (whole and ground spices, masalas), oils (oil, ghee), pantry (jars, pickles, sauces, canned, sugar, salt, tea, nuts), snacks, drinks, household (non-food), other.",
            },
          },
          required: ["key", "days", "storage", "tip", "section"],
        },
      },
    },
    required: ["items"],
  },
};

const SYSTEM = `You help a home cook in the US (Indian vegetarian cooking, eggs OK) avoid wasting groceries.
For each item, say how many days it usually stays good after buying, stored the normal way, as a practical use-within
reminder: avocado 4, cilantro 7, spinach 5, ripe bananas 4, paneer 7, milk 7, yogurt 14, eggs 28, tomatoes 5,
onions 30, potatoes 30, ginger 21, rice 365, dried lentils 365, spices 365, frozen peas 180.
For packaged shelf-stable foods use their typical unopened life. Always answer by calling save_shelf_life.`;

/** "eggs" → "egg", "tomatoes" → "tomato", "berries" → "berry" (the same rule as the app's ShoppingKey). */
const singular = (k: string) =>
  k.replace(/ies$/, "y").replace(/oes$/, "o").replace(/([^s])s$/, "$1");

/** The key Claude meant: exactly one we asked about, or the same word in singular/plural. */
export function answerKey(k: string | null, asked: string[]): string | null {
  if (!k) return null;
  if (asked.includes(k)) return k;
  return asked.find((a) => singular(a) === singular(k)) ?? null;
}

export async function shelfLife(
  db: D1Database,
  body: { items?: unknown },
  /** allow: asked right before the Claude call (the household's daily cap); false = answer with what's known. */
  cfg: { key: string; model?: string; dailyCap?: string | number; allow?: () => Promise<boolean> }
): Promise<{ items: ShelfLife[]; capped: boolean }> {
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > MAX_ITEMS) {
    throw new FlyerError(400, `items must be 1-${MAX_ITEMS} entries`);
  }
  const wanted = new Map<string, string>();
  for (const i of body.items as { key?: unknown; name?: unknown }[]) {
    const k = cleanKey(i?.key);
    if (k) wanted.set(k, typeof i.name === "string" && i.name.trim() ? i.name.trim().slice(0, 80) : k);
  }
  if (!wanted.size) throw new FlyerError(400, "no valid item keys");

  const keys = [...wanted.keys()];
  const known = new Map<string, ShelfLife>();
  const rows = await db
    .prepare(`SELECT item_key, days, storage, tip, section FROM shelf_life WHERE item_key IN (${keys.map((_, i) => `?${i + 1}`).join(",")})`)
    .bind(...keys)
    .all<{ item_key: string; days: number; storage: ShelfLife["storage"]; tip: string | null; section: ShelfLife["section"] }>();
  for (const r of rows.results) known.set(r.item_key, { key: r.item_key, days: r.days, storage: r.storage, tip: r.tip, section: r.section ?? null });

  // Unknown items, and older ones that don't have a store section yet.
  const missing = keys.filter((k) => !known.get(k)?.section);
  let capped = false;
  if (missing.length) {
    const cap = Number(cfg.dailyCap ?? DEFAULT_SHELF_CAP);
    if (!cfg.key || (await quotaToday(db)).shelf >= (Number.isFinite(cap) ? cap : DEFAULT_SHELF_CAP)) {
      capped = true;
    } else if (cfg.allow && !(await cfg.allow())) {
      capped = true;
    } else if (!(await countShelf(db))) {
      capped = true;
    } else {
      try {
        const input = await callTool(cfg, SYSTEM, TOOL, [
          { type: "text", text: missing.map((k) => `${k} (listed as "${wanted.get(k)}")`).join("\n") },
        ]);
        const now = new Date().toISOString();
        const stmts: D1PreparedStatement[] = [];
        for (const raw of Array.isArray(input.items) ? (input.items as Record<string, unknown>[]) : []) {
          // Claude sometimes answers with the name as listed ("eggs") instead of the key sent ("egg"): match those too,
          // or the item never gets a section and the list keeps showing it under "Sorting…" (2026-12-22).
          const k = answerKey(cleanKey(raw?.key), missing);
          const days = typeof raw?.days === "number" ? Math.round(raw.days) : NaN;
          const storage = (STORAGE as readonly string[]).includes(raw?.storage as string) ? (raw.storage as ShelfLife["storage"]) : null;
          const section = (SECTIONS as readonly string[]).includes(raw?.section as string) ? (raw.section as ShelfLife["section"]) : null;
          if (!k || !wanted.has(k)) continue;
          const old = known.get(k);
          if (old) {
            // Already known: only fill in the section; the shelf life stays as decided.
            if (!section) continue;
            old.section = section;
            stmts.push(db.prepare("UPDATE shelf_life SET section = ?1 WHERE item_key = ?2 AND section IS NULL").bind(section, k));
            continue;
          }
          if (!(days >= 1 && days <= 730) || !storage) continue;
          const tip = typeof raw.tip === "string" && raw.tip.trim() ? raw.tip.trim().slice(0, 120) : null;
          known.set(k, { key: k, days, storage, tip, section });
          stmts.push(
            db
              .prepare("INSERT INTO shelf_life (item_key, days, storage, tip, section, decided_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(item_key) DO NOTHING")
              .bind(k, days, storage, tip, section, now)
          );
        }
        if (stmts.length) await db.batch(stmts);
      } catch (e) {
        if (!(e instanceof FlyerError)) throw e;
        capped = true; // Claude unavailable: the app uses its default for now and asks again later
      }
    }
  }
  return { items: keys.filter((k) => known.has(k)).map((k) => known.get(k)!), capped };
}

/** Count a Claude call; false when the database can't be written today (the answer couldn't be kept either). */
async function countShelf(db: D1Database): Promise<boolean> {
  try {
    await addQuota(db, "shelf");
    return true;
  } catch (e) {
    if (isWriteLimit(e)) return false;
    throw e;
  }
}
