// Foooood API.
// Public (read-only): /health, /v1/channels, /v1/channels/suggested, /v1/channels/find?q= (+ POST /v1/channels/subscribe|unsubscribe {id}), /v1/tonight?top=UC…&favorites=UC…&avoid=<videoIds>&fresh=1&picks=10 (picks + list; fresh=1 re-reads every channel now), /v1/search?q=&top=UC…&favorites=UC…, /v1/suggestions (M4)
// Preferences on Tonight + Search: &max_minutes=45&dislike=mushroom,karela&regions=punjabi (see src/prefs.ts)
// Public: GET /v1/recipes/<videoId> (reads it with Claude if needed; re-fetches from YouTube if it expired)
// Admin (Bearer ADMIN_TOKEN): POST /admin/channels/resolve, /admin/channels/review, /admin/purge, /admin/extract
// Price collector (Phase 2): GET /admin/collect/jobs, POST /admin/collect/results, GET+POST /admin/watch, POST /admin/stores
// Flyers (P3): POST /admin/collect/flyer/read (one image piece → sale items, via Claude)
//              POST /admin/collect/flyer/tiles (Flipp weekly-ad tiles → deal terms, via Claude)
// Public prices: GET /v1/stores, GET /v1/prices?term=… (includes current flyer deals), GET /v1/deals?store=patel
// Shopping (S2): POST /v1/match (list items → matching products, judged by Claude once), POST /v1/match/feedback
// Shopping tab: GET /v1/catalog (one row per item: every store's best price + all products behind it);
//   products are named by Claude once (items.ts, cron + GET /admin/catalog/name)
// Shopping (S4): POST /v1/plan (list + amounts → cheapest stores to visit, what to buy where)
// Households (Phase 5, see src/household.ts): /v1/household/*, X-Foooood-Device header, per-household caps
// Sync: POST /v1/sync/push, GET /v1/sync/pull?since=N (Bearer token; device-encrypted records, newest change wins)
// Update Prices: POST+GET /v1/price-refresh (app), GET /admin/browser/next + POST /admin/browser/result (our Chrome
//   extension on the owner's Mac reads Jewel/Walmart fruits & vegetables in his browser, only when he taps the button)
// Receipts: POST /v1/receipt (photo slices → items bought, kept as prices at known stores; Claude vision, daily cap)
// Inventory: POST /v1/shelf-life (items → days they stay good, Claude-suggested once per item)
// Cron: every 30 min read unread recipes; daily purge of expired YouTube data + channel refresh (30-day policy)

import { resolveChannels, reviewChannels } from "./channels";
import { quotaToday } from "./quota";
import { isWriteLimit, tolerant, WRITE_LIMIT_MESSAGE } from "./writes";
import { FeedError, search, tonight } from "./feed";
import { findChannels, subscribe, suggestedChannels, SuggestError, unsubscribe } from "./suggest";
import { scopeOf } from "./scope";
import { pushMaintenance, receivePush, verifyPush } from "./push";
import { ownerUsage } from "./usage";
import {
  adminInvite, approveDevice, askClaudeFor, capKindOf, deleteHousehold, denyDevice, deviceCode, DeviceAuth, deviceOf, deviceRequest,
  deviceRequestStatus, householdInfo, HouseholdError, inviteHousehold, joinHousehold, leaveHousehold, needsDevice,
  pauseInvited, removeDevice, renameDevice, removeInvited, useHouseholdCap,
} from "./household";
import { purge } from "./purge";
import { ClaudeConfig, extractBacklog, getRecipe } from "./recipes";
import { parsePrefs } from "./prefs";
import {
  CollectError, getJobs, ingestResults, latestPrices, listWatch, purgePrices, ResultsBody, storesStatus, updateStore, updateWatch,
} from "./collect";
import { FlyerError, listDeals, readFlyerPiece, readFlyerTiles } from "./flyer";
import { catalog, matchItems, saveFeedback } from "./shop";
import { nameItems } from "./items";
import { makePlan } from "./plan";
import { counted, saveReads } from "./reads";
import { priceListState, type PriceListStore } from "./pricelist";
import { shelfLife } from "./shelf";
import { readReceipt } from "./receipt";
import { checkAccess, pull, push, spaceOf } from "./sync";
import { BrowserError, BrowserResult, nextJob, refreshStatus, requestRefresh, saveResult } from "./browser";

export interface Env {
  DB: D1Database;
  YOUTUBE_API_KEY: string;
  ANTHROPIC_API_KEY: string;
  ADMIN_TOKEN: string;
  CLAUDE_MODEL?: string;
  CLAUDE_DAILY_CAP?: string;
  FLYER_DAILY_CAP?: string;
  MATCH_DAILY_CAP?: string;
  SHELF_DAILY_CAP?: string;
  RECEIPT_DAILY_CAP?: string;
  CATALOG_DAILY_CAP?: string;
  /** "1" once the owner's devices have joined: then every /v1 call (but sync and household) needs a device. */
  REQUIRE_DEVICE?: string;
  /** Key for the address fingerprint (falls back to ADMIN_TOKEN). */
  ADDRESS_SECRET?: string;
  /** Signs YouTube's push notifications (push.ts). Unset: push stays off and the free feed does it all. */
  PUSH_SECRET?: string;
  /** This Worker's address, for the hub's callback (default: the workers.dev address). */
  PUBLIC_URL?: string;
  /** Keeps the finished price list (pricelist.ts). Unset: it's built from the database on every load. */
  PRICE_LIST?: KVNamespace;
  /** This deploy's id: a new deploy builds a new price list. */
  VERSION?: WorkerVersionMetadata;
}

const priceStore = (env: Env): PriceListStore => ({ kv: env.PRICE_LIST, deploy: env.VERSION?.id });

const claudeConfig = (env: Env): ClaudeConfig => ({
  key: env.ANTHROPIC_API_KEY,
  model: env.CLAUDE_MODEL,
  dailyCap: env.CLAUDE_DAILY_CAP,
  db: env.DB,
});

export const EXTRACT_CRON = "*/30 * * * *";
/** Push renewals + backup feed reads, on its own run (Cloudflare counts outbound calls per run). */
export const PUSH_CRON = "15,45 * * * *";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

/** Constant-time check of the Authorization: Bearer header against ADMIN_TOKEN. */
function isAdmin(request: Request, env: Env): boolean {
  if (!env.ADMIN_TOKEN) return false;
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  const enc = new TextEncoder();
  const a = enc.encode(given);
  const b = enc.encode(env.ADMIN_TOKEN);
  if (a.byteLength !== b.byteLength) return false;
  return crypto.subtle.timingSafeEqual(a, b);
}

async function readJson<T>(request: Request): Promise<T> {
  const text = await request.text();
  const value: unknown = text ? JSON.parse(text) : {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("body must be a JSON object");
  return value as T;
}

async function handleAdmin(request: Request, env: Env, path: string): Promise<Response> {
  if (!isAdmin(request, env)) return json({ error: "unauthorized" }, 401);

  // Read-only admin routes (GET).
  if (request.method === "GET") {
    switch (path) {
      case "/admin/collect/jobs":
        return json(await getJobs(env.DB));
      case "/admin/watch":
        return json(await listWatch(env.DB));
      case "/admin/browser/next":
        return json(await nextJob(env.DB));
      case "/admin/catalog/name":
        // Name the product backlog now instead of waiting for the 30-minute cron (same daily cap).
        return json(await nameItems(env.DB, { ...claudeConfig(env), dailyCap: env.CATALOG_DAILY_CAP }));
      default:
        return json({ error: "method_not_allowed" }, 405);
    }
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let body: Record<string, unknown>;
  try {
    body = await readJson(request);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  switch (path) {
    case "/admin/channels/resolve": {
      if (!env.YOUTUBE_API_KEY) return json({ error: "missing YOUTUBE_API_KEY" }, 500);
      const results = await resolveChannels(env.DB, env.YOUTUBE_API_KEY, {
        only: body.only as string[] | undefined,
        overrides: body.overrides as Record<string, string> | undefined,
      });
      const summary = {
        matched: results.filter((r) => r.status === "matched").length,
        not_found: results.filter((r) => r.status === "not_found").length,
        errors: results.filter((r) => r.status === "error").length,
      };
      return json({ summary, quota_today: await quotaToday(env.DB), results });
    }
    case "/admin/households/invite":
      // Bootstrap: {"admin": true} gives the invite that creates the owner's household.
      return json(await adminInvite(env.DB, body));
    case "/admin/purge":
      return json(await purge(env.DB, env.YOUTUBE_API_KEY));
    case "/admin/extract":
      return json(await extractBacklog(env.DB, claudeConfig(env)));
    case "/admin/channels/review":
      return json(
        await reviewChannels(env.DB, body.approve as string[] | undefined, body.reject as string[] | undefined)
      );
    // Phase 2: price collector
    case "/admin/collect/flyer/read":
      try {
        return json(await readFlyerPiece(env.DB, body, { ...claudeConfig(env), dailyCap: env.FLYER_DAILY_CAP }));
      } catch (e) {
        if (e instanceof FlyerError) return json({ error: "flyer_read_failed", message: e.message }, e.status);
        throw e;
      }
    case "/admin/collect/flyer/tiles":
      try {
        return json(await readFlyerTiles(env.DB, body, { ...claudeConfig(env), dailyCap: env.FLYER_DAILY_CAP }));
      } catch (e) {
        if (e instanceof FlyerError) return json({ error: "flyer_read_failed", message: e.message }, e.status);
        throw e;
      }
    case "/admin/collect/results":
    case "/admin/watch":
    case "/admin/stores":
      try {
        if (path === "/admin/collect/results") return json(await ingestResults(env.DB, body as unknown as ResultsBody));
        if (path === "/admin/watch") return json(await updateWatch(env.DB, body));
        return json(await updateStore(env.DB, body));
      } catch (e) {
        if (e instanceof CollectError) return json({ error: "bad_request", message: e.message }, e.status);
        throw e;
      }
    case "/admin/browser/result":
      try {
        return json(await saveResult(env.DB, body as unknown as BrowserResult));
      } catch (e) {
        if (e instanceof BrowserError) return json({ error: "bad_request", message: e.message }, e.status);
        throw e;
      }
    default:
      return json({ error: "not_found" }, 404);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Reading keeps working when the day's database writes are used up; saving says so plainly (src/writes.ts).
    const path = new URL(request.url).pathname;
    const reads = path.startsWith("/v1/") && (request.method === "GET" || ["/v1/match", "/v1/plan", "/v1/shelf-life"].includes(path));
    const db = counted(env.DB); // rows read, for the Usage screen
    try {
      return await route(request, { ...env, DB: reads ? tolerant(db) : db });
    } catch (e) {
      if (!isWriteLimit(e)) throw e;
      console.error("database write limit reached", request.method, path);
      return json({ error: "write_limit", message: WRITE_LIMIT_MESSAGE() }, 503);
    } finally {
      await saveReads(env.DB);
    }
  },

  async scheduled(controller: ScheduledController, outer: Env, ctx: ExecutionContext): Promise<void> {
    const env = { ...outer, DB: counted(outer.DB) };
    const count = () => saveReads(outer.DB);
    // "*/30 * * * *": read the recipe backlog. Daily "0 11 * * *": 30-day purge + channel refresh.
    if (controller.cron === PUSH_CRON) {
      ctx.waitUntil(pushMaintenance(env).then((r) => console.log("push maintenance", JSON.stringify(r))).finally(count));
    } else if (controller.cron === EXTRACT_CRON) {
      // Read the recipe backlog; and for the Shopping tab, name new products ("Fresh Yellow Onions, 3 lb Bag" →
      // "yellow onion"), a few hundred per run. One promise, so the run lasts until both are done.
      ctx.waitUntil(
        Promise.all([
          extractBacklog(env.DB, claudeConfig(env)).then((r) => console.log("extract", JSON.stringify(r))),
          nameItems(env.DB, { ...claudeConfig(env), dailyCap: env.CATALOG_DAILY_CAP }).then((r) => console.log("name items", JSON.stringify(r))),
        ]).finally(count)
      );
    } else {
      ctx.waitUntil(
        Promise.all([purge(env.DB, env.YOUTUBE_API_KEY), purgePrices(env.DB)]).then(([youtube, prices]) =>
          console.log("purge", JSON.stringify({ youtube, prices }))
        ).finally(count)
      );
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/admin/")) return handleAdmin(request, env, url.pathname);

    // YouTube's hub: subscription checks (GET) and new-upload notifications (POST).
    if (url.pathname === "/push/youtube") {
      if (request.method === "GET") return verifyPush(env, url);
      if (request.method === "POST") {
        const r = await receivePush(env, request);
        if (r.ignored && r.ignored !== "not followed") console.log("push", JSON.stringify(r));
        return new Response(null, { status: 204 });
      }
      return json({ error: "method_not_allowed" }, 405);
    }

    // Households (Phase 5): who's calling, and their household's daily caps.
    let device: DeviceAuth | null = null;
    const joining = ["/v1/household/join", "/v1/household/device-request", "/v1/household/device-request/status"].includes(url.pathname);
    if (!joining) {
      try {
        device = await deviceOf(env.DB, request);
        if (!device && env.REQUIRE_DEVICE === "1" && needsDevice(url.pathname)) {
          throw new HouseholdError(401, "Join a household to use Foooood. Ask the person who invited you for a code.", "device_required");
        }
        const capKind = device ? capKindOf(request.method, url.pathname) : null;
        if (device && capKind) await useHouseholdCap(env.DB, device.household_id, capKind);
      } catch (e) {
        if (e instanceof HouseholdError) return json({ error: e.code, message: e.message }, e.status);
        throw e;
      }
    }
    if (url.pathname.startsWith("/v1/household")) {
      try {
        if (request.method === "GET" && url.pathname === "/v1/household") return json(await householdInfo(env.DB, device));
        if (request.method === "GET" && url.pathname === "/v1/household/usage") {
          return json(await ownerUsage(env.DB, device, {
            recipe: env.CLAUDE_DAILY_CAP, flyer: env.FLYER_DAILY_CAP, match: env.MATCH_DAILY_CAP,
            shelf: env.SHELF_DAILY_CAP, receipt: env.RECEIPT_DAILY_CAP, catalog: env.CATALOG_DAILY_CAP,
          }));
        }
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        const body = await readJson<Record<string, unknown>>(request).catch(() => {
          throw new HouseholdError(400, "body must be JSON");
        });
        switch (url.pathname) {
          case "/v1/household/join":
            return json(await joinHousehold(env.DB, body, env.ADDRESS_SECRET || env.ADMIN_TOKEN));
          case "/v1/household/invite":
            return json(await inviteHousehold(env.DB, device));
          case "/v1/household/device-code":
            return json(await deviceCode(env.DB, device));
          case "/v1/household/device-request":
            return json(await deviceRequest(env.DB, body));
          case "/v1/household/device-request/status":
            return json(await deviceRequestStatus(env.DB, body));
          case "/v1/household/approve":
            return json(await approveDevice(env.DB, device, body));
          case "/v1/household/deny":
            return json(await denyDevice(env.DB, device, body));
          case "/v1/household/devices/remove":
            return json(await removeDevice(env.DB, device, body));
          case "/v1/household/devices/rename":
            return json(await renameDevice(env.DB, device, body));
          case "/v1/household/leave":
            return json(await leaveHousehold(env.DB, device));
          case "/v1/household/delete":
            return json(await deleteHousehold(env.DB, device));
          case "/v1/household/invited/pause":
            return json(await pauseInvited(env.DB, device, body));
          case "/v1/household/invited/remove":
            return json(await removeInvited(env.DB, device, body));
          default:
            return json({ error: "not_found" }, 404);
        }
      } catch (e) {
        if (e instanceof HouseholdError) return json({ error: e.code, message: e.message }, e.status);
        throw e;
      }
    }
    // Device sync (encrypted on the device; the bearer token picks the owner's space).
    if (url.pathname === "/v1/sync/push" || url.pathname === "/v1/sync/pull") {
      try {
        const space = await spaceOf(request);
        await checkAccess(env.DB, space, device, env.REQUIRE_DEVICE === "1");
        if (url.pathname === "/v1/sync/pull" && request.method === "GET") return json(await pull(env.DB, space, url.searchParams.get("since")));
        if (url.pathname === "/v1/sync/push" && request.method === "POST") {
          let body: Record<string, unknown>;
          try {
            body = (await request.json()) as Record<string, unknown>;
          } catch {
            return json({ error: "bad_request", message: "body must be JSON" }, 400);
          }
          return json(await push(env.DB, space, body));
        }
        return json({ error: "method_not_allowed" }, 405);
      } catch (e) {
        if (e instanceof HouseholdError) return json({ error: e.code, message: e.message }, e.status);
        if (e instanceof FlyerError) return json({ error: e.status === 401 ? "unauthorized" : "bad_request", message: e.message }, e.status);
        throw e;
      }
    }
    // Phase 3 / S2: the app's shopping list → matching store products (POST: the list can be long).
    if (request.method === "POST" && ["/v1/match", "/v1/match/feedback", "/v1/plan", "/v1/shelf-life", "/v1/receipt"].includes(url.pathname)) {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return json({ error: "bad_request", message: "body must be JSON" }, 400);
      }
      try {
        if (url.pathname === "/v1/match/feedback") return json(await saveFeedback(env.DB, body));
        if (url.pathname === "/v1/plan") return json(await makePlan(env.DB, body, { ...claudeConfig(env), dailyCap: env.MATCH_DAILY_CAP, allow: askClaudeFor(env.DB, device, "match"), list: priceStore(env) }));
        if (url.pathname === "/v1/shelf-life") return json(await shelfLife(env.DB, body, { ...claudeConfig(env), dailyCap: env.SHELF_DAILY_CAP, allow: askClaudeFor(env.DB, device, "shelf") }));
        if (url.pathname === "/v1/receipt") return json(await readReceipt(env.DB, body, { ...claudeConfig(env), dailyCap: env.RECEIPT_DAILY_CAP }));
        return json(await matchItems(env.DB, body, { ...claudeConfig(env), dailyCap: env.MATCH_DAILY_CAP, allow: askClaudeFor(env.DB, device, "match"), list: priceStore(env) }));
      } catch (e) {
        if (e instanceof FlyerError) return json({ error: "bad_request", message: e.message }, e.status);
        throw e;
      }
    }
    // Suggested channels: the app's Subscribe / Unsubscribe (only channels from seed/suggested.json).
    if (request.method === "POST" && (url.pathname === "/v1/channels/subscribe" || url.pathname === "/v1/channels/unsubscribe")) {
      try {
        const body = await readJson<Record<string, unknown>>(request).catch(() => {
          throw new SuggestError(400, "body must be JSON");
        });
        const scope = await scopeOf(env.DB, device);
        return json(url.pathname === "/v1/channels/subscribe" ? await subscribe(env.DB, body, scope) : await unsubscribe(env.DB, body, scope));
      } catch (e) {
        if (e instanceof SuggestError) {
          const code = e.status === 404 ? "not_found" : e.status === 409 ? "limit" : "bad_request";
          return json({ error: code, message: e.message }, e.status);
        }
        throw e;
      }
    }
    // Update Prices: the app queues a Jewel + Walmart read and watches it finish.
    if (url.pathname === "/v1/price-refresh") {
      try {
        if (request.method === "GET") return json(await refreshStatus(env.DB));
        if (request.method === "POST") {
          let body: Record<string, unknown> = {};
          try {
            body = (await request.json()) as Record<string, unknown>;
          } catch {
            body = {};
          }
          return json(await requestRefresh(env.DB, body));
        }
        return json({ error: "method_not_allowed" }, 405);
      } catch (e) {
        if (e instanceof BrowserError) return json({ error: "bad_request", message: e.message }, e.status);
        throw e;
      }
    }
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

    try {
      switch (url.pathname) {
        case "/v1/stores":
          return json(await storesStatus(env.DB));
        case "/v1/catalog": {
          // The Shopping tab: every current price at every store. Compact JSON (it's a few thousand rows).
          // The app keeps its copy and asks "still this version?" (If-None-Match, done by URLSession): then 304, no download.
          const etag = `"${(await priceListState(env.DB, priceStore(env))).version}"`;
          const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-cache", etag };
          const has = (request.headers.get("if-none-match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
          if (has.includes(etag)) return new Response(null, { status: 304, headers });
          return new Response(JSON.stringify(await catalog(env.DB, priceStore(env))), { headers });
        }
        case "/v1/deals":
          return json(await listDeals(env.DB, url.searchParams.get("store")));
        case "/v1/prices":
          try {
            return json(await latestPrices(env.DB, url.searchParams.get("term")));
          } catch (e) {
            if (e instanceof CollectError) return json({ error: "bad_request", message: e.message }, e.status);
            throw e;
          }
        case "/v1/tonight":
          if (!env.YOUTUBE_API_KEY) return json({ error: "missing YOUTUBE_API_KEY" }, 500);
          return json(
            await tonight(
              env.DB,
              env.YOUTUBE_API_KEY,
              url.searchParams.get("limit"),
              url.searchParams.get("favorites"),
              url.searchParams.get("top"),
              claudeConfig(env),
              url.searchParams.get("avoid"),
              parsePrefs(url.searchParams),
              url.searchParams.get("more"),
              url.searchParams.get("fresh"),
              url.searchParams.get("picks"),
              await scopeOf(env.DB, device)
            )
          );
        case "/v1/search":
          if (!env.YOUTUBE_API_KEY) return json({ error: "missing YOUTUBE_API_KEY" }, 500);
          return json(
            await search(
              env.DB,
              env.YOUTUBE_API_KEY,
              url.searchParams.get("q"),
              url.searchParams.get("limit"),
              url.searchParams.get("favorites"),
              url.searchParams.get("top"),
              claudeConfig(env),
              parsePrefs(url.searchParams),
              await scopeOf(env.DB, device)
            )
          );
      }
      if (url.pathname.startsWith("/v1/recipes/")) {
        const video = await getRecipe(
          env.DB,
          claudeConfig(env),
          decodeURIComponent(url.pathname.slice("/v1/recipes/".length)),
          env.YOUTUBE_API_KEY
        );
        return video ? json({ video }) : json({ error: "not_found", message: "This recipe isn't available." }, 404);
      }
    } catch (e) {
      if (e instanceof FeedError) return json({ error: e.code, message: e.message }, e.status);
      if (isWriteLimit(e)) throw e;
      console.error("feed error", (e as Error).message);
      return json({ error: "internal_error" }, 500);
    }

    switch (url.pathname) {
      case "/health": {
        // Confirms the Worker runs, D1 is reachable and secrets are present (never returns their values).
        const tables = await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' " +
            "AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name"
        ).all<{ name: string }>();
        return json({
          ok: true,
          tables: tables.results.map((t) => t.name),
          secrets: {
            YOUTUBE_API_KEY: Boolean(env.YOUTUBE_API_KEY),
            ANTHROPIC_API_KEY: Boolean(env.ANTHROPIC_API_KEY),
            ADMIN_TOKEN: Boolean(env.ADMIN_TOKEN),
          },
          quota_today: await quotaToday(env.DB),
        });
      }
      case "/v1/channels/find":
        // The channel list's search bar: "@handle" lookup or a YouTube channel search (cached a day, 20/day).
        if (!env.YOUTUBE_API_KEY) return json({ error: "missing YOUTUBE_API_KEY" }, 500);
        try {
          return json(await findChannels(env.DB, env.YOUTUBE_API_KEY, url.searchParams.get("q"), (await scopeOf(env.DB, device)).household));
        } catch (e) {
          if (e instanceof SuggestError) return json({ error: e.status === 429 ? "limit" : "bad_request", message: e.message }, e.status);
          throw e;
        }
      case "/v1/channels/suggested":
        if (!env.YOUTUBE_API_KEY) return json({ error: "missing YOUTUBE_API_KEY" }, 500);
        return json(await suggestedChannels(env.DB, env.YOUTUBE_API_KEY, (await scopeOf(env.DB, device)).household));
      case "/v1/channels": {
        // Public channel facts only (from YouTube), for review and for the app's Sources screen.
        // H3: in a household, only its own list (approved = on its list), so nobody sees what others follow.
        const household = (await scopeOf(env.DB, device)).household;
        const rows = household
          ? await env.DB.prepare(
              `SELECT c.seed_name, c.id, c.name, c.handle, c.subscriber_count, c.language, c.match_method,
                      1 AS approved, c.enabled, c.uploads_playlist_id IS NOT NULL AS has_uploads, c.logo_url, c.suggested
                 FROM household_channels h JOIN channels c ON c.id = h.channel_id
                WHERE h.household_id = ?1 ORDER BY c.seed_name, c.name`
            ).bind(household).all()
          : await env.DB.prepare(
              `SELECT seed_name, id, name, handle, subscriber_count, language,
                      match_method, approved, enabled, uploads_playlist_id IS NOT NULL AS has_uploads, logo_url, suggested
                 FROM channels ORDER BY seed_name`
            ).all();
        return json({ channels: rows.results });
      }
      case "/v1/suggestions":
        // M4: return 3 ranked dinner picks.
        return json({ suggestions: [] });
      default:
        return json({ error: "not_found" }, 404);
    }
}
