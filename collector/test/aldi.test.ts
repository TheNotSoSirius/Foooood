// Aldi adapter: parsing and matching. Inline samples always run; saved pages in collector/fixtures/aldi/
// (from `npm run capture -- aldi`, git-ignored) are checked too when present.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { locationOf, nameMatches, resultsFor, toResult } from "../src/adapters/aldi";

let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- Inline samples shaped like Aldi's "Items" responses
const item = (over: Record<string, unknown>) => ({
  id: "items_20764-111",
  name: "Earthly Grains Gluten Free Basmati Rice",
  size: "32 oz",
  brandName: "Earthly Grains",
  productId: "111",
  productCanonicalUrl: { canonicalUrl: "https://www.aldi.us/store/aldi/products/111-basmati" },
  availability: { available: true },
  price: { viewSection: { priceValueString: "3.55", priceString: "$3.55", fullPriceString: null } },
  ...over,
});

const basic = toResult(item({}), "basmati rice")!;
ok(basic.price === 3.55 && basic.size_text === "32 oz" && basic.store_product_id === "111" && basic.in_stock === true, "basic item → result");
ok(basic.regular_price === null, "no sale → no regular price");
const sale = toResult(item({ price: { viewSection: { priceValueString: "7.79", fullPriceString: "$8.89" } } }), "x")!;
ok(sale.price === 7.79 && sale.regular_price === 8.89, "sale: price now + regular price");
const perLb = toResult(item({ size: "per lb", price: { viewSection: { priceValueString: "2.29" } } }), "x")!;
ok(perLb.size_text === "1 lb", "'per lb' → 1 lb");
ok(toResult(item({ price: { viewSection: { priceValueString: null, priceString: null } } }), "x") === null, "no price → skipped");
ok(toResult(item({ availability: { available: false } }), "x")!.in_stock === false, "out of stock recorded");
ok(locationOf("items_20764-21089428") === "20764", "store location from item id");

ok(nameMatches("Simply Nature Organic Basmati Rice", "basmati rice"), "match: both words");
ok(!nameMatches("Earthly Grains Jasmine Rice", "basmati rice"), "no match: jasmine isn't basmati");
ok(!nameMatches("Fit & Active Rice Cakes", "basmati rice"), "no match: rice cakes");
ok(nameMatches("Laxmi Toor Dal 4 lb", "toor dal") && nameMatches("Tuvar Daal", "toor dal"), "toor dal synonyms");
ok(!nameMatches("ALDI Pinto Beans", "toor dal"), "beans aren't toor dal");
ok(nameMatches("Large White Eggs", "egg"), "plural form matches");

const body = { data: { items: [item({}), item({ id: "items_20764-222", productId: "222", name: "Fit & Active Rice Cakes" }), item({})] } };
const rs = resultsFor([body, body], "basmati rice");
ok(rs.length === 1 && rs[0].store_product_id === "111", "only matching items, de-duplicated across responses");
ok(resultsFor([{ errors: [{ message: "x" }] }, null, "junk"], "rice").length === 0, "malformed bodies ignored");

// ---- Saved pages from the owner's capture, if present
const dir = join(new URL("..", import.meta.url).pathname, "fixtures", "aldi");
if (existsSync(dir)) {
  const bodies = readdirSync(dir)
    .filter((f) => f.endsWith("-api.json"))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
    .filter((d) => /operationName=Items/.test(d.url))
    .map((d) => d.body);
  const basmati = resultsFor(bodies, "basmati rice");
  ok(basmati.length >= 2 && basmati.every((r) => /basmati/i.test(r.name)), `saved pages: ${basmati.length} basmati products (${basmati.map((r) => `${r.name} ${r.size_text} $${r.price}`).join("; ")})`);
  ok(basmati.every((r) => r.price > 0 && r.store_product_id && r.url?.startsWith("https://www.aldi.us/")), "saved pages: every result has id, price and link");
  ok(resultsFor(bodies, "toor dal").length === 0, "saved pages: Aldi has no toor dal (beans/lentil soup don't count)");
} else {
  console.log("SKIP  no saved Aldi pages (run `npm run capture -- aldi` to add them)");
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
