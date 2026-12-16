// Foooood API.
// Public (read-only): /health, /v1/channels, /v1/suggestions (M4)
// Admin (Bearer ADMIN_TOKEN): POST /admin/channels/resolve, POST /admin/channels/review
// Cron: daily purge of expired YouTube data (M2)

import { resolveChannels, reviewChannels } from "./channels";
import { quotaToday } from "./quota";

export interface Env {
  DB: D1Database;
  YOUTUBE_API_KEY: string;
  ANTHROPIC_API_KEY: string;
  ADMIN_TOKEN: string;
}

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
    case "/admin/channels/review":
      return json(
        await reviewChannels(env.DB, body.approve as string[] | undefined, body.reject as string[] | undefined)
      );
    default:
      return json({ error: "not_found" }, 404);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/admin/")) return handleAdmin(request, env, url.pathname);
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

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
      case "/v1/channels": {
        // Public channel facts only (from YouTube), for review and for the app's Sources screen.
        const rows = await env.DB.prepare(
          `SELECT seed_name, id, name, handle, subscriber_count, language,
                  match_method, approved, enabled, uploads_playlist_id IS NOT NULL AS has_uploads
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
  },

  async scheduled(_controller: ScheduledController, _env: Env, _ctx: ExecutionContext): Promise<void> {
    // M2: purge YouTube-derived rows past expires_at (30-day policy).
    console.log("scheduled: purge not implemented yet (M2)");
  },
} satisfies ExportedHandler<Env>;
