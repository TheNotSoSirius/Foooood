// M3: read videos into recipes with Claude, store them for 30 days (with their video), and attach them to API results.
//
// Rules:
//   - Only verified videos are shown: Claude read them and found a vegetarian/egg recipe.
//   - Claude reads at most EXTRACT_PER_REQUEST videos per request and CLAUDE_DAILY_CAP per day;
//     the 30-minute cron reads the backlog so later requests are instant.
//   - If Claude can't run (no credits, daily cap reached, outage), videos are still shown, keyword-filtered,
//     with recipe_status "unavailable", so the app keeps working.

import { cleanIngredient } from "./ingclean";
import { ClaudeError, DEFAULT_MODEL, Extraction, extractRecipe } from "./claude";
import { addQuota, quotaToday } from "./quota";
import { isWriteLimit } from "./writes";
import { recipeHasMeat } from "./diet";
import { ApiVideo, DAY, ensureVideos, isoAgo, isVegRow, PLAYABLE_SQL, SearchGroup, toApi, VideoRow } from "./videos";

export const EXTRACT_PER_REQUEST = 20;  // keeps a request under Cloudflare's 50 outbound calls
export const BACKLOG_PER_RUN = 25;
const CONCURRENCY = 10;  // first load of a new list reads up to 20 at once; later loads hit the cache
const MAX_ATTEMPTS = 3;
const DEFAULT_DAILY_CAP = 150;

export interface ClaudeConfig {
  key: string;
  model?: string;
  dailyCap?: string | number;
  /** Where Claude's token counts are kept for the owner view's cost estimate (usage.ts). */
  db?: D1Database;
}

export type RecipeStatus = "ready" | "watch_only" | "pending" | "unavailable";

export interface ApiRecipe {
  title: string;
  /** main | bread | side | snack | breakfast | dessert | drink | condiment; null until tagged. */
  course: string | null;
  summary: string | null;
  cuisine: string;
  region: string | null;
  diet: "vegetarian" | "egg" | "vegan";
  total_minutes: number | null;
  servings: number | null;
  watch_only: boolean;
  ingredients: { name: string; text: string; quantity: number | null; unit: string | null; optional: boolean }[];
  steps: string[];
}

export interface ExtractOutcome {
  read: number;
  /** Claude can't be used right now (no key, no credits, daily cap reached). */
  unavailable: boolean;
  reason?: string;
  statuses: Map<string, string>;
}

export const needsExtraction = (v: Pick<VideoRow, "extraction_status" | "extraction_attempts">) =>
  v.extraction_status === "pending" || (v.extraction_status === "failed" && (v.extraction_attempts ?? 0) < MAX_ATTEMPTS);

const capOf = (cfg: ClaudeConfig) => {
  const n = Number(cfg.dailyCap ?? DEFAULT_DAILY_CAP);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CAP;
};

/** Read up to `max` of these videos (in order) with Claude and store the results. */
export async function extractVideos(
  db: D1Database,
  cfg: ClaudeConfig,
  rows: VideoRow[],
  max = EXTRACT_PER_REQUEST,
  /** Re-read these even if already read (course back-fill). */
  force = false
): Promise<ExtractOutcome> {
  const statuses = new Map<string, string>();
  const todo = force ? rows : rows.filter(needsExtraction);
  if (!todo.length) return { read: 0, unavailable: false, statuses };
  if (!cfg.key) return { read: 0, unavailable: true, reason: "no_key", statuses };

  const remaining = capOf(cfg) - (await quotaToday(db)).claude;
  if (remaining <= 0) return { read: 0, unavailable: true, reason: "daily_cap", statuses };
  const batch = todo.slice(0, Math.min(max, remaining));

  let stop: string | null = null;
  let read = 0;
  let next = 0;
  const worker = async () => {
    while (!stop && next < batch.length) {
      const v = batch[next++];
      try {
        await addQuota(db, "claude"); // counted first: a read that can't be counted or saved mustn't be paid for
      } catch (e) {
        if (!isWriteLimit(e)) throw e;
        stop = "the database's daily write limit is reached";
        return;
      }
      try {
        const x = await extractRecipe(
          { title: v.title, channel: v.channel_title, description: v.description },
          cfg.key,
          cfg.model || DEFAULT_MODEL,
          db
        );
        read++;
        statuses.set(v.id, await storeExtraction(db, v.id, x, cfg.model || DEFAULT_MODEL));
      } catch (e) {
        if (e instanceof ClaudeError && e.stopAll) {
          stop = e.message;
          await addQuota(db, "claude", -1); // nothing was read
          return;
        }
        await db
          .prepare(
            "UPDATE videos SET extraction_status = 'failed', extraction_attempts = extraction_attempts + 1 WHERE id = ?1"
          )
          .bind(v.id)
          .run();
        statuses.set(v.id, "failed");
        console.error("extract failed", v.id, (e as Error).message);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batch.length) }, worker));

  if (stop) console.error("claude unavailable:", stop);
  return { read, unavailable: Boolean(stop), reason: stop ?? undefined, statuses };
}

/** Save one extraction. Returns the video's new extraction_status. */
export async function storeExtraction(db: D1Database, videoId: string, x: Extraction, model: string): Promise<string> {
  // Claude's own ingredient list is checked again: a "no meat" answer next to "chicken stock" is still meat.
  const meat = x.contains_meat_or_fish || recipeHasMeat({ title: x.title_en, ingredients: x.ingredients });
  const status = meat ? "non_veg" : !x.is_recipe ? "not_recipe" : "done";
  const now = new Date().toISOString();
  const setStatus = db
    .prepare(
      "UPDATE videos SET extraction_status = ?2, extracted_at = ?3, extraction_attempts = extraction_attempts + 1 WHERE id = ?1"
    )
    .bind(videoId, status, now);

  if (status !== "done") {
    // Nothing worth keeping; also clear any older recipe for this video.
    await db.batch([
      db.prepare("DELETE FROM recipe_ingredients WHERE recipe_id IN (SELECT id FROM recipes WHERE video_id = ?1)").bind(videoId),
      db.prepare("DELETE FROM recipes WHERE video_id = ?1").bind(videoId),
      setStatus,
    ]);
    return status;
  }

  const watchOnly = !x.has_recipe_text || (x.ingredients.length === 0 && x.steps.length === 0);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO recipes (video_id, title, cuisine, region, diet, total_minutes, servings, steps_json,
                              watch_only, confidence, summary, model, created_at, course, ingredients_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
         ON CONFLICT(video_id) DO UPDATE SET
           title = excluded.title, cuisine = excluded.cuisine, region = excluded.region, diet = excluded.diet,
           total_minutes = excluded.total_minutes, servings = excluded.servings, steps_json = excluded.steps_json,
           watch_only = excluded.watch_only, confidence = excluded.confidence, summary = excluded.summary,
           model = excluded.model, created_at = excluded.created_at, course = excluded.course,
           ingredients_json = excluded.ingredients_json`
      )
      .bind(
        videoId, x.title_en || "Recipe", x.cuisine, x.region, x.diet, x.total_minutes, x.servings,
        // "unknown" (not NULL) when Claude gave no course, so the back-fill never re-reads the same recipe twice.
        JSON.stringify(x.steps), watchOnly ? 1 : 0, x.confidence, x.summary || null, model, now, x.course ?? "unknown",
        JSON.stringify(x.ingredients.map((i) => ({ name: i.name, text: i.text, quantity: i.quantity, unit: i.unit, optional: i.optional ? 1 : 0, category: i.category })))
      ),
    setStatus,
  ];
  await db.batch(stmts);
  return status;
}

/** One ingredient as kept in recipes.ingredients_json. */
interface StoredIngredient {
  name: string;
  text: string;
  quantity: number | null;
  unit: string | null;
  optional: number;
}

/** Ingredients of recipes saved without a list of their own (before migration 0032): a row each, in the old table. */
async function oldIngredients(db: D1Database, ids: number[]) {
  if (!ids.length) return [];
  const rows = await db
    .prepare(
      `SELECT ri.recipe_id, COALESCE(i.normalized_name, ri.raw_text) AS name, ri.raw_text AS text, ri.quantity, ri.unit, ri.optional
         FROM recipe_ingredients ri LEFT JOIN ingredients i ON i.id = ri.ingredient_id
        WHERE ri.recipe_id IN (${ids.map((_, j) => `?${j + 1}`).join(",")}) ORDER BY ri.recipe_id, ri.position`
    )
    .bind(...ids)
    .all<StoredIngredient & { recipe_id: number }>();
  return rows.results;
}

/** Recipes for these videos, keyed by video ID. */
export async function loadRecipes(db: D1Database, videoIds: string[]): Promise<Map<string, ApiRecipe>> {
  const out = new Map<string, ApiRecipe>();
  for (let i = 0; i < videoIds.length; i += 50) {
    const part = videoIds.slice(i, i + 50);
    const marks = part.map((_, j) => `?${j + 1}`).join(",");
    const recipes = await db
      .prepare(`SELECT * FROM recipes WHERE video_id IN (${marks})`)
      .bind(...part)
      .all<{
        id: number; video_id: string; title: string; summary: string | null; cuisine: string; region: string | null; course: string | null;
        diet: ApiRecipe["diet"]; total_minutes: number | null; servings: number | null; steps_json: string | null; watch_only: number;
        ingredients_json: string | null;
      }>();
    if (!recipes.results.length) continue;
    const older = await oldIngredients(db, recipes.results.filter((r) => r.ingredients_json == null).map((r) => r.id));
    for (const r of recipes.results) {
      out.set(r.video_id, {
        title: r.title,
        course: r.course,
        summary: r.summary,
        cuisine: r.cuisine,
        region: r.region,
        diet: r.diet,
        total_minutes: r.total_minutes,
        servings: r.servings,
        watch_only: r.watch_only === 1,
        ingredients: (r.ingredients_json ? (JSON.parse(r.ingredients_json) as StoredIngredient[]) : older.filter((x) => x.recipe_id === r.id)).map((x) => ({
          // Recipes read before 2026-12-22 can hold "URAD DAL | उड़द दाल 1/2 CUP": tidied on the way out.
          ...cleanIngredient({ name: x.name, text: x.text, quantity: x.quantity, unit: x.unit }),
          optional: x.optional === 1,
        })),
        steps: r.steps_json ? (JSON.parse(r.steps_json) as string[]) : [],
      });
    }
  }
  return out;
}

/** Saved recipes that turn out to have meat or fish (read before a stricter check): marked, and never shown. */
export async function dropMeat(db: D1Database, recipes: Map<string, ApiRecipe>): Promise<Set<string>> {
  const meat = new Set([...recipes].filter(([, r]) => recipeHasMeat(r)).map(([id]) => id));
  if (meat.size) {
    await db
      .prepare("UPDATE videos SET extraction_status = 'non_veg' WHERE id IN (SELECT value FROM json_each(?1))")
      .bind(JSON.stringify([...meat]))
      .run();
    for (const id of meat) recipes.delete(id);
  }
  return meat;
}

export interface Candidate {
  row: VideoRow;
  group?: SearchGroup;
}

/**
 * Turn ordered candidates into what the app sees: read the ones not yet read (up to the per-request limit),
 * keep only verified vegetarian/egg recipes, attach recipes, and cut to `limit`.
 */
export async function withRecipes(
  db: D1Database,
  cfg: ClaudeConfig,
  candidates: Candidate[],
  limit: number,
  /** Most videos Claude may read during this request (fewer when YouTube already used many calls). */
  maxReads = EXTRACT_PER_REQUEST
): Promise<{ results: (ApiVideo & { recipe: ApiRecipe | null; recipe_status: RecipeStatus })[]; claude: Omit<ExtractOutcome, "statuses"> }> {
  // Read the ones that would be shown first. A little headroom covers non-recipes that drop out.
  const window = candidates.slice(0, Math.ceil(limit * 1.5));
  const outcome = await extractVideos(db, cfg, window.map((c) => c.row), maxReads);
  const statusOf = (v: VideoRow) => outcome.statuses.get(v.id) ?? v.extraction_status;

  const verified = candidates.filter((c) => statusOf(c.row) === "done");
  // When Claude can't run, keep the app useful: unread videos still show (keyword-filtered), marked unavailable.
  const shown = outcome.unavailable
    ? candidates.filter((c) => statusOf(c.row) === "done" || needsExtraction({ ...c.row, extraction_status: statusOf(c.row) }))
    : verified;
  const picked = shown.slice(0, limit);

  const recipes = await loadRecipes(db, picked.map((c) => c.row.id));
  const meat = await dropMeat(db, recipes);
  const results = picked.filter((c) => !meat.has(c.row.id)).map((c) => {
    const recipe = recipes.get(c.row.id) ?? null;
    const recipe_status: RecipeStatus = recipe ? (recipe.watch_only ? "watch_only" : "ready") : outcome.unavailable ? "unavailable" : "pending";
    return { ...toApi(c.row), ...(c.group ? { group: c.group } : {}), recipe, recipe_status };
  });
  const { statuses: _s, ...claude } = outcome;
  return { results, claude };
}

/**
 * Cron: read recent unread videos from approved channels so app requests don't have to wait.
 * With room left, re-read recipes saved before M4 that have no course yet (one-time back-fill).
 */
export async function extractBacklog(db: D1Database, cfg: ClaudeConfig): Promise<Omit<ExtractOutcome, "statuses"> & { retagged: number }> {
  const rows = await db
    .prepare(
      `SELECT v.* FROM videos v JOIN channels c ON c.id = v.channel_id
        WHERE c.approved = 1 AND c.enabled = 1 AND ${PLAYABLE_SQL} AND v.published_at > ?2
          AND (v.extraction_status = 'pending' OR (v.extraction_status = 'failed' AND v.extraction_attempts < ${MAX_ATTEMPTS}))
        ORDER BY v.published_at DESC LIMIT ?3`
    )
    .bind(new Date().toISOString(), isoAgo(60 * DAY), BACKLOG_PER_RUN)
    .all<VideoRow>();
  const first = await extractVideos(db, cfg, rows.results, BACKLOG_PER_RUN);
  let retagged = 0;
  const room = BACKLOG_PER_RUN - first.read;
  if (!first.unavailable && room > 0) {
    const untagged = await db
      .prepare(
        `SELECT v.* FROM videos v JOIN recipes r ON r.video_id = v.id JOIN channels c ON c.id = v.channel_id
          WHERE c.approved = 1 AND c.enabled = 1 AND ${PLAYABLE_SQL} AND v.extraction_status = 'done'
            AND r.course IS NULL AND v.published_at > ?2
          ORDER BY v.published_at DESC LIMIT ?3`
      )
      .bind(new Date().toISOString(), isoAgo(60 * DAY), room)
      .all<VideoRow>();
    if (untagged.results.length) {
      const second = await extractVideos(db, cfg, untagged.results, room, true);
      retagged = second.read;
      if (second.unavailable) return { read: first.read + second.read, unavailable: true, reason: second.reason, retagged };
    }
  }
  const { statuses: _s, ...rest } = first;
  return { ...rest, read: first.read + retagged, retagged };
}

/**
 * One video's recipe, for the app's recipe screen. Reads it now if needed (counts toward the daily cap).
 * A saved recipe whose video was purged after 30 days is fetched from YouTube again first (1 quota unit).
 * Returns null when the video isn't something to show (not a recipe, meat, gone from YouTube).
 */
export async function getRecipe(db: D1Database, cfg: ClaudeConfig, videoId: string, youtubeKey = "") {
  if (!/^[\w-]{3,32}$/.test(videoId)) return null;
  const load = () =>
    db
      .prepare(
        `SELECT v.*, (c.approved = 1 AND c.enabled = 1) AS approved_channel
           FROM videos v LEFT JOIN channels c ON c.id = v.channel_id
          WHERE ${PLAYABLE_SQL} AND v.id = ?2`
      )
      .bind(new Date().toISOString(), videoId)
      .first<VideoRow>();
  let row = await load();
  if (!row && youtubeKey) {
    const known = await db.prepare("SELECT 1 AS x FROM videos WHERE id = ?1").bind(videoId).first();
    if (!known) {
      await ensureVideos(db, youtubeKey, [videoId]);
      row = await load();
    }
  }
  if (!row || !isVegRow(row)) return null;
  const { results } = await withRecipes(db, cfg, [{ row }], 1);
  return results[0] ?? null;
}
