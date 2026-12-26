# CLAUDE.md: Foooood

Context file for Claude. Read this at the start of every session and update it
whenever a decision is made, a phase changes status, or something important is learned.

## What Foooood is
A personal Apple app (iPhone + Mac) that answers "what should I cook for dinner?"

Planned features, built in phases:
1. **Recipe suggestions:** scout top YouTube cooking channels (Indian cuisine first) and suggest recipes. ← CURRENT
   - Phase 1b (later): add Instagram once the owner has an Instagram Professional account.
2. **Price Collector (planned, next):** our own scraper, running on the owner's Mac, that collects current
   prices for list items from nearby grocery store websites. Feeds Phase 3.
3. **Shopping (planned):** given a shopping list, compare live prices at nearby grocery stores and produce a "buy what, where" list.
4. **Inventory (planned):** track what's at home and remind before items expire ("use the spinach by Thursday").
5. **Households & sharing (planned 2026-12-22, not started):** other people across the US use Foooood. One
   household = one home address; every device in that household shares its data. See "## Phase 5 plan" below.
(The owner will define later phases; don't start them until asked.)

## Owner & repo
- Owner: Smit Thakkar (smitthakkar54@gmail.com)
- Local path: ~/Projects/Foooood
- Remote: https://github.com/TheNotSoSirius/Foooood.git
- Git workflow: all work happens on `WorkingBranch`; merge into `main` with `--no-ff` when a milestone is done; push both branches.

## Working rules for Claude
- Plan before implementing. Don't write app code until the owner approves the plan for that phase.
- Keep this file current: update Status, Decisions log and Open questions as things change.
- Recipes (Phase 1): official APIs only. No scraping of Instagram or YouTube.
- Store prices (Phase 2+): official APIs where they exist (Kroger); the owner chose to build our OWN scraper for
  other stores (2026-12-16), knowing retailers' terms don't allow it. Rules: runs only from the owner's Mac, low
  volume (only list items, a few runs/week, delays between requests), and NEVER tries to get around bot
  protection: on a CAPTCHA or block it stops for that store and falls back to receipt prices.
- Never commit secrets (API keys, tokens). Keys live in the backend's secret store or a git-ignored local file.
- Design data models so later phases can reuse them (normalized ingredients feed Shopping and Inventory).

## Proposed tech stack (approved 2026-12-14, except minimum OS versions)
- **App:** one SwiftUI multiplatform target (native iOS + native macOS, not Catalyst).
- **Local data:** SwiftData, synced between iPhone and Mac with CloudKit (private database).
- **Backend:** Cloudflare Workers (TypeScript) + D1 (SQLite). Holds API keys as Worker secrets and
  serves a small JSON API to the app. **On demand, not a daily archive:** each request queries YouTube
  live, has Claude read only the videos about to be shown, and caches those results for at most 30 days
  (YouTube policy). A daily cron only purges expired cache rows. The app never calls YouTube or the LLM directly.
- **Recipe extraction:** LLM (Claude API) turns captions and descriptions into structured recipes.
- **Tooling:** Xcode on the Mac builds and runs the app. Claude Code on the Mac is the recommended place to implement.

## Platform constraints (checked Dec 2026)
- **YouTube Data API v3:** default quota is 10,000 units/day, and `search.list` has its own bucket of
  100 calls/day (each extra results page is another call). So "Tonight" reads the approved channels'
  uploads playlists (`playlistItems.list`, 1 unit each) and only user-typed searches use `search.list`.
  `videos.list` (1 unit per up to 50 IDs) adds descriptions and stats.
- **YouTube data retention:** titles, descriptions, creator names etc. must be refreshed or deleted
  within 30 days. Every cached YouTube row carries `expires_at` = fetch time + 30 days; expired rows are
  purged daily and re-fetched only if needed again. Captions of other people's videos can't be downloaded
  via the official API; use title + description (many creators put the full recipe there).
- **Instagram Graph API:** needs an Instagram Professional (Business/Creator) account linked to a
  Facebook Page, plus a Meta developer app.
  - *Business Discovery* reads public posts, captions, likes and comments of other Business/Creator
    accounts by username. This is the main Phase 1 source.
  - *Hashtag Search* needs App Review ("Instagram Public Content Access") and is limited to
    30 unique hashtags per 7 days. Optional; not needed for v1.
  - Personal accounts of creators are not reachable.

## Phase 1 plan: Recipe suggestions (YouTube, Indian vegetarian + egg, on demand)
Two ways in, both live:
- **Tonight:** opening the app pulls recent uploads from the 16 approved channels (`playlistItems.list`,
  ~16 units, from the 10,000-unit bucket, not the 100-search bucket), ranks them and shows 3 picks.
  Channel uploads are cached for ~6 hours so reopening the app is instant and free.
- **Search:** the user types a dish or ingredient ("paneer", "quick dal"). One `search.list` call
  (q + "recipe", Indian/Hindi-friendly, no Shorts), approved channels boosted to the top, then `videos.list`.
Either way, Claude reads only the 3–5 videos about to be shown. A video already read (cache hit, < 30 days
old) loads instantly with no new Claude cost.

Milestones (each ends with a merge to `main`):
- **M1 – Channel registry:** resolve the 16 approved channels by @handle with `channels.list?forHandle`
  (1 unit each): channel ID, uploads playlist ID, subscriber count, language. Admin endpoint triggered once;
  owner approves the resulting table (catch fan channels / wrong matches). Store in D1 `channels`, refreshed
  within 30 days.
- **M2 – Live fetching + cache:** migration 0002: add `expires_at` to cached YouTube tables, add
  `quota_log` (count `search.list` calls per Pacific-time day; refuse new searches at 90/100 with a clear
  message). Endpoints: `GET /v1/tonight` (uploads of approved channels), `GET /v1/search?q=`.
  Shorts and non-recipe videos filtered out. Cron changes from "ingest" to "purge expired rows".
- **M3 – Recipe extraction on demand:** Claude (Haiku-class) turns title + description into a structured
  Recipe (English title, region, vegetarian/egg/vegan, ingredients with quantity/unit/normalized English
  name, steps, total time, servings, confidence). Hindi/Hinglish translated. Meat/fish/gelatin → excluded.
  No usable recipe text → watch-only with link. Results cached per video ID for 30 days.
  Guardrail: daily cap on Claude calls + spend limit set in the Claude Console.
- **M4 – Ranking:** score = views relative to the channel's typical views + recency + fit with preferences
  (veg/egg, regions, max cook time, disliked ingredients) − recently shown/cooked. Each pick gets a one-line reason.
- **M5 – App UI:** Tonight (3 picks), Search bar with results, Recipe detail (ingredients, steps, open video
  in YouTube), Saved/Cooked, Sources, Preferences. iPhone + Mac layouts. Saved/Cooked/Preferences live on
  the device (SwiftData); iCloud sync only after the owner joins the Apple Developer Program.
- **M6 – Polish & acceptance:** loading/empty/error states (quota reached, no results, offline with last
  results), optional daily dinner notification, tests.

### Seed channels (approved; verify IDs in M1)
Your Food Lab, Hebbars Kitchen, Ranveer Brar, Kunal Kapur, Sanjeev Kapoor Khazana, Cook With Parul,
Kabita's Kitchen, Nisha Madhulika, Bharatzkitchen, Masala Kitchen, Spice Eats, Get Curried,
Archana's Kitchen, Swasthi's Recipes, Ministry of Curry, Manjula's Kitchen.

### Phase 1 acceptance criteria
- Opening the app shows 3 Indian vegetarian/egg dinner suggestions from the approved channels' recent uploads.
- Searching a dish or ingredient returns relevant recipe videos within a few seconds, approved channels first.
- Each suggestion shows a title, thumbnail, channel, cook time, ingredients and steps (or is clearly
  marked watch-only), and opens the original video.
- Preferences (veg/non-veg, regions, max time, disliked ingredients) visibly change the suggestions.
- Thumbs up/down, "Save" and "Cooked it" are remembered and affect future picks.
- The app runs on iPhone and Mac (shared data across devices once iCloud is enabled).
- No API keys in the app binary or in git.
- No YouTube-derived data older than 30 days is kept; daily search calls stay under the quota with a clear message if reached.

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
  Merged to main.
- 2026-12-16: Plan changed to on-demand search + 30-day cache (see Phase 1 plan). Next: M1.
- 2026-12-16: M1 code written: migration 0002 (channels review columns, quota_log), src/youtube.ts,
  src/quota.ts, src/channels.ts, admin routes in src/index.ts (Bearer ADMIN_TOKEN). Seed list now has
  best-guess @handles; fallback = 1 channel search by name. Tested against SQLite + fake YouTube (24 checks pass).
- 2026-12-16: M1 DONE. Migration 0002 applied remotely, ADMIN_TOKEN set, deployed. All 16 channels resolved
  by handle (0 searches); Hebbars Kitchen first matched a 100-subscriber impostor at @hebbarskitchen, fixed by
  override to UCPPIsrNlEkaFQBk-4uNkOaw (@hebbars.kitchen) and seed corrected. Owner approved all 16 (approved=1).
  Lesson: always sanity-check subscriber counts; impostor channels can own the obvious handle.
  Merged to main. Next: M2 (Tonight + Search endpoints, 30-day cache, purge cron).
- 2026-12-16: M2 code written + tested (33 M2 checks + 24 M1 checks, `npm test`). Migration 0003 rebuilds `videos`
  (no FK to channels, channel_title, expires_at), adds channels.uploads_checked_at and search_cache.
  New: src/videos.ts (cache + API shape), src/feed.ts (Tonight/Search), src/purge.ts (cron + POST /admin/purge).
- 2026-12-16: M2 DONE. Live: /v1/tonight returned 20 videos from all 16 channels (no warnings);
  /v1/search?q=paneer returned 7 (approved channels first). Observed: Tonight includes non-veg (chicken) and
  non-recipe videos (Q&A, mocktails), and search lets some #reels clips through. M3 extraction must filter these.
  Merged to main. Next: early app screens (Tonight + Search tabs) pulled forward from M5, then M3.
- 2026-12-16: Early app screens written (not yet built; Claude can't run Xcode): Config.swift (Worker URL),
  FeedModels.swift, APIClient.swift, VideoRow.swift, TonightView.swift, SearchView.swift, ContentView.swift
  (TabView: Tonight + Search tab). Searches run on submit only (quota). Template Item/SwiftData kept for later.
  macOS needs App Sandbox → Outgoing Connections (Client) enabled by the owner in Xcode.
- 2026-12-16: App runs on the Mac with real data (Outgoing Connections enabled). Owner saw a chicken recipe in
  Tonight → added the diet filter (src/diet.ts, test/diet.test.ts: 44 real/tricky titles; `npm test` runs all).
- 2026-12-16: Favorite channels. Owner's favorites: Your Food Lab, Sanjeev Kapoor Khazana, Ranveer Brar; their
  videos must ALWAYS be at the top of Tonight. App keeps the list (Favorites.swift, UserDefaults, per device until
  iCloud) and sends it as /v1/tonight?favorites=UC…; server orders favorites first, app also groups them into a
  "Favorites" section so changes show instantly. Toggle: swipe right / long-press / right-click a video, or the
  ★ toolbar button (FavoritesSheet).
- 2026-12-16: SEARCH ORDER RULE (owner): Search must ALWAYS show Your Food Lab's best match first, then
  favorite channels, then other approved channels, then the rest. A general YouTube search missed YFL's
  "dum aloo" videos, so the top channel (YFL, FavoritesStore.topChannelID) and up to 3 favorites are each
  searched *inside the channel* (search.list channelId) in addition to the general search. Channel results
  must really match the query (src/match.ts: all query words or spelling variants in title/description) so a
  random video never becomes the top pick. Cost: up to 4 of the 100 daily searches per NEW query (~22/day);
  repeats are cached 24h; when searches run low, YFL + general run first and favorites are skipped with a warning.
  API: /v1/search?q=&top=UC…&favorites=UC…; each result has group top_pick | favorite | channel | other.
- 2026-12-16: TONIGHT ORDER RULE (owner): Your Food Lab first (even among favorites, even if un-starred), then
  the other favorites, then the rest; newest first within each. /v1/tonight?top=UC…&favorites=UC…; the app's
  Favorites section also puts YFL first.
- 2026-12-16: M3 written + tested (backend `npm test`: diet, M1, M2, search, M3 = 5 suites). Claude (Haiku,
  CLAUDE_MODEL var) reads title+description via a forced `save_recipe` tool call → recipes/recipe_ingredients/
  ingredients. Statuses: done | not_recipe | non_veg | failed (≤3 tries). ONLY verified recipes are shown;
  if Claude can't run (no credits, CLAUDE_DAILY_CAP=150 reached), unread videos show keyword-filtered with
  recipe_status "unavailable" + a "Recipes are paused" warning. ≤20 reads per request (Cloudflare 50-subrequest
  limit); cron */30 reads the backlog (≤25). GET /v1/recipes/<videoId> reads on demand. Migration 0004.
  App: cards show English dish name, time, region, egg/watch-only badges; tap → RecipeView (ingredients with
  tick-off, numbered steps, Watch on YouTube, Share).
- 2026-12-16: M3 live bug: every Claude read failed because the request sent `temperature: 0`, which Claude
  Haiku 5.5 rejects (400). Fixed: no temperature/top_p/top_k ever. Any 400/401/403/404 from Claude now means
  "recipes paused" (videos shown, attempts not burned), not a per-video failure. Haiku 5.5 does accept the forced
  tool_choice; newer Sonnet/Opus 5.5 do NOT (would need tool_choice auto + strict tool) if CLAUDE_MODEL changes.
- 2026-12-16: M3 DONE and live. Recipes read correctly, no meat in results, YFL first. Observed: many descriptions
  list ingredients but not steps (app now says steps are in the video); Claude's "vegan" tag is unreliable, so the
  app shows only "Vegetarian" / "Contains egg". First day used ~90+ Claude reads (one-time backlog of ~160 recent
  uploads); expect ~10–30/day after. Merged to main. Next: M4 (ranking + top 3 picks).
- 2026-12-16: Resizing fix (Mac full screen looked distorted): all thumbnails use ThumbnailView (fixed 16:9 box,
  image cropped inside, never sizes the layout; trims YouTube's 4:3 letterbox bars). Recipe header capped at
  640 pt wide. Mac window: min 420×480, default 900×760, .windowResizability(.contentMinSize).
  Rule: never put a scaledToFill image directly under .aspectRatio; fill an overlay of a fixed-ratio shape.
- 2026-12-16: M4 written + tested (6 suites incl. test/rank.test.ts). Tonight's Top 3 (src/rank.ts): dinners only
  (recipes.course = main; untagged → title guess, desserts/drinks/pickles/snacks/breads excluded), score =
  views-per-hour vs channel median pace (capped) + recency + written recipe (> watch-only) + weeknight time +
  Your Food Lab (+3, so it's #1 when it has a dinner) / favorites (+1.2); greedy picks with a big same-channel
  penalty so picks 2–3 come from other channels. Reason line per pick. App sends avoid= previous days' picks
  (PickHistory, local-day keys, 7 days); today's picks stay. Claude schema now returns `course`; migration 0005;
  cron back-fills course for pre-M4 recipes once (course "unknown" if Claude omits it → no re-read loop).
- 2026-12-16: M4 live. Bug found live: Ranveer Brar's hit outscored Your Food Lab's watch-only dinner, so YFL
  was #2. Fixed: YFL's best dinner is pick #1 as a HARD rule (not a score bonus), test added. Day 1 Claude use
  hit ~130/150 because of the one-time course back-fill; new uploads may wait until tomorrow's quota.
  Merged to main. Next: M5 (Saved / Cooked it, Preferences: max time, disliked ingredients, regions).
- 2026-12-16: M5 written + tested (7 backend suites incl. test/prefs.test.ts). Preferences are app-side
  (Preferences.swift, UserDefaults) and sent as max_minutes / dislike / regions (src/prefs.ts): dislikes hide
  recipes everywhere (title + Claude's ingredient list, spelling variants via src/match.ts `mentions`, "without/
  no/bina X" ignored); max_minutes only limits Top 3; regions boost Top 3 and appear in the reason.
  Saved/Cooked: SwiftData model KeptRecipe (own store named "Foooood"; template Item removed) with a JSON
  snapshot; snapshots >25 days old refresh on open; /v1/recipes/<id> re-fetches purged videos from YouTube.
  Cooked in the last 14 days → sent in avoid=. UI: Saved tab (Saved | Cooked), Save + "I Cooked This" on
  RecipeView, Preferences sheet from Tonight (slider icon) and Settings window (⌘,) on Mac.
- 2026-12-16: M5 DONE and live (dislike + max_minutes verified on the live API). Build fixes: Xcode needed a
  restart to see new files; ContentView needed `import SwiftData`; don't use SwiftUI-only helpers
  (remove(atOffsets:)) in Foundation-only model files. Live Top 3 picked "Amla Candy" while course tags were
  still pending → title guesses extended (candy, papad, momos, appe, banana bread…). Merged to main.
  Next: M6 (polish + Phase 1 sign-off: daily dinner notification, offline, acceptance check).
- 2026-12-16: M6 TABLED by owner (daily notification, offline cache, Phase 1 acceptance check). Moving to Phase 2.

## Phase 2: Price Collector (planned, not started)
Why on the Mac: retailers block data-centre traffic (Cloudflare), but a home connection looks like a shopper.
Architecture:
- `collector/` in this repo: Node + Playwright (headless Chromium) run by a macOS launchd job on the owner's
  Mac (e.g. 5 am daily, and on demand). Admin token kept in the macOS Keychain, never in git.
- Flow: GET the item list from the Worker → for each store adapter: set the store/ZIP, search each item, read
  product name, size, price, sale price, unit price → POST results to the Worker → D1 `prices` history
  (store, product, price, unit price, observed_at, source = collector | kroger_api | receipt).
- One adapter per store, each with saved-HTML fixture tests (`npm test`) plus a live smoke check that reports
  which adapters broke. Kroger-family stores use the official API instead of scraping.
- Politeness: only list items, one browser, 2–5 s between requests, a few runs/week. CAPTCHA / block / login
  wall → stop that store for the run, log it, mark prices stale. No evasion.
- Health: Worker keeps last successful run per store; app shows freshness ("Walmart · 2 days ago").
Milestones:
- P0 Setup: Node + Playwright on the Mac, launchd job, Keychain token, `collector/` skeleton.
- P1 Backend: D1 `prices` + `stores` tables, /admin/collect endpoints (jobs in, prices out), health.
- P2 First store adapter end-to-end (owner's most-used non-Kroger store) with fixture tests.
- P3 Remaining stores (one adapter each) + Kroger official API.
- P4 Scheduling, retries, breakage report, freshness in the app.
- P5 Acceptance: a 20-item list priced at ≥ 2 stores overnight, ≥ 80% items matched, a broken store flagged
  within a day, runs unattended, never bypasses bot protection.
Owner's answers (2026-12-16): ZIP 60188 (Carol Stream, IL). Stores: Walmart, Costco, Aldi, Jewel-Osco,
Patel Brothers. Collector runs TWICE A WEEK. No Kroger-family store in their list (Mariano's is Kroger, not used).
Per-store source plan:
- Walmart: collector (walmart.com shows the local store's in-store grocery prices once a store is set). Expect the
  strongest bot protection; if blocked, fall back to receipts (no evasion).
- Aldi: collector (aldi.us online shop, store-specific prices).
- Jewel-Osco: collector (jewelosco.com, store-specific prices; Albertsons site).
- Patel Brothers: collector (patelbros.com online shop is fulfilled by the Hanover Park store, next to 60188).
- Costco: RECEIPTS ONLY. Costco.com shows delivered online prices, often well above warehouse prices, so
  scraping it would give wrong numbers.
Suggested adapter order (P2/P3): Aldi → Patel Brothers → Jewel-Osco → Walmart (hardest last).
Progress:
- 2026-12-16: P1 backend done + tested (`npm test`: 8 suites incl. test/collect.test.ts). Migration 0006: stores
  (seeded aldi/patel/jewel/walmart = collector, costco = receipt, ZIP 60188), watch_terms, products,
  price_observations (180-day history), collect_runs. src/units.ts parses sizes (lb/oz/fl oz/gal/l/kg/ct/dozen,
  multipacks) → unit price per kg / l / each. src/collect.ts: GET /admin/collect/jobs, POST /admin/collect/results
  ("ok" with zero valid prices is recorded as "error"), GET+POST /admin/watch, POST /admin/stores; public
  /v1/prices?term= (cheapest per unit first, newest observation) and /v1/stores (health + freshness).
- 2026-12-16: P0 collector skeleton done + tested (collector/ `npm test`: stop rules + full run vs a stand-in
  backend). Token from Keychain (service foooood-admin, account foooood). launchd job Mon + Thu 5:00 am
  (scripts/install-launchd.sh). No adapters yet → stores report "skipped". Block detection ignores
  "protected by reCAPTCHA" footers; the word CAPTCHA only counts on short (challenge) pages.
- 2026-12-16: P0/P1 deployed (migration 0006 live, /v1/stores shows 5 stores) and merged to main.
  Added per-store persistent browser profiles (~/Library/Application Support/Foooood/profiles/<store>) that
  remember the local branch, and `npm run capture -- <store>`: headed browser, owner picks store + searches,
  tool saves rendered pages, screenshots and price JSON to collector/fixtures/<store>/ (git-ignored).
  Next: owner runs capture for Aldi → Claude builds src/adapters/aldi.ts + fixture tests (P2).
- 2026-12-16: P2 Aldi adapter written + tested (collector `npm test`: guard, run, aldi = 3 suites). aldi.us is an
  Instacart-powered storefront: the adapter types the term into #search-bar-input, presses Enter, scrolls twice
  (2–5 s pauses) and reads the page's own "graphql?operationName=Items" JSON (name, size, brandName,
  price.viewSection.priceValueString / fullPriceString for sales, availability, canonical URL). Only names that
  match every term word (with Indian synonyms: toor/tuvar/arhar, dal/daal/lentil…) are kept. "per lb" → "1 lb".
  Owner's Aldi = the BLOOMINGDALE store (owner confirmed 2026-12-16; not Carol Stream), seen as location 20764
  (shop 360185, postal 60108) in the capture; verify the number with a dry run before set-store. Aldi doesn't sell toor dal (correctly 0 results).
  Error only if NO product data comes back at all (site change), not when nothing matches.
  CAVEAT: aldi.us online prices run ~10–15% above shelf prices (Aldi/Instacart). Phase 3 should calibrate each
  store's online-vs-shelf gap from the owner's receipts, and label collector prices as "online price".
- 2026-12-16: First Aldi dry run said "skipped": the watch list was empty because the owner's pasted
  $ADMIN_TOKEN didn't match (the Keychain copy is correct). Added `npm run watch [-- add|remove …]`, which uses
  the Keychain token, and the collector now logs WHY a store is skipped. Avoid asking the owner to paste the
  token; use Keychain-backed commands.
- 2026-12-16: Live Aldi run found 0 basmati products. Cause: Aldi's main search results are nested INSIDE the
  SearchResultsPlacements response (placements[].content.items[], __typename ItemsItem), not in "Items"
  responses (the capture had them in Items by coincidence, so tests passed). Fix: read every /graphql response
  and collect ItemsItem objects at any depth; await all pending response bodies before matching. Test added
  that uses ONLY the saved search response (the live situation). Lesson: test against what a single live search
  returns, not everything a capture happened to record.
- 2026-12-16: First real Aldi run sent 32 prices, but priced location 570515 (Aldi's downtown-Chicago default),
  not the owner's 20764 → prices ~11% high. Cause: Aldi keeps the chosen store in a SESSION cookie, which the
  persistent profile drops on close. Fixes: capture saves all cookies (incl. session) every 3 s to
  <profile>/foooood-cookies.json and the collector loads them before each run; `npm run set-store -- aldi 20764`
  records the owner's store, and the Aldi adapter REFUSES to send prices from any other location (error, nothing
  sent). The 32 wrong-location observations must be deleted from D1 (owner runs a wrangler d1 command).
- 2026-12-16: After fixing the location (Bloomingdale = 20764, set via set-store, old rows deleted), prices were
  STILL ~11% above the capture ($3.95 vs $3.55). In the capture the same location appeared under two shop ids,
  4929 then 360185; the cheaper prices came with 360185. Hypothesis: shop id = service (Delivery vs Pickup).
  Adapter now logs "location X, shop Y" and store_ref may be "<location>:<shop>" (e.g. 20764:360185) so a run
  under the other shop is refused. Owner to confirm which shop is Pickup on the site.
- 2026-12-16: Owner confirmed: site in Pickup @ Bloomingdale shows $3.95 basmati; the SHELF in that store is $3.55.
  OWNER ALWAYS SHOPS IN STORE, so shelf prices are what we want. Pickup prices run ~11% above shelf. Plan:
  (1) look for an in-store price mode on aldi.us (the earlier $3.55 capture came under shop 360185, which may be it);
  (2) if there is none, scale Aldi online prices by a store factor (3.55/3.95 = 0.90 to start) and calibrate it
  from receipts in Phase 3. Keep raw online prices stored; apply the factor when comparing.
- 2026-12-16 RESOLVED: aldi.us has an IN-STORE mode that shows shelf prices. Collector now runs in-store at
  Bloomingdale (store_ref 20764:<in-store shop id>, label "Aldi Bloomingdale (in store)"); live basmati $3.55 /
  $4.29 / $1.29 match the shelf. No factor needed for Aldi. Prefer in-store modes for the other stores too.
- 2026-12-16: Patel Brothers: owner shops at the SCHAUMBURG store. Site has no product catalog, only a weekly
  deals page made of flyer IMAGES. Plan: collector saves the flyer images from that page (no crawling) -> Worker
  admin endpoint -> Claude (vision, forced tool call) extracts name/size/sale price/deal dates -> stored as
  deals that expire at the deal end date. Unclear prices are skipped; empty flyer = error. Regular Patel
  prices come from receipts (Phase 3). Waiting on a capture of the deals page to tune the prompt.
- 2026-12-16 P3 Patel BUILT (needs migration 0007 + deploy + live check):
  * Page: https://www.patelbros.com/store-promotions. Each region is a `store-promo-list-item` listing its stores
    (`promo-location-name`) + images. Chicagoland = Devon, Niles, Naperville, Schaumburg; 2 images: the sale flyer
    (1400x4922 AVIF, produce + grocery, dates printed e.g. 12/10-12/15/26, Wed-Mon) and a WhatsApp ad (no prices).
  * store_ref for patel = "Schaumburg" (store name match). Collector opens each image in a blank tab, screenshots
    overlapping 1600 px pieces (700 px overlap > one card), POSTs each to /admin/collect/flyer/read (Claude vision,
    forced tool save_flyer_items, counts against CLAUDE_DAILY_CAP), merges/dedupes, sends deals + flyers with results.
  * Backend: tables flyers (every image read, ads too -> skipped next run via jobs.known_flyers) and deals
    (price for `quantity` of `per` lb|kg|each|bunch|pack, was_price, unit_price, valid_to). /v1/prices?term= includes
    running deals (match.ts spellings: coriander->cilantro, baingan->eggplant); GET /v1/deals?store=patel.
    'ok' with flyers read but 0 deals -> error. Deals/flyers purged after 180 days.
  * Reference flyer read by hand (expected output): Cilantro 3/$1; red onion 59c/lb; long eggplant $1/4 lb; green onion
    39c ea; jumbo avocado 79c ea; opo 99c/lb; turiya, jalapeno $1.29/lb; cauliflower $1.79/lb; flat valor $1.99/lb;
    parval $2.99/lb; Swad khakhra 200 g 2/$3; Swad khichiya 500 g $2.49 (was 3.49); Swad Sona Masoori 20 lb $15.99
    (was 17.99); Amul paneer 200 g $3.49 (was 3.99); Amul butter 500 g $5.99 (was 6.99); Amul paneer 1 kg $10.99 (was 12.99).
- 2026-12-16 Patel LIVE CHECK PASSED: dry run on the deployed Worker read all 17 items exactly (prices, sizes, multi-buys,
  was-prices, dates). Flyer reads have their own cap FLYER_DAILY_CAP=40 (quota kind 'flyer'), since recipes had used
  the shared 150. Sizes in brackets are stripped from names ("Swad Khakhra (200 G)").
- 2026-12-16 Jewel-Osco: BLOCKED. In the collector's browser, products never load (search spins forever) even after
  picking the store; in the owner's normal browser they load instantly. = the site withholds data from automated
  browsers (bot protection). Per the rules we do NOT work around it: Jewel becomes source 'receipt' (Phase 3 receipt
  scanning). Possible later: Jewel's weekly ad read like Patel's flyer, if it's published somewhere reachable.
- 2026-12-16 Jewel follow-up: weekly ad page (jewelosco.com/weeklyad) times out in the collector's browser too.
  The home page's content service (/abs/int/xapi/cswebhome/contentServiceWebHome/getZone) DOES load: ~14 featured
  digital deals (brand, size, "ecomDescription": "$0.99 each", start/end dates). Too few to matter alone.
  No public Albertsons/Jewel API (developer portal = retail media only). Paid scrapers exist (~$1.20/1000 prices)
  but would be paying someone to do what Jewel blocks; skipped. Options offered: receipts + Jewel-Osco for U digital
  receipts (Phase 3); owner saves the weekly ad from his normal browser weekly and Claude reads it like Patel's.
- 2026-12-16 Owner rejected manual/receipt-only for Jewel: wants automated prices. Owner's Jewel = CAROL STREAM.
  New route: Jewel-Osco's storefront ON INSTACART (not Jewel's protected site; same GraphQL family as aldi.us,
  which works). Online prices may be marked up (Jewel FAQ: online prices may differ) -> check Instacart's pricing-
  policy note, calibrate with receipts. Backup for sale prices: Flipp (weekly ads by ZIP). Waiting on a capture.
- 2026-12-16 Instacart (instacart.com/store/jewel-osco) showed a CAPTCHA in the collector's browser -> out (rule: never
  solve/bypass, and don't have the owner solve one to keep automation running). Jewel = Instacart store id 21939.
  FLIPP WORKS (no challenge): flipp.com in the collector's browser loads
    https://dam.flippenterprise.net/api/flipp/data?locale=en&postal_code=60188   -> flyers near the ZIP (id, merchant,
      name, valid_from/to). Jewel's "Weekly Ad" = id 8268479 (12/16-12/24, Wed-Thu this holiday week).
    https://dam.flippenterprise.net/api/flipp/flyers/<id>/flyer_items?locale=en  -> 444 structured items: name,
      price ("0.29", "" for multi-buy/% deals), valid_from/to, cutout_image_url. NO unit text (per lb vs each) at
      list level; names often hold several products ("Hass Avocados, Green Kiwi, Lemons or Cucumbers").
  Flipp also lists ALDI, Walmart, Costco, Mariano's, Meijer, Target... for 60188 (Walmart sale items via Flipp later).
  Fixtures: collector/fixtures/jewel/002-api.json (data), 003-api.json (flyer_items).
- 2026-12-17 Owner asked for Selenium + undetected-chromedriver, then to change the rule. Claude declined: building
  tools to disguise automation and get past a site's bot protection is a limit of Claude's, not just a project rule.
  Owner asked about realdataapi.com (managed scraping, sales-quoted, budgets from "under $500"/mo) -> chose Flipp.
- 2026-12-17 Jewel via FLIPP BUILT (needs migration 0008 + deploy + jewel store row back to source 'collector'):
  * collector/src/adapters/jewel.ts: open flipp.com, GET Flipp's data API for the store zip, pick merchant
    store_ref ("Jewel-Osco") "Weekly Ad" running today (Chicago), skip if known, GET flyer_items, keep priced items
    with an f.wishabi.net tile image, send tiles 10 per request (3 in parallel) to /admin/collect/flyer/tiles.
  * Worker: skips meat (diet.ts + AD_MEAT: ham, turkey, lunchmeat, jerky, dogs...) and non-food (alcohol, paper,
    shampoo...) without calling Claude; Claude reads tiles BY URL (image source type url) with listing name + price;
    name always kept from the listing (covers every product of a multi-product deal); readable=false for BOGO/%/$ off.
  * deals.note (migration 0008) holds conditions ("with Jewel-Osco for U", "when you buy 4", "limit 2").
  * FLYER_DAILY_CAP 100 (Jewel ~30 batches/week; a dry run reads again). match.ts now accepts plurals (onion→onions).
  * Expect ~296 tiles read of 381 priced (64 meat + ~21 non-food skipped in the 12/16 ad).
- 2026-12-17 Jewel dry run OK (deals, multi-buys, for-U conditions right). Fixes: Claude's category 'other' (alcohol,
  household, flowers, toys, pet) is dropped; wider NON_FOOD pre-filter. Claude's URL image fetching is limited to
  100 images/min per org -> reads are sequential, >=7 s apart, wait 65 s + retry on 429.
- 2026-12-17 WALMART: walmart.com shows "Robot or human" -> out. Flipp has a small Walmart "Flyer" (38 items, ~13
  distinct grocery). Generic Flipp adapter: collector/src/adapters/flipp.ts (flippAdapter(id, merchant, adName));
  jewel = /weekly ad/, walmart = /flyer|weekly ad/; store_ref overrides the Flipp merchant name. Items repeated on
  several pages are read once (same name + price).
  COSTCO on Flipp = Costco.com online deals ("Flyer", "CP Grocery": gift sets, trees, sofas), NOT warehouse prices ->
  Costco stays receipts-only.
- 2026-12-18 ALL current flyers per Flipp store (owner asked): Jewel has 8 (Weekly Ad, Organics Guide, Bake the Season
  Bright, 5 Specialty Publications); each read once (known_flyers), one at a time. Daily cap hit mid-run -> keep what's
  read, the rest waits for the next run (isDailyCap is NOT retried; Claude's per-minute 429 is). A flyer with 0 priced
  items is recorded (skipped next time). Adapter can return {error} with partial data -> sent as status 'error'.
  Backend 'no deals' error now only when the collector claimed deals (items>0) and none were valid; the collector
  itself flags a weekly ad / Patel sale flyer that yields 0 deals.
- 2026-12-18 Jewel's 8 flyers gave >300 deals -> results rejected ("too many deals (max 300)") and the run's reads
  were lost. MAX_DEALS now 3000 (ingest already writes 100 statements per batch). Collector keeps every result in
  ~/Library/Application Support/Foooood/unsent/ before sending; a failed send stays there and is sent FIRST on the
  next run (before jobs, so its flyers count as read); dropped after 7 days (src/unsent.ts).
Note: Claude's workspace can't run Playwright from the owner's home connection; build/test live runs in
Claude Code on the Mac.

## Phase 3: Shopping (planning, not started; was "Phase 2" before the collector was added)
Goal (owner's words): "I give items I want to buy; the app looks at current, live prices from all the nearby
grocery stores, gives the cheapest options and a list of what to buy from where."
Research (Dec 2026) on official price sources:
- Kroger Public API: OAuth client credentials, /locations (nearby stores) + /products?filter.locationId (store
  price, promo price, stock, aisle); 10,000 product calls/day. Covers Kroger banners (e.g. Mariano's,
  Pick 'n Save, Ralphs, Fred Meyer, King Soopers, Fry's, Smith's, Harris Teeter, Dillons, QFC…).
- Instacart Developer Platform: Public API only returns an Instacart-hosted shopping page (no price data);
  the Partner API (individual review) adds real-time product search, availability and retailer finder.
- Walmart: official APIs are for Marketplace sellers; no public consumer price API found.
- Target: developer program is partner/vendor-only; no public API.
- Indian grocers (Patel Brothers etc.): no APIs. Scraping stays off-limits (official sources only).
- 2026-12-16 decision: owner prefers our own scraper over paid scraping services → Phase 2 below.
Phase 3 sketch: shopping list (typed, or "add ingredients" from a recipe) → match by unit price across stores
(Kroger API live; others from the collector or receipts) → cheapest plan with an "extra stop only if it saves
> $X" threshold → list grouped by store (with aisles where known). Receipt scanning (photo → Claude) fills
stores the collector can't reach. Instacart Partner API optional.

Phase 3 PLAN (approved 2026-12-18):
- S0 merge P2/P3 store work to main.
- S1 shopping list (app): typed items + "Add ingredients" from a recipe; merge duplicates (sum when units match);
  "Have it" skips pantry items; synced to backend; list items auto-join the watch list.
- S2 matching (backend): candidates per store (Aldi products, flyer deals, receipt prices, Kroger API); Claude (text)
  judges ambiguous matches ("potato" = russet, not chips) using produce/grocery category; matches cached; user can
  reject a match ("not this") and it's remembered.
- S3 receipts: photo/PDF/screenshot (incl. Jewel for U digital receipts) -> Claude vision -> store, date, items,
  prices -> price_observations source=receipt (real shelf prices). Costco's only source; Jewel/Walmart regular prices.
- S4 plan: cheapest by what you'd actually pay (whole packs), deal conditions flagged, add a store only if it saves
  > threshold (all store combos brute-forced); grouped by store with totals, savings, "no price found".
- S5 freshness labels (source + age; receipts > ~60 days flagged). S6 acceptance: a real week of 3 recipes.
Owner answers 2026-12-18: ADD MARIANO'S via the Kroger Public API (official; owner registers an app at
developer.kroger.com; client id/secret as Worker secrets). Extra-stop threshold: unknown -> default $5, adjustable
in the app. Owner HAS a Jewel-Osco for U account (card-only deal prices count). Owner IS a Costco member.
2026-12-18: MARIANO'S TABLED by owner (Kroger API plan kept for later).
S1 BUILT (app only, SwiftData, per device; no server sync yet: list goes to the backend with the S2/S4 requests):
  ShoppingItem.swift (model: key = normalized name for merging/matching, amounts in base units g/ml/tsp summed when
  units match, haveIt, bought, recipes; ShoppingKey.make (plurals → singular); PantryMemory (UserDefaults; starters
  salt/water/ice) remembers "Have it" items; ModelContext.addToShoppingList merges by key), ShoppingListView.swift
  (List tab: add field, To buy / Have at home / In the cart, swipe Have It/Need It/Delete, clear bought/all, badge),
  AddToListSheet.swift (recipe → pick ingredients; optional + pantry start unticked). RecipeView: "Add to Shopping
  List" row in Ingredients. Schema = [KeptRecipe, ShoppingItem] (added entity: automatic lightweight migration).
S2 BUILT 2026-12-18 (needs migration 0009 + deploy):
  Backend src/shop.ts: POST /v1/match {items:[{key,name}]} (<=80) -> per item {matches (verdict yes, cheapest unit price
  first), maybe (not judged: cap hit)}; candidates = newest collected price per product (30 days; Aldi shelf, later
  receipts) + deals running today, whose name matchesQuery(item key) (spellings + plurals); <=25 per item.
  Claude (text, forced tool judge_matches, up to 150 pairs/call, MATCH_DAILY_CAP=40 calls/day, quota kind 'match')
  decides once; verdicts in match_verdicts(item_key, cand_key = store|norm name|norm size, yes/no, claude|owner).
  POST /v1/match/feedback {item_key,cand_key,verdict} = owner's Not This / Yes This (wins over Claude).
  Items join watch_terms (cap 200) so Aldi gets searched. PUBLIC endpoints (no app auth): worst case someone fills
  the watch list or spends the 40 match calls/day; acceptable for a personal app, revisit if it matters.
  App: ShoppingPrices.swift (models, BestPriceLine under each To-buy row, ItemPricesView: matches by store, swipe
  Not This / Yes This), APIClient.match/matchFeedback (POST JSON, snake_case), ShoppingListView loads prices
  (.task on the To-buy keys, 0.7 s debounce, pull to refresh), rows link to ItemPricesView.
  2026-12-18 follow-ups: every store's best price shown under each item (cheapest in green, "ad"/"receipt" tags,
  info icon for conditions); multi-product deals show the matching part ("Seedless Cucumbers") + "Same deal: …"
  (shop.ts focusOf). OWNER VERIFIED S2 WORKS (2026-12-18).
S3 (receipts) TABLED by owner 2026-12-18. S1+S2 merged to main (19314b4).
S4 BUILT 2026-12-18 (deploy only, no migration):
  Backend src/plan.ts: POST /v1/plan {items:[{key,name,amounts:[{quantity,unit}]}], threshold} -> reuses S2
  matchItems; needFrom (g/kg -> g; ml/l/tsp/tbsp/cup -> ml; no unit/piece -> each; inch/pinch -> unknown);
  optionFor per candidate = what you'd pay: whole packs (ceil(need/size)), per-lb/kg deals by weight, multi-buys at
  price/quantity, mustBuy(note) minimums ("when you buy 4", "multiples of 2"); unknown amount -> one pack / 1 lb,
  flagged estimate. choosePlan: brute-force store subsets (<= 8 stores), score = 1000 x missing + total +
  threshold x (stores - 1); a store with nothing to buy isn't a stop. Also the best single store for comparison;
  savings only when it covers as many items. Response: total, stores[{subtotal, items[{name, product (deal focus),
  buy, cost, source, note, estimate}]}], missing, single_store, savings, estimates, capped.
  App: PlanView.swift ("Where to Buy" button on the list -> sheet: total + summary, threshold stepper
  (@AppStorage extraStopThreshold, default $5), sections per store with subtotals, missing items, ≈ estimates).
  OWNER VERIFIED S4 RUNS (2026-12-18); merged to main (ae23d49).
2026-12-18 "S5 freshness" MISUNDERSTOOD: owner meant INVENTORY USE-BY REMINDERS, not price age. Price-age labels
  were built then reverted (owner: remove them). Owner expects live, current prices per item (Aldi twice a week, can
  go daily; flyers weekly; Jewel/Walmart regular prices only via receipts, S3 tabled).
INVENTORY (Phase 4, brought forward) BUILT 2026-12-18 (needs migration 0010 + deploy):
  Owner answers: reminders BOTH 9 am the day before AND 9 am on the use-by day; items checked off on the shopping list
  go into Inventory AUTOMATICALLY.
  Backend src/shelf.ts: POST /v1/shelf-life {items:[{key,name}]} -> {items:[{key, days 1-730, storage counter|fridge|
  freezer|pantry, tip}], capped}; Claude suggests once per item (forced tool save_shelf_life, SHELF_DAILY_CAP=20,
  quota kind 'shelf'), kept in shelf_life table for good.
  App: InventoryItem.swift (SwiftData: key, name, boughtAt, useWithinDays (nil = assume 7 until known), storage, tip;
  useBy = start of bought day + days; daysLeft; useSoon <= 2; ShelfLifeMemory = owner's days per key in
  UserDefaults, wins; addToInventory (one row per purchase); removeInventoryBoughtToday (uncheck = undo)),
  UseByReminders.swift (UNUserNotificationCenter; rebuilt from the whole inventory on every change; items due the
  same day share one notification; permission asked when the first item goes in), InventoryView.swift (Inventory
  tab: add field "bought today", Use soon / Later sections sorted by use-by, colors, swipe Used Up / Tossed, tap to
  edit bought date + "Good for N days" (remembered)). ShoppingListView: checking an item = addToInventory.
  ContentView: Inventory tab (badge = use-soon count), fills shelf life from the server, reschedules reminders.
  Schema = [KeptRecipe, ShoppingItem, InventoryItem]. OWNER VERIFIED INVENTORY WORKS (2026-12-18).
Phase 3 leftovers (S6 real-week test, Aldi daily, S3, Mariano's, M6, iCloud) TABLED by owner 2026-12-18.
LOOK & FEEL pass 2026-12-18 (owner: "combo of all 3" directions, "just build it"):
  Palette in Assets.xcassets (light/dark): AccentColor = saffron D5660A/F5A524; Herb 2F7D3E/6CC07A (fresh,
  cheapest); Chili C0392B/EF6A5E (urgent, Jewel); Gold A97A08/E2B84A (favorites, servings); Cream FBF5EC/14100D (page);
  Card FFFFFF/231C16. Theme.swift: Theme colors, .themedList() (warm page behind lists), .dishTitle() (serif dish
  names), Chip, StoreBadge (store colors: aldi indigo, jewel chili, patel saffron, walmart blue, costco herb),
  FoodIcon/FoodIconView (name -> SF symbol: leaf, drop, flame, carrot, basket...). App font design = rounded
  (ContentView). App icon: original bowl of curry + herb leaf + steam on saffron (dark + tinted variants, macOS
  rounded tiles), drawn by app/design/make_icon.py (pip install cairocffi; python3 make_icon.py <outdir>).
  Screens: Tonight Top 3 = swipeable PickCarousel of PickCards (photo + serif title over gradient, reason, chips);
  Recipe = serif title, fact chips, numbered saffron step circles; prices/plan = StoreBadges, herb green cheapest,
  serif saffron total; inventory = food icons, colored "days left" capsules, "Use soon" header in chili.
  OWNER: icon was blank until a clean build + reinstall + killall Dock (icon cache); then it worked.
2026-12-18 Tonight cards: Back/Next buttons + "N of M" on the carousel; after the Top 3, up to 9 more top dinners
  from the favorite channels (header switches to "More From Your Favorites"). Backend topPicks opts.more (max 12):
  extras only from top + favorite channels, same dinner scoring, lighter 0.8 per-channel penalty; each pick has
  pick_group "top3" | "favorite"; /v1/tonight?more=N. App sends morePicks: 9; PickHistory records only the Top 3.
2026-12-18 SWANKIER LOOK (owner looked at 3 options on a design canvas: A Menu Card, B Night Market, C Fresh
  Tiles; chose "mix em"): Masthead (date / "DINNER EDITION" small caps over a hairline) on every tab, serif
  SectionHeading with a colored count, AddField (saffron plus). Tonight PickCard = 4:5 photo with dish name, channel,
  chips and reason on a dark ultraThinMaterial panel, Favorite badge, page dots (saffron Top 3 / gold favorites).
  Recipe = big photo with glass "Watch" pill, saffron overline, large serif title, ruled TIME | SERVES | DIET row,
  "N of M ticked", big serif saffron step numbers ("Method"), bottom bar Add to List + I Cooked This.
2026-12-19 TABS (owner: "all of the above"): 2 tabs + search button. Tonight · Kitchen (KitchenView: List / At Home
  segmented switch in the nav bar, @AppStorage "kitchenSection"; badge = to buy + use soon) · Recipes (role .search;
  shows SavedShelf = Saved | Cooked until something is typed). .tabViewStyle(.sidebarAdaptable) on iOS only (2026-12-20: on the Mac it broke opening recipes;
  the Mac keeps plain tabs).
  Mac layout (2026-12-20, owner liked the side bar, not five tabs): ContentView.root on macOS is NO split view: HStack of
  MacSidebar (custom floating glass panel, buttons Tonight / Kitchen with badge / Search) + a ZStack holding one
  NavigationStack per section, each built on first visit and then KEPT (opacity 0 + no hit testing when hidden).
  NEVER tear sections down on the Mac: removing a section's List during window layout crashes SwiftUI on macOS 26
  ("AttributeGraph precondition failure: invalid type ID: 0", stack: destroyTableView under NSView layout). It crashed
  with NavigationSplitView + .id(tab), and also with the switch deferred a run-loop turn. Because hidden sections stay
  alive, \.sectionActive (EnvironmentValues @Entry, Theme.swift) is false in them: their .toolbar contents are wrapped
  in `if sectionActive` (Tonight, KitchenSwitcher, ShoppingList, Inventory, RecipeView). Screens in a section use
  .sectionTitle("X") (Theme.swift): navigationTitle on iPhone, nothing on the Mac, where the window title is the
  section name (router.tab.macTitle, set on ContentView.root with .toolbar(.visible, for: .windowToolbar) so every
  section has the same chrome). Titles from hidden sections blanked the window title. The sidebar is only as tall as
  its rows (top-aligned), on the Theme.page background. Any NEW toolbar on a screen pushed inside a section must do the same. On the Mac, Search
  uses an in-page glass search field (safeAreaInset), not .searchable (that would sit in the shared toolbar).
  FavoritesStore/PreferencesStore/AppRouter are .shared singletons used directly. Kitchen keeps its List/At Home/Staples
  switch. ⌘4 = Staples. AdaptiveNavigation adds no stack on macOS.
  iOS only: .tabBarMinimizeBehavior(.onScrollDown) and a tabViewBottomAccessory strip ("Use today: spinach…" →
  Kitchen/At Home, else "N to buy · Where to Buy" → Kitchen/List; hidden when nothing, iOS 26.1+).
2026-12-19 Tonight: Back/Next arrows removed (owner: redundant; swipe + dots). List: no "Have at home" section
  any more (owner: one place only). Swipe "Have It" = PantryMemory + add to At Home (unless already there) + delete
  from the list; leftover haveIt rows are moved the same way when the list opens.

## Phase 4: "More functional, more beautiful" (owner 2026-12-19: "do it all"; plan, waiting for go)
Round 1 – Cooking (app only): Cook mode (full-screen steps, screen awake, swipe; tap "8 min" in a step -> timer with
  a local notification when done), serving scaler (amounts on screen + Add to List), haptics/sounds on tick,
  "new tonight" shimmer, recipe tint from the dish photo (average color of the thumbnail, contrast-checked).
  BUILT 2026-12-19 (Round 1): CookModeView (gather page, one page per step, paging ScrollView, Back/Next footer,
  idle timer off, done page marks cooked), CookTimers + StepTimes (regex finds "8 minutes"/"2-3 mins" -> timer
  button; local notification "cook-timer-<uuid>"), NotificationPresenter (banners while the app is open),
  Scaling.swift (Ingredient.scaled, QuantityText fractions; −/+ on SERVES, Add to List uses scaled amounts),
  DishTint (weighted average color of the thumbnail -> recipe tint + top wash), Shine modifier on a new Top 3
  ("NEW TONIGHT", @AppStorage lastSeenTop3), haptics on ticks / pages / timers. Recipe bottom bar = Add to List +
  Start Cooking (I Cooked This moved to the end of Method, or the cook mode done page).
Round 2 – Kitchen smarts: At Home amounts ("used half"), waste tracker (Used / Tossed log -> monthly line), shop by
  aisle (backend shelf-life call also returns a store section; list groups by it in a "Shopping now" mode),
  "cook from what's at home" (have N of M on Tonight cards + filter), "use it up" (Tonight boosts dishes using
  items near use-by; the reminder names one).
  BUILT 2026-12-19 (Round 2): KitchenSmarts.swift — KitchenStock (ingredient ↔ At Home match: same key, or one
  ends with the other on a word; staples = PantryMemory; optional ingredients skipped), "Have N/M" chip on Top 3
  cards, Tonight toolbar "Cook From What I Have" (all loaded dishes, fewest missing first, HaveLine), "Use It Up"
  section (≤4 dishes using items ≤2 days left). DishIndex (UserDefaults, last Tonight dishes) → use-by reminder
  adds "Try <dish>." InventoryItem.remaining (1, ¾, ½, ¼; swipe "Used Some" steps down; picker in edit sheet).
  PantryLog (UserDefaults: used vs tossed) → At Home "This Month" (used, tossed, vs last month). Shop by aisle:
  backend migration 0011 shelf_life.section (13 sections in walking order, asked with the shelf life; older rows
  re-asked for the section only), app SectionMemory + list toolbar "Shop by Aisle" groups To Buy by section.
Round 3 – Planning & money: week plan (SwiftData WeekPlan; picked dinners -> one merged list minus At Home),
  price drop alerts (on open + background refresh, local notification; no push on the free team), monthly spend
  (price at check-off; real once receipts land), receipt photo = S3 un-tabled (camera/photo -> Worker -> Claude
  vision forced tool, RECEIPT_DAILY_CAP -> At Home items + real prices incl. Costco/Patel).
  BUILT 2026-12-19 (Round 3): Week plan = KeptRecipe.plannedFor (isUnused = not saved/cooked/planned), PlanMenu
  (calendar button on a recipe, next 7 days), WeekPlanView (sheet from Tonight's calendar button; "Shop for the
  Week" adds non-optional ingredients minus At Home), "Planned for Tonight" on Tonight; Tonight's Favorites /
  Preferences / Refresh moved into a More menu. Money.swift: SpendLog (UserDefaults; estimate at check-off =
  cheapest match per pack, saved = vs the average store unit price; a receipt replaces estimates ±3 days) →
  SpendingView (List › More › Spending: total, by store chart, purchases); PriceWatch (watch = list + At Home +
  60 days of used/bought, ≤40 keys, /v1/match once per 20 h on open + BGAppRefresh "price-check"; alert when a
  flyer deal is ≥10% under the cheapest shelf/receipt price, per unit when both have one; each deal alerted once).
  Receipts (S3 un-tabled): backend src/receipt.ts POST /v1/receipt (1-6 base64 JPEG slices, Claude save_receipt
  forced tool, RECEIPT_DAILY_CAP 10, quota kind "receipt"; food lines at aldi/patel/jewel/walmart/costco →
  products "receipt:<name>|<size>" + price_observations source 'receipt', per-item price, dated receipt day;
  receipts count as candidates for 120 days in shop.ts). App ReceiptSheet (camera on iPhone / PhotosPicker ≤3;
  ReceiptImages slices ≤1100 px wide, 2:1, 6% overlap, ≤6; review with house toggles; Save → At Home dated the
  receipt day, same items off the list, SpendLog). Info.plist: fetch mode, BGTaskSchedulerPermittedIdentifiers,
  camera + photo usage strings.
Round 4 – Beyond the app: widget extension (Tonight #1, Use today) + Live Activity for cook-mode timers. Owner adds
  the Widget Extension target in Xcode (File > New > Target, ~2 min); shared data through an App Group.
  Illustrated empty states (original drawings, cairo script like the icon), Mac 3-column layout + shortcuts.

  BUILT 2026-12-19 (Round 4, app side): [Illustrated empty states were built, then REVERTED: owner found them ugly;
  keep the system ContentUnavailableView.] AdaptiveNavigation (Mac split view REVERTED 2026-12-19: tapping a recipe did
  nothing; now a plain NavigationStack everywhere). AppRouter (@Observable, in the environment): tab, ⌘N add item, Go menu ⌘1/⌘2/⇧⌘2/⌘3/⌘F,
  onOpenURL foooood://tonight|kitchen|home|recipes. WidgetBridge: App Group group.com.smitthakkar.foooood (Tonight
  #1 JSON + tonight.jpg, soon items) + CookActivity (Live Activity per cook timer, CookTimerAttributes). Info.plist:
  NSSupportsLiveActivities, URL scheme foooood. Widget extension code waits in app/widgets-src/ until the owner adds
  the FooooodWidgets target (Widget Extension, Include Live Activity) + App Groups on both targets; then copy the
  files over Xcode's template files of the same names (Control + AppIntent become empty stubs).
  2026-12-19 WIDGETS TABLED by owner (no target added). Code stays in app/widgets-src/; the app-side bridge does
  nothing without the App Group, and cook-timer Live Activities only show once the extension exists.

## Device sync (built 2026-12-19, owner: "can we not bypass [iCloud] by saving everything in db?")
Instead of CloudKit (needs the paid program): Foooood's own Worker + D1, end-to-end encrypted.
- Backend: migration 0012 (sync_spaces, sync_records), src/sync.ts. POST /v1/sync/push {changes:[{kind, id,
  updated_at, deleted, payload}]} (≤500, LWW: stored only if updated_at is newer; a block of seq numbers is
  reserved atomically per push), GET /v1/sync/pull?since=N (500 per page, `more`). Bearer = 64-hex token; the
  server stores SHA-256(token) as `space`. Kinds: shopping, inventory, kept, setting. Test: test/sync.test.ts.
- App: SyncEngine.swift. Sync key = 32 random bytes (base64url, 43 chars) in the Keychain (this device only).
  HKDF → token, AES-GCM seal key, HMAC id key (server ids are HMAC(kind|localID), opaque). ShoppingItem and
  InventoryItem got `syncID` (UUID; duplicates from the migration fixed on first sync); KeptRecipe uses videoID.
  State file Application Support/Foooood/sync-state.json: cursor, per-record hash of what was last synced,
  dirtyAt (time a change was first seen). Each sync: mark changes → pull (skip remote if local change is newer;
  echoes skipped by hash) → merge duplicate open list items by key → push. Settings synced: favorites, prefs.*,
  pantryKeys, shelfLifeDays, storeSections, spendLog + pantryLog (merged as unions), extraStopThreshold. pickHistory
  (2026-12-20: Top 3 differed between devices because each avoided its own history; merged keeping the earliest
  day per video, and Tonight reloads when a sync changes the avoid list). A device's
  FIRST sync gives its settings the oldest time so existing favorites/prefs win. Triggers: app active, every 45 s,
  4 s after ModelContext.didSave / UserDefaults changes. UI: Preferences › Sync iPhone & Mac (SyncView: new key /
  join, QR + share link foooood://sync?key=…, status, Sync Now, turn off). Stores reload on .fooooodSettingsSynced.

## Kitchen › Staples (built 2026-12-20, owner: "items that are used recurringly")
StaplesView.swift: third Kitchen segment (KitchenSection.staples). StapleStore = UserDefaults "staples" [names]
(starter list of 13 Indian-kitchen basics on first run; synced as a setting, whole-list LWW). Each row: status
(At home · N days left / On your list / Not at home; key match like KitchenStock), Add to List, Got It (→ At Home,
off the list). "Add Missing to List". Suggestions: keys bought/used ≥2× in 90 days (SpendLog + PantryLog).

Clear Tossed (2026-12-20): At Home › This Month › Clear Tossed sets UserDefaults "tossedClearedAt" (seconds,
synced, later wins); PantryLog.entries and the pantryLog sync merge drop tossed entries up to it (a mark, not a
delete, because the log is merged as a union across devices). At Home › ⋯ › Clear All empties At Home.

## TABLED (owner 2026-12-20: "we will get back to this"): Jewel-Osco + Walmart prices into the database
- Owner's Chrome (Claude in Chrome extension) loads both sites fine. On request, Claude read jewelosco.com once:
  home page, two searches, and the Fresh Vegetables & Herbs (356) + Fresh Fruits (231) aisles of the Carol Stream
  store (750 Army Trail Rd, loc=2346) → Claude Sheet "Jewel-Osco produce prices (Carol Stream)"
  (claude.ai/artifact/L5jsxRrxTScpBgJiBUfq5y). Walmart: one fresh-produce page, Bloomingdale store (60108).
- Line Claude holds: reading pages the owner asks about, in his browser, on request, is fine; no scheduled or
  unattended sweeps of these sites, and no getting around bot checks.
- Next when resumed: ingest such reads (and for U coupon prices, marked as coupon-only) as price_observations so
  Where to Buy compares them with Aldi/Patel/Flipp.

## Decisions log
- 2026-12-14: Official APIs only (no scraping).
- 2026-12-14: Branching: WorkingBranch → main via --no-ff merges.
- 2026-12-14: Phase 1 = YouTube only; Instagram deferred to Phase 1b (owner has no IG Professional account).
- 2026-12-14: First cuisine = Indian.
- 2026-12-14: Backend = Cloudflare Workers + D1 + Cron (owner had no preference).
- 2026-12-14: Diet = vegetarian + eggs. Exclude meat/fish/seafood recipes (and gelatin) at extraction time.
- 2026-12-16: Diet is a HARD rule: the owner absolutely never wants chicken, meat, fish or seafood shown
  (eggs are fine). Enforced in two layers: (1) src/diet.ts keyword filter (English, Hinglish, Devanagari;
  veg phrases like "soya keema" allowed; link lines in descriptions ignored) marks videos non_veg on save AND
  re-checks every row before serving; (2) M3: Claude checks the actual ingredient list. Err on hiding.
- 2026-12-14: Hindi-language channels are in; recipes are translated to English.
- 2026-12-14: Seed channel list approved as written (verify IDs in M1).
- 2026-12-14: Minimum OS = iOS 26 / macOS 26 (current minus one).
- 2026-12-14: Apple Developer Program deferred. Building with a free Personal Team: no iCloud/CloudKit or push,
  iPhone installs expire after 7 days. App data stays local (SwiftData, no sync) until the owner enrolls;
  then re-add iCloud (CloudKit container iCloud.<bundle id>), Push and Background Modes → Remote notifications.
- 2026-12-14: GitHub repo is public → secrets only via `wrangler secret put` / git-ignored `.dev.vars`.
- 2026-12-14: Read-only API has no auth for now (public recipe data only); revisit before adding user data to the backend.
- 2026-12-16: On-demand instead of daily ingestion. Tonight = approved channels' uploads (cheap quota);
  Search = search.list (100/day). Claude reads only shown videos; results cached ≤ 30 days (YouTube policy).
  Daily cron now only purges expired cache.

## Repo layout
- `backend/`: Cloudflare Worker (TypeScript). `src/index.ts` (router, admin auth, cron), `src/youtube.ts`
  (YouTube client; never log URLs, they hold the key), `src/quota.ts` (per-PT-day quota counter),
  `src/channels.ts` (M1 resolve/review), `src/videos.ts` (30-day video cache, API shape), `src/feed.ts`
  (Tonight + Search), `src/rank.ts` (Top 3 picks), `src/claude.ts` (Claude call + recipe schema), `src/recipes.ts` (read/store/attach recipes,
  backlog), `src/match.ts` (search match check), `src/diet.ts` (meat filter), `src/purge.ts` (daily cleanup), `test/` (`npm test`: SQLite + fake YouTube), `migrations/` (D1 schema),
  `seed/channels.json` (approved channels), `wrangler.jsonc`, `README.md` (setup commands).
- `collector/`: Phase 2 price collector (Node + Playwright, runs on the Mac via launchd). See collector/README.md.
- `app/Foooood/`: Xcode multiplatform SwiftUI app "Foooood" (`Foooood.xcodeproj`, sources in `Foooood/`).
  New Xcode project format uses a synchronized folder: any .swift file added to `Foooood/` is in the target.
  `Foooood.entitlements` still lists iCloud/push keys for later; not used while on the Personal Team.

## Open questions
- Extraction model: Claude Haiku-class (default, better with Hindi) vs Cloudflare Workers AI (free tier).
  Owner leaning Claude; revisit after M3 by comparing a sample.

## Update Prices: Jewel + Walmart fruits & vegetables (2026-12-20)
Owner wants live Jewel/Walmart produce prices. Claude DECLINED any scheduled/unattended read of those sites (they block
automated browsing; a timer driving his logged-in browser would route around that), also at twice a week. AGREED
design: owner-triggered only.
- App: List toolbar "Update Prices" (UpdatePricesButton, PriceRefresh.swift; PriceUpdater.shared polls every 5 s while
  queued/running, reloads list prices when a store's new prices land). PriceUpdateStatus row under Where to Buy: per
  store "312 prices · today 7:12 PM" / "waiting for the Mac…" / "reading prices…" / "needs you: …" (chili).
- Server (src/browser.ts, migration 0013 price_refreshes): POST /v1/price-refresh queues jewel + walmart (one open
  request per store; REFRESHES_PER_DAY = 2 per store per Chicago day, expired ones don't count); GET /v1/price-refresh =
  status; GET /admin/browser/next (extension claims oldest queued → running); POST /admin/browser/result. Queued >30 min
  → expired (Mac asleep); running >20 min → error. A blocked/error run saves NOTHING; "ok" with 0 usable prices =
  error. Prices → products + price_observations (source 'collector', term "fresh vegetables"/"fresh fruits",
  run_id "refresh:<id>"), so /v1/match and plans use them like Aldi's. Meat names dropped (isNonVeg). Size: weight in
  the name wins, else price ÷ weight unit price ($1.08 at $1.54/lb → 0.7 lb), else count. test/browser.test.ts.
- Extension (extension/, MV3 "Foooood Price Reader", load unpacked on the always-on Mac): alarm every minute asks OUR
  server only; on a job opens a background tab, pages through Jewel (…/fresh-vegetables-herbs.html and
  fresh-fruits.html ?page=N&loc=2346, 28/page, cards product-item-al-v2: id from #pg<id>container, name
  [data-qa=prd-itm-pttl], .sr-only "Your Price $", "Original Price $", "price per Lb $") and Walmart
  (/browse/food/fresh-vegetables/976759_976793_8910423 and fresh-fruits/976759_976793_9756351 ?page=N; __NEXT_DATA__
  searchResult.itemStacks items: priceInfo.priceDetails.priceLines CURRENT_PRICE / DISCOUNTED_PRICE / COMPARISON
  WAS_PRICE / UNIT_PRICE; store id 1553 = Bloomingdale; marketplace sellers skipped; paginationV2.maxPage), 4 s between
  pages. Stops at a VISIBLE check (Jewel always has a hidden reCAPTCHA iframe: not a check), "Robot or human",
  products never loading, or a wrong store id; never retries. Admin token pasted once into the extension popup
  (chrome.storage.local), never in the repo.
- Live checks 2026-12-20 (Claude in Chrome): Jewel fruits page 1 read 28/28 (Navel oranges $3.99 was $5.99, $1.00/Lb);
  Walmart fruits page 2 read 41 of 42 (1 marketplace item), store 1553.
- 2026-12-20 owner: a store already updated OK today is not read again (POST answers "done_today"; status has
  updated_today; the button is disabled when both are). Failed/blocked runs may be retried, 2 tries per store per day.
- 2026-12-20 first live run: Jewel error "Cannot read properties of null (reading 'state')": Jewel rewrites its URL
  after load and reloads, killing the injected reader → readPage() retries up to 4x, 2.5 s apart.
- Needs: migration 0013 remote + deploy; load the extension + token; first live tap.

## Woodman's (Bloomingdale, 1 Stratford Dr) — added 2026-12-20
Owner shops at Woodman's Bloomingdale; wanted all 3 sources.
- Store row: migration 0014 ('woodmans', source collector, store_ref "130842:360246", "Woodman's Bloomingdale (in store)").
- Regular prices: shopwoodmans.com = Instacart storefront (store/woodmans-food-markets/storefront), same GraphQL as
  aldi.us (ItemsItem, price.viewSection.priceValueString, ids items_130842-…). It has an IN-STORE mode (store
  "44 - Bloomingdale", open 24 h) = location 130842, shop 360246 (seen live in owner's Chrome). aldi.ts now exports
  collectInstacart(ctx, site, label, storeId) used by both; wrongStore() takes label + store id. No robot check seen.
  Collector profile: `npm run capture -- woodmans` (ZIP 60108 → In-Store, Bloomingdale; search 2 items; close).
- Sale prices: weekly flyer = PDF on Google Drive behind http://woodmans.market/BloomingdaleFlyer (10 pages on
  2026-12-20). collector/src/adapters/woodmans.ts follows the link, downloads drive.google.com/uc?export=download&id=,
  splits pages with pdf-lib (new dependency: run `npm install` in collector/ on the Mac), sends each page as
  application/pdf to /admin/collect/flyer/read (Claude document block), merges with Patel's mergePieces. Flyer key =
  Drive URL + "#" + sha256[0:12] of the bytes (unchanged flyer not re-read). Flyer failure → run status error but
  shop prices still sent; BlockedError still stops the store.
- flyer.ts: accepts application/pdf; system prompt now any grocery flyer; tool has `note`; category other covers meat/
  fish/alcohol/household; readFlyerPiece drops category other, isNonVeg and AD_MEAT names (all flyer stores).
- Receipts: receipt.ts STORES includes woodmans. App StoreBadge color .teal.
- Tests: backend flyer.test (PDF + meat/non-food drop), collector test/woodmans.test.ts (17).
- 2026-12-20 owner: read ALL fruits & vegetables at Aldi and Woodman's, DAILY. aldi.ts: collectSections() opens each
  section page (/collections/<slug>) and scrolls at a person's pace (politePause per scroll, max 90 scrolls) until 3
  scrolls bring nothing new; products from the page's own Items/CollectionProducts responses; listed count from
  CollectionProducts (error note if < 80% read, items still sent); wrong store/shop still stops. collectAll() =
  sections + watch-list searches (deduped). Sections: Aldi n-fresh-vegetables-9190, n-fresh-fruits-35754,
  n-herbs-26407; Woodman's n-fresh-vegetables-55064 (516 listed), n-fresh-fruits-93574, n-herbs-14804. Terms
  "fresh vegetables" / "fresh fruits" / "fresh herbs". Both adapters needsTerms: false. Backend MAX_ITEMS 2500.
  launchd now DAILY 5:00 (re-run `npm run install-schedule`).
  Collector sections wait for each "Items" response (6 s max), not network idle (Instacart storefronts poll forever,
  so networkidle always timed out: ~30 min runs); progress log every 10 scrolls. termsLeft(): watch-list terms that a
  section product already matches (nameMatches) are not searched again; only the rest (rice, dal, paneer…) are.

## Shopping tab (2026-12-20)
Owner: Search out of the tab bar (it's in Tonight); new Shopping tab browsing every store's prices, add to list.
- Tabs: Tonight, Kitchen, Shopping (AppRouter.Tab .shopping; iPhone tab "cart", Mac sidebar, ⌘3). Recipe search is
  pushed inside Tonight: TonightView showingSearch → .navigationDestination(isPresented:) SearchView(embedded: true)
  (no stack of its own; Tonight's FeedVideo destination opens recipes). router.openSearch() (⌘F, foooood://recipes)
  = tab .tonight + searchRequest += 1.
- Backend GET /v1/catalog (shop.ts catalog()): allCandidates() = newest price per product (30 d collected, 120 d
  receipts) + running deals, sorted by name, with section (sectionOf(term): vegetables/fruits/herbs/other; deals
  produce/other), regular_price, url; plus per-store counts. Compact JSON. Migration 0015: index
  price_observations(product_id, observed_at DESC) — the per-product MAX(observed_at) subquery had no index.
- App CatalogView.swift: section picker (Produce/Vegetables/Fruits/Herbs/Everything, @AppStorage), store chips, search
  (.searchable on iPhone, in-page glass field on Mac), sort menu (Name / Cheapest per lb / Lowest price), rows with
  StoreBadge, size, $/lb (kg→lb), was-price, ad note; + button / swipe / context menu "Add to List" →
  addToShoppingList(name:) + matchFeedback(yes) so the list shows that product. ✓ when already on the list.
  Update Prices button in its toolbar too; reloads when new Jewel/Walmart prices land. StoreMatch gained optional
  section / regularPrice / url.
- 2026-12-20 owner: ONE ROW PER ITEM with all stores' prices. Backend items.ts + migration 0016 item_names
  (name_norm → item, organic): Claude (tool name_items, 150 names/call, ≤3 calls per 30-min cron, CATALOG_DAILY_CAP 40,
  quota kind 'catalog'; GET /admin/catalog/name runs it now) names each product name once ("Fresh Yellow Onions, 3 lb
  Bag" → "yellow onion"); bad/missing answers keep fallbackItem() (drops brands/sizes/packaging/organic, singular) so
  they aren't re-sent. /v1/catalog now returns { items: [{ item, section, stores: [{store_id, store_name, best}],
  options }], stores, products, unnamed }; groupItem(): row unit = most common unit_basis; each store's best = an option
  in that unit first, then lowest cost; stores cheapest first. Cron extract + naming share ONE waitUntil (tests await
  the last waitUntil). App CatalogView: rows = item title + FoodIcon + FlowLayout of "StoreBadge $0.89/lb" per store
  (cheapest green bold, tag icon for ads); ＋/swipe/context adds the ITEM name to the list; tap → CatalogItemView: every
  option by store with its own ＋ (adds that product name + matchFeedback yes). Sort: Name / Cheapest per lb.
- 2026-12-21 owner: still too split — ONE ROW PER BASIC ITEM ("onion", "apple", "mango"), kinds inside. Migration 0017
  item_names.grp; Claude's name_items now returns item (variety) + group (basic item); rows with grp NULL are renamed
  once by the cron; fallback group = last word. /v1/catalog rows = groups: stores = each store's cheapest of any kind
  (groupItem over all options), options [] and varieties [{item, stores, options}] (most products first). App row:
  title + "N kinds · M" + store prices; ＋ adds the basic item; detail = Section per kind (header: kind name, ＋ for
  the kind, store prices) with every product row (store badge, organic, size, $/lb, sale, ＋ adds that product).
- 2026-12-21 owner: "Shopping UI looks bad". Redesign (grocery-app pattern: card grid + big hero price + store
  comparison on detail): CatalogView = ScrollView/LazyVStack with PINNED section headers (Vegetables, Fruits, Herbs,
  Produce Deals, Pantry & More) over LazyVGrid adaptive cards (Mac min 230, iPhone 160). ItemCard: ItemArt (ProduceArt
  emoji by keyword, else serif initial) + ＋ circle; title; "N kinds · M products"; best comparable price big/green
  (compareParts: per lb / ea) with store dot "at X · cheapest of N"; divider; next 3 stores small. Store chips =
  colored dot + full name (no truncated badges). Sorting note when catalog.unnamed > 0. CatalogItemView: header (big
  art, serif title, "From $x at Store", Add to List), Compare Stores bar chart (bar ∝ price, cheapest herb green, AD
  tag), kind cards with product rows (store dot, name, store · size · organic · ad note, price + $/lb or was-price, ＋).
  Backend fallbackItem skips 1-letter + filler words (grade, assorted, variety, mix…).
- 2026-12-21 BUG: naming batches of 150 overflowed callTool's 4,000-token reply cap (truncated tool call → whole
  batch failed every run), so almost nothing got named and the fallback produced rows like "Approximately", "Asian",
  "Baby". Fix: PER_CALL 60, CALLS_PER_RUN 12 (720/run), CATALOG_DAILY_CAP 80. fallbackItem now FINDS a known basic item
  anywhere in the name (BASICS list, most specific first: "Spinach Baby" → spinach, "Pear Asian" → pear) and ignores
  approximately/avg/per/size….
- 2026-12-21 BUG: skipped names were SAVED with the old last-word stopgap ("Roastable Brussel Sprouts Ha Ame" → "ame",
  "Celery Quality Rich Antioxidant" → "antioxidant") and never retried. Migration 0018 clears item_names and adds
  source ('claude' | 'fallback') + attempts. itemNames() returns Claude rows only; stopgaps are recomputed on read with
  the current fallbackItem() and retried after 6 h, max 3 tries. fallbackItem: marketing words dropped (quality, rich,
  antioxidant, roastable…), brussel→brussels sprout, PROCESSED words (chip, juice, sauce…) keep their own row, and with
  no known item the group is the whole cleaned name (never one stray word).

## Product photos (2026-12-21)
Owner asked for images for every item ("scour the internet"). Chosen source: each STORE'S OWN product photo from the
listing we already read for its price (matches the product, no extra crawling, no third-party photos).
- Migration 0019 products.image_url. collect.ts imageUrl() keeps https only (≤600 chars); upserts keep the old photo
  when a run has none (COALESCE). browser.ts the same. shop.ts Candidate.image_url; groupItem image = plainest product
  (shortest name) with a photo; row image = first kind's (most products) image.
- Collector (Instacart: Aldi, Woodman's): ItemsItem.viewSection.itemImage.url. Extension 1.1.0: Jewel card img
  (images.albertsons-media.com/is/image/ABS/<id>, https), Walmart imageInfo.thumbnailUrl + ?odnHeight=300&odnWidth=300.
- App: StoreMatch.imageUrl, CatalogItem.image; ItemArt(image:) = AsyncImage on white tile (emoji/letter fallback);
  cards 64 pt, detail header 88 pt, product rows 44 pt with a store-color dot. Photos appear after the next collector
  run / Update Prices (reload the extension for Jewel/Walmart photos).
- 2026-12-21 owner: Jewel/Walmart "Update Prices" button + status moved from Kitchen › List to the Shopping tab
  (status = PriceUpdateStatus(card: true) at the top of the grid; CatalogView .task loads PriceUpdater). The List
  still reloads its prices when PriceUpdater.savedCount changes.
- 2026-12-21 owner: Mac navigation should look like the iPhone's tab bar. MacSidebar replaced by MacTabBar: floating
  glass capsule (glassEffect .capsule + soft shadow) centered at the bottom via .safeAreaInset(edge: .bottom) on the
  kept-alive sections ZStack, so pages scroll under it. Each tab = SF Symbol (fill when selected) over a caption label,
  88×50, accent color + matchedGeometry glass highlight when selected; Kitchen shows a red count badge like iOS.
  Sections are still kept alive (never torn down) — see the AttributeGraph note above.
- 2026-12-21 BUG (iPhone): Shopping wider than the screen. Cause: filter bar HStack with a .fixedSize() 5-segment
  picker + store chips. Fix: iPhone stacks picker (short labels "Veggies", "All") and chips (scrollClipDisabled) on
  separate rows, 16 pt side padding; Mac keeps one row. Detail header uses ViewThatFits: picture+title+Add in one row
  when it fits, else Add under them; title lineLimit 2, minimumScaleFactor 0.7.
- 2026-12-21 owner picked option C for Shopping filters on BOTH platforms: no filter strip on the page; top-bar menus
  typeMenu ("Produce ▾", inline Picker of CatalogSection) and storeMenu ("All stores ▾" / colored dot + store name,
  Picker over String?). Mac toolbar: type, store, search field (210 pt), sort, Update Prices. iPhone: type + store at
  topBarLeading; one ⋯ menu (Sort picker + "Update Jewel & Walmart Prices") at topBarTrailing; .searchable as before.
- 2026-12-21 owner: Jewel/Walmart status moved INTO the Update Prices button (PriceUpdateStatus card removed). Mac:
  hover tooltip = PriceUpdater.summary (one line per store + message); StatusDot on the button: green = both stores
  updated today (allUpdatedToday), red/chili = a store stopped (blocked/error/expired). The button is never disabled
  (so the tooltip always shows; the server skips stores done today). iPhone: the ⋯ menu has a "Jewel & Walmart"
  section with statusLines + the update button; the ⋯ icon carries the same dot.
- 2026-12-21 owner: "brussel sprout" and "brussels sprouts" were separate rows (Claude's spelling drifts between
  batches). items.ts canonName(): lowercase, strip accents, every word singular (NOT_PLURAL keeps asparagus, hummus,
  citrus, swiss, brussels…; -ves → -f except olive/chive/clove/endive), ALIASES (brussel→brussels, chile/chilli→chili,
  jalapeño→jalapeno, yoghurt→yogurt, aubergine→eggplant, garbanzo→chickpea, scallion→green onion…). Applied in
  catalog() to every group/kind (old saved names merge at once), to Claude's answers before saving (validated with
  ITEM_RE BEFORE canonicalizing), and to fallbackItem. nameItems' prompt lists up to 400 groups already in use so
  Claude reuses them.
- 2026-12-21 Tonight redesigned as a YouTube-style feed (owner picked option B): TonightView = ScrollView with
  Masthead, FilterChips (All · Top 3 · Your Food Lab · Favorites · Under 30 min · Use It Up · Have It) and
  LazyVGrid of FeedCards (1 per row on iPhone, adaptive min 280 on Mac). FeedCard.swift: 16:9 thumbnail + duration,
  corner badge (Pick N / Planned / Use it up), ChannelAvatar (initials; Food Lab saffron), serif title, meta line
  with Have N/M. Order in All: Planned → Top 3 → Use It Up → favorites (Food Lab first) → other channels, each dish
  once. Cook From What I Have toolbar button replaced by the Have It chip. Swipe-to-favorite gone (not a List);
  card context menu = favorite toggle, Plan/Remove for Tonight, Add Ingredients to List. PickCarousel/PickCard/
  PickRow removed (VideoRow still used by Search/Saved).
- 2026-12-21 Tonight Refresh: /v1/tonight?fresh=1 re-reads channels checked 15+ min ago (normally 6 h reuse;
  FRESH_RECHECK_MINUTES/UPLOADS_REUSE_HOURS in feed.ts; m2 test). App: More › Refresh and pull to refresh call
  refresh() → load(fresh: true), with a glass banner "Checking your channels…" then "N new videos" / "Up to date".
- 2026-12-21 (later): Refresh is its own toolbar button beside Search (out of More). fresh=1 now re-reads EVERY
  channel every time (no 15-min floor); normal reuse window is 1 hour (UPLOADS_REUSE_HOURS = 1). App reloads Tonight
  when the list is over an hour old (5-minute timer check; loadedAt). YouTube cost: 1 unit per channel per read.
- 2026-12-21 (later): every channel reads its newest 50 uploads (UPLOADS_PER_CHANNEL = 50, same 1 unit), keeping only
  ones inside the 60-day window (playlistItems videoPublishedAt). /v1/tonight limit up to 150 (TONIGHT_MAX_LIMIT);
  app asks limit: 150. ensureVideos returns its YouTube call count; Tonight gives Claude only what's left of a
  45-call outbound budget (Cloudflare's 50/request), the 30-min cron reads the rest (150/day cap → backlog ~3 days).
- 2026-12-21 (later): Top 10 instead of Top 3. /v1/tonight?picks=N (default 3, MAX_PICKS 10; rank.ts opts.count);
  app sends picks: 10. pick_group value stays "top3" on the wire. Avoid list cap 60 → 120 (a week of 10/day).
  Chip "Top 10", heading "Tonight's Top 10", badges Pick 1…10; user-facing "Top 3" text renamed everywhere.
- 2026-12-21 (later): app logo + "Foooood" top left. Theme.swift BrandMark (Logo.imageset made from the iOS icon,
  32pt @1-3x, dark variant) and View.brandTitle(_:compact:): iPhone = inline title + topBarLeading BrandMark (+ empty
  principal so the tab name isn't shown); Kitchen sections use compact (logo only, the List/At Home/Staples picker
  is in the middle). Mac: ContentView root navigationTitle "Foooood" + toolbar(removing: .title) + BrandMark at
  .navigation. Shopping's iPhone type/store menus moved to topBarTrailing.
- 2026-12-22: Tonight's "From Your Favorites" (and the Favorites chip) sorted by views, most first, Your Food Lab
  mixed in (owner's ask). Your Food Lab still #1 in the Top 10 and first in Search (top_pick, then its other matches).
- 2026-12-22: channel logos. Migration 0020 (channels.logo_url, logo_checked_at). Tonight calls
  refreshChannelLogos (channels.list, 1 unit per 50, channels unchecked for 7 days; every asked channel marked
  checked). Video API channel gains logo_url (joined in loadVideos, Tonight list, rank pool). App: FeedVideo.Channel
  .logoUrl; ChannelAvatar shows the picture over the initials (initials while loading / when missing).
- 2026-12-22: Tonight channel list (ChannelSidebar.swift): every approved channel (GET /v1/channels, now with logo_url)
  plus tonight's counts; Your Food Lab, favorites, then A–Z. Picking one narrows the feed (Top 10 keep pick numbers;
  ChannelFilterBar above the chips clears it). Mac: collapsible 250pt column, toggle at .navigation (⌃⌘S),
  remembered in @AppStorage tonightChannelsShown. iPhone: More › Channels opens it as a sheet.
- 2026-12-22: suggested channels. seed/suggested.json (23 big veg-friendly channels: 11 Indian, 12 international),
  migration 0021 (channels.suggested, view_count; channel_suggestions). src/suggest.ts: GET /v1/channels/suggested
  (looks up seed names by @handle only, ≤30 per request, weekly stats; lists suggested & not approved, biggest
  first), POST /v1/channels/subscribe|unsubscribe {id} (only suggested=1 rows; subscribe sets approved and
  uploads_checked_at NULL so the next Tonight load reads its uploads). test/suggest.test.ts.
  App: sidebar hides channels with 0 videos tonight (except the picked one and ones added from suggestions),
  "Suggested · Indian/International" sections with Subscribe buttons; Unsubscribe in the context menu of channels
  added from suggestions.
- 2026-12-22: rule — on the Mac every screen's toolbar buttons sit at the right edge: each toolbar with
  .trailingActions items starts with `#if os(macOS) ToolbarSpacer(.flexible) #endif` (Tonight, Shopping, Kitchen
  list/At Home/Staples, Recipe, Spending). Sheets use confirmation/cancellation placements. Add it to new screens.
- TABLED 2026-12-22: reading "recipe in the video" videos with Gemini (YouTube URL input; ~$0.13–0.26 per 10-min
  video, less at low media resolution). Plan if revived: on-demand "Get the recipe from the video" button on
  watch-only recipes, cached per video, daily cap ~20, owner's Gemini key as a Worker secret. Claude can't take
  video; YouTube captions API is owner-only, so no transcript scraping.
- 2026-12-22: Tonight offline (from tabled M6). TonightCache (bottom of TonightView.swift) saves picks + results +
  warnings to Application Support/tonight-cache.json after every load; load() shows it at once when nothing is on
  screen, then fetches; if the server can't be reached the saved list stays with an "Offline · showing the list
  from …" bar + Try Again. URLCache.shared enlarged (64 MB memory / 512 MB disk) in FooooodApp.init for thumbnails.
- 2026-12-22: autocomplete everywhere. Autocomplete (bottom of KitchenSmarts.swift): learned on device in
  UserDefaults (used names with counts, catalog item names from CatalogView.load, recipe dish + ingredient names
  via DishIndex.save, last 30 searches) + built-in basics + other names (brinjal→eggplant, bhindi→okra, Hindi
  names); ranking prefix > word prefix > contains > typo (Damerau distance ≤1/2 on the typed length).
  UI: AddField(suggest:) on List / At Home (list items boosted) / Staples; Preferences dislikes; iPhone =
  SuggestionChips under the field (tap adds) and .searchSuggestions on Search (recent searches when empty) and
  Shopping; Mac = .macSuggestions → textInputSuggestions dropdown.
- 2026-12-22: frozen tops. FrozenHeader (Theme.swift) via .frozenTop { } (a VStack above the List; a safeAreaInset left a blank gap on Mac first load) holds the masthead, AddField
  (.addFieldCard()) and main button on Kitchen List (Where to Buy), At Home, Staples (Add Missing); Tonight's
  Channels button + chips + offline/channel bars sit in a safeAreaInset above the cards. Shopping already pins its
  section headers; Search's field is already fixed; the recipe screen scrolls whole (its top is the photo).
- 2026-12-22: Update Prices — a wrong-store stop (error LIKE '%is set to store %') no longer counts toward the 2 tries a day (COUNTS_AS_TRY in browser.ts; browser.test).

## Phase 5 plan: households & sharing (drafted 2026-12-22; NOT started, owner reviews first)
Goal: other households anywhere in the US use Foooood. A household is keyed by its home; all its devices share
lists, At Home, staples, saved/cooked, preferences. Prices come from stores near that home.
Design notes (from the draft):
- Household id, not the raw address, as the key: addresses change (moves, typos, "Apt 2B" vs "#2B"). The address
  is normalized and verified once (USPS / geocoder), stored with the household, and a hash of the normalized
  address prevents two households for one home. Only ZIP + rough location are needed for stores and prices.
- Joining: the first device creates the household (address + name); other devices join with an invite (QR / link
  / 6-digit code, short-lived) approved on a member's device. Builds on today's end-to-end encrypted sync: the
  household's sync key is shared through the invite, so the server still can't read lists.
- Sign-in: Sign in with Apple per person (members, remove a member, delete household — App Store requires account
  deletion). Every /v1 call carries a household token; per-household caps on Claude, search and refresh.
- Stores and prices by location: today's sources are the owner's (Aldi Bloomingdale + Woodman's via the
  collector on his Mac, Patel/Jewel flyers, Jewel/Walmart read in his own Chrome). They don't scale to other homes:
  no reading other people's stores through one Mac or browser. Per-location sources must be official or
  user-supplied: Kroger public API (Kroger family stores nationwide), flyers where licensed, receipts each
  household scans (already built), and prices members enter. Stores near a home found by ZIP.
- Shared costs: YouTube search (100 search.list calls/day for the whole Google project, not per user) becomes
  the bottleneck → cache searches across households, cap per household, and before launch apply for more quota
  (YouTube API Services Audit and Quota Extension Form; free, needs a compliance audit: privacy policy, the 30-day
  data limit we already keep). Owner asked 2026-12-22 for ~100 searches per household per day: only possible
  with an approved extension sized to (households × searches). Claude reads stay shared (a recipe is read once).
- Distribution: TestFlight (needs the paid Apple Developer Program, enrollment pending 2026-12-22), later the
  App Store (privacy policy, account deletion, review).
Open questions for the owner: invite-only vs open sign-up; price sources for other areas; cost (who pays for
Claude/API use beyond the owner's).

- TABLED 2026-12-22: Phase 5 (households & sharing) and App Store publishing. Notes when revived: TestFlight
  first (after the paid program is approved); App Store needs privacy policy + nutrition label, age rating,
  encryption declaration, account deletion (Phase 5), demo account, no owner-only setup. Real blockers: price
  sources must be official/licensed for a public app (not the Instacart/Chrome reads), YouTube API terms +
  search quota extension, recipe steps shortened + credited. Owner to get a legal check before launch.
- 2026-12-22: iPhone Kitchen bar fix: List/At Home/Staples switch moved into each frozen header (KitchenPicker, iOS only); bar = logo + name left, buttons right; date in the Kitchen bar is Mac only; Mac keeps the switch in the bar's middle.
- 2026-12-22: channel search bar in the channel list. GET /v1/channels/find?q= (suggest.ts findChannels): "@handle"
  → channels.list forHandle (1 unit, no cap); a name → search.list type=channel (1 of the 100/day, quota kind
  channel_search capped at CHANNEL_SEARCHES_PER_DAY = 20, also respects SEARCH_SOFT_LIMIT), results cached a day in
  channel_searches (migration 0022). Found channels stored suggested=1/approved=0 (expires 30 days) so subscribe/
  unsubscribe work; your channels keep their flags. App: ChannelSidebar search field; typing filters your channels
  and suggestions locally (Autocomplete.matches), Return/“Search YouTube for …” calls find; "From YouTube" results
  with Subscribe / Subscribed. onSubscribe is now (id, name).
- 2026-12-22: matchesQuery plurals: y→ies (strawberry/Strawberries) and f→ves (leaf/Leaves); list items like strawberry had no store matches before (search.test).
- 2026-12-22 Phase 5 milestones (drafted for the owner, still not started): H1 households + Sign in with Apple +
  device sessions (address → US Census geocoder → ZIP + rounded location; address fingerprint unique; full address
  only on devices, E2E); H2 join a household (6-digit invite approved on a member's device; sync key handed over
  E2E; owner's current sync space becomes his household); H3 per-household channels/favorites/Top 10 (today
  channels are global: approved=1); H4 stores near each home + per-household price sources (Kroger API, receipts,
  typed prices; owner's collector/extension stay his own); H5 per-household caps + rate limits; H6 app screens
  (onboarding, Household settings: members, devices, invite, leave, delete); H7 TestFlight beta.
- 2026-12-22 owner decisions for Phase 5: invite-only (owner approves each new household); prices for other areas
  later (H4 deferred); fixed daily caps per household (owner pays). Proposed: no Sign in with Apple for the beta
  (needs the paid program; invites + per-device keys instead), added before any App Store release.
- 2026-12-22 Phase 5 step 1 BUILT (households, invite-only). Backend: migration 0023 (households, devices, invites,
  household_quota), src/household.ts, test/household.test.ts. Device key header X-Foooood-Device (64 hex, server
  keeps SHA-256); index.ts reads it on every /v1 call except sync + joining; REQUIRE_DEVICE="1" (env var, off by
  default) refuses /v1 calls without a member device; HOUSEHOLD_CAPS per household per Pacific day (match 60, shelf
  40, receipt 10, search 40, channel_search 10, subscribe 20). Address → US Census geocoder (matched address,
  ZIP, coords rounded 2 dp); HMAC(ADDRESS_SECRET||ADMIN_TOKEN, matched) unique per home; full address not stored.
  Bootstrap: POST /admin/households/invite {"admin":true}. Device add: 6-digit code (10 min) → new device posts
  X25519 public key → member approves, sealing the sync key (HKDF "foooood-household-v1"/"sync-key", AES-GCM) →
  new device opens it once; both screens show a 4-digit check number from SHA-256(public key).
  App: DeviceKey + HouseholdStore (bottom of SyncEngine.swift), HouseholdView/JoinHouseholdSections (bottom of
  SyncView.swift), Preferences › Household; APIClient adds the header only once this device is a member.
  Not yet: per-household channels/Top 10 (H3), automatic onboarding screen when REQUIRE_DEVICE is on.
- 2026-12-22 Phase 5 step 2 BUILT (H3: channels per household). Migration 0024: household_channels (household_id,
  channel_id), households.last_refresh_at; the owner's household got a copy of the approved channels. src/scope.ts:
  scopeOf(device) → the device's household; no device → the owner's household, or the old global list (approved)
  before any household exists. channels.approved now = "some household follows it" (what's fetched + read once,
  shared). Tonight, Top picks, search's "channel" group, /v1/channels (household: only its list), suggestions,
  find (subscribed flag) and Subscribe/Unsubscribe use the household list. Invited households start EMPTY (owner's
  choice B), any known channel can be added, any can be removed; limits: 30 per invited household (owner none),
  300 different channels across everyone, full Refresh every 5 min for invited households (refresh_skipped:true),
  daily subscribe cap raised 20 → 40. Deleting a household releases its channels (still fetched if shared).
  App: top channel is now a synced setting (topChannelID/topChannelName; "" = none). Existing devices migrate to Your
  Food Lab (topChannel.v1 flag); new installs: no top channel and no starting favorites. Preferences › Top Channel
  picker; sidebar context menu Make/Stop Being Top Channel and Unsubscribe (any channel when in a household); the
  Your Food Lab chip shows the top channel's name. No-meat rule applies to every household (unchanged, global).
- 2026-12-22 (owner): Refresh has NO limit for any household (the 5-minute limit was removed; households.last_refresh_at
  unused). Channels are re-read after 30 minutes on a plain load (UPLOADS_REUSE_MINUTES = 30, was 1 hour), and the
  app reloads Tonight every 30 minutes while open (was hourly). Quota math: ~1 unit per followed channel per 30 min
  while someone has the app open; watch it if the number of different channels grows past ~150.
- 2026-12-22 (owner): ALL_CHANNELS_LIMIT 300 → 150 (150 × 48 re-reads ≈ 7,200 units/day). Safety net in Tonight:
  once the day's YouTube units reach UNITS_GUARD (8,500), Refresh stops re-reading and channels are reused for 3 hours
  (response saving_quota:true) until midnight Pacific.
- 2026-12-22 FEWER YOUTUBE READS (owner approved). New uploads: (1) push from YouTube's hub (src/push.ts;
  GET/POST /push/youtube, signed with Worker secret PUSH_SECRET via X-Hub-Signature sha1; leases ~5-10 days, renewed
  48 h before they end; unfollowed channels get an unsubscribe), (2) each channel's FREE public feed
  (src/ytfeed.ts, 15 newest + view counts), read by Tonight (30 min, or 3 h when push is on; Refresh any time; at most
  30 channels per request, oldest first) and by the new cron "15,45 * * * *" (PUSH_CRON: push renewals + up to 30
  backup feed reads). The paid uploads list (src/uploads.ts) only for a channel's first read or when its feed fails
  (never past UNITS_GUARD 8,500). Video details only for new videos or copies expiring within 3 days (ensureVideos
  newOnly); views of the newest 15 come from the feed. Migration 0025 (channels.push_requested_at, push_expires_at).
  ALL_CHANNELS_LIMIT 150 → 500. Without PUSH_SECRET push stays off and the feed does it all (still ~free).
- 2026-12-22 Households step 3 BUILT (app only): welcome screen. ContentView shows WelcomeFlow (bottom of SyncView.swift)
  instead of the app when HouseholdStore.needsWelcome (no household, a new household still onboarding
  ["household.onboarding", set by join()], or paused). Steps: Welcome (I Have an Invite Code / Add to My Household,
  reusing JoinHouseholdSections(startMode:showsPicker:)) → WelcomeChannels (min 3, owner's choice) → WelcomeTopChannel
  → WelcomePreferences (cook time, Never Show Me) → finishWelcome(). "Add to My Household" skips the steps (household
  settings arrive by sync). APIClient.notice: error "device_unknown" → HouseholdStore.forget() (back to welcome),
  "household_paused" → PausedHouseholdView. Tonight with no channels: "Pick Some Channels" → channel sheet.
  Invite text: HouseholdStore.inviteMessage(code:), install link from AppConfig.installURL (nil until TestFlight).
- 2026-12-22 (owner) MAIN DEVICE rule. Migration 0026: devices.is_primary (each household's first device; existing
  households: oldest active device = the owner's MacBook for the owner household). Only the main device makes device
  codes, approves/denies requests and removes devices; only the owner household's main device (the MacBook) invites,
  pauses and removes households (and sees the invited list). If the main device leaves, the oldest other device takes
  over. Device codes now last 24 h (they're sent by message). /v1/household returns can_add_devices,
  can_invite_households, primary_device, devices[].is_primary. App: Household screen shows "Main" on that device,
  hides add/remove/approve elsewhere ("Only <Mac> can add or remove devices"), and a Send button with
  HouseholdStore.deviceInviteMessage(code:household:approver:) next to the 6-digit code.
- 2026-12-22 MERGED WorkingBranch → main as f5ff118 (10 commits: households steps 1–3, main device, invite messages,
  fewer YouTube reads). Push status after first cron: 10 channels confirmed by the hub.
- 2026-12-22 OWNER VIEW BUILT. GET /v1/household/usage (src/usage.ts; owner household's main device only): meters
  for today (YouTube units/10,000, searches/100, each Claude cap from wrangler vars), warnings ≥ 80%, estimated
  Claude cost (migration 0027 claude_usage: tokens per Pacific day/kind/model, recorded by recordClaude() after every
  Claude answer — extractRecipe and callTool; prices in usage.ts PRICES, haiku $0.10/$0.50 per M), channels followed
  + push on + last new video, each household (devices, last active, channels/30, today's caps), last 7 days.
  App: Household › Invited Households › Usage (UsageView, bottom of SyncView.swift, Swift Charts); Tonight shows an
  orange warning bar on the owner's MacBook when a total passes 80% (checkUsage after each load; other devices are
  refused once and stop asking).
- 2026-12-22 Reinstall fix: DeviceKey.fresh() — joining (create household or add this device) always uses a new device
  key, since the Keychain keeps the old key after the app is deleted and the server would refuse it as already a
  member. The old device entry stays listed until the main device removes it.
- 2026-12-22 WEEK PLAN: lunch + dinner. KeptRecipe.plannedMeal ("lunch" or nil = dinner; synced in KeptRecord).
  Each meal has a free-text box (MealNotes, UserDefaults "mealNotes" {"yyyy-MM-dd|lunch": text}, synced setting,
  past days dropped). A YouTube link typed/pasted there → api.recipe(videoID:) → planned as a video for that meal
  and the link leaves the box; refused (not a veg recipe / Short) → text stays with a note. Tonight's "Planned for
  Tonight" and Plan For… / the recipe Plan button are dinner. Shop for the Week covers both meals' videos.
- 2026-12-22 Ingredient lines tidied (src/ingclean.ts cleanIngredient): other-script names and "|" removed, ALL CAPS →
  sentence case, amount + unit parsed from the line when Claude left them empty (nos. → piece), name cut to the item.
  Applied to new readings (claude.ts normalize; the tool schema also asks for it) and to stored recipes on the way
  out (recipes.ts), so old recipes show cleanly without re-reading.
- 2026-12-22 DAIRY & BAKERY PRICES (owner: read everything, both whole departments; slower Update Prices is OK).
  Collector (Aldi, Woodman's): collectAll(…, DEPARTMENTS) finds "Dairy…" and "Bakery/Bread…" on the storefront by
  name, then the department page's /collections/n-… sub-collections, each read whole (term "dairy & eggs" / "bakery");
  products de-duplicated across sub-collections; a department not found costs only that department. Results over
  2,000 items go to the Worker in parts (api.ts postResults). Extension 1.2.0: Jewel aisles dairy-eggs-cheese and
  bread-bakery (sub-aisles found on the aisle page, up to 30 pages each), Walmart browse 976759_9176907 (dairy & eggs)
  and 976759_976779 (bakery & bread), 25 pages; dairy/bakery are optional (a page that won't load skips that
  section, a robot check still stops the store). Server: sectionOf → "dairy" / "bakery"; browser MAX_ITEMS 4000;
  isNonVegProduct() (adds ham, prosciutto, chorizo… for products only: "ham" is Hinglish "we" in video titles)
  filters collector + extension products; item naming examples for dairy/bakery. App: Shopping tab sections
  Dairy & Eggs, Bakery. NOT yet verified against the live sites: first dry run / Update Prices will tell.
- 2026-12-22 (owner): Kitchen sections. At Home and Staples got the List's category grouping (toolbar button "Sort by
  Category"; @AppStorage homeByCategory / staplesByCategory, off by default like listByAisle). StoreSections.shared
  (KitchenSmarts.swift) = the known item → store section map as shared state + grouped() + load() (asks /v1/shelf-life in
  batches of 60); all three screens use it. At Home leaves items without a shelf life to ContentView.fillShelfLife
  (one Claude call, not two). Every section in List / At Home / Staples is a CollapsibleSection (Theme.swift): tap the
  heading; closed ones are kept per device in @AppStorage "collapsedSections" (not synced). App only, no deploy.
  Merged with the by-name guess (StoreSection.guess): StoreSections keeps guesses apart from the server's answers, so
  they're never saved, all three screens use them, and the server is asked again after an hour.
- 2026-12-22 BUG: the List showed no prices. The household cap "match" (60 a day) counted every /v1/match and /v1/plan
  request, even when every verdict was known, and the List asked again each time it was opened. Now match and shelf count
  only real Claude calls (household.ts askClaudeFor, passed as cfg.allow); past the cap, known prices and sections still
  come back (capped: true). App: ListPrices (ShoppingPrices.swift) reuses the last prices for 10 minutes, and price
  errors also show in Shop by Aisle. Needs a backend deploy (no migration).
- 2026-12-22 (owner): Return in an AddField (List, At Home, Staples) or a tapped suggestion adds the item
  and closes the iPhone keyboard; on the Mac the field keeps focus. AddField does this itself, the screens don't set focus.
- 2026-12-22 ICE CREAM prices (owner). Collector: DEPARTMENTS + { find: /ice cream/i, term "ice cream", parent: /^frozen/ }
  (inside Frozen, only sub-collections named "…ice cream…"; never the whole Frozen department). Extension 1.3.0:
  Jewel /shop/aisles/frozen-foods/ice-cream-novelties.html, Walmart browse 976759_976791_1518625 (both optional).
  Server: category "icecream" → term "ice cream" → section "icecream"; naming examples. App: Shopping tab "Ice Cream".
  NOTE: another Claude session is committing to WorkingBranch in parallel (List price fixes, keyboard, Kitchen
  categories): always re-stage files before editing; don't assume the workspace copy is current.
- 2026-12-22 ALDI DEPARTMENT DISCOVERY (after dairy/bakery/ice cream found nothing on Aldi).
  * Aldi's storefront has only 5 /collections/ links in its top rows; the departments ("Dairy & Eggs",
    "Bakery & Bread", "Frozen Foods") are in the LEFT SIDE LIST, whose links are not /collections/ hrefs.
    departmentSections() now matches ANY a[href] by its text (< 40 chars, not a recipe link), else clicks a
    button with that name and takes the page it opens; tries the storefront (scrolling) then the first produce
    section page. Bakery regex anchored /^(bakery|bread|baked goods)/i ("Garlic Bread" products are links too).
  * Sub-collections: skip links inside header/nav and MENU_SLUG /shop-by-diet|aldi-brands/ (on every page).
    Seen 9:00 PM: dairy 11 (milk, cheese, eggs, yogurt, butter, plant-based milk, half-half, cottage cheese,
    sour cream/cream cheese, cream, coffee creamer); bakery 9 (bread, buns-rolls, cookies-brownies, bagels,
    cakes-pies, breakfast pastries, more desserts, tortillas-flatbreads, frozen baked goods). Ice cream untested
    (that run lost the Mac's internet).
  * openPage(page,url): goto, and on net::ERR_/Timeout wait 20 s and try once more (a dropped connection, never a
    block; a site check still stops the store). Used for every goto in aldi.ts.
  * Collector logs to collector/last-run.log (read it via device_bash instead of asking for screenshots).
  * GOTCHA: no named helper functions/const arrows inside page.evaluate(): tsx/esbuild keepNames wraps them in
    __name(), which doesn't exist in the page ("ReferenceError: __name is not defined"). Inline the code.
  * GOTCHA: when bulk-replacing calls with a wrapper, don't replace the call inside the wrapper (openPage
    recursed: "Maximum call stack size exceeded").
- 2026-12-22 smaller: shelf.ts answerKey matches singular/plural (eggs vs egg; the bug burned 20/20 shelf calls);
  AddToListSheet Select All / Deselect All; Mac: a bare Divider() in an .overlay draws VERTICALLY — use
  Rectangle().fill(.separator).frame(height: 1) (TonightView, Theme frozen headers).
- 2026-12-23 LIVE PRICES FOR EVERY FOOD DEPARTMENT (owner: "live pricing for all stores for everything"). Never meat, seafood,
  alcohol or non-food departments.
  * NO MEAT has 4 layers: collections never opened (SKIP_SLUG in aldi.ts, SKIP_AISLE in the extension); names dropped before
    saving (PRODUCT_MEAT_RE in diet.ts, stricter: hot dogs, franks, wings, salami, canned chili…); names checked again in
    allCandidates() before showing; and Claude's naming call now also answers `meat` (migration 0028 item_names.meat_checked,
    group "non veg" = hidden). Packaged food (pantry, frozen, deli, snacks, drinks, breakfast, other) stays HIDDEN until
    meat_checked = 1. CATALOG_DAILY_CAP 80 → 160 for the first whole-store load.
  * Short Aldi/Woodman's sections: products also arrive in GraphQL "Placements" responses, which were ignored (84 of 84
    vegetables with them, 37 without). Placements also carry ads: only ids in the section's CollectionProducts list count.
  * collectAll(): department links read once from the storefront (storeDepartments); MORE_DEPARTMENTS = frozen, pantry (Aldi
    one, Woodman's six), breakfast, snacks, drinks, deli. Aldi reads all daily; Woodman's reads the everyday ones daily and each
    other one every 3rd day (everyDays; `npm start -- --everything` reads all). One failed page costs only its section.
  * Collector sends each store as soon as it's done, keeps the Mac awake (caffeinate), parts of 1,000 items. Tests write to
    FOOOOOD_LOG, not last-run.log. The same price seen again within 3 days isn't written again (REPEAT_DAYS, collect.ts).
  * Extension 1.4.0 (still ONLY on a tap; a robot check still stops the store): each tap reads the everyday sections plus one of
    3 `rounds` of other departments (Jewel aisles, ≤4 pages per sub-aisle; Walmart ≤15 pages), so 3 taps cover all. Each finished
    section is sent as status "partial" and kept if a later page stops the run. New aisles NOT yet verified live.
  * Shopping tab sections added: Pantry, Breakfast, Deli, Frozen, Snacks, Drinks. Patel (weekly flyer) and Costco (receipts)
    have no online price list to read.
  * Known: Patel's page now has svg icons among the flyer images → "couldn't load flyer image footer-logo.svg".
  * iPhone Shopping bar: the store menu is a storefront icon (filled in the store's color when one is picked) and section names
    are short (Veggies, Dairy, All): anything wider overflows and iOS hides the store menu inside ⋯. Empty sections say
    "No Pantry Prices Yet", not "No Results".
- 2026-12-23 (owner): today's date removed from the top bar everywhere (TodayLabel is gone). Working dates (use-by, ads, week plan) stay.
- 2026-12-23 (owner): Household is out of Preferences. It opens from Tonight's ⋯ menu, right below Preferences (HouseholdSheet), and on the Mac from Foooood ▸ Household… below Settings… (its own window).
- 2026-12-23 (owner): Shopping categories fold when their heading is tapped (same @AppStorage "collapsedSections" as Kitchen, ids "shop.<title>"). While searching, or with one category picked, everything is open and has no arrow.
- 2026-12-23 STOPPING POINT (10:51 am, Mac going to sleep). Deployed: backend + migration 0028. (Committed later that day.)
  Sent today: Aldi 2,478 prices (all departments), Woodman's 4,461 (produce, dairy, bakery; old code) + 37 ad deals, Jewel 341 ad deals
  + 5,174 from Update Prices (finished sections; deli may be missing). Walmart's Update Prices was still queued.
  To look at next: one Aldi frozen collection returned no products; Woodman's flyer page 7 (5 MB) is too large to read; new Mac
  build not opened yet (Household… in the menu bar, Shopping folding); Walmart's new departments untested live.
- 2026-12-23 (2:30 pm) after the stopping point: Jewel's Update Prices timed out in deli because the Mac slept (5,389 prices kept);
  Walmart failed on its first page. Fixes: extension 1.4.1 (RELOAD at chrome://extensions): the new tab's own about:blank
  "complete" counted as the store's page; now only http(s) pages count. Worker reads PDF flyer pages up to 12 MB base64 (images
  still 4.5 MB; deployed, version 6fbc168a), and the collector skips a page refused with 413 instead of losing the flyer. Aldi's "Frozen
  Broths & Juice Concentrate" is genuinely empty at Bloomingdale: an empty list from the store (listedEmpty) is no longer an
  error unless the whole department is empty. Meat check at 1:31 pm: 4,976 of 7,485 names done.
- 2026-12-23 DATABASE WRITE LIMIT (D1 free plan: 100,000 rows written a day, resets midnight UTC = 6 PM Chicago, 7 PM in summer).
  Today's first whole-store load used it all: every request that wrote anything failed (even reads: device last_seen). Fixes
  (deployed, version fe955d54), all in backend/src/writes.ts: price loads stop at 70,000 counted rows, product naming at 85,000
  (quota_log kind db_writes, UTC day; shown on the Usage screen); collector prices that don't fit stay in unsent/ and go next run
  (`deferred`); an Update Prices that runs out ends with "tap again after 6 PM", and a tap with < 5,000 left is refused.
  `tolerant` DB for GETs + match/plan/shelf-life: skips writes at the limit, but counters still fail, so no uncounted Claude call
  (recipes now count BEFORE calling Claude). Saves answer 503 write_limit with a plain message. Cheaper: unchanged prices are
  rewritten after 7 days (was 3), product rows only when changed. Migration 0029 (applied 2026-12-23) drops 2 price indexes (5 → 3 rows per
  price).
  LESSON: /health only tests reading; check with the real app or `wrangler tail`.
- 2026-12-23 KITCHEN CARDS (owner's ask). List, At Home and Staples each have a Layout menu in the bar (KitchenCards.swift):
  plain list / by category / Category Cards (one card per store section: icon, count, first items, "N to use soon" or "N not at home").
  Tapping a card opens that category's page with the same rows (swipes, prices, edit sheet); it goes back when nothing is left.
  Kept per device in @AppStorage listLayout / homeLayout / staplesLayout (first value comes from the old listByAisle / homeByCategory /
  staplesByCategory). GOTCHAS: several NavigationLinks inside one List row all open on one tap (use Buttons); after
  navigationDestination(item:), a NavigationLink(value:) page goes UNDERNEATH it (use NavigationLink { destination } there).
  Safe testing: a copy of the app with another bundle id, an in-memory store and a dead server URL never touches household data.
- 2026-12-23 DISTRIBUTION DECISION: Apple Developer enrolled. TestFlight (internal for the owner, external public
  link for invited households). NOT the App Store for now: store prices collected from Aldi/Woodman's/Jewel/Walmart
  risk guideline 5.2 (third-party content needs permission). If the App Store is wanted later: unlisted
  distribution with prices limited to the owner's household (never hide features only during review, 2.3.1).
  Prep: Info.plist UIBackgroundModes now just "fetch" (no push entitlement; Foooood.entitlements isn't wired via
  CODE_SIGN_ENTITLEMENTS, so iCloud/aps in it are unused). Bundle com.smitthakkar.foooood, one multiplatform
  target (iOS+macOS), version 1.0, bump CURRENT_PROJECT_VERSION each upload. Beta App Review needs a household
  invite code (7 days, made on the MacBook) in Review Notes; remove the reviewer's household afterwards.
  After the public link is approved: set AppConfig.installURL (Config.swift).
- 2026-12-23 SHOPPING CARDS (owner's ask). The Shopping tab's type menu ("Produce ▾") has Category Cards at the top (CatalogSection.cards,
  "Cards ▾" on iPhone, "Categories ▾" on the Mac): one CategoryCard per ShopCategory (enum in CatalogView.swift: title, symbol, color),
  opening that category's items with the store and sort menus. A search shows the items found, not cards. CategoryCard
  (KitchenCards.swift) is shared with Kitchen. It sits in a ScrollView, so NavigationLink(value:) is fine there (unlike in a List row).
  Real prices showed "Cheese, Ice Cream" under Vegetables: a row took the first section ANY of its products had. Fixed in shop.ts
  rowSection (a section needs a fifth of the row's products); deployed 2026-12-23 6:57 PM (version 26203e21), checked in the app.
- 2026-12-23 APP GUIDE for first-time users (owner's ask; GuideView.swift). A 10-step tour over the REAL app: each step switches to its
  tab / Kitchen section, dims the rest, lights up one part and explains it (Back / Next / Skip; Return / Esc on the Mac). Starts by itself
  once, when HouseholdStore.isSettingUp turns false (new household done with the welcome steps, or a device added); people already set up
  don't get it. Replay: Tonight ⋯ › App Guide, and Help › App Guide on the Mac. UserDefaults guide.pending / guide.seen (per device, not
  synced). To light up a view: .guideTarget(.x) (frozen headers: .frozenTop(guide: .x)); steps are the GuideStep.all list. If a target isn't
  on screen the card shows alone. iPhone toolbar buttons don't report a frame, so that one spot is a fixed rectangle. When a screen changes,
  update its step's text.
- 2026-12-23 (6:58 PM) DATABASE READ LIMIT hit (D1 free plan: 5,000,000 rows READ a day, resets midnight UTC = 6 PM Chicago). Cause: ONE
  diagnostic query Claude ran by hand on the live database (item_names JOIN products ON lower(name) = lower(name): no index, 146 million
  rows). Every request then fails with a 500, reads included, until the reset; Workers Paid ($5/month: 25 billion rows read and 50 million
  written a month) lifts it within minutes. RULE: never run ad-hoc joins or scans on the remote database. Fetch small tables and join on the
  Mac, use a local copy, and check cost with `wrangler d1 insights foooood --sort-by reads`.
  The app's own use: about 1.5 million rows in that hour; each price-list load reads about 90,000 rows and grows with the catalog.
- 2026-12-23 (8:20 PM) Cloudflare upgraded to WORKERS PAID ($5/month) by the owner. The app's own daily saving limits (writes.ts) are still
  the free-plan ones (owner: not now).
- 2026-12-23 USING THE DATABASE LESS, round 1 BUILT (owner's ask; needs migration 0030, then deploy; not live yet). Measured that day,
  without the 146-million-row mistake: 4.5 million rows read (price list 46%, product naming 30%) and 120,000 written (prices 82%).
  * src/pricelist.ts: the finished price list (every product + deal with its item name, gzip) is kept in KV (binding PRICE_LIST, created by
    the first deploy, which writes its id into wrangler.jsonc: commit that). Version = <deploy id>.<price_list.changes>.<Chicago day>.
    RULE: anything that saves prices, deals or product names must add priceListChanged(db) to the SAME batch. The next load after a
    change builds a new list, so nothing outdated is ever shown; KV down or empty = built from the database. The meat filter runs when
    the list is built AND on every use. Used by /v1/catalog, /v1/match, /v1/plan.
  * /v1/catalog sends an ETag; URLSession asks "still this version?" by itself (304, no download), so no app change was needed.
  * name_queue: new or renamed products wait there for Claude, so the 30-minute run reads a few rows when there's nothing to do.
    Once a day it still looks through every product for any that slipped past (queueMissingNames).
  * Tests: test/pricelist.test.ts. Local try-out needs a wrapper entry (`export { default } from ".../src/index"`): local workerd refuses
    index.ts's exported cron strings.
  Four indexes were added to the live database by hand and are in no migration (owner: leave it): idx_products_updated_at,
  idx_item_names_source_grp, idx_item_names_meat, idx_recipe_ing_recipe_pos.
- 2026-12-23 USING THE DATABASE LESS, round 2 BUILT (needs migrations 0030 + 0031, then deploy; not live yet).
  * src/prices.ts is the ONLY place that saves store prices (collector, Update Prices, receipts): a product's row carries its current price
    (term, price, unit_price, source, price_at…); price_history gets a row only when the price itself changes. Nothing changed = nothing
    written, except price_at every 15 days (RESEEN_DAYS; not 25 as first planned: prices show for 30 days, so a store that can't be read
    for two weeks, or Jewel/Walmart without a tap, keeps its prices).
  * currentPrices() looks up only the products being saved. batchWithin takes lists that are never split between batches.
  * price_observations is no longer read or written. It stays until the live prices have been compared (old query in
    test/prices.test.ts), then a migration 0032 can drop it. 0031 also drops three of the hand-made indexes; idx_recipe_ing_recipe_pos stays.
  * Measured in Cloudflare's local database, round 1 → round 2, 6,000 products: 500 changed prices 2,017 → 1,017 rows written; new products
    42,139 → 30,139 written; saving unchanged prices 180,006 → 18,012 read; building the price list 36,004 → 6,011 read.
  * Tests that insert price_observations by hand call useNewestPrices(raw) (test/newest.ts) afterwards.
- 2026-12-23 USING THE DATABASE LESS, round 3 BUILT (needs migrations 0030-0032, then deploy; not live yet).
  * Sync: a push counts only its own records (it used to recount the whole space), and makes one write to sync_spaces instead of three.
    A pull marks the space as used once a day.
  * recipes.ingredients_json holds a recipe's ingredients (migration 0032). recipe_ingredients and ingredients get no new rows; a recipe
    without a list still falls back to them. Drop both, with price_observations, in a later migration once live results are compared.
  * View counts from the feeds are saved only after moving 5% or more (uploads.ts).
  * src/reads.ts: every request and cron run goes through counted(env.DB). Usage shows "Database rows read" out of 5,000,000 a day (our own
    alarm line, not Cloudflare's limit; warns at 80%, Usage screen and Tonight's bar). Counts are saved per ~5,000 rows, so the number is
    slightly low. Queries run by hand with wrangler are NOT counted: use `wrangler d1 insights`.
  * GUARD: test/reads.test.ts fails if an everyday request reads a big table whole. Add new everyday endpoints to its list.
  * Measured in Cloudflare's local database, round 2 → round 3: Tonight with 150 recipes 5,043 → 1,524 rows read; syncing one change
    in a 2,000-record household 2,006 → 5 read, 5 → 3 written.
- 2026-12-23 (9:18 PM) ROUNDS 1-3 ARE LIVE: migrations 0030-0032 applied, version ed77ca03, KV id in wrangler.jsonc. Checked once on the live
  database: all 21,894 current prices equal the old table's newest ones (0 different); Tonight and Shopping load in the app.
  * Next: after a few days compare reads/writes with the day before (4.5 million read, 120,000 written; `wrangler d1 insights`), then a
    migration that drops price_observations, recipe_ingredients and ingredients (and the fallback in recipes.ts, purge.ts).
  * Woodman's first whole-store read: 30,181 prices read, 11,407 saved, 16,033 wait in unsent/ (over the app's own 70,000-row daily
    limit; it resets at 6 PM, so Friday's 5 AM run sends more). 2,741 weren't accepted; reasons not checked yet.
- 2026-12-23 SYNC PING-PONG FIXED (app only; every device needs the new build): spendLog was sent every few seconds while two devices were
  open. JSONEncoder orders fields differently on each app start, and each device re-encoded the log after merging it. SyncedLog.swift
  now merges and encodes both logs (spendLog, pantryLog): sorted keys, ties settled by id, and a copy with the same entries is kept
  byte for byte. RULE: any setting stored as encoded Data that syncs must use SyncedLog.encode. One updated device is enough to stop it.
  * Known, not fixed: the spending log is merged as a union, so an estimate removed on one device (unchecking an item, or a receipt replacing
    it) can come back from the other one and be counted twice.
- 2026-12-24 REVIEW FIXES BUILT (whole-codebase review; the 8 serious findings. Not committed or deployed yet; no migration).
  DEPLOY ORDER: put the new app on every device FIRST, then deploy the Worker. Older builds don't say which device they are when syncing, so
  the new Worker refuses their sync ("Update Foooood on this device to keep syncing"); nothing is lost, it resumes after the update.
  * NO MEAT: a vegetable beside a meat word no longer excuses it ("Paneer Chicken", "Veg Fish Fry" got through). Only "vegetarian/vegan/mock/
    without X" and mince words ("soya keema") are allowed; "Veg Mutton" is now hidden. Claude's own ingredient list is checked again when a
    recipe is saved AND when it's shown (recipeHasMeat, dropMeat). Flyers, /v1/deals and receipts use the strict product filter;
    marshmallows, gummies, Jell-O, Worcestershire and Caesar products are hidden.
  * units.ts: ".75 oz", "1 lb 4 oz", "8 ct 1.5 oz", "12 oz can, 6 ct", "26g Protein … 14 fl oz". A saved product whose size is now read
    differently is corrected the next time its store is read.
  * sync.ts: change numbers and records are saved in ONE batch (never split them: a device pulling in between missed records for good).
    checkAccess: a household's space only for devices still in it; paused households stop syncing.
  * SyncEngine: snapshot() THROWS when anything can't be read (a missing record means "deleted" to every device; never use try? there). A
    device that lost everything fetches it again (storeWasLost). Unsent changes are stored before contacting the server, with their time.
  * At home = in At Home. PantryMemory is only salt, water and ice; the old "pantryKeys" setting is no longer used. IngredientMatch.swift decides
    if two names are the same item ("baby potato" yes, "sweet potato", "coconut milk" no): use it, never hasSuffix.
  * Receipts: no second At Home row within 3 days, the same receipt replaces itself, estimates match by IngredientMatch. SpendLog removals are
    marks ("spendRemoved", synced), so a removed estimate no longer comes back from the other device.
  * Still open from the review: privacy texts, "Not This"/receipts/Update Prices/watch list shared between households, 4-digit check number,
    REQUIRE_DEVICE isn't in wrangler.jsonc, re-sent prices stamped as new, spending log size limit (~1,970 entries stops sync).
  * Testing app code outside the app: stub every SecItem call first, or macOS asks for the real sync key.
- 2026-12-25 AT HOME DOUBLES FIXED (app only; every device needs the new build): one row per item and purchase day. addToInventory reuses that day's
  row; ModelContext.mergeSameDayInventory() (once per launch, and after a sync brings At Home rows) merges old doubles, keeping the row added
  first so every device keeps the same one. They came from ticking an item off AND scanning its receipt before the 2026-12-24 fix. Two
  names for one thing (owner: atta = wheat flour, curd = yogurt) are in IngredientMatch.otherNames; shared(key) gives the name both share.
  Compare items with same() or shared(), never key == key. "Bean curd" and "refined wheat flour" stay separate. Keys and store price lookups
  keep the name as typed.
- 2026-12-25 TESTFLIGHT LIVE: build 1.0 (1) iOS approved by Beta App Review (external group "TestGroup1").
  Public link https://testflight.apple.com/join/sAeP8Xhs is now AppConfig.installURL (invite messages start with
  it). Expires ~2027-03-21 (90 days from 12-23): upload a new build before then. Mac build not uploaded yet.
  App Store Connect app id 6851401980. Invitees need iOS 26.
- 2026-12-25 RENAME DEVICES BUILT (owner's ask; needs a server deploy, no migration): Household › Devices › ⋯ › Rename. POST /v1/household/devices/rename
  {device_id, name}: a device renames itself, the main device renames any. Remove moved into the same ⋯ menu. The picture beside another device is
  guessed from its name (mac / phone, else both), since the server doesn't know what kind it is.
