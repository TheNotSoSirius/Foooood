// Woodman's: flyer link → Drive file → PDF pages → Claude per page → merged deals; shop prices kept if the flyer fails.
import { PDFDocument, StandardFonts } from "pdf-lib";
import { driveFileId, flyerKey, readFlyer, splitPdf } from "../src/adapters/woodmans";
import { collectSections, sectionResults, sectionSize, termsLeft, wrongStore } from "../src/adapters/aldi";
import { BlockedError } from "../src/guard";
import type { AdapterContext, FlyerPiece } from "../src/types";

let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

async function pdfOf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]).drawText(`Page ${i + 1}: Navel Oranges 3 lb $2.99`, { x: 50, y: 700, size: 14, font });
  return doc.save();
}

const fakeCtx = (opts: { finalUrl: string; pdf: Uint8Array | null; known?: string[]; reads?: FlyerPiece[]; throwOnRead?: Error }) => {
  const asked: string[] = [];
  let read = 0;
  const request = {
    get: async (url: string) => {
      asked.push(url);
      if (url.startsWith("http://woodmans.market/")) return { url: () => opts.finalUrl, ok: () => true, status: () => 200, headers: () => ({}), body: async () => Buffer.from("") };
      const pdf = opts.pdf;
      return {
        url: () => url,
        ok: () => !!pdf,
        status: () => (pdf ? 200 : 404),
        headers: () => ({ "content-type": pdf ? "application/pdf" : "text/html" }),
        body: async () => Buffer.from(pdf ?? new TextEncoder().encode("<html>")),
      };
    },
  };
  const logs: string[] = [];
  const ctx = {
    page: { context: () => ({ request }) },
    store: { id: "woodmans", name: "Woodman's", store_ref: "130842:360246", location_label: null, zip: "60108", known_flyers: opts.known ?? [] },
    terms: [],
    log: (m: string) => logs.push(m),
    pause: async () => {},
    checkBlocked: async () => {},
    readFlyer: async (piece: { media_type: string; data: string }) => {
      if (opts.throwOnRead) throw opts.throwOnRead;
      if (piece.media_type !== "application/pdf") throw new Error("expected a PDF page");
      return (opts.reads ?? [])[read++] ?? { is_price_flyer: true, valid_from: null, valid_to: null, items: [] };
    },
    readTiles: async () => ({ items: [], skipped: [] }),
    reread: false,
  } as unknown as AdapterContext;
  return { ctx, asked, logs };
};

const item = (name: string, price: number, extra: object = {}) => ({
  name, variants: null, size_text: null, price, quantity: 1, per: "lb" as const, was_price: null, category: "produce" as const, ...extra,
});

// readFlyer throws on a flyer problem; the adapter turns that into the run's error. Mirror that here.
const flyerRun = async (ctx: AdapterContext) => {
  try {
    return { items: [], ...(await readFlyer(ctx)) };
  } catch (e) {
    if (e instanceof BlockedError) throw e;
    return { items: [], deals: [], flyers: [], error: `weekly flyer: ${(e as Error).message}` };
  }
};

// A fake storefront page: each scroll delivers the next batch of products as an "Items" response.
const product = (loc: string, id: number, name: string, price: string) => ({
  __typename: "ItemsItem", id: `items_${loc}-${id}`, productId: String(id), name, size: "1 lb",
  price: { viewSection: { priceValueString: price, priceString: `$${price}`, fullPriceString: null } },
  availability: { available: true },
});
function fakeShop(batches: unknown[][], listed: number, loc = "130842", shop = "360246") {
  const handlers: ((r: unknown) => void)[] = [];
  let next = 0;
  const visited: string[] = [];
  const respond = (op: string, body: unknown) => {
    const url = `https://shopwoodmans.com/graphql?operationName=${op}&variables=${encodeURIComponent(JSON.stringify({ shopId: shop }))}`;
    for (const h of handlers) h({ url: () => url, status: () => 200, json: async () => body });
  };
  const page = {
    on: (_e: string, h: (r: unknown) => void) => handlers.push(h),
    off: () => handlers.splice(0),
    goto: async (url: string) => {
      visited.push(url);
      next = 0;
      const ids = Array.from({ length: listed }, (_, i) => `items_${loc}-${i}`);
      respond("CollectionProducts", { data: { collectionProducts: { itemIds: ids } } });
      return { status: () => 200 };
    },
    waitForLoadState: async () => {},
    waitForResponse: async () => null,
    mouse: { wheel: async () => { if (next < batches.length) respond("Items", { data: { items: batches[next++] } }); } },
  };
  return { page, visited };
}

const main = async () => {
  const ID = "15e39nooyT6LLzkC-7lXL5JqjAdHuKrJo";
  ok(driveFileId(`https://drive.google.com/file/d/${ID}/view?pli=1`) === ID, "Drive id from a /file/d/ address");
  ok(driveFileId(`https://drive.usercontent.google.com/download?id=${ID}&export=download`) === ID, "Drive id from ?id=");
  ok(driveFileId("https://www.woodmans-food.com/weekly-flyer/") === null, "no id → null");

  const three = await pdfOf(3);
  const pages = await splitPdf(three);
  ok(pages.length === 3, "3-page flyer → 3 single-page PDFs");
  const back = await PDFDocument.load(Buffer.from(pages[1], "base64"));
  ok(back.getPageCount() === 1, "each piece is a 1-page PDF");
  ok(flyerKey(ID, three) === flyerKey(ID, three) && flyerKey(ID, three) !== flyerKey(ID, await pdfOf(2)), "same bytes → same key; new flyer → new key");

  ok(/Woodman's location 1.*130842.*capture -- woodmans/.test(wrongStore(new Set(["1"]), "130842:360246", new Set(), "Woodman's", "woodmans") ?? ""), "wrong Woodman's store named, with the woodmans capture hint");
  ok(/shop 4929.*360246/.test(wrongStore(new Set(["130842"]), "130842:360246", new Set(["4929"]), "Woodman's", "woodmans") ?? ""), "pickup/delivery shop instead of in-store is caught");

  // A full flyer read: pages merged, duplicates (same deal on 2 pages) once, dates from the pages.
  let f = fakeCtx({
    finalUrl: `https://drive.google.com/file/d/${ID}/view`,
    pdf: three,
    reads: [
      { is_price_flyer: true, valid_from: "2026-12-17", valid_to: "2026-12-23", items: [item("Navel Oranges", 2.99, { per: "pack", size_text: "3 lb" }), item("Broccoli Crowns", 0.99)] },
      { is_price_flyer: true, valid_from: "2026-12-17", valid_to: "2026-12-23", items: [item("Navel Oranges", 2.99, { per: "pack", size_text: "3 lb" })] },
      { is_price_flyer: false, valid_from: null, valid_to: null, items: [] },
    ],
  });
  let out = await flyerRun(f.ctx);
  const o = out as any;
  ok(!o.error && o.items.length === 0, "no watch-list terms → no shop search, flyer still read");
  ok(o.deals.length === 2 && o.deals.every((d: any) => d.valid_to === "2026-12-23"), `2 deals, dated (${o.deals.length})`);
  ok(o.flyers.length === 1 && o.flyers[0].url === flyerKey(ID, three) && o.flyers[0].region === "Bloomingdale", "flyer remembered by Drive id + hash");
  ok(f.asked[1] === `https://drive.google.com/uc?export=download&id=${ID}`, "PDF downloaded from Drive by id");

  // Already read → no Claude calls
  f = fakeCtx({ finalUrl: `https://drive.google.com/file/d/${ID}/view`, pdf: three, known: [flyerKey(ID, three)], throwOnRead: new Error("should not read") });
  out = await flyerRun(f.ctx);
  ok(!(out as any).error && (out as any).deals.length === 0 && f.logs.some((l) => /already read/.test(l)), "unchanged flyer isn't read again");

  // Flyer problems cost the flyer only, as an error with the run
  f = fakeCtx({ finalUrl: "https://www.woodmans-food.com/weekly-flyer/", pdf: three });
  out = await flyerRun(f.ctx);
  ok(/weekly flyer: the flyer link didn't lead to a Google Drive file/.test((out as any).error ?? ""), "link not to Drive → flyer error, run continues");
  f = fakeCtx({ finalUrl: `https://drive.google.com/file/d/${ID}/view`, pdf: null });
  out = await flyerRun(f.ctx);
  ok(/couldn't download the flyer PDF/.test((out as any).error ?? ""), "download that isn't a PDF → flyer error");
  f = fakeCtx({ finalUrl: `https://drive.google.com/file/d/${ID}/view`, pdf: three, reads: [{ is_price_flyer: true, valid_from: null, valid_to: null, items: [] }] });
  out = await flyerRun(f.ctx);
  ok(/found no deals/.test((out as any).error ?? ""), "sale flyer with no deals read → error");

  // A robot check still stops the whole store
  f = fakeCtx({ finalUrl: `https://drive.google.com/file/d/${ID}/view`, pdf: three, throwOnRead: new BlockedError("blocked") });
  let threw = false;
  try {
    await flyerRun(f.ctx);
  } catch (e) {
    threw = e instanceof BlockedError;
  }
  ok(threw, "BlockedError is not swallowed");

  // Watch-list items the produce sections already found aren't searched again
  const produceFound = sectionResults([{ data: { items: [product("130842", 1, "White Onion", "0.99"), product("130842", 5, "Cilantro Bunch", "0.69"), product("130842", 6, "Roma Tomatoes", "1.29")] } }], "fresh vegetables");
  const left = termsLeft(["onion", "cilantro", "basmati rice", "toor dal", "tomato paste"], produceFound);
  ok(left.join(",") === "basmati rice,toor dal,tomato paste", `only non-produce searched (${left.join(", ")})`);

  // Whole sections (every fruit / vegetable), read by scrolling until nothing new comes
  const veg = [
    [product("130842", 1, "White Onion", "0.99"), product("130842", 2, "Cucumber", "0.79")],
    [product("130842", 3, "Okra", "3.49"), product("130842", 1, "White Onion", "0.99")],
  ];
  ok(sectionResults([{ data: { items: veg[0] } }, { data: { items: veg[1] } }], "fresh vegetables").length === 3, "section products de-duplicated");
  ok(sectionSize([{ data: { collectionProducts: { itemIds: ["items_130842-1", "items_130842-2", "items_99-3"] } } }], "130842") === 2, "listed count from CollectionProducts, own store only");
  let shopPage = fakeShop(veg, 3);
  const ctxFor = (page: unknown) => ({ ...fakeCtx({ finalUrl: "", pdf: null }).ctx, page } as unknown as AdapterContext);
  let sec = await collectSections(ctxFor(shopPage.page), "https://shopwoodmans.com/store/woodmans-food-markets", [{ slug: "n-fresh-vegetables-55064", term: "fresh vegetables" }], "Woodman's", "woodmans");
  ok(sec.items.length === 3 && !sec.error && sec.items.every((i) => i.term === "fresh vegetables"), `whole section read: 3 of 3, filed as fresh vegetables (${sec.items.length}, ${sec.error ?? "no error"})`);
  ok(shopPage.visited[0] === "https://shopwoodmans.com/store/woodmans-food-markets/collections/n-fresh-vegetables-55064", "opens the section's page");
  shopPage = fakeShop(veg, 10);
  sec = await collectSections(ctxFor(shopPage.page), "https://shopwoodmans.com/store/woodmans-food-markets", [{ slug: "x", term: "fresh vegetables" }], "Woodman's", "woodmans");
  ok(sec.items.length === 3 && /read 3 of 10/.test(sec.error ?? ""), "section far short of its list → kept, with an error note");
  shopPage = fakeShop([[product("130842", 1, "White Onion", "0.99")]], 1, "130842", "4929");
  let wrong = "";
  try {
    await collectSections(ctxFor(shopPage.page), "https://x", [{ slug: "x", term: "fresh vegetables" }], "Woodman's", "woodmans");
  } catch (e) {
    wrong = (e as Error).message;
  }
  ok(/shop 4929.*360246/.test(wrong), "delivery/pickup prices in a section → stopped, nothing sent");

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
};
main();
