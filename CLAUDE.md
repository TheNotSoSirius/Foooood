# CLAUDE.md: Foooood

Context file for Claude. Read this at the start of every session and update it
whenever a decision is made, a phase changes status, or something important is learned.

## What Foooood is
A personal Apple app (iPhone + Mac) that answers "what should I cook for dinner?"

Planned features, built in phases:
1. **Recipe suggestions:** scout top Instagram and YouTube cooking accounts and suggest recipes. ← CURRENT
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

## Proposed tech stack (pending owner approval)
- **App:** one SwiftUI multiplatform target (native iOS + native macOS, not Catalyst).
- **Local data:** SwiftData, synced between iPhone and Mac with CloudKit (private database).
- **Backend:** a small serverless backend (candidate: Cloudflare Workers + D1, or Supabase) that
  holds API keys, fetches sources once a day, caches results and runs recipe extraction.
  The app never calls Instagram, YouTube or the LLM directly.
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

## Phase 1 plan: Recipe suggestions
Milestones (each ends with a merge to `main`):
- **M0 – Accounts & setup:** Apple Developer account, Google Cloud project + YouTube API key,
  Meta developer app + IG Professional account, Claude API key, Xcode multiplatform project skeleton.
- **M1 – Source registry:** curated list of top cooking creators (YouTube channel IDs + IG usernames),
  editable in-app; seed list of about 20–30 accounts chosen with the owner.
- **M2 – Ingestion backend:** daily job pulls new posts and videos per source, stores raw metadata
  (title, caption/description, thumbnail, URL, views/likes, date), de-duplicates.
- **M3 – Recipe extraction:** LLM parses each item into a structured Recipe (title, cuisine, ingredients
  with quantity/unit/normalized name, steps, total time, servings, diet tags, confidence).
  Items with no usable recipe text are kept as "watch-only" with a link.
- **M4 – Ranking & suggestions:** score = engagement relative to the creator's size + recency + fit with
  preferences (diet, cuisines, max cook time, dislikes) − recently suggested/cooked.
  "Tonight" returns 3 picks with a short reason each.
- **M5 – App UI:** Tonight, Browse (filter by cuisine/time/diet), Recipe detail (ingredients, steps,
  open original video), Saved/Cooked, Sources, Preferences. iPhone and Mac layouts.
- **M6 – Polish & acceptance:** optional daily "dinner idea" notification, offline cache, tests.

### Phase 1 acceptance criteria
- Opening the app shows 3 dinner suggestions sourced from the curated YouTube/IG accounts, refreshed daily.
- Each suggestion shows a title, image, source creator, cook time, ingredients and steps (or is clearly
  marked watch-only), and links to the original post/video.
- Preferences (diet, cuisines, max time, disliked ingredients) visibly change the suggestions.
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
- 2026-12-14: Repo created; README, .gitignore pushed. CLAUDE.md + Phase 1 plan drafted. Awaiting plan approval.

## Decisions log
- 2026-12-14: Official APIs only (no scraping).
- 2026-12-14: Branching: WorkingBranch → main via --no-ff merges.

## Open questions
- Backend choice: Cloudflare vs Supabase vs other?
- Does the owner have (or want to create) an Instagram Professional account + Facebook Page?
- Seed list of favourite creators? Dietary preferences / cuisines to prioritise?
- Minimum OS versions (proposal: latest iOS/macOS minus one).
