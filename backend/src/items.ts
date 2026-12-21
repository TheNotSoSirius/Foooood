// Shopping tab, one row per item (2026-12-20): which products are the same item?
// Product names differ by store ("Yellow Onion - 3 Lb", "Fresh Yellow Onions, 3 lb Bag", "Yellow Onion Bag 5 lb"),
// so Claude names each product name once — the plain item a shopper would write on a list ("yellow onion") — and
// the name is kept in item_names. The 30-minute cron names the backlog up to 720 at a time; until a product is
// named, fallbackItem() groups it by cleaning its words.

import { callTool, chicagoDay, FlyerError } from "./flyer";
import { addQuota, quotaToday } from "./quota";

export const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// 60 names per call: each answer is ~40 tokens, and Claude's reply is capped at 4,000 tokens (callTool). At 150 a
// reply didn't fit, was cut off, and the whole batch failed every run (2026-12-21).
const PER_CALL = 60;
const CALLS_PER_RUN = 12; // a run (cron or /admin/catalog/name) names up to 720 products
const DEFAULT_CAP = 80;
const FRESH_DAYS = 30;

// Words that say nothing about WHICH item it is.
const NOISE = new Set(
  (
    "fresh whole each ea bag bags bagged pack packs package pkg prepacked prepackaged container clamshell tray loose bulk " +
    "ct count lb lbs pound pounds oz ounce ounces kg g gram grams bunch bunches head heads large small medium jumbo mini " +
    "premium select farms farm signature o organics marketside food club simply nature great value little salad bar " +
    "the of and with in to for by est approx about value pk ready grade assorted assortment variety mix mixed medley " +
    "approximately avg average per size sized whole count pieces piece wt weight sold"
  ).split(" ")
);

const singular = (w: string) =>
  w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 4 && /(oes|ches|shes)$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;

// Basic items a product name can mention, most specific first ("sweet potato" before "potato"). Stores write names
// in any order ("Spinach Baby", "Pear Asian", "Bananas, approximately 1 lb"), so the basic item is FOUND in the
// name rather than taken from its last word.
const BASICS = (
  "sweet potato|green onion|spring onion|bell pepper|chili pepper|hot pepper|bok choy|brussels sprout|collard green|" +
  "mustard green|turnip green|swiss chard|green bean|snap pea|snow pea|sugar snap|bean sprout|curry leaf|curry leave|" +
  "passion fruit|dragon fruit|star fruit|jack fruit|jackfruit|kiwi fruit|kiwifruit|grapefruit|watermelon|honeydew|" +
  "cantaloupe|pineapple|pomegranate|persimmon|clementine|mandarin|tangerine|nectarine|blackberry|blueberry|" +
  "raspberry|strawberry|cranberry|gooseberry|avocado|banana|plantain|mango|papaya|guava|lychee|apricot|cherry|" +
  "coconut|lemon|lime|orange|grape|apple|pear|peach|plum|melon|kiwi|fig|date|" +
  "potato|onion|shallot|garlic|ginger|turmeric|carrot|tomatillo|tomato|pepper|jalapeno|serrano|habanero|poblano|" +
  "cucumber|zucchini|squash|pumpkin|eggplant|okra|broccoli|broccolini|cauliflower|cabbage|lettuce|romaine|spinach|" +
  "kale|chard|arugula|watercress|celery|asparagus|artichoke|leek|fennel|radish|beet|turnip|parsnip|rutabaga|" +
  "jicama|yam|taro|cassava|yuca|corn|mushroom|pea|bean|edamame|sprout|microgreen|" +
  "cilantro|coriander|parsley|mint|basil|dill|rosemary|thyme|oregano|sage|chive|tarragon|lemongrass|methi|" +
  "salad|slaw"
).split("|");

/**
 * Until Claude names a product: its words without brands, sizes, packaging or "organic", singular. The basic item is
 * the first known item found in the name ("Spinach Baby" → spinach, "Pear Asian" → pear); else its last real word.
 */
export function fallbackItem(name: string): ItemName {
  const words = normName(name).split(" ").filter(Boolean);
  const organic = words.includes("organic");
  const kept = words.filter((w) => w !== "organic" && w.length > 1 && !NOISE.has(w) && !/^\d/.test(w)).map(singular);
  const item = (kept.join(" ") || normName(name)).slice(0, 40);
  const text = ` ${kept.join(" ")} `;
  const basic = BASICS.find((b) => text.includes(` ${b} `));
  return { item, group: basic ?? kept[kept.length - 1] ?? item, organic };
}

export interface ItemName {
  /** The variety: "yellow onion". */
  item: string;
  /** The basic item, one Shopping row: "onion". */
  group: string;
  organic: boolean;
}

/** Named products. A name from before groups existed (grp NULL) gets its variety's last word until it's renamed. */
export async function itemNames(db: D1Database): Promise<Map<string, ItemName>> {
  const rows = await db
    .prepare("SELECT name_norm, item, grp, organic FROM item_names")
    .all<{ name_norm: string; item: string; grp: string | null; organic: number }>();
  return new Map(
    rows.results.map((r) => [r.name_norm, { item: r.item, group: r.grp ?? r.item.split(" ").pop() ?? r.item, organic: r.organic === 1 }])
  );
}

const TOOL = {
  name: "name_items",
  description: "Save the plain item name for each grocery product.",
  input_schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "The product's id as given." },
            item: {
              type: "string",
              description:
                "What a shopper writes on a list: lowercase, singular, common name. No brand, size, count, packaging or " +
                "'organic'. Keep the variety that matters when cooking or buying: 'red onion' vs 'yellow onion', " +
                "'roma tomato' vs 'grape tomato', 'baby spinach', 'green bell pepper', 'honeycrisp apple', 'russet potato'. " +
                "Packaged food: the generic food ('basmati rice', 'toor dal', 'paneer', 'greek yogurt'). " +
                "Salad kits, cut fruit, dips: what it is ('caesar salad kit', 'cut watermelon').",
            },
            group: {
              type: "string",
              description:
                "The basic item it is a kind of: one word or two, lowercase, singular. 'yellow onion', 'red onion', " +
                "'green onion' → 'onion'; 'honeycrisp apple', 'gala apple' → 'apple'; 'ataulfo mango' → 'mango'; " +
                "'baby spinach' → 'spinach'; 'roma tomato', 'grape tomato' → 'tomato'; 'russet potato' → 'potato' but " +
                "'sweet potato' → 'sweet potato'; 'green bell pepper' → 'bell pepper'; 'jalapeño pepper' → 'chili pepper'; " +
                "'basmati rice' → 'rice'; 'toor dal' → 'dal'. When the item is already basic, the same as item.",
            },
            organic: { type: "boolean", description: "True if the product is organic." },
          },
          required: ["id", "item", "group", "organic"],
        },
      },
    },
    required: ["items"],
  },
};

const SYSTEM = `You group grocery products from several stores so a shopper can compare the same item across stores.
For each product name, give the plain item it is, and the basic item it is a kind of. Products that are the same thing to a shopper must get exactly the same item name, whatever the brand, size or packaging ("Yellow Onion - 3 Lb", "Fresh Yellow Onions, 3 lb Bag" and "Yellow Onion" are all "yellow onion", group "onion"). Use the same group for every kind of the same basic item.
Always answer by calling name_items, with one entry per product id.`;

const ITEM_RE = /^[a-z][a-z0-9 '&-]{1,39}$/;

/**
 * Name products that have no item yet: names seen in the last 30 days (collected prices) and running deals.
 * At most CALLS_PER_RUN Claude calls (150 names each), within CATALOG_DAILY_CAP calls a day.
 */
export async function nameItems(db: D1Database, cfg: { key: string; model?: string; dailyCap?: string | number }) {
  if (!cfg.key) return { named: 0, left: 0, reason: "no ANTHROPIC_API_KEY" };
  // Names from before groups existed (grp NULL) are named again too.
  const known = new Set(
    (await db.prepare("SELECT name_norm FROM item_names WHERE grp IS NOT NULL").all<{ name_norm: string }>()).results.map((r) => r.name_norm)
  );
  const since = new Date(Date.now() - FRESH_DAYS * 86400000).toISOString();
  const names = (
    await db
      .prepare("SELECT name FROM products WHERE updated_at > ?1 UNION SELECT name FROM deals WHERE valid_to >= ?2")
      .bind(since, chicagoDay())
      .all<{ name: string }>()
  ).results.map((r) => r.name);
  const todo = new Map<string, string>(); // norm → one original name
  for (const n of names) {
    const k = normName(n);
    if (k && !known.has(k) && !todo.has(k)) todo.set(k, n);
  }
  const cap = Number(cfg.dailyCap ?? DEFAULT_CAP);
  const pending = [...todo.entries()];
  let named = 0;
  let calls = 0;
  while (pending.length && calls < CALLS_PER_RUN) {
    if ((await quotaToday(db)).catalog >= (Number.isFinite(cap) ? cap : DEFAULT_CAP)) break;
    const batch = pending.splice(0, PER_CALL);
    await addQuota(db, "catalog");
    calls++;
    let input: Record<string, unknown>;
    try {
      input = await callTool(cfg, SYSTEM, TOOL, [
        { type: "text", text: batch.map(([, n], i) => `${i}: ${n}`).join("\n") },
      ]);
    } catch (e) {
      if (e instanceof FlyerError) return { named, left: pending.length + batch.length, reason: e.message };
      throw e;
    }
    const now = new Date().toISOString();
    const stmts: D1PreparedStatement[] = [];
    const answered = new Set<number>();
    const save = (norm: string, n: ItemName) =>
      db
        .prepare(
          `INSERT INTO item_names (name_norm, item, grp, organic, decided_at) VALUES (?1, ?2, ?3, ?4, ?5)
           ON CONFLICT(name_norm) DO UPDATE SET item = excluded.item, grp = excluded.grp, organic = excluded.organic,
                                                decided_at = excluded.decided_at`
        )
        .bind(norm, n.item, n.group, n.organic ? 1 : 0, now);
    for (const raw of Array.isArray(input.items) ? input.items : []) {
      const r = raw as { id?: unknown; item?: unknown; group?: unknown; organic?: unknown };
      const i = Number(r.id);
      const entry = Number.isInteger(i) ? batch[i] : undefined;
      const clean = (v: unknown) => (typeof v === "string" ? v.toLowerCase().replace(/\s+/g, " ").trim() : "");
      const item = clean(r.item);
      const group = clean(r.group) || item;
      if (!entry || !ITEM_RE.test(item) || !ITEM_RE.test(group) || answered.has(i)) continue;
      answered.add(i);
      stmts.push(save(entry[0], { item, group, organic: r.organic === true }));
    }
    // Names Claude skipped or answered badly keep the cleaned-up name, so they aren't sent again every run.
    batch.forEach(([norm, name], i) => {
      if (answered.has(i)) return;
      stmts.push(save(norm, fallbackItem(name)));
    });
    for (let j = 0; j < stmts.length; j += 100) await db.batch(stmts.slice(j, j + 100));
    named += stmts.length;
  }
  return { named, left: pending.length, calls };
}
