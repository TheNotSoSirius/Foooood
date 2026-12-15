// Foooood API: M0 skeleton.
// - fetch:     read-only JSON API for the app (filled in M4)
// - scheduled: daily YouTube ingestion + recipe extraction (filled in M2/M3)

export interface Env {
  DB: D1Database;
  YOUTUBE_API_KEY: string;
  ANTHROPIC_API_KEY: string;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

    switch (url.pathname) {
      case "/health": {
        // Confirms the Worker runs, D1 is reachable and secrets are present (never returns their values).
        const tables = await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name"
        ).all<{ name: string }>();
        return json({
          ok: true,
          tables: tables.results.map((t) => t.name),
          secrets: {
            YOUTUBE_API_KEY: Boolean(env.YOUTUBE_API_KEY),
            ANTHROPIC_API_KEY: Boolean(env.ANTHROPIC_API_KEY),
          },
        });
      }
      case "/v1/channels": {
        const rows = await env.DB.prepare(
          "SELECT id, name, language, enabled FROM channels ORDER BY name"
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
    // M2: for each enabled channel, read new uploads and store them in `videos`.
    // M3: extract structured vegetarian/egg recipes from new videos.
    console.log("scheduled: ingestion not implemented yet (M2)");
  },
} satisfies ExportedHandler<Env>;
