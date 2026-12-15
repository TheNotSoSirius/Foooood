# CLAUDE.md: Foooood

Context file for Claude. Read this at the start of every session and update it
whenever a decision is made, a phase changes status, or something important is learned.

## What Foooood is
A personal Apple app (iPhone + Mac) that answers "what should I cook for dinner?"

Planned features, built in phases:
1. **Recipe suggestions:** scout top YouTube cooking channels (Indian cuisine first) and suggest recipes. ← CURRENT
   - Phase 1b (later): add Instagram once the owner has an Instagram Professional account.
2. **Shopping (planned):** given a shopping list, compare live prices at nearby grocery stores and produce a "buy what, where" list.
3. **Inventory (planned):** track what's at home and remind before items expire ("use the spinach by Thursday").
(The owner will define later phases; don't start them until asked.)

## Owner & repo
- Owner: Smit Thakkar (smitthakkar54@gmail.com)
- Local path: ~/Projects/Foooood
- Remote: https://github.com/TheNotSoSirius/Foooood.git
- Git workflow: all work happens on `WorkingBranch`; merge into `main` with `--no-ff` when a milestone is done; push both branches.

## Working rules for Claude
- Plan before implementing. Don't write app code until the owner approves the plan for that phase.
- Keep this file current: update Status, Decisions log and Open questions as things change.
- Use official APIs only. No scraping of Instagram or YouTube (it breaks their terms and is brittle).
- Never commit secrets (API keys, tokens). Keys live in the backend's secret store or a git-ignored local file.
- Design data models so later phases can reuse them (normalized ingredients feed Shopping and Inventory).

## Proposed tech stack (approved 2026-12-14, except minimum OS versions)
- **App:** one SwiftUI multiplatform target (native iOS + native macOS, not Catalyst).
- **Local data:** SwiftData, synced between iPhone and Mac with CloudKit (private database).
- **Backend:** Cloudflare Workers (TypeScript) + D1 (SQLite) + Cron Triggers. Holds API keys as
  Worker secrets, fetches sources once a day, caches results, runs recipe extraction and serves a
  small read-only JSON API to the app. The app never calls YouTube or the LLM directly.
- **Recipe extraction:** LLM (Claude API) turns captions and descriptions into structured recipes.
- **Tooling:** Xcode on the Mac builds and runs the app. Claude Code on the Mac is the recommended place to implement.

## Platform constraints (checked Dec 2026)
- **YouTube Data API v3:** default quota is 10,000 units/day, and `search.list` has its own bucket of
  100 calls/day. So scout *known channels* via their uploads playlist (`playlistItems.list`, 1 unit)
  and `videos.list` (1 unit) rather than search. Captions of other people's videos can't be downloaded
  via the official API; use title + description (many creators put the full recipe there).
- **Instagram Graph API:** needs an Instagram Professional (Business/Creator) account linked to a
  Facebook Page, plus a Meta developer app.
  - *Business Discovery* reads public posts, captions, likes and comments of other Business/Creator
    accounts by username. This is the main Phase 1 source.
  - *Hashtag Search* needs App Review ("Instagram Public Content Access") and is limited to
    30 unique hashtags per 7 days. Optional; not needed for v1.
  - Personal accounts of creators are not reachable.

## Phase 1 plan: Recipe suggestions (YouTube, Indian cuisine)
Milestones (each ends with a merge to `main`):
- **M0 – Accounts & setup:** Google Cloud project + YouTube Data API key; Cloudflare account;
  Claude API key; Apple Developer Program (DEFERRED; only needed for iCloud sync, which moves to when the owner enrolls);
  Xcode multiplatform project skeleton + Worker project skeleton in this repo.
- **M1 – Source registry:** curated list of about 20 Indian cooking YouTube channels (see seed list),
  verified with `channels.list` (subscriber counts, uploads playlist ID); editable in-app.
- **M2 – Ingestion (Worker cron, daily):** for each channel, `playlistItems.list` on the uploads playlist
  → new video IDs → `videos.list` for title, description, thumbnail, duration, views, likes, date.
  Skip Shorts without recipe text and non-recipe videos (vlogs, Q&A). Store in D1.
- **M3 – Recipe extraction:** Claude parses title + description into a structured Recipe (title,
  regional cuisine e.g. Punjabi/South Indian, veg/non-veg/egg/vegan, ingredients with quantity/unit/
  normalized English name, steps, total time, servings, confidence). Hindi/Hinglish text is translated
  to English. Videos with no usable recipe text are kept as "watch-only" with a link.
- **M4 – Ranking & suggestions:** score = views relative to the channel's typical views + recency +
  fit with preferences (veg/non-veg, regions, max cook time, disliked ingredients) − recently
  suggested/cooked. "Tonight" returns 3 picks with a one-line reason each.
- **M5 – App UI:** Tonight, Browse (filter by region/time/veg), Recipe detail (ingredients, steps,
  open video in YouTube), Saved/Cooked, Sources, Preferences. iPhone and Mac layouts.
- **M6 – Polish & acceptance:** optional daily "dinner idea" notification, offline cache, tests.

### Seed channels (approved; verify IDs in M1)
Your Food Lab, Hebbars Kitchen, Ranveer Brar, Kunal Kapur, Sanjeev Kapoor Khazana, Cook With Parul,
Kabita's Kitchen, Nisha Madhulika, Bharatzkitchen, Masala Kitchen, Spice Eats, Get Curried,
Archana's Kitchen, Swasthi's Recipes, Ministry of Curry, Manjula's Kitchen.

### Phase 1 acceptance criteria
- Opening the app shows 3 Indian dinner suggestions from the curated YouTube channels, refreshed daily.
- Each suggestion shows a title, thumbnail, channel, cook time, ingredients and steps (or is clearly
  marked watch-only), and opens the original video.
- Preferences (veg/non-veg, regions, max time, disliked ingredients) visibly change the suggestions.
- Thumbs up/down, "Save" and "Cooked it" are remembered and affect future picks.
- The same data appears on iPhone and Mac.
- No API keys in the app binary or in git.

## Data model sketch (shared across phases)
Source(platform, handle/channelId, displayName, enabled) →
SourceItem(url, title, text, thumbnail, metrics, publishedAt) →
Recipe(title, cuisine, time, servings, steps, dietTags, confidence) →
RecipeIngredient(rawText, quantity, unit, ingredient → Ingredient(normalizedName, category)).
User state: Preferences, Feedback(recipe, like/dislike/saved/cooked, date).
Later phases add Store/Price (Shopping) and PantryItem(ingredient, qty, expiresOn) (Inventory).

## Status
- 2026-12-14: Repo created; README, .gitignore pushed. CLAUDE.md + Phase 1 plan drafted.
- 2026-12-14: Phase 1 scoped to YouTube + Indian cuisine; diet, language and channels settled.
- 2026-12-14: M0 in progress. Owner has created all accounts (YouTube key, Cloudflare, Claude API, Apple Developer)
  and installed Xcode + Claude Code. Backend skeleton committed in `backend/` (type-checks; schema validated).
  Backend deployed to Cloudflare (D1 `foooood` migrated, secrets set). Xcode multiplatform app created in
  `app/Foooood/` (bundle id com.smitthakkar.foooood, iOS 26 / macOS 26, iPhone + Mac only, Personal Team)
  and runs on the Mac. Xcode 27 uses the new `project.xcproj` project format (not project.pbxproj).
- 2026-12-14: M0 DONE. Worker live at https://foooood-api.smitthakkar.workers.dev; /health ok, all tables
  present, YOUTUBE_API_KEY + ANTHROPIC_API_KEY set (secret names are case-sensitive: always UPPERCASE).
  Merged to main. Next: M1 (resolve + verify the 16 seed channels).

## Decisions log
- 2026-12-14: Official APIs only (no scraping).
- 2026-12-14: Branching: WorkingBranch → main via --no-ff merges.
- 2026-12-14: Phase 1 = YouTube only; Instagram deferred to Phase 1b (owner has no IG Professional account).
- 2026-12-14: First cuisine = Indian.
- 2026-12-14: Backend = Cloudflare Workers + D1 + Cron (owner had no preference).
- 2026-12-14: Diet = vegetarian + eggs. Exclude meat/fish/seafood recipes (and gelatin) at extraction time.
- 2026-12-14: Hindi-language channels are in; recipes are translated to English.
- 2026-12-14: Seed channel list approved as written (verify IDs in M1).
- 2026-12-14: Minimum OS = iOS 26 / macOS 26 (current minus one).
- 2026-12-14: Apple Developer Program deferred. Building with a free Personal Team: no iCloud/CloudKit or push,
  iPhone installs expire after 7 days. App data stays local (SwiftData, no sync) until the owner enrolls;
  then re-add iCloud (CloudKit container iCloud.<bundle id>), Push and Background Modes → Remote notifications.
- 2026-12-14: GitHub repo is public → secrets only via `wrangler secret put` / git-ignored `.dev.vars`.
- 2026-12-14: Read-only API has no auth for now (public recipe data only); revisit before adding user data to the backend.

## Repo layout
- `backend/`: Cloudflare Worker (TypeScript). `src/index.ts` (API + cron), `migrations/` (D1 schema),
  `seed/channels.json` (approved channels), `wrangler.jsonc`, `README.md` (setup commands).
- `app/Foooood/`: Xcode multiplatform SwiftUI app "Foooood" (`Foooood.xcodeproj`, sources in `Foooood/`).
  `Foooood.entitlements` still lists iCloud/push keys for later; not used while on the Personal Team.

## Open questions
- None right now.
