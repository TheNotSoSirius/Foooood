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
- `npm run dev`: local server at http://localhost:8787 (`/health`, `/v1/channels`, `/v1/suggestions`)
- `npm run typecheck`
- `npm run deploy`: publish to Cloudflare

## Admin endpoints (need `Authorization: Bearer $ADMIN_TOKEN`)
- `POST /admin/channels/resolve`: look up the seed channels on YouTube and store them for review.
  Optional body: `{"only": ["Seed Name"], "overrides": {"Seed Name": "@handle or UC... id"}}`
- `POST /admin/channels/review`: body `{"approve": ["UC..."], "reject": ["UC..."]}`
