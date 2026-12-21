// Aldi adapter: parsing and matching. Inline samples always run; saved pages in collector/fixtures/aldi/
// (from `npm run capture -- aldi`, git-ignored) are checked too when present.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { locationOf, nameMatches, resultsFor, shopIdOf, toResult, wrongStore } from "../src/adapters/aldi";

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
ok(basic.image_url === null, "no photo → none");
const pic = toResult(item({ viewSection: { itemImage: { url: "https://d2lnr5mha7bycj.cloudfront.net/product-image/file/large_111.jpg" } } }), "x")!;
ok(pic.image_url === "https://d2lnr5mha7bycj.cloudfront.net/product-image/file/large_111.jpg", "product photo read from viewSection.itemImage.url");
const sale = toResult(item({ price: { viewSection: { priceValueString: "7.79", fullPriceString: "$8.89" } } }), "x")!;
ok(sale.price === 7.79 && sale.regular_price === 8.89, "sale: price now + regular price");
const perLb = toResult(item({ size: "per lb", price: { viewSection: { priceValueString: "2.29" } } }), "x")!;
ok(perLb.size_text === "1 lb", "'per lb' → 1 lb");
ok(toResult(item({ price: { viewSection: { priceValueString: null, priceString: null } } }), "x") === null, "no price → skipped");
ok(toResult(item({ availability: { available: false } }), "x")!.in_stock === false, "out of stock recorded");
ok(locationOf("items_20764-21089428") === "20764", "store location from item id");
// The live bug: the run priced Aldi's default downtown store (570515) instead of the owner's (20764).
ok(/570515.*20764/.test(wrongStore(new Set(["570515"]), "20764") ?? ""), "wrong store detected (570515 vs 20764)");
ok(wrongStore(new Set(["20764"]), "20764") === null, "right store passes");
ok(wrongStore(new Set(["570515"]), null) === null, "no store set yet → no check");
ok(wrongStore(new Set(), "20764") === null, "no product data → nothing to compare");
// Same location, different shop (Delivery vs Pickup priced ~11% apart).
ok(/shop 4929.*360185/.test(wrongStore(new Set(["20764"]), "20764:360185", new Set(["4929"])) ?? ""), "wrong shop (delivery) detected");
ok(wrongStore(new Set(["20764"]), "20764:360185", new Set(["360185"])) === null, "right location + shop passes");
ok(wrongStore(new Set(["20764"]), "20764", new Set(["4929"])) === null, "location-only store_ref doesn't check shop");
const searchUrl = "https://www.aldi.us/graphql?operationName=SearchResultsPlacements&variables=" +
  encodeURIComponent(JSON.stringify({ query: "basmati rice", shopId: "360185", postalCode: "60108" }));
ok(shopIdOf(searchUrl) === "360185" && shopIdOf("https://www.aldi.us/graphql?x=1") === null, "shop id read from request variables");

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

// The live bug: main search results are nested inside SearchResultsPlacements, not in an Items response.
const placements = {
  data: { searchResultsPlacements: { placements: [
    { content: { title: "Ads", items: [] } },
    { content: { items: [
      { __typename: "ItemsItem", ...item({}) },
      { __typename: "ItemsItem", ...item({ id: "items_20764-333", productId: "333", name: "Simply Nature Organic Basmati Rice" }) },
    ] } },
  ] } },
};
ok(resultsFor([placements], "basmati rice").length === 2, "products nested in search placements are found");

// ---- Saved pages from the owner's capture, if present
const dir = join(new URL("..", import.meta.url).pathname, "fixtures", "aldi");
if (existsSync(dir)) {
  const saved = readdirSync(dir)
    .filter((f) => f.endsWith("-api.json"))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
  // Exactly what a live search sees: only the search response for that term (no stray Items batches).
  const searchFor = (q: string) =>
    saved.filter((d) => /operationName=SearchResultsPlacements/.test(d.url) && decodeURIComponent(d.url).includes(`"query":"${q}"`)).map((d) => d.body);
  const basmatiSearch = searchFor("basmati rice");
  if (basmatiSearch.length) {
    const live = resultsFor(basmatiSearch, "basmati rice");
    ok(live.length === 3, `saved search response alone yields the 3 basmati products (${live.map((r) => r.name).join("; ")})`);
  }
  const bodies = saved.map((d) => d.body);
  const basmati = resultsFor(bodies, "basmati rice");
  ok(basmati.length >= 2 && basmati.every((r) => /basmati/i.test(r.name)), `saved pages: ${basmati.length} basmati products (${basmati.map((r) => `${r.name} ${r.size_text} $${r.price}`).join("; ")})`);
  ok(basmati.every((r) => r.price > 0 && r.store_product_id && r.url?.startsWith("https://www.aldi.us/")), "saved pages: every result has id, price and link");
  ok(resultsFor(bodies, "toor dal").length === 0, "saved pages: Aldi has no toor dal (beans/lentil soup don't count)");
} else {
  console.log("SKIP  no saved Aldi pages (run `npm run capture -- aldi` to add them)");
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
