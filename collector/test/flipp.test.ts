// Jewel-Osco via Flipp: picking the weekly ad, turning items into tiles, batching, dates on deals.
// Inline samples always run; Flipp responses saved by `npm run capture -- jewel` (collector/fixtures/jewel/, git-ignored)
// are checked when present.
import { existsSync, readFileSync } from "node:fs";
import { chunks, isDailyCap, isRateLimit, readPaced, flippAdsPage, flippData, flippItems, pickAds, pickWeeklyAd, tilesFrom, toDeals } from "../src/adapters/flipp";

let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

const flyer = (id: number, merchant: string, name: string, from: string, to: string) => ({
  id, merchant, name, valid_from: `${from}T00:00:00-05:00`, valid_to: `${to}T23:59:59-05:00`,
});
const data = {
  flyers: [
    flyer(1, "Jewel-Osco", "Specialty Publication", "2026-12-02", "2027-01-26"),
    flyer(2, "Jewel-Osco", "Weekly Ad", "2026-12-09", "2026-12-15"),
    flyer(3, "Jewel-Osco", "Weekly Ad", "2026-12-16", "2026-12-24"),
    flyer(4, "Mariano's", "Weekly Ad", "2026-12-16", "2026-12-22"),
    flyer(5, "Jewel-Osco", "Weekly Ad", "2026-12-23", "2026-12-30"), // preview of next week
  ],
};
ok(pickWeeklyAd(data, "Jewel-Osco", "2026-12-17")?.id === 3, "current weekly ad picked (not specialty, old, other store, or preview)");
ok(pickWeeklyAd(data, "jewel osco", "2026-12-24")?.id === 5, "overlap → the newest running ad; merchant match ignores punctuation/case");
ok(pickWeeklyAd(data, "Jewel-Osco", "2027-02-01") === null && pickWeeklyAd({}, "Jewel-Osco", "2026-12-17") === null, "nothing running → null");
ok(JSON.stringify(pickAds(data, "Jewel-Osco", "2026-12-17").map((f) => f.id)) === "[3,1]", "all current Jewel flyers: weekly ad + specialty (not old, preview or other store)");
ok(isDailyCap(new Error('POST /admin/collect/flyer/tiles → 429: {"message":"daily flyer-reading cap (FLYER_DAILY_CAP) reached"}')) && !isDailyCap(new Error("Claude 429: rate limit")) && !isRateLimit(new Error('429: {"message":"daily flyer-reading cap (FLYER_DAILY_CAP) reached"}')), "daily cap told apart from Claude's per-minute limit (no waiting on the daily cap)");
ok(flippAdsPage("60188") === "https://flipp.com/en-us/weekly_ads?postal_code=60188" && flippData("60188").endsWith("postal_code=60188") && flippItems(8268479).includes("/flyers/8268479/flyer_items"), "Flipp URLs");

const items = [
  { id: 10, name: "Hass Avocados,  Green Kiwi", price: "0.29", cutout_image_url: "https://f.wishabi.net/page_items/1/10/extra_large.jpg" },
  { id: 11, name: "Lay's Chips", price: "", cutout_image_url: "https://f.wishabi.net/page_items/1/11/extra_large.jpg" },
  { id: 12, name: "Minute Rice", price: "2.49", cutout_image_url: null },
  { id: 13, name: "Pillsbury Flour", price: "2.99", cutout_image_url: "https://elsewhere.example/x.jpg" },
  { id: 10, name: "Hass Avocados, Green Kiwi", price: "0.29", cutout_image_url: "https://f.wishabi.net/page_items/1/10/extra_large.jpg" },
];
const tiles = tilesFrom(items);
ok(tiles.length === 1 && tiles[0].id === "10" && tiles[0].name === "Hass Avocados, Green Kiwi", "only priced items with a Flipp tile image, once each");
ok(JSON.stringify(chunks([1, 2, 3, 4, 5], 2)) === "[[1,2],[3,4],[5]]", "batches of N");

const deals = toDeals("https://x/flyers/3/flyer_items", data.flyers[2] as any, [
  { tile_id: "10", name: "Hass Avocados, Green Kiwi", variants: null, size_text: null, price: 0.29, quantity: 1, per: "each", was_price: null, category: "produce", note: "with Jewel-Osco for U" },
]);
ok(deals[0].valid_from === "2026-12-16" && deals[0].valid_to === "2026-12-24" && deals[0].flyer_url.endsWith("/flyer_items") && !("tile_id" in deals[0]), "deals get the ad's dates and url");

// Pacing: rate-limit errors wait and retry the same batch; other errors stop the run.
ok(isRateLimit(new Error("Claude 429: This request would exceed your organization's rate limit")) && !isRateLimit(new Error("Claude 400")), "rate limit recognised");
const pacing = async () => {
  let calls = 0;
  const got = await readPaced([1, 2, 3], async (b) => {
    calls++;
    if (b === 2 && calls === 2) throw new Error("Claude 429: rate limit");
    return b * 10;
  }, 5, 5);
  ok(JSON.stringify(got) === "[10,20,30]" && calls === 4, `429 → wait, same batch retried (${calls} calls)`);
  let failed = false;
  await readPaced([1], async () => { throw new Error("Claude 400: bad"); }, 1, 1).catch(() => (failed = true));
  ok(failed, "other errors aren't retried");
  const t0 = Date.now();
  await readPaced([1, 2, 3], async (b) => b, 40, 1);
  ok(Date.now() - t0 >= 75, `reads spaced out (${Date.now() - t0} ms for 3 reads at 40 ms)`);
};
await pacing();

const dataFile = new URL("../fixtures/jewel/002-api.json", import.meta.url).pathname;
const itemsFile = new URL("../fixtures/jewel/003-api.json", import.meta.url).pathname;
if (existsSync(dataFile) && existsSync(itemsFile)) {
  const real = pickWeeklyAd(JSON.parse(readFileSync(dataFile, "utf8")).body, "Jewel-Osco", "2026-12-17");
  ok(real?.id === 8268479 && real.name === "Weekly Ad", `fixture: Jewel weekly ad ${real?.id}`);
  const allJewel = pickAds(JSON.parse(readFileSync(dataFile, "utf8")).body, "Jewel-Osco", "2026-12-17");
  ok(allJewel.length === 8, `fixture: all ${allJewel.length} current Jewel flyers (weekly ad, organics guide, specialty…)`);
  const t = tilesFrom(JSON.parse(readFileSync(itemsFile, "utf8")).body);
  ok(t.length > 300 && t.every((x) => x.image_url.startsWith("https://f.wishabi.net/")), `fixture: ${t.length} priced tiles`);
} else {
  console.log("SKIP  fixture checks (no collector/fixtures/jewel/002-api.json + 003-api.json)");
}

const wData = new URL("../fixtures/walmart/002-api.json", import.meta.url).pathname;
const wItems = new URL("../fixtures/walmart/004-api.json", import.meta.url).pathname;
if (existsSync(wData) && existsSync(wItems)) {
  const d = JSON.parse(readFileSync(wData, "utf8")).body;
  ok(pickWeeklyAd(d, "Walmart", "2026-12-17", /flyer|weekly ad/i)?.id === 8278048, "fixture: Walmart's Flipp flyer");
  ok(pickWeeklyAd(d, "Costco", "2026-12-17", /^flyer$/i)?.id === 8281247, "merchant names match despite Flipp's trailing spaces ('Costco ')");
  const t = tilesFrom(JSON.parse(readFileSync(wItems, "utf8")).body);
  ok(t.length >= 10 && t.length <= 16 && new Set(t.map((x) => x.name)).size === t.length, `fixture: Walmart items repeated across pages read once (${t.length})`);
} else {
  console.log("SKIP  Walmart fixture checks");
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
