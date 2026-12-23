// Foooood Price Reader. Runs ONLY when the owner taps "Update Prices" in the Foooood app:
// the app queues a request on our server; this extension asks the server once a minute whether there is one
// (the server is ours, the stores are not contacted), and when there is, reads that store's fruits & vegetables,
// dairy & eggs, bread & bakery and ice cream pages in a background tab of this browser, one page at a time, and sends
// the prices back section by section. Since 2026-12-23 each tap also reads one group of the other food departments
// (`rounds`: three taps cover them all), so a tap stays a tap's worth of pages. Never meat, seafood or alcohol.
// It stops a store at any robot check, CAPTCHA, sign-in page or wrong store. It never retries or works around one.

const API = "https://foooood-api.smitthakkar.workers.dev";
const PAGE_PAUSE_MS = 4000;   // between pages, so a read is no faster than a person paging through
const LOAD_TIMEOUT_MS = 30000;

const STORES = {
  jewel: {
    name: "Jewel-Osco",
    storeRef: "2346", // Carol Stream
    maxPages: 20,
    sections: [
      { category: "vegetables", url: (p) => `https://www.jewelosco.com/shop/aisles/fruits-vegetables/fresh-vegetables-herbs.html?sort=&page=${p}&loc=2346` },
      { category: "fruits", url: (p) => `https://www.jewelosco.com/shop/aisles/fruits-vegetables/fresh-fruits.html?sort=&page=${p}&loc=2346` },
      // Whole aisles: their sub-aisles (Milk, Eggs, Cheese…) are found on the aisle page and each read page by page.
      { category: "dairy", aisle: "https://www.jewelosco.com/shop/aisles/dairy-eggs-cheese.html?loc=2346", subPrefix: "/shop/aisles/dairy-eggs-cheese/", maxPages: 30 },
      { category: "bakery", aisle: "https://www.jewelosco.com/shop/aisles/bread-bakery.html?loc=2346", subPrefix: "/shop/aisles/bread-bakery/", maxPages: 30 },
      { category: "icecream", url: (p) => `https://www.jewelosco.com/shop/aisles/frozen-foods/ice-cream-novelties.html?sort=&page=${p}&loc=2346`, maxPages: 20, optional: true },
    ],
    rounds: [
      [
        { category: "frozen", aisle: "https://www.jewelosco.com/shop/aisles/frozen-foods.html?loc=2346", subPrefix: "/shop/aisles/frozen-foods/", maxPages: 4 },
        { category: "breakfast", aisle: "https://www.jewelosco.com/shop/aisles/breakfast-cereal.html?loc=2346", subPrefix: "/shop/aisles/breakfast-cereal/", maxPages: 4 },
        { category: "deli", aisle: "https://www.jewelosco.com/shop/aisles/deli.html?loc=2346", subPrefix: "/shop/aisles/deli/", maxPages: 4 },
      ],
      [
        { category: "pantry", aisle: "https://www.jewelosco.com/shop/aisles/canned-goods-soups.html?loc=2346", subPrefix: "/shop/aisles/canned-goods-soups/", maxPages: 4 },
        { category: "pantry", aisle: "https://www.jewelosco.com/shop/aisles/condiments-spice-bake.html?loc=2346", subPrefix: "/shop/aisles/condiments-spice-bake/", maxPages: 4 },
        { category: "pantry", aisle: "https://www.jewelosco.com/shop/aisles/international-cuisine.html?loc=2346", subPrefix: "/shop/aisles/international-cuisine/", maxPages: 4 },
      ],
      [
        { category: "pantry", aisle: "https://www.jewelosco.com/shop/aisles/grains-pasta-sides.html?loc=2346", subPrefix: "/shop/aisles/grains-pasta-sides/", maxPages: 4 },
        { category: "snacks", aisle: "https://www.jewelosco.com/shop/aisles/cookies-snacks-candy.html?loc=2346", subPrefix: "/shop/aisles/cookies-snacks-candy/", maxPages: 4 },
        { category: "drinks", aisle: "https://www.jewelosco.com/shop/aisles/beverages.html?loc=2346", subPrefix: "/shop/aisles/beverages/", maxPages: 4 },
      ],
    ],
  },
  walmart: {
    name: "Walmart",
    storeRef: "1553", // Bloomingdale
    maxPages: 15,
    sections: [
      { category: "vegetables", url: (p) => `https://www.walmart.com/browse/food/fresh-vegetables/976759_976793_8910423?page=${p}` },
      { category: "fruits", url: (p) => `https://www.walmart.com/browse/food/fresh-fruits/976759_976793_9756351?page=${p}` },
      { category: "dairy", url: (p) => `https://www.walmart.com/browse/food/dairy-eggs/976759_9176907?page=${p}`, maxPages: 25, optional: true },
      { category: "bakery", url: (p) => `https://www.walmart.com/browse/food/bakery-bread/976759_976779?page=${p}`, maxPages: 25, optional: true },
      { category: "icecream", url: (p) => `https://www.walmart.com/browse/food/ice-cream-novelties/976759_976791_1518625?page=${p}`, maxPages: 25, optional: true },
    ],
    rounds: [
      [
        { category: "frozen", url: (p) => `https://www.walmart.com/browse/food/frozen-foods/976759_976791?page=${p}`, maxPages: 15, optional: true },
        { category: "breakfast", url: (p) => `https://www.walmart.com/browse/food/breakfast-cereal/976759_976783?page=${p}`, maxPages: 15, optional: true },
      ],
      [
        { category: "pantry", url: (p) => `https://www.walmart.com/browse/food/pantry/976759_976794?page=${p}`, maxPages: 15, optional: true },
      ],
      [
        { category: "snacks", url: (p) => `https://www.walmart.com/browse/food/snacks-cookies-chips/976759_976787?page=${p}`, maxPages: 15, optional: true },
        { category: "snacks", url: (p) => `https://www.walmart.com/browse/food/candy/976759_1096070?page=${p}`, maxPages: 15, optional: true },
        { category: "drinks", url: (p) => `https://www.walmart.com/browse/food/beverages/976759_976782?page=${p}`, maxPages: 15, optional: true },
      ],
    ],
  },
};

// Sub-aisles never opened: meat and fish (the owner's hard rule), catering, alcohol. The server also drops meat by name.
const SKIP_AISLE = /meat|seafood|poultry|chicken|beef|pork|turkey|sausage|bacon|jerky|sushi|catering|wine|beer|spirits|liquor|(^|-)(ham|fish|tuna|ice)(-|$)/i;
const skipAisle = (url) => SKIP_AISLE.test(new URL(url).pathname.split("/").pop().replace(".html", "")) && !/meatless|plant-based|ice-cream/i.test(url);

// ---------------------------------------------------------------- log + settings

async function log(text) {
  const { logLines = [] } = await chrome.storage.local.get("logLines");
  logLines.unshift(`${new Date().toLocaleString()}  ${text}`);
  await chrome.storage.local.set({ logLines: logLines.slice(0, 40) });
}

async function token() {
  const { adminToken } = await chrome.storage.local.get("adminToken");
  return adminToken || null;
}

async function api(path, init = {}) {
  const t = await token();
  if (!t) throw new Error("no admin token set (open the extension's options)");
  const r = await fetch(API + path, {
    ...init,
    headers: { authorization: `Bearer ${t}`, "content-type": "application/json", ...(init.headers || {}) },
  });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

// ---------------------------------------------------------------- the minute check

chrome.runtime.onInstalled.addListener(() => chrome.alarms.create("check", { periodInMinutes: 1 }));
chrome.runtime.onStartup.addListener(() => chrome.alarms.create("check", { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "check") checkForRequest();
});
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === "check-now") checkForRequest().then(() => reply({ ok: true }));
  return true;
});

let busy = false;
async function checkForRequest() {
  if (busy || !(await token())) return;
  busy = true;
  try {
    // Several stores may be queued (one tap queues Jewel and Walmart): take them one after another.
    for (let i = 0; i < 4; i++) {
      const { job } = await api("/admin/browser/next");
      if (!job) break;
      await runJob(job);
    }
  } catch (e) {
    await log(`check failed: ${e.message}`);
  } finally {
    busy = false;
  }
}

// ---------------------------------------------------------------- one store

async function runJob(job) {
  const store = STORES[job.store_id];
  if (!store) {
    await api("/admin/browser/result", { method: "POST", body: JSON.stringify({ id: job.id, status: "error", error: "this extension doesn't know that store" }) });
    return;
  }
  // Everyday sections, plus this tap's group of the other departments (the next group next time).
  const roundKey = `round_${job.store_id}`;
  const round = ((await chrome.storage.local.get(roundKey))[roundKey] || 0) % store.rounds.length;
  const wanted = [...store.sections, ...store.rounds[round]];
  await log(`${store.name}: reading ${[...new Set(wanted.map((s) => s.category))].join(", ")}…`);
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  let items = []; // read but not yet sent
  let saved = 0;
  // A finished section is sent right away, so a stop later on doesn't throw it out.
  const send = async () => {
    if (!items.length) return;
    const res = await api("/admin/browser/result", { method: "POST", body: JSON.stringify({ id: job.id, status: "partial", pages, items }) });
    saved = res.accepted;
    items = [];
  };
  const seen = new Set();
  let pages = 0;
  let stop = null; // { status, error }
  try {
    // An aisle section becomes one section per sub-aisle found on its page (or the aisle itself if none are).
    const sections = [];
    for (const section of wanted) {
      if (!section.aisle) {
        sections.push(section);
        continue;
      }
      await loadTab(tab.id, section.aisle);
      pages++;
      const found = await readPage(tab.id, findSubAisles, section.subPrefix);
      if (found.state === "blocked") {
        stop = { status: "blocked", error: found.message };
        break;
      }
      if (found.state !== "ok") {
        await log(`${store.name}: ${section.category}: skipped (${found.message})`);
        continue;
      }
      const subs = (found.links.length ? found.links : [section.aisle.split("?")[0]]).filter((u) => !skipAisle(u));
      await log(`${store.name}: ${section.category}: ${subs.length} sub-aisle(s)`);
      for (const sub of subs) {
        const base = sub.split("?")[0];
        sections.push({ category: section.category, maxPages: section.maxPages, optional: true, url: (p) => `${base}?sort=&page=${p}&loc=${store.storeRef}` });
      }
      await sleep(PAGE_PAUSE_MS);
    }
    for (const section of stop ? [] : sections) {
      for (let page = 1; page <= (section.maxPages || store.maxPages) && !stop; page++) {
        await loadTab(tab.id, section.url(page));
        pages++;
        const result = await readPage(tab.id, job.store_id === "jewel" ? readJewelPage : readWalmartPage, store.storeRef);
        if (result.state !== "ok") {
          // Dairy and bakery are extras: a page that doesn't load (an address the store changed) skips that section
          // and keeps the fruits & vegetables. A robot check always stops the whole store.
          if (section.optional && !/robot check/i.test(result.message || "")) {
            await log(`${store.name}: ${section.category}: skipped a section (${result.message})`);
            break;
          }
          stop = { status: result.state === "blocked" ? "blocked" : "error", error: result.message };
          break;
        }
        let fresh = 0;
        for (const it of result.items) {
          if (seen.has(it.store_product_id)) continue;
          seen.add(it.store_product_id);
          items.push({ ...it, category: section.category });
          fresh++;
        }
        if (fresh === 0 || (result.lastPage && page >= result.lastPage)) break; // past the last page
        await sleep(PAGE_PAUSE_MS);
      }
      if (stop) break;
      await send();
    }
    if (!stop) await chrome.storage.local.set({ [roundKey]: round + 1 });
  } catch (e) {
    stop = { status: "error", error: String(e.message || e).slice(0, 300) };
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
  const body = stop ? { id: job.id, status: stop.status, error: stop.error, pages } : { id: job.id, status: "ok", pages, items };
  try {
    const res = await api("/admin/browser/result", { method: "POST", body: JSON.stringify(body) });
    await log(stop ? `${store.name}: stopped (${stop.status}) — ${stop.error}${saved ? `; ${saved} prices from finished sections kept` : ""}` : `${store.name}: saved ${res.accepted} prices from ${pages} pages`);
  } catch (e) {
    await log(`${store.name}: couldn't send results: ${e.message}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run a page reader in the tab. Jewel rewrites its own address right after loading (adds its store and sort
 * settings), which reloads the page and wipes out a reader that was waiting for products: then the result comes
 * back empty, and we read the reloaded page again (a few tries, a couple of seconds apart).
 */
async function readPage(tabId, reader, storeRef) {
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await sleep(2500);
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: reader, args: [storeRef] });
      if (res && res.result && typeof res.result.state === "string") return res.result;
      lastError = "the page reloaded while it was being read";
    } catch (e) {
      lastError = String(e.message || e); // e.g. "Frame was removed" mid-reload
    }
  }
  return { state: "error", message: `couldn't read the page (${lastError})`, items: [] };
}

/** Runs in the tab: the sub-aisle links on an aisle page (Jewel), or a robot check. */
async function findSubAisles(prefix) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shown = (el) => el && el.offsetWidth > 60 && el.offsetHeight > 60;
  const challenge = () =>
    [...document.querySelectorAll('iframe[src*="captcha"], iframe[src*="hcaptcha"], iframe[title*="challenge" i], #px-captcha')].some(shown) ||
    /access denied|verify you are human|are you a robot|unusual activity/i.test(document.body?.innerText || "");
  let links = [];
  for (let i = 0; i < 24; i++) {
    if (challenge()) return { state: "blocked", message: "Jewel-Osco showed a robot check", links: [] };
    links = [...document.querySelectorAll(`a[href*="${prefix}"]`)]
      .map((a) => a.href.split("?")[0].split("#")[0])
      .filter((h) => h.endsWith(".html") && new URL(h).pathname.startsWith(prefix));
    if (links.length) break;
    await wait(500);
  }
  return { state: "ok", links: [...new Set(links)].slice(0, 30) };
}

function loadTab(tabId, url) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("page took too long to load"));
    }, LOAD_TIMEOUT_MS);
    const listener = (id, info, tab) => {
      // The new tab's own blank page also reports "complete", sometimes after we've asked for the store's page:
      // reading then failed with 'Cannot access contents of url "about:blank"'. Only the store's page counts.
      if (id === tabId && info.status === "complete" && /^https?:/.test(tab?.url || "")) {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url }).catch((e) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      reject(e);
    });
  });
}

// ---------------------------------------------------------------- page readers (run inside the store's page)
// Each returns { state: "ok" | "blocked" | "error", message?, items, lastPage? }. They only read what is on the page.

async function readJewelPage(storeRef) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // A check you can see. (Jewel always carries an invisible reCAPTCHA frame; that alone is not a check.)
  const shown = (el) => el && el.offsetWidth > 60 && el.offsetHeight > 60;
  const challenge = () =>
    [...document.querySelectorAll('iframe[src*="captcha"], iframe[src*="hcaptcha"], iframe[title*="challenge" i], #px-captcha')].some(shown) ||
    /access denied|verify you are human|are you a robot|unusual activity/i.test(document.body?.innerText || "");
  // Products are drawn after load; give them up to 15 s.
  let cards = [];
  for (let i = 0; i < 30; i++) {
    if (challenge()) return { state: "blocked", message: "Jewel-Osco showed a robot check", items: [] };
    cards = [...document.querySelectorAll("product-item-al-v2, product-item-v2")];
    if (cards.length) break;
    if (/no (results|products) found|0 results/i.test(document.body?.innerText || "")) return { state: "ok", items: [] };
    await wait(500);
  }
  if (!cards.length) return { state: "blocked", message: "Jewel-Osco's products never loaded (it may be blocking automated browsing)", items: [] };
  const loc = new URL(location.href).searchParams.get("loc");
  if (loc && loc !== storeRef) return { state: "error", message: `Jewel-Osco is set to store ${loc}, not Carol Stream (${storeRef})`, items: [] };

  const num = (s) => {
    const m = /\$\s*([\d,]+(?:\.\d+)?)/.exec(s || "");
    return m ? Number(m[1].replace(/,/g, "")) : null;
  };
  const items = cards
    .map((c) => {
      const idEl = [...c.querySelectorAll("[id]")].find((e) => /^pg\d+container$/.test(e.id));
      const id = idEl ? idEl.id.slice(2, -"container".length) : null;
      const name = c.querySelector('[data-qa="prd-itm-pttl"]')?.innerText.trim();
      const sr = [...c.querySelectorAll(".sr-only")].map((e) => e.innerText.trim());
      const price = num(sr.find((s) => /^your price/i.test(s)));
      const regular = num(sr.find((s) => /^original price/i.test(s)));
      const per = /^price per\s+(.+?)\s+\$\s*([\d.,]+)/i.exec(sr.find((s) => /^price per/i.test(s)) || "");
      const link = c.querySelector('a[href*="product-details"]');
      // The card's photo (Albertsons' image server, keyed by product id).
      const img = c.querySelector('img[src*="albertsons-media"], img[data-src*="albertsons-media"]');
      const imgSrc = (img && (img.getAttribute("src") || img.getAttribute("data-src"))) || "";
      const photo = imgSrc ? (imgSrc.startsWith("//") ? `https:${imgSrc}` : imgSrc).split("?")[0] : id ? `https://images.albertsons-media.com/is/image/ABS/${id}` : null;
      return {
        store_product_id: id,
        name,
        price,
        regular_price: regular,
        unit_price_text: per ? `$${per[2]} / ${per[1]}` : null,
        url: link ? link.href.split("?")[0] : id ? `https://www.jewelosco.com/shop/product-details.${id}.html` : null,
        in_stock: !/out of stock/i.test(c.innerText),
        image_url: photo && photo.startsWith("https://") ? photo : null,
      };
    })
    .filter((x) => x.store_product_id && x.name && x.price);
  return { state: "ok", items };
}

async function readWalmartPage(storeRef) {
  const text = document.body?.innerText || "";
  const shown = (el) => el && el.offsetWidth > 60 && el.offsetHeight > 60;
  if (/robot or human|press (&|and) hold|verify (that )?you are human/i.test(text) || shown(document.querySelector("#px-captcha")) || /\/blocked/.test(location.pathname)) {
    return { state: "blocked", message: "Walmart showed a robot check", items: [] };
  }
  const nd = document.getElementById("__NEXT_DATA__");
  if (!nd) return { state: "error", message: "Walmart's page has no product data (layout changed?)", items: [] };
  let data;
  try {
    data = JSON.parse(nd.textContent);
  } catch {
    return { state: "error", message: "Walmart's product data didn't parse", items: [] };
  }
  // Which store the prices are for: the most common store id in the page data.
  const counts = {};
  for (const m of nd.textContent.matchAll(/"storeId":"?(\d+)/g)) if (m[1] !== "0") counts[m[1]] = (counts[m[1]] || 0) + 1;
  const store = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (store && store !== storeRef) return { state: "error", message: `Walmart is set to store ${store}, not Bloomingdale (${storeRef})`, items: [] };

  const result = data?.props?.pageProps?.initialData?.searchResult;
  if (!result) return { state: "error", message: "Walmart's page has no search results (layout changed?)", items: [] };
  const all = (result.itemStacks || []).flatMap((s) => s.items || []).filter((i) => i && i.usItemId && i.name);
  const items = all
    .filter((i) => !i.sellerName || /walmart/i.test(i.sellerName)) // store items, not marketplace sellers
    .map((i) => {
      const lines = i.priceInfo?.priceDetails?.priceLines || [];
      const val = (type, key) => lines.find((l) => l.lineType === type)?.values?.find((v) => !key || v.key === key)?.value;
      const price = Number(val("CURRENT_PRICE", "PRICE") ?? val("DISCOUNTED_PRICE", "PRICE") ?? i.price);
      const was = Number(val("COMPARISON", "WAS_PRICE")) || null;
      return {
        store_product_id: String(i.usItemId),
        name: i.name,
        price: Number.isFinite(price) && price > 0 ? price : null,
        regular_price: was,
        unit_price_text: val("UNIT_PRICE", "UNIT_PRICE") || null,
        url: i.canonicalUrl ? `https://www.walmart.com${i.canonicalUrl.split("?")[0]}` : null,
        in_stock: i.availabilityStatusV2?.value ? i.availabilityStatusV2.value === "IN_STOCK" : null,
        // Walmart's product photo, at a card-sized width.
        image_url: (() => {
          const u = (i.imageInfo?.thumbnailUrl || i.image || "").split("?")[0];
          return u.startsWith("https://") ? `${u}?odnHeight=300&odnWidth=300&odnBg=FFFFFF` : null;
        })(),
      };
    })
    .filter((x) => x.price);
  return { state: "ok", items, lastPage: result.paginationV2?.maxPage || null };
}
