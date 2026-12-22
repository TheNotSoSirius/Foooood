// Push for new uploads (2026-12-22): YouTube's hub tells us when a followed channel uploads, so nobody has to keep
// asking. https://developers.google.com/youtube/v3/guides/push_notifications
//   GET  /push/youtube   the hub checks a subscribe/unsubscribe: answer its challenge for channels someone follows
//   POST /push/youtube   a notification (Atom): signed with PUSH_SECRET (X-Hub-Signature: sha1=…); new videos stored
// The background cron (PUSH_CRON) renews subscriptions before they lapse and reads the free feed of channels not
// checked for a while, as a backup for a missed push. Without PUSH_SECRET, push stays off and the feed does it all.

import { quotaToday } from "./quota";
import { readUploads, UploadsChannel } from "./uploads";
import { ensureVideos } from "./videos";
import { parseFeed } from "./ytfeed";

export const HUB = "https://pubsubhubbub.appspot.com/subscribe";
export const DEFAULT_PUBLIC_URL = "https://foooood-api.smitthakkar.workers.dev";
const TOPIC = "https://www.youtube.com/xml/feeds/videos.xml?channel_id=";
const LEASE_SECONDS = 10 * 86400;      // asked for; the hub may give less (it says how long when it checks)
const RENEW_BEFORE_HOURS = 48;
const RENEW_RETRY_HOURS = 6;           // a request the hub never confirmed is sent again after this
const SUBSCRIBES_PER_RUN = 10;
export const SWEEP_PER_RUN = 30;       // backup feed reads per cron run (free)
const SWEEP_AFTER_MINUTES = 180;       // with push on: a channel's feed is checked at least this often
const SWEEP_AFTER_MINUTES_NO_PUSH = 30;
const UNITS_GUARD = 8500;

export interface PushEnv {
  DB: D1Database;
  YOUTUBE_API_KEY: string;
  PUSH_SECRET?: string;
  PUBLIC_URL?: string;
}

const callbackUrl = (env: PushEnv) => `${(env.PUBLIC_URL || DEFAULT_PUBLIC_URL).replace(/\/$/, "")}/push/youtube`;
const channelOfTopic = (topic: string | null) => {
  const m = (topic ?? "").match(/[?&]channel_id=(UC[\w-]{22})(?:&|$)/);
  return m ? m[1] : null;
};

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function signatureOk(secret: string, body: string, header: string | null): Promise<boolean> {
  const m = (header ?? "").match(/^sha1=([a-f0-9]{40})$/i);
  if (!m) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const want = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  const got = new Uint8Array(m[1].toLowerCase().match(/../g)!.map((h) => parseInt(h, 16)));
  return want.byteLength === got.byteLength && (crypto.subtle as any).timingSafeEqual(want, got);
}

/** GET: the hub verifies a subscription we asked for. */
export async function verifyPush(env: PushEnv, url: URL): Promise<Response> {
  const mode = url.searchParams.get("hub.mode");
  const challenge = url.searchParams.get("hub.challenge");
  const id = channelOfTopic(url.searchParams.get("hub.topic"));
  if (!env.PUSH_SECRET || !challenge || !id) return new Response("not found", { status: 404 });
  const ch = await env.DB
    .prepare("SELECT approved, enabled, push_requested_at FROM channels WHERE id = ?1")
    .bind(id)
    .first<{ approved: number; enabled: number; push_requested_at: string | null }>();
  const followed = ch?.approved === 1 && ch.enabled === 1;
  if (mode === "subscribe") {
    if (!followed || !ch?.push_requested_at) return new Response("not found", { status: 404 });
    const lease = Math.min(Math.max(Number(url.searchParams.get("hub.lease_seconds")) || 0, 3600), 30 * 86400);
    await env.DB
      .prepare("UPDATE channels SET push_expires_at = ?2 WHERE id = ?1")
      .bind(id, new Date(Date.now() + lease * 1000).toISOString())
      .run();
  } else if (mode === "unsubscribe") {
    if (followed) return new Response("not found", { status: 404 });
    await env.DB.prepare("UPDATE channels SET push_expires_at = NULL, push_requested_at = NULL WHERE id = ?1").bind(id).run();
  } else {
    return new Response("not found", { status: 404 });
  }
  return new Response(challenge, { headers: { "content-type": "text/plain" } });
}

/** POST: a notification. Always 204 (the hub only needs to know it arrived); unsigned ones are ignored. */
export async function receivePush(env: PushEnv, request: Request): Promise<{ stored: number; ignored?: string }> {
  const body = await request.text();
  if (!env.PUSH_SECRET) return { stored: 0, ignored: "push off" };
  if (!(await signatureOk(env.PUSH_SECRET, body, request.headers.get("x-hub-signature")))) return { stored: 0, ignored: "bad signature" };
  const entries = parseFeed(body).filter((e) => e.channelId);
  if (!entries.length) return { stored: 0, ignored: "no videos" };
  const channelIds = [...new Set(entries.map((e) => e.channelId!))];
  const followed = new Set(
    (
      await env.DB
        .prepare(`SELECT id FROM channels WHERE approved = 1 AND enabled = 1 AND id IN (${channelIds.map((_, i) => `?${i + 1}`).join(",")})`)
        .bind(...channelIds)
        .all<{ id: string }>()
    ).results.map((r) => r.id)
  );
  const ids = entries.filter((e) => followed.has(e.channelId!)).map((e) => e.videoId);
  if (!ids.length || !env.YOUTUBE_API_KEY) return { stored: 0, ignored: "not followed" };
  if ((await quotaToday(env.DB)).units >= UNITS_GUARD) return { stored: 0, ignored: "saving quota" }; // the feed catches it later
  await ensureVideos(env.DB, env.YOUTUBE_API_KEY, ids, { newOnly: true });
  return { stored: ids.length };
}

async function hubRequest(env: PushEnv, mode: "subscribe" | "unsubscribe", id: string): Promise<boolean> {
  const form = new URLSearchParams({
    "hub.callback": callbackUrl(env),
    "hub.topic": TOPIC + id,
    "hub.verify": "async",
    "hub.mode": mode,
    "hub.lease_seconds": String(LEASE_SECONDS),
  });
  if (mode === "subscribe") form.set("hub.secret", env.PUSH_SECRET!);
  const res = await fetch(HUB, { method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded" } });
  return res.status === 202 || res.status === 204;
}

/**
 * Cron: (1) ask the hub to push followed channels whose subscription is missing or ends within 2 days, and to stop
 * for channels nobody follows any more; (2) read the free feed of channels not checked for a while (backup).
 */
export async function pushMaintenance(env: PushEnv): Promise<Record<string, unknown>> {
  const db = env.DB;
  const out: Record<string, unknown> = { subscribed: 0, unsubscribed: 0, errors: [] as string[] };
  if (env.PUSH_SECRET) {
    const due = (
      await db
        .prepare(
          `SELECT id FROM channels
            WHERE approved = 1 AND enabled = 1
              AND (push_expires_at IS NULL OR push_expires_at < datetime('now', '+${RENEW_BEFORE_HOURS} hours'))
              AND (push_requested_at IS NULL OR push_requested_at < datetime('now', '-${RENEW_RETRY_HOURS} hours'))
            ORDER BY push_requested_at IS NOT NULL, push_requested_at LIMIT ?1`
        )
        .bind(SUBSCRIBES_PER_RUN)
        .all<{ id: string }>()
    ).results;
    for (const c of due) {
      // Marked first: the hub may check back before this request even returns.
      await db.prepare("UPDATE channels SET push_requested_at = datetime('now') WHERE id = ?1").bind(c.id).run();
      try {
        if (await hubRequest(env, "subscribe", c.id)) (out.subscribed as number)++;
        else (out.errors as string[]).push(`subscribe ${c.id}: hub refused`);
      } catch (e) {
        (out.errors as string[]).push(`subscribe ${c.id}: ${(e as Error).message}`);
      }
    }
    const gone = (
      await db
        .prepare(
          `SELECT id FROM channels WHERE (approved = 0 OR enabled = 0) AND push_expires_at > datetime('now') LIMIT ?1`
        )
        .bind(SUBSCRIBES_PER_RUN)
        .all<{ id: string }>()
    ).results;
    for (const c of gone) {
      try {
        if (await hubRequest(env, "unsubscribe", c.id)) (out.unsubscribed as number)++;
      } catch {
        // The lease runs out by itself; pushes for unfollowed channels are ignored anyway.
      }
    }
  }
  // Backup: the free feed of channels not checked recently (oldest first).
  const after = env.PUSH_SECRET ? SWEEP_AFTER_MINUTES : SWEEP_AFTER_MINUTES_NO_PUSH;
  const stale = (
    await db
      .prepare(
        `SELECT id, name, uploads_playlist_id, uploads_checked_at FROM channels
          WHERE approved = 1 AND enabled = 1 AND uploads_playlist_id IS NOT NULL
            AND (uploads_checked_at IS NULL OR uploads_checked_at < datetime('now', '-${after} minutes'))
          ORDER BY uploads_checked_at IS NOT NULL, uploads_checked_at LIMIT ?1`
      )
      .bind(SWEEP_PER_RUN)
      .all<UploadsChannel>()
  ).results;
  if (stale.length && env.YOUTUBE_API_KEY) {
    const saving = (await quotaToday(db)).units >= UNITS_GUARD;
    const r = await readUploads(db, env.YOUTUBE_API_KEY, stale, { allowApi: !saving });
    out.feeds = { checked: r.checked, feed_reads: r.feedReads, units: r.units, warnings: r.warnings.slice(0, 5) };
  }
  return out;
}

