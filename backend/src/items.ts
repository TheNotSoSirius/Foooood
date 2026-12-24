// Shopping tab, one row per item (2026-12-20): which products are the same item?
// Product names differ by store ("Yellow Onion - 3 Lb", "Fresh Yellow Onions, 3 lb Bag", "Yellow Onion Bag 5 lb"),
// so Claude names each product name once — the plain item a shopper would write on a list ("yellow onion") — and
// the name is kept in item_names. The 30-minute cron names the backlog up to 720 at a time; until a product is
// named, fallbackItem() groups it by cleaning its words.

import { callTool, chicagoDay, FlyerError } from "./flyer";
import { addQuota, quotaToday } from "./quota";
import { priceListChanged } from "./pricelist";
import { batchWithin, NAME_WRITES, writesToday } from "./writes";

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
    "approximately avg average per size sized whole count pieces piece wt weight sold " +
    // marketing words stores put in names
    "quality rich antioxidant antioxidants roastable roasting crisp crispy crunchy healthy delicious tasty natural " +
    "naturally grown locally local usda non gmo certified perfect best favorite family super ultra extra fancy choice " +
    "hand picked picked washed trimmed ready snacking seasonal premium gourmet"
  ).split(" ")
);

// Words that end in -s but aren't plurals.
const NOT_PLURAL = new Set("asparagus hummus citrus hibiscus cactus octopus couscous molasses swiss brussels lemongrass grass bass".split(" "));

const singular = (w: string) =>
  NOT_PLURAL.has(w) || /(us|is|ss)$/.test(w)
    ? w
    : w.length > 4 && w.endsWith("ies")
      ? `${w.slice(0, -3)}y`
      : w.length > 4 && w.endsWith("ves") && !/(olive|chive|clove|endive)s$/.test(w)
        ? `${w.slice(0, -3)}f`
        : w.length > 4 && /(oes|ches|shes|xes)$/.test(w)
          ? w.slice(0, -2)
          : w.length > 3 && w.endsWith("s")
            ? w.slice(0, -1)
            : w;

// One spelling for words stores (and Claude) write several ways.
const ALIASES: Record<string, string> = {
  brussel: "brussels", chile: "chili", chilli: "chili", chilie: "chili", jalapeño: "jalapeno", yoghurt: "yogurt",
  aubergine: "eggplant", garbanzo: "chickpea", scallion: "green onion", capsicum: "bell pepper", leafe: "leaf",
  courgette: "zucchini", tomatoe: "tomato", potatoe: "potato", mangoe: "mango",
};

/**
 * The one form of an item or group name, so "Brussel Sprouts", "brussels sprout" and "brussels sprouts" are one row:
 * lowercase, every word singular, spelling variants mapped. Applied when grouping (catalog) and when saving.
 */
export function canonName(s: string): string {
  const words = s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => ALIASES[singular(w)] ?? ALIASES[w] ?? singular(w));
  return words.join(" ").replace(/\s+/g, " ").trim();
}

// Basic items a product name can mention, most specific first ("sweet potato" before "potato"). Stores write names
// in any order ("Spinach Baby", "Pear Asian", "Bananas, approximately 1 lb"), so the basic item is FOUND in the
// name rather than taken from its last word.
const BASICS = (
  "sweet potato|green onion|spring onion|bell pepper|chili pepper|hot pepper|bok choy|brussels sprout|brussel sprout|collard green|" +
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

const PROCESSED = new Set(
  "chip crisp juice sauce soup dip salsa jam jelly preserve pie cake bar snack dressing powder paste puree smoothie drink cookie bread muffin cracker candy chocolate syrup vinegar oil pickle".split(" ")
);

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
  // "Potato Chips", "Mango Juice": made from produce, but not the produce itself.
  const madeFrom = kept.some((w) => PROCESSED.has(w));
  const found = madeFrom ? undefined : BASICS.find((b) => text.includes(` ${b} `));
  const basic = found === "brussel sprout" ? "brussels sprout" : found;
  // No known item in the name: the whole cleaned name is safer than guessing one word of it.
  return { item: canonName(item), group: canonName(basic ?? item), organic };
}

export interface ItemName {
  /** The variety: "yellow onion". */
  item: string;
  /** The basic item, one Shopping row: "onion". */
  group: string;
  organic: boolean;
}

/** Finished with a name: named and checked for meat by Claude, or tried 3 times. */
const FINISHED = "((source = 'claude' AND grp IS NOT NULL AND (meat_checked = 1 OR attempts >= 3)) OR (source = 'fallback' AND attempts >= 3))";
const RETRY_HOURS = 6; // a name Claude skipped or answered badly

/** Put a product's name in line for Claude, unless it's finished or already waiting. */
export const queueName = (db: D1Database, name: string) =>
  db
    .prepare(
      `INSERT OR IGNORE INTO name_queue (name_norm, name, again)
       SELECT ?1, ?2, EXISTS (SELECT 1 FROM item_names WHERE name_norm = ?1 AND source = 'claude' AND grp IS NOT NULL)
        WHERE ?1 != '' AND NOT EXISTS (SELECT 1 FROM item_names WHERE name_norm = ?1 AND ${FINISHED})`
    )
    .bind(normName(name), name);

/**
 * Once a day: queue any current product that slipped past (a save cut short, products from before the queue existed).
 * Reads every product and name, which the 30-minute run used to do each time.
 */
export async function queueMissingNames(db: D1Database, now = new Date()) {
  const known = new Set(
    (
      await db
        .prepare(`SELECT name_norm FROM item_names WHERE ${FINISHED} UNION SELECT name_norm FROM name_queue`)
        .all<{ name_norm: string }>()
    ).results.map((r) => r.name_norm)
  );
  const names = (
    await db
      .prepare("SELECT name FROM products WHERE updated_at > ?1 UNION SELECT name FROM deals WHERE valid_to >= ?2")
      .bind(new Date(now.getTime() - FRESH_DAYS * 86400000).toISOString(), chicagoDay(now))
      .all<{ name: string }>()
  ).results.map((r) => r.name);
  const missing = new Map<string, string>(); // norm → one original name
  for (const n of names) {
    const k = normName(n);
    if (k && !known.has(k) && !missing.has(k)) missing.set(k, n);
  }
  const left = await batchWithin(db, [...missing.values()].map((n) => queueName(db, n)), NAME_WRITES);
  if (!left) await db.prepare("UPDATE price_list SET names_checked = ?1 WHERE id = 1").bind(utcDay(now)).run();
  return missing.size - left;
}

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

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
                "Dairy and bakery: 'whole milk', '2% milk', 'large egg', 'unsalted butter', 'cheddar cheese', 'sour cream', " +
                "'whole wheat bread', 'white bread', 'naan', 'flour tortilla', 'hamburger bun', 'bagel', 'croissant', " +
                "'vanilla ice cream', 'chocolate ice cream', 'kulfi', 'ice cream bar', 'frozen yogurt'. " +
                "Salad kits, cut fruit, dips: what it is ('caesar salad kit', 'cut watermelon').",
            },
            group: {
              type: "string",
              description:
                "The basic item it is a kind of: one word or two, lowercase, singular. 'yellow onion', 'red onion', " +
                "'green onion' → 'onion'; 'honeycrisp apple', 'gala apple' → 'apple'; 'ataulfo mango' → 'mango'; " +
                "'baby spinach' → 'spinach'; 'roma tomato', 'grape tomato' → 'tomato'; 'russet potato' → 'potato' but " +
                "'sweet potato' → 'sweet potato'; 'green bell pepper' → 'bell pepper'; 'jalapeño pepper' → 'chili pepper'; " +
                "'basmati rice' → 'rice'; 'toor dal' → 'dal'; 'whole milk', '2% milk' → 'milk'; 'large egg' → 'egg'; " +
                "'cheddar cheese' → 'cheese'; 'greek yogurt' → 'yogurt'; 'whole wheat bread' → 'bread'; " +
                "'flour tortilla' → 'tortilla'; 'vanilla ice cream', 'mango ice cream' → 'ice cream'. " +
                "When the item is already basic, the same as item.",
            },
            organic: { type: "boolean", description: "True if the product is organic." },
            meat: {
              type: "boolean",
              description:
                "True if the product is, or normally contains, meat, poultry, fish or seafood, even when the name doesn't say so " +
                "(canned chili, supreme pizza, pizza rolls, pot stickers, worcestershire sauce, gumbo), or gelatin or lard (marshmallows, gummy candy). Eggs and dairy are not meat. " +
                "When in doubt, true: the household is strictly vegetarian.",
            },
          },
          required: ["id", "item", "group", "organic", "meat"],
        },
      },
    },
    required: ["items"],
  },
};

const SYSTEM = `You group grocery products from several stores so a shopper can compare the same item across stores.
For each product name, give the plain item it is, and the basic item it is a kind of. Products that are the same thing to a shopper must get exactly the same item name, whatever the brand, size or packaging ("Yellow Onion - 3 Lb", "Fresh Yellow Onions, 3 lb Bag" and "Yellow Onion" are all "yellow onion", group "onion"). Use the same group for every kind of the same basic item.
Always answer by calling name_items, with one entry per product id.`;

/** The group of products Claude says contain meat or fish: never shown anywhere (allCandidates in shop.ts drops them). */
export const MEAT_GROUP = "non veg";

const ITEM_RE = /^[a-z][a-z0-9 '&-]{1,39}$/;

/**
 * Name the products waiting in name_queue: at most CALLS_PER_RUN Claude calls (60 names each), within CATALOG_DAILY_CAP
 * calls a day. With nothing waiting, or the day's calls used up, it reads a handful of rows.
 */
export async function nameItems(db: D1Database, cfg: { key: string; model?: string; dailyCap?: string | number }) {
  if (!cfg.key) return { named: 0, left: 0, reason: "no ANTHROPIC_API_KEY" };
  const capRaw = Number(cfg.dailyCap ?? DEFAULT_CAP);
  const cap = Number.isFinite(capRaw) ? capRaw : DEFAULT_CAP;
  const mayAsk = async () => (await quotaToday(db)).catalog < cap && (await writesToday(db)) + PER_CALL * 5 <= NAME_WRITES;
  if (!(await mayAsk())) return { named: 0, left: null, calls: 0, reason: "today's share is used up" };
  const checked = await db.prepare("SELECT names_checked FROM price_list WHERE id = 1").first<{ names_checked: string | null }>();
  if (checked?.names_checked !== utcDay(new Date())) await queueMissingNames(db);
  // Products never named first, then older names that only still need the meat check.
  const pending = (
    await db
      .prepare("SELECT name_norm, name, again FROM name_queue WHERE try_after <= ?1 ORDER BY again, name_norm LIMIT ?2")
      .bind(new Date().toISOString(), PER_CALL * CALLS_PER_RUN)
      .all<{ name_norm: string; name: string; again: number }>()
  ).results;
  if (!pending.length) return { named: 0, left: 0, calls: 0 };
  // The basic items already in use: Claude reuses them, so batches don't drift ("onion" vs "onions" vs "onion bulb").
  const existing = (
    await db
      .prepare("SELECT grp, COUNT(*) AS n FROM item_names WHERE source = 'claude' AND grp IS NOT NULL AND grp != 'non veg' GROUP BY grp ORDER BY n DESC LIMIT 400")
      .all<{ grp: string }>()
  ).results.map((r) => r.grp);
  const system = existing.length
    ? `${SYSTEM}\nBasic items already in use — when one fits, use it exactly as written: ${existing.join(", ")}.`
    : SYSTEM;
  let named = 0;
  let calls = 0;
  while (pending.length && calls < CALLS_PER_RUN) {
    if (!(await mayAsk())) break; // leave the rest of the day's writes for the app
    const batch = pending.splice(0, PER_CALL);
    await addQuota(db, "catalog");
    calls++;
    let input: Record<string, unknown>;
    try {
      input = await callTool(cfg, system, TOOL, [
        { type: "text", text: batch.map((b, i) => `${i}: ${b.name}`).join("\n") },
      ]);
    } catch (e) {
      if (e instanceof FlyerError) return { named, left: pending.length + batch.length, reason: e.message };
      throw e;
    }
    const now = new Date().toISOString();
    const stmts: D1PreparedStatement[] = [];
    const answered = new Set<number>();
    const save = (norm: string, n: ItemName, source: "claude" | "fallback", meatChecked = false) =>
      db
        .prepare(
          `INSERT INTO item_names (name_norm, item, grp, organic, decided_at, source, attempts, meat_checked) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)
           ON CONFLICT(name_norm) DO UPDATE SET item = excluded.item, grp = excluded.grp, organic = excluded.organic,
                  decided_at = excluded.decided_at, source = excluded.source, attempts = item_names.attempts + 1,
                  meat_checked = excluded.meat_checked`
        )
        .bind(norm, n.item, n.group, n.organic ? 1 : 0, now, source, meatChecked ? 1 : 0);
    for (const raw of Array.isArray(input.items) ? input.items : []) {
      const r = raw as { id?: unknown; item?: unknown; group?: unknown; organic?: unknown; meat?: unknown };
      const i = Number(r.id);
      const entry = Number.isInteger(i) ? batch[i] : undefined;
      const clean = (v: unknown) => (typeof v === "string" ? v.toLowerCase().replace(/\s+/g, " ").trim() : "");
      const rawItem = clean(r.item);
      const rawGroup = clean(r.group) || rawItem;
      // Check Claude's answer as given, then store it in the one spelling (so "BAD NAME!!" stays refused).
      if (entry && r.meat === true && !answered.has(i)) {
        answered.add(i);
        stmts.push(save(entry.name_norm, { item: MEAT_GROUP, group: MEAT_GROUP, organic: false }, "claude", true));
        continue;
      }
      if (!entry || !ITEM_RE.test(rawItem) || !ITEM_RE.test(rawGroup) || answered.has(i)) continue;
      const item = canonName(rawItem);
      const group = canonName(rawGroup) || item;
      answered.add(i);
      stmts.push(save(entry.name_norm, { item, group, organic: r.organic === true }, "claude", r.meat === false));
    }
    // Names Claude skipped or answered badly: marked as stopgaps (shown with today's fallback rules), tried again
    // after 6 hours, at most 3 times — not sent again every run, and never kept as if Claude had named them.
    batch.forEach(({ name_norm: norm, name, again }, i) => {
      if (answered.has(i)) return;
      if (again) {
        // Claude named it before and only skipped the meat check now: keep the name, count the try.
        stmts.push(db.prepare("UPDATE item_names SET attempts = attempts + 1 WHERE name_norm = ?1").bind(norm));
        return;
      }
      stmts.push(save(norm, fallbackItem(name), "fallback"));
    });
    // Finished names leave the queue; the rest wait: a stopgap for 6 hours, a missing meat check for the next run.
    const retryAt = new Date(Date.now() + RETRY_HOURS * 3600000).toISOString();
    const queue = batch.flatMap(({ name_norm: norm }) => [
      db
        .prepare(
          `UPDATE name_queue SET again = EXISTS (SELECT 1 FROM item_names WHERE name_norm = ?1 AND source = 'claude'),
                  try_after = CASE WHEN EXISTS (SELECT 1 FROM item_names WHERE name_norm = ?1 AND source = 'claude') THEN '' ELSE ?2 END
            WHERE name_norm = ?1 AND NOT EXISTS (SELECT 1 FROM item_names WHERE name_norm = ?1 AND ${FINISHED})`
        )
        .bind(norm, retryAt),
      db.prepare(`DELETE FROM name_queue WHERE name_norm = ?1 AND EXISTS (SELECT 1 FROM item_names WHERE name_norm = ?1 AND ${FINISHED})`).bind(norm),
    ]);
    await batchWithin(db, stmts, Infinity, priceListChanged(db));
    await batchWithin(db, queue, Infinity);
    named += stmts.length;
  }
  return { named, left: pending.length, calls };
}
