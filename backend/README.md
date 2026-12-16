# Foooood backend (Cloudflare Worker)

Daily YouTube ingestion + recipe extraction, and a small read-only JSON API for the app.

## One-time setup (on your Mac)
```sh
cd backend
npm install
npx wrangler login
npx wrangler d1 create foooood            # paste the printed database_id into wrangler.jsonc
npm run db:migrate:local
npm run db:migrate:remote
npx wrangler secret put YOUTUBE_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put ADMIN_TOKEN        # long random string, e.g. from: openssl rand -hex 32
cp .dev.vars.example .dev.vars            # fill in for local dev; git-ignored
```

## Everyday
- `npm run dev`: local server at http://localhost:8787 (`/health`, `/v1/channels`, `/v1/tonight`, `/v1/search?q=paneer`)
- `npm test`: runs the Worker code against in-memory SQLite + a fake YouTube (no keys, no network)
- `npm run typecheck`
- `npm run deploy`: publish to Cloudflare

## Admin endpoints (need `Authorization: Bearer $ADMIN_TOKEN`)
- `POST /admin/channels/resolve`: look up the seed channels on YouTube and store them for review.
  Optional body: `{"only": ["Seed Name"], "overrides": {"Seed Name": "@handle or UC... id"}}`
- `POST /admin/channels/review`: body `{"approve": ["UC..."], "reject": ["UC..."]}`
- `POST /admin/purge`: run the daily cleanup now (expired videos/searches, channel refresh)

## Public endpoints
- `GET /v1/tonight?limit=20`: recent (≤ 60 days) videos from approved channels, newest first. Each channel's
  uploads are re-checked at most every 6 hours (1 quota unit per channel).
- `GET /v1/search?q=paneer&limit=10`: YouTube search for "<q> recipe", approved channels first, Shorts removed.
  Same query within 24 h is served from cache. New searches stop at 90/day (YouTube allows 100).
