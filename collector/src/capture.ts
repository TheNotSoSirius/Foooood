// Capture tool for building a store adapter (run on the Mac, with a visible browser):
//   npm run capture -- aldi
// 1. A browser window opens on the store's website, using that store's saved profile.
// 2. Pick your local store (e.g. Carol Stream) if the site asks, so prices are local.
// 3. Search for 2 items, like "basmati rice" and "toor dal", and let each results page finish loading.
// 4. Close the window.
// Every page you visit (rendered HTML + a screenshot) and every JSON response that mentions prices is saved to
// collector/fixtures/<store>/ (git-ignored). The store choice stays in the profile for later collector runs.
// It browses only where you click, at your pace; it never solves or skips any check.

import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER_OPTIONS, cookieFile, profileDir, STORE_SITES } from "./stores";

const storeId = process.argv[2];
if (!storeId || !STORE_SITES[storeId]) {
  console.error(`Usage: npm run capture -- <store>   (one of: ${Object.keys(STORE_SITES).join(", ")})`);
  process.exit(1);
}

const outDir = join(new URL("..", import.meta.url).pathname, "fixtures", storeId);
mkdirSync(outDir, { recursive: true });
const MAX_FILE = 3_000_000;
let n = 0;
const name = (kind: string, ext: string) => `${String(++n).padStart(3, "0")}-${kind}.${ext}`;

const context = await chromium.launchPersistentContext(profileDir(storeId), { ...BROWSER_OPTIONS, headless: false });
const page = context.pages()[0] ?? (await context.newPage());

page.on("response", async (res) => {
  try {
    const type = res.headers()["content-type"] ?? "";
    if (!type.includes("json")) return;
    const body = await res.text();
    if (body.length > MAX_FILE || !/"[a-z_]*price[a-z_]*"/i.test(body)) return;
    const file = name("api", "json");
    writeFileSync(join(outDir, file), JSON.stringify({ url: res.url(), status: res.status(), body: JSON.parse(body) }, null, 1));
    console.log(`saved ${file}  ← ${res.url().slice(0, 120)}`);
  } catch {
    /* not JSON after all, or the page went away */
  }
});

let saving = Promise.resolve();
page.on("load", () => {
  saving = saving.then(async () => {
    try {
      await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
      const html = await page.content();
      if (html.length > MAX_FILE) return;
      const base = name("page", "html");
      writeFileSync(join(outDir, base), `<!-- ${page.url()} -->\n${html}`);
      await page.screenshot({ path: join(outDir, base.replace(".html", ".png")), fullPage: false });
      console.log(`saved ${base}  ← ${page.url().slice(0, 120)}`);
    } catch {
      /* window closed mid-save */
    }
  });
});

// Keep a copy of all cookies (session ones too) every few seconds: the last copy before the window closes is what
// later collector runs load, so they price the store picked here.
const saveCookies = async () => {
  try {
    writeFileSync(cookieFile(storeId), JSON.stringify(await context.cookies(), null, 1));
  } catch {
    /* closing */
  }
};
const timer = setInterval(saveCookies, 3000);
page.on("load", () => void saveCookies());

console.log(`Opening ${STORE_SITES[storeId]} … pick your local store, search 2 items, then close the window.`);
await page.goto(STORE_SITES[storeId]);
// On a Mac, closing the last window leaves the browser running (no Cmd+Q), so finish when no tab is left too.
await new Promise<void>((resolve) => {
  context.on("close", () => resolve());
  context.on("page", (p) => p.on("close", lastTabClosed));
  page.on("close", lastTabClosed);
  async function lastTabClosed() {
    if (context.pages().length > 0) return;
    await saveCookies();
    await context.close().catch(() => {});
    resolve();
  }
});
clearInterval(timer);
await saving.catch(() => {});
console.log(`Done. Files are in collector/fixtures/${storeId}/`);
