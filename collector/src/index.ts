// Foooood price collector. Runs on the owner's Mac (twice a week via launchd, or by hand):
//   npm start                     collect and send prices
//   npm run dry-run               collect and print, send nothing
//   npm start -- --store aldi     only one store
//   npm start -- --term "toor dal"  only one term (handy while building an adapter)

import { chromium, type Browser } from "playwright";
import { adapters } from "./adapters/index";
import { getJobs, postResults } from "./api";
import { BlockedError, checkPage, politePause } from "./guard";
import type { StoreResult } from "./types";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const DRY_RUN = flag("--dry-run");
const ONLY_STORE = option("--store");
const ONLY_TERM = option("--term");
const HEADED = flag("--headed"); // watch the browser while building an adapter

const stamp = () => new Date().toLocaleString("en-US", { timeZone: "America/Chicago" });
const log = (msg: string) => console.log(`[${stamp()}] ${msg}`);

async function main() {
  log(`Foooood collector starting${DRY_RUN ? " (dry run: nothing will be sent)" : ""}`);
  const jobs = await getJobs();
  const stores = jobs.stores.filter((s) => !ONLY_STORE || s.id === ONLY_STORE);
  const terms = ONLY_TERM ? [ONLY_TERM.toLowerCase()] : jobs.terms;
  log(`run ${jobs.run_id}: ${stores.length} store(s), ${terms.length} term(s)`);
  if (!terms.length) log("the watch list is empty: add terms with POST /admin/watch (see README)");

  let browser: Browser | null = null;
  const results: StoreResult[] = [];

  for (const store of stores) {
    const adapter = adapters[store.id];
    if (!adapter) {
      results.push({ run_id: jobs.run_id, store_id: store.id, status: "skipped", error: "adapter not built yet", items: [] });
      log(`${store.name}: skipped (adapter not built yet)`);
      continue;
    }
    if (!terms.length) {
      results.push({ run_id: jobs.run_id, store_id: store.id, status: "skipped", error: "no terms to price", items: [] });
      continue;
    }

    browser ??= await chromium.launch({ headless: !HEADED });
    // A normal desktop browser in the owner's own time zone. No disguises: we don't fake anything to slip past checks.
    const context = await browser.newContext({
      locale: "en-US",
      timezoneId: "America/Chicago",
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    const started = Date.now();
    try {
      const items = await adapter.collect({
        page,
        store,
        terms,
        log: (m) => log(`${store.name}: ${m}`),
        pause: politePause,
        checkBlocked: (status) => checkPage(page, status),
      });
      results.push({ run_id: jobs.run_id, store_id: store.id, status: "ok", items });
      log(`${store.name}: ${items.length} price(s) in ${Math.round((Date.now() - started) / 1000)} s`);
    } catch (e) {
      const blocked = e instanceof BlockedError;
      results.push({
        run_id: jobs.run_id,
        store_id: store.id,
        status: blocked ? "blocked" : "error",
        error: (e as Error).message.slice(0, 400),
        items: [],
      });
      log(`${store.name}: ${blocked ? "STOPPED (blocked)" : "ERROR"}: ${(e as Error).message}`);
    } finally {
      await context.close();
    }
  }
  await browser?.close();

  for (const result of results) {
    if (DRY_RUN) {
      log(`[dry run] ${result.store_id}: ${result.status}, ${result.items.length} item(s)`);
      for (const it of result.items.slice(0, 20)) log(`   ${it.term} → ${it.name} ${it.size_text ?? ""} $${it.price}`);
      continue;
    }
    const sent = await postResults(result);
    log(`sent ${result.store_id}: ${sent.status}, ${sent.accepted} accepted${sent.rejected.length ? `, ${sent.rejected.length} rejected` : ""}`);
  }
  log("done");
}

main().catch((e) => {
  log(`FAILED: ${(e as Error).message}`);
  process.exit(1);
});
