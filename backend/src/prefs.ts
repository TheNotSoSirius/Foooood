// M5: the owner's preferences, sent by the app with each request (the server stores nothing personal).
//   max_minutes  weeknight cook-time limit: longer dishes aren't chosen as Top 3 picks
//   dislike      ingredients never to show: matching recipes are hidden everywhere
//   regions      regional styles they like: a boost in the Top 3

import { mentions } from "./match";
import type { ApiRecipe } from "./recipes";

export interface Prefs {
  maxMinutes: number | null;
  dislikes: string[];
  regions: string[];
}

export const NO_PREFS: Prefs = { maxMinutes: null, dislikes: [], regions: [] };

const list = (raw: string | null, max: number) =>
  [...new Set((raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 2 && s.length <= 40))].slice(0, max);

export function parsePrefs(params: URLSearchParams): Prefs {
  const m = Number(params.get("max_minutes"));
  return {
    maxMinutes: Number.isFinite(m) && m >= 10 && m <= 600 ? Math.round(m) : null,
    dislikes: list(params.get("dislike"), 30),
    regions: list(params.get("regions"), 20),
  };
}

/** True if the video or its recipe uses any disliked ingredient (any known spelling). */
export function isDisliked(
  v: { title: string; recipe?: ApiRecipe | null | unknown },
  dislikes: string[]
): boolean {
  if (!dislikes.length) return false;
  const r = (v.recipe ?? null) as ApiRecipe | null;
  const texts = [v.title, r?.title, ...(r?.ingredients ?? []).flatMap((i) => [i.name, i.text])];
  return dislikes.some((d) => mentions(d, ...texts));
}

export const likesRegion = (region: string | null | undefined, regions: string[]) =>
  Boolean(region) && regions.some((r) => region!.toLowerCase().includes(r) || r.includes(region!.toLowerCase()));
