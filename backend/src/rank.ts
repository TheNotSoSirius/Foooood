// M4: Tonight's Top picks (3 by default, the app asks for 10). Picks dinners (main dishes) from verified recipes and explains each pick.
//
// Score (higher is better), all from data we already have:
//   performance  views per hour vs the channel's own usual pace (log scale), so a small channel's hit counts
//   recency      new videos get a bump
//   recipe       a written recipe beats a watch-only one
//   time         weeknight-friendly cook times get a bump, very long ones a dip
//   channel      Your Food Lab first (owner's rule), then favorites
// Picks are chosen one at a time with a penalty for reusing a channel, so the three are varied
// Your Food Lab always takes #1 when it has a dinner (a hard rule, not a score); picks 2-3 come from other
// channels if any qualify.
// Videos picked on previous days (sent by the app) are skipped for a week.

import { channelIn } from "./scope";
import { dropMeat, loadRecipes, ApiRecipe } from "./recipes";
import { isDisliked, likesRegion, NO_PREFS, Prefs } from "./prefs";
import { DAY, HOUR, isoAgo, isVegRow, PLAYABLE_SQL, toApi, VideoRow } from "./videos";

const WINDOW_DAYS = 60;
const DEFAULT_PICKS = 3;
export const MAX_PICKS = 10;
const MAX_MORE = 12;

interface PoolRow extends VideoRow {
  r_title: string;
  course: string | null;
  total_minutes: number | null;
  watch_only: number;
  region: string | null;
}

const DESSERT = /\b(halwa|ladoo|laddoo|laddu|barfi|burfi|kheer|payasam|gulab jamun|rasgulla|rasmalai|jalebi|cake|cookies?|brownies?|dessert|desserts|mousse|tiramisu|ice cream|kulfi|pudding|sheera|shrikhand|modak|peda|mithai|chikki|pancakes?|candy|candies|toffee|fudge|murabba|jam|banana bread|muffins?|donuts?|doughnuts?)\b/i;
const DRINK = /\b(mocktails?|shots?|chai|tea|coffee|lassi|juice|smoothie|kanji|sharbat|shake|drink|drinks|kadha)\b/i;
const CONDIMENT = /\b(chutney|achar|achaar|pickle|masala powder|sauce|dip)\b/i;
const SNACK = /\b(pakora|pakoda|bhajiya|samosa|chaat|tikki|cutlet|vada|kachori|sandwich|nuggets?|fries|namkeen|mathri|snack|papad|momos?|appe|paniyaram|dhokla|khandvi|spring rolls?)\b/i;
const BREAD = /\b(paratha|parantha|roti|naan|kulcha|puri|poori|bhatura|thepla|chapati)\b/i;
const BREAKFAST = /\b(poha|upma|idli|breakfast|cheela|chilla)\b/i;

/** Course guess from the title, for recipes read before courses were tagged. null = no clue. */
export function guessCourse(title: string): string | null {
  if (DESSERT.test(title)) return "dessert";
  if (DRINK.test(title)) return "drink";
  if (CONDIMENT.test(title)) return "condiment";
  if (SNACK.test(title)) return "snack";
  if (BREAKFAST.test(title)) return "breakfast";
  if (BREAD.test(title)) return "bread";
  return null;
}

const hoursSince = (iso: string, now: number) => Math.max(0, (now - Date.parse(iso)) / HOUR);
/** log10 of views per hour, softened for very new videos. */
const pace = (v: VideoRow, now: number) => Math.log10(((v.view_count ?? 0) + 1) / (hoursSince(v.published_at, now) + 6));

export interface Pick {
  video: ReturnType<typeof toApi> & { recipe: ApiRecipe | null; recipe_status: string; pick_reason: string };
  score: number;
}

export async function topPicks(
  db: D1Database,
  opts: { top: string | null; favorites: string[]; avoid: string[]; now?: number; prefs?: Prefs; more?: number; count?: number; household?: string | null }
): Promise<Pick[]> {
  const now = opts.now ?? Date.now();
  const PICKS = Math.max(1, Math.min(MAX_PICKS, Math.floor(opts.count ?? DEFAULT_PICKS) || DEFAULT_PICKS));
  const nowIso = new Date(now).toISOString();

  // Every playable video from approved channels in the window: used for each channel's usual pace.
  const all = (
    await db
      .prepare(
        `SELECT v.*, c.name AS channel_name FROM videos v JOIN channels c ON c.id = v.channel_id
          WHERE ${channelIn("c", 3)} AND ${PLAYABLE_SQL} AND v.published_at > ?2`
      )
      .bind(nowIso, isoAgo(WINDOW_DAYS * DAY), opts.household ?? null)
      .all<VideoRow & { channel_name: string }>()
  ).results;
  const paces = new Map<string, number[]>();
  for (const v of all) {
    if (v.view_count == null) continue;
    paces.set(v.channel_id, [...(paces.get(v.channel_id) ?? []), pace(v, now)]);
  }
  const usualPace = new Map<string, number>();
  for (const [ch, xs] of paces) {
    if (xs.length < 3) continue;
    const sorted = [...xs].sort((a, b) => a - b);
    usualPace.set(ch, sorted[Math.floor(sorted.length / 2)]); // median: one viral video doesn't skew it
  }
  const channelName = new Map(all.map((v) => [v.channel_id, v.channel_name]));

  // Candidates: verified recipes only.
  const pool = (
    await db
      .prepare(
        `SELECT v.*, 1 AS approved_channel, c.logo_url AS channel_logo, r.title AS r_title, r.course, r.total_minutes, r.watch_only, r.region
           FROM videos v JOIN channels c ON c.id = v.channel_id JOIN recipes r ON r.video_id = v.id
          WHERE ${channelIn("c", 3)} AND ${PLAYABLE_SQL} AND v.extraction_status = 'done'
            AND v.published_at > ?2`
      )
      .bind(nowIso, isoAgo(WINDOW_DAYS * DAY), opts.household ?? null)
      .all<PoolRow>()
  ).results.filter(isVegRow);

  const favorites = new Set(opts.favorites);
  const avoid = new Set(opts.avoid);
  const prefs = opts.prefs ?? NO_PREFS;
  // Disliked ingredients need the full ingredient lists.
  const poolRecipes = prefs.dislikes.length ? await loadRecipes(db, pool.map((v) => v.id)) : new Map<string, ApiRecipe>();

  const scored = pool
    .map((v) => {
      const course = v.course && v.course !== "unknown" ? v.course : guessCourse(`${v.r_title} ${v.title}`);
      if (course !== null && course !== "main") return null; // dinners only
      if (prefs.maxMinutes && v.total_minutes && v.total_minutes > prefs.maxMinutes) return null; // too long for tonight
      if (isDisliked({ title: v.title, recipe: poolRecipes.get(v.id) ?? { title: v.r_title, ingredients: [] } }, prefs.dislikes)) return null;
      const usual = usualPace.get(v.channel_id);
      const perf = usual === undefined || v.view_count == null ? 0 : pace(v, now) - usual;
      const days = hoursSince(v.published_at, now) / 24;
      let score = Math.max(-0.5, Math.min(1, perf)) * 1.2;
      score += days <= 2 ? 0.6 : days <= 7 ? 0.4 : days <= 14 ? 0.2 : days <= 30 ? 0.1 : 0;
      score += v.watch_only ? -0.4 : 0.5;
      const m = v.total_minutes;
      score += m == null ? 0 : m <= 45 ? 0.25 : m <= 75 ? 0.1 : m > 90 ? -0.3 : 0;
      if (course === null) score -= 0.3; // untagged and no clue from the title: probably fine, slightly less sure
      if (likesRegion(v.region, prefs.regions)) score += 0.4;
      if (opts.top && v.channel_id === opts.top) score += 3;
      else if (favorites.has(v.channel_id)) score += 1.2;
      return { v, score, perf, days };
    })
    .filter((x): x is { v: PoolRow; score: number; perf: number; days: number } => x !== null);

  // Skip earlier days' picks, unless that would leave too few to fill the Top picks.
  const fresh = scored.filter((x) => !avoid.has(x.v.id));
  const candidates = fresh.length >= PICKS ? fresh : scored;

  const chosen: typeof candidates = [];
  const usedChannels = new Map<string, number>();
  // Owner's rule: Your Food Lab is #1 whenever it has a dinner, whatever the scores say.
  if (opts.top) {
    const topBest = candidates
      .filter((c) => c.v.channel_id === opts.top)
      .sort((a, b) => b.score - a.score || (b.v.published_at > a.v.published_at ? 1 : -1))[0];
    if (topBest) {
      chosen.push(topBest);
      usedChannels.set(topBest.v.channel_id, 1);
    }
  }
  while (chosen.length < PICKS) {
    let best: (typeof candidates)[number] | null = null;
    let bestScore = -Infinity;
    for (const c of candidates) {
      if (chosen.includes(c)) continue;
      // Reusing a channel costs more than the Your Food Lab bonus is worth, so picks 2 and 3 vary.
      const s = c.score - 3.5 * (usedChannels.get(c.v.channel_id) ?? 0);
      if (s > bestScore || (s === bestScore && best && c.v.published_at > best.v.published_at)) {
        best = c;
        bestScore = s;
      }
    }
    if (!best) break;
    chosen.push(best);
    usedChannels.set(best.v.channel_id, (usedChannels.get(best.v.channel_id) ?? 0) + 1);
  }

  // After the Top 3: up to `more` other top dinners from the favorite channels (Your Food Lab included), best first,
  // spread across channels (a lighter penalty than above: there are only a few favorites).
  const groups = new Map<(typeof candidates)[number], "top3" | "favorite">(chosen.map((c) => [c, "top3"]));
  const more = Math.max(0, Math.min(MAX_MORE, Math.floor(opts.more ?? 0)));
  const fromFavorites = candidates.filter((c) => !chosen.includes(c) && (c.v.channel_id === opts.top || favorites.has(c.v.channel_id)));
  const moreUsed = new Map<string, number>();
  while (more > 0 && [...groups.values()].filter((g) => g === "favorite").length < more) {
    let best: (typeof candidates)[number] | null = null;
    let bestScore = -Infinity;
    for (const c of fromFavorites) {
      if (groups.has(c)) continue;
      const s = c.score - 0.8 * (moreUsed.get(c.v.channel_id) ?? 0);
      if (s > bestScore) {
        best = c;
        bestScore = s;
      }
    }
    if (!best) break;
    groups.set(best, "favorite");
    chosen.push(best);
    moreUsed.set(best.v.channel_id, (moreUsed.get(best.v.channel_id) ?? 0) + 1);
  }

  const recipes = await loadRecipes(db, chosen.map((c) => c.v.id));
  const meat = await dropMeat(db, recipes);
  return chosen.filter((c) => !meat.has(c.v.id)).map((c) => {
    const recipe = recipes.get(c.v.id) ?? null;
    return {
      score: Math.round(c.score * 100) / 100,
      video: {
        ...toApi(c.v),
        recipe,
        recipe_status: recipe ? (recipe.watch_only ? "watch_only" : "ready") : "pending",
        /** top3 = Tonight's Top 3; favorite = more top dinners from the favorite channels */
        pick_group: groups.get(c) ?? "top3",
        pick_reason: reasonFor(c, {
          top: opts.top,
          favorites,
          channelName: channelName.get(c.v.channel_id) ?? c.v.channel_title ?? "this channel",
          likedRegion: likesRegion(c.v.region, prefs.regions) ? c.v.region : null,
        }),
      },
    };
  });
}

function reasonFor(
  c: { v: PoolRow; perf: number; days: number },
  ctx: { top: string | null; favorites: Set<string>; channelName: string; likedRegion: string | null }
): string {
  const parts: string[] = [];
  let named = false;
  if (ctx.top && c.v.channel_id === ctx.top) {
    parts.push(`From ${ctx.channelName}`);
    named = true;
  } else if (ctx.favorites.has(c.v.channel_id)) {
    parts.push(`From your favorite, ${ctx.channelName}`);
    named = true;
  }

  const ratio = Math.pow(10, c.perf);
  if (ratio >= 1.5) {
    const shown = ratio >= 10 ? "10×+" : `${Math.round(ratio * 10) / 10}×`;
    parts.push(`${shown} ${named ? "its" : `${ctx.channelName}'s`} usual views`);
  } else if (c.days < 1) parts.push("New today");
  else if (c.days < 2) parts.push("New yesterday");
  else if (c.days <= 7) parts.push("New this week");

  if (ctx.likedRegion) parts.push(ctx.likedRegion);
  if (c.v.total_minutes) parts.push(`${c.v.total_minutes} min`);
  if (c.v.watch_only) parts.push("recipe in the video");
  if (parts.length === 0) parts.push(`Popular on ${ctx.channelName}`);
  return parts.join(" · ");
}

/** ?avoid=id,id… : video IDs the app showed as picks on earlier days. */
export function parseAvoid(raw: string | null): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").map((s) => s.trim()).filter((s) => /^[\w-]{3,32}$/.test(s)))].slice(0, 120);
}
