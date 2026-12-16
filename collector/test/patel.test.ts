// Patel Brothers adapter: finding the region's flyers on the promotions page, slicing, merging pieces.
// Inline samples always run; the saved page in collector/fixtures/patel/ (git-ignored) is checked when present.
import { existsSync, readFileSync } from "node:fs";
import { flyersFromHtml, mergePieces, sliceOffsets, SLICE_HEIGHT } from "../src/adapters/patel";
import type { FlyerPiece } from "../src/types";

let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// ---- Finding the region (same structure as patelbros.com/store-promotions)
const region = (title: string, stores: string[], imgs: string[]) =>
  `<div role="listitem" class="store-promo-list-item w-dyn-item" style="display: none;"><div class="hide">${title}</div>` +
  `<div class="hide w-dyn-list"><div role="list" class="w-dyn-items">` +
  stores.map((s) => `<div role="listitem" class="w-dyn-item"><div class="promo-location-name">Patel Brothers ${s}</div><p class="promo-location-address">x</p></div>`).join("") +
  `</div></div><div class="rich-text-block w-richtext">` +
  imgs.map((u) => `<img alt="" src="${u}" loading="lazy" srcset="${u.replace(".avif", "-p-500.avif")} 500w">`).join("") +
  `</div></div>`;
const html =
  `<html><body>` +
  region("Waltham Weekly Sale", ["Waltham"], ["https://cdn.x/waltham.avif"]) +
  region("Chicagoland Weekly Sale Produce Sale", ["Devon", "Niles", "Naperville", "Schaumburg"], ["https://cdn.x/ad.avif", "https://cdn.x/sale%2012.avif?a=1&amp;b=2", "https://cdn.x/ad.avif"]) +
  `</body></html>`;
const f = flyersFromHtml(html, "Schaumburg");
ok(f?.region === "Chicagoland Weekly Sale Produce Sale", `region found by store name (${f?.region})`);
ok(f?.images.length === 2 && f.images[1] === "https://cdn.x/sale%2012.avif?a=1&b=2", "full-size images only, de-duplicated, entities decoded");
ok(flyersFromHtml(html, "schaumburg")?.images.length === 2, "store name match ignores case");
ok(flyersFromHtml(html, "Waltham")?.images[0] === "https://cdn.x/waltham.avif", "another region picks its own flyer");
ok(flyersFromHtml(html, "Edison") === null && flyersFromHtml(html, "") === null, "unknown store → null");

// ---- Slicing: overlapping pieces cover the whole image
const tops = sliceOffsets(4922);
ok(JSON.stringify(tops) === JSON.stringify([0, 900, 1800, 2700, 3322]), `4922 px flyer → 5 pieces (${tops})`);
ok(JSON.stringify(sliceOffsets(1500)) === "[0]" && JSON.stringify(sliceOffsets(1600)) === "[0]", "short image → one piece");
const covered = (h: number) => sliceOffsets(h).every((y, i, a) => (i === 0 ? y === 0 : y - a[i - 1] <= SLICE_HEIGHT - 600)) && sliceOffsets(h).at(-1)! + SLICE_HEIGHT === h;
ok([1601, 2300, 3000, 4922, 9000].every(covered), "every 600 px card is whole in some piece; last piece ends at the bottom");

// ---- Merging pieces of one flyer
const item = (o: Partial<FlyerPiece["items"][0]>) => ({ name: "x", variants: null, size_text: null, price: 1, quantity: 1, per: "each" as const, was_price: null, category: "produce" as const, ...o });
const pieces: FlyerPiece[] = [
  { is_price_flyer: true, valid_from: "2026-12-10", valid_to: "2026-12-15", items: [item({ name: "Cilantro", quantity: 3, per: "bunch" }), item({ name: "Loose Red Onion", price: 0.59, per: "lb" })] },
  { is_price_flyer: true, valid_from: null, valid_to: null, items: [item({ name: "Loose  Red Onion", price: 0.59, per: "lb" }), item({ name: "Opo", price: 0.99, per: "lb" })] },
  { is_price_flyer: true, valid_from: "2026-12-10", valid_to: "2026-12-15", items: [item({ name: "Swad Khichiya", size_text: "500 G", price: 2.49, per: "pack", category: "grocery" })] },
  { is_price_flyer: true, valid_from: null, valid_to: null, items: [item({ name: "Swad Khichiya", size_text: "500 g", price: 2.49, per: "pack", was_price: 3.49, variants: "Plain, Green Chili", category: "grocery" })] },
];
const m = mergePieces("https://cdn.x/sale.avif", "Chicagoland", pieces);
ok(m.deals.length === 4, `overlap duplicates merged (${m.deals.map((d) => d.name).join(", ")})`);
const kh = m.deals.find((d) => d.name === "Swad Khichiya")!;
ok(kh.was_price === 3.49 && kh.variants === "Plain, Green Chili", "a second reading fills in what the first missed");
ok(m.deals.every((d) => d.valid_from === "2026-12-10" && d.valid_to === "2026-12-15" && d.flyer_url === "https://cdn.x/sale.avif"), "flyer dates + url on every deal");
ok(m.info.items === 4 && m.info.region === "Chicagoland" && m.info.valid_to === "2026-12-15", "flyer summary");
const ad = mergePieces("https://cdn.x/ad.avif", "Chicagoland", [{ is_price_flyer: false, valid_from: null, valid_to: null, items: [] }]);
ok(ad.deals.length === 0 && ad.info.items === 0 && ad.info.valid_to === null, "an ad image → recorded with 0 deals");

// ---- The real promotions page, when saved by `npm run capture -- patel`
const fixture = new URL("../fixtures/patel/002-page.html", import.meta.url).pathname;
if (existsSync(fixture)) {
  const real = flyersFromHtml(readFileSync(fixture, "utf8"), "Schaumburg");
  ok(/Chicagoland/.test(real?.region ?? ""), `fixture: Schaumburg is in "${real?.region}"`);
  ok(real?.images.some((u) => /merged-18-2\.avif$/.test(u)) && real.images.every((u) => !/-p-\d+\.avif$/.test(u)), `fixture: full-size Chicagoland flyer found (${real?.images.length} images)`);
} else {
  console.log("SKIP  fixture checks (no collector/fixtures/patel/002-page.html)");
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
