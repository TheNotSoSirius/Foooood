// Foooood price collector. Runs on the owner's Mac (daily at 5 am via launchd, or by hand):
//   npm start                     collect and send prices
//   npm run dry-run               collect and print, send nothing
//   npm start -- --store aldi     only one store
//   npm start -- --term "toor dal"  only one term (handy while building an adapter)
//   npm start -- --reread         read flyers again even if an earlier run already read them
//   npm start -- --everything     every department today (Woodman's normally takes its big ones in turn)

import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { adapters } from "./adapters/index";
import { getJobs, postResults, readFlyer, readTiles } from "./api";
import { BlockedError, checkPage, politePause } from "./guard";
import { existsSync, readFileSync } from "node:fs";
import { BROWSER_OPTIONS, cookieFile, profileDir } from "./stores";
import type { StoreResult } from "./types";
import { keep, leftovers, settle } from "./unsent";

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
const REREAD = flag("--reread");
const EVERYTHING = flag("--everything");

const stamp = () => new Date().toLocaleString("en-US", { timeZone: "America/Chicago" });
// Also kept in collector/last-run.log (git-ignored), so a run can be looked at afterwards.
// (Tests point it elsewhere, so they don't wipe the log of a run in progress.)
const LOG_FILE = process.env.FOOOOOD_LOG ?? new URL("../last-run.log", import.meta.url);
try {
  writeFileSync(LOG_FILE, "");
} catch {}
const log = (msg: string) => {
  const line = `[${stamp()}] ${msg}`;
  console.log(line);
  try {
    appendFileSync(LOG_FILE, line + "\n");
  } catch {}
};

/** Print a store's result (dry run) or send it: right after the store, so finished prices don't wait for the slowest one. */
async function deliver(result: StoreResult): Promise<boolean> {
  if (DRY_RUN) {
    log(`[dry run] ${result.store_id}: ${result.status}, ${result.items.length} item(s)${result.deals ? `, ${result.deals.length} deal(s)` : ""}`);
    for (const it of result.items.slice(0, 20)) log(`   ${it.term} → ${it.name} ${it.size_text ?? ""} $${it.price}`);
    for (const d of result.deals ?? []) {
      const was = d.was_price ? ` (was $${d.was_price})` : "";
      // "$1 for 4 lb", "3 for $1 (bunch)", "$0.59 per lb", "2 for $3 (pack)"
      const deal =
        d.quantity === 1 ? `$${d.price} per ${d.per}` : d.per === "lb" || d.per === "kg" ? `$${d.price} for ${d.quantity} ${d.per}` : `${d.quantity} for $${d.price} (${d.per})`;
      const note = d.note ? ` (${d.note})` : "";
      const size = d.size_text && !d.name.toLowerCase().includes(d.size_text.toLowerCase()) ? ` ${d.size_text}` : "";
      log(`   deal: ${d.name}${size}${d.variants ? ` [${d.variants}]` : ""}: ${deal}${was}${note}, until ${d.valid_to ?? "?"}`);
    }
    return true;
  }
  const file = keep(result); // on disk first: if sending fails, the next run sends it again
  try {
    const sent = await postResults(result);
    settle(file, result, sent.deferred);
    if (sent.deferred) log(`${result.store_id}: ${sent.deferred} price(s) didn't fit in today's database budget (kept for the next run)`);
    log(
      `sent ${result.store_id}: ${sent.status}, ${sent.accepted} accepted${sent.deals ? `, ${sent.deals} deal(s)` : ""}` +
        `${sent.rejected.length ? `, ${sent.rejected.length} rejected` : ""}`
    );
  } catch (e) {
    log(`couldn't send ${result.store_id} (kept, will retry next run): ${(e as Error).message}`);
    return false;
  }
  return true;
}

async function main() {
  // Keep the Mac from idling to sleep mid-run (2026-12-23: the 5 am run lost two hours that way).
  if (process.platform === "darwin") spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" }).on("error", () => {}).unref();
  log(`Foooood collector starting${DRY_RUN ? " (dry run: nothing will be sent)" : ""}`);
  let failedSends = 0;
  // First send what earlier runs couldn't (before asking for jobs, so flyers in them count as already read).
  if (!DRY_RUN) {
    for (const { file, result } of leftovers(log)) {
      try {
        const sent = await postResults(result);
        settle(file, result, sent.deferred);
    if (sent.deferred) log(`${result.store_id}: ${sent.deferred} price(s) didn't fit in today's database budget (kept for the next run)`);
        log(`sent earlier ${result.store_id} result: ${sent.status}, ${sent.accepted} accepted${sent.deals ? `, ${sent.deals} deal(s)` : ""}`);
      } catch (e) {
        failedSends++;
        log(`earlier ${result.store_id} result still not sent (kept): ${(e as Error).message}`);
      }
    }
  }
  const jobs = await getJobs();
  const stores = jobs.stores.filter((s) => !ONLY_STORE || s.id === ONLY_STORE);
  const terms = ONLY_TERM ? [ONLY_TERM.toLowerCase()] : jobs.terms;
  log(`run ${jobs.run_id}: ${stores.length} store(s), ${terms.length} term(s)`);
  if (!terms.length) log('the watch list is empty: add items with  npm run watch -- add "basmati rice" onion');

  const add = async (result: StoreResult) => {
    if (!(await deliver(result))) failedSends++;
  };

  for (const store of stores) {
    const adapter = adapters[store.id];
    if (!adapter) {
      await add({ run_id: jobs.run_id, store_id: store.id, status: "skipped", error: "adapter not built yet", items: [] });
      log(`${store.name}: skipped (adapter not built yet)`);
      continue;
    }
    if (!terms.length && adapter.needsTerms !== false) {
      await add({ run_id: jobs.run_id, store_id: store.id, status: "skipped", error: "no terms to price", items: [] });
      log(`${store.name}: skipped (the watch list is empty: npm run watch -- add "basmati rice" onion)`);
      continue;
    }

    // Each store has its own saved profile, which remembers the store branch picked during `npm run capture`.
    const context = await chromium.launchPersistentContext(profileDir(store.id), { ...BROWSER_OPTIONS, headless: !HEADED });
    // Session cookies (e.g. Aldi's chosen store) don't survive a browser restart; load the copy capture saved.
    if (existsSync(cookieFile(store.id))) {
      try {
        await context.addCookies(JSON.parse(readFileSync(cookieFile(store.id), "utf8")));
      } catch (e) {
        log(`${store.name}: couldn't load saved cookies (${(e as Error).message})`);
      }
    }
    const page = context.pages()[0] ?? (await context.newPage());
    const started = Date.now();
    try {
      const got = await adapter.collect({
        page,
        store,
        terms,
        log: (m) => log(`${store.name}: ${m}`),
        pause: politePause,
        checkBlocked: (status) => checkPage(page, status),
        readFlyer: (piece) => readFlyer(store.id, piece),
        readTiles: (tiles) => readTiles(store.id, tiles),
        reread: REREAD,
        everything: EVERYTHING,
      });
      const out = Array.isArray(got) ? { items: got } : got;
      const partial = "error" in out ? out.error : undefined;
      await add({
        run_id: jobs.run_id, store_id: store.id, status: partial ? "error" : "ok", error: partial ?? null,
        items: out.items, deals: out.deals, flyers: out.flyers,
      });
      if (partial) log(`${store.name}: ERROR (kept what was collected): ${partial}`);
      const dealNote = out.flyers ? `, ${out.deals?.length ?? 0} deal(s) from ${out.flyers.length} new flyer image(s)` : "";
      log(`${store.name}: ${out.items.length} price(s)${dealNote} in ${Math.round((Date.now() - started) / 1000)} s`);
    } catch (e) {
      const blocked = e instanceof BlockedError;
      await add({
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

  if (failedSends) throw new Error(`${failedSends} result(s) not sent; they're kept and will be sent on the next run`);
  log("done");
}

main().catch((e) => {
  log(`FAILED: ${(e as Error).message}`);
  process.exit(1);
});
