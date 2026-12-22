// Claude reads one YouTube video's title + description and returns a structured recipe.
// A forced tool call makes the answer always come back as JSON in the shape below.
// Never log the request: it carries the API key in a header.

export const DEFAULT_MODEL = "claude-haiku-5-5";
import { cleanIngredient } from "./ingclean";
import { ClaudeUsage, recordClaude } from "./usage";
const API = "https://api.anthropic.com/v1/messages";
const MAX_DESCRIPTION_CHARS = 6000;

export interface ExtractedIngredient {
  name: string;            // normalized English, singular, lowercase: "potato", "green chili"
  text: string;            // as written, translated to English: "4 medium potatoes, boiled"
  quantity: number | null;
  unit: string | null;
  optional: boolean;
  category: string;
}

export const COURSES = ["main", "bread", "side", "snack", "breakfast", "dessert", "drink", "condiment"] as const;
export type Course = (typeof COURSES)[number];

export interface Extraction {
  is_recipe: boolean;
  /** null when Claude didn't say: the ranking then guesses from the title. */
  course: Course | null;
  contains_meat_or_fish: boolean;
  diet: "vegetarian" | "egg" | "vegan";
  has_recipe_text: boolean;
  title_en: string;
  summary: string;
  cuisine: string;
  region: string | null;
  total_minutes: number | null;
  servings: number | null;
  ingredients: ExtractedIngredient[];
  steps: string[];
  confidence: number;
}

export class ClaudeError extends Error {
  constructor(
    public status: number,
    message: string,
    /** True when retrying today won't help (no credits, bad key): stop calling Claude for this request. */
    public stopAll: boolean
  ) {
    super(message);
  }
}

const CATEGORIES = [
  "vegetable", "fruit", "dairy", "egg", "grain", "flour", "pulse", "spice", "herb",
  "nut_seed", "oil_fat", "sweetener", "sauce_condiment", "bakery", "other",
];

const TOOL = {
  name: "save_recipe",
  description: "Save what this cooking video is about, as a structured recipe.",
  input_schema: {
    type: "object",
    properties: {
      is_recipe: {
        type: "boolean",
        description: "True only if the video teaches how to cook or prepare a specific dish or drink. False for vlogs, Q&A, reviews, challenges, compilations without a recipe, product promos, health talk.",
      },
      contains_meat_or_fish: {
        type: "boolean",
        description: "True if the dish or ANY ingredient is meat, poultry, fish, seafood, gelatin, lard or a meat/fish stock or sauce (e.g. fish sauce, chicken stock). Eggs do NOT count. If unsure, true.",
      },
      diet: {
        type: "string",
        enum: ["vegetarian", "egg", "vegan"],
        description: "egg if it uses eggs; vegan if no dairy, eggs or honey; otherwise vegetarian. Ignore if contains_meat_or_fish.",
      },
      course: {
        type: "string",
        enum: [...COURSES],
        description: "What kind of dish: main = a dinner centrepiece (curry, dal, sabzi, paneer dish, biryani/pulao/khichdi, rice or noodle bowl, pasta, one-pot meal); bread = roti/paratha/naan/puri; side = raita, salad, small accompaniment; snack = pakora, samosa, chaat, tikki, sandwich; breakfast = poha, upma, dosa/idli when presented as breakfast; dessert = sweets, halwa, ladoo, barfi, kheer, cakes, cookies; drink = tea, coffee, lassi, juice, mocktail, shots, kanji; condiment = chutney, pickle/achar, masala powder, sauce.",
      },
      has_recipe_text: {
        type: "boolean",
        description: "True if the description itself lists ingredients and/or steps. False if the recipe is only in the video.",
      },
      title_en: { type: "string", description: "Short English dish name, e.g. 'Kashmiri Dum Aloo'. No channel names, emojis or clickbait." },
      summary: { type: "string", description: "One plain sentence describing the dish (max 20 words)." },
      cuisine: { type: "string", description: "e.g. Indian, Indo-Chinese, Italian, Mexican." },
      region: { type: ["string", "null"], description: "Indian region or style if clear, e.g. Punjabi, South Indian, Gujarati, Bengali, Kashmiri, Rajasthani, Maharashtrian. Else null." },
      total_minutes: { type: ["integer", "null"], description: "Total time if stated or clearly implied. Else null." },
      servings: { type: ["integer", "null"], description: "Servings if stated. Else null." },
      ingredients: {
        type: "array",
        description: "Only ingredients actually written in the description, in order. Empty if none are written. Never invent.",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Normalized English name only, singular, lowercase, no amount and no other-language name (e.g. 'potato', 'green chili', 'urad dal')." },
            text: { type: "string", description: "The line translated to English, in normal sentence case, without the Hindi/other-script name (e.g. 'Urad dal, 1/2 cup')." },
            quantity: { type: ["number", "null"] },
            unit: { type: ["string", "null"], description: "g, kg, ml, l, tsp, tbsp, cup, piece, pinch, inch, or null." },
            optional: { type: "boolean" },
            category: { type: "string", enum: CATEGORIES },
          },
          required: ["name", "text", "quantity", "unit", "optional", "category"],
        },
      },
      steps: {
        type: "array",
        items: { type: "string" },
        description: "Method steps in English, short and in order, only if written in the description. Empty if none are written. Never invent.",
      },
      confidence: { type: "number", description: "0 to 1: how sure you are about is_recipe, contains_meat_or_fish and the ingredient list." },
    },
    required: [
      "is_recipe", "course", "contains_meat_or_fish", "diet", "has_recipe_text", "title_en", "summary", "cuisine",
      "region", "total_minutes", "servings", "ingredients", "steps", "confidence",
    ],
  },
};

const SYSTEM = `You read YouTube cooking videos (title, channel, description) for a home cook in the US who cooks Indian food.
The cook is strictly vegetarian but eats eggs. Showing them a dish with meat, poultry, fish, seafood or gelatin is a serious mistake, so mark contains_meat_or_fish true whenever the dish or any ingredient has them, and when unsure.
Titles and descriptions are often in Hindi or Hinglish: translate everything you return into English.
Only report ingredients and steps that are actually written in the description. Never fill them in from general knowledge; if the description doesn't contain the recipe, leave them empty and set has_recipe_text false.
Ignore links, sponsor messages, social media handles, equipment lists and lists of other videos.
Always answer by calling save_recipe.`;

/** Drop link lines (lists of other videos, social links) and trim very long descriptions. */
export function cleanDescription(description: string | null | undefined): string {
  return (description ?? "")
    .split(/\r?\n/)
    .filter((l) => !/https?:\/\/|www\./i.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .slice(0, MAX_DESCRIPTION_CHARS)
    .trim();
}

export async function extractRecipe(
  input: { title: string; channel: string | null; description: string | null },
  apiKey: string,
  model = DEFAULT_MODEL,
  db?: D1Database
): Promise<Extraction> {
  const res = await fetch(API, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 2500,
      // No temperature/top_p/top_k: newer Claude models reject non-default sampling settings with a 400.
      system: SYSTEM,
      tools: [TOOL],
      tool_choice: { type: "tool", name: TOOL.name },
      messages: [
        {
          role: "user",
          content: `Title: ${input.title}\nChannel: ${input.channel ?? "unknown"}\n\nDescription:\n${cleanDescription(input.description) || "(empty)"}`,
        },
      ],
    }),
  });

  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      message = body.error?.message ?? message;
    } catch {}
    // No credits, bad key, unknown model, or a request the model rejects (400): every other call this request
    // would fail the same way, so stop and show videos without recipes instead of hiding everything.
    const stopAll = res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404;
    throw new ClaudeError(res.status, `Claude ${res.status}: ${message}`, stopAll);
  }

  const body = (await res.json()) as { content?: { type: string; name?: string; input?: unknown }[]; usage?: ClaudeUsage };
  await recordClaude(db, "recipe", model, body.usage);
  const call = body.content?.find((c) => c.type === "tool_use" && c.name === TOOL.name);
  if (!call?.input || typeof call.input !== "object") throw new ClaudeError(502, "Claude returned no recipe", false);
  return normalize(call.input as Partial<Extraction>);
}

/** Defensive clean-up: the schema is asked for, but never trusted blindly. */
export function normalize(x: Partial<Extraction>): Extraction {
  const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : null);
  const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const ingredients = Array.isArray(x.ingredients) ? x.ingredients : [];
  return {
    is_recipe: x.is_recipe === true,
    course: (COURSES as readonly string[]).includes(x.course as string) ? (x.course as Course) : null,
    // Missing or malformed answer about meat counts as meat: the strict side.
    contains_meat_or_fish: x.contains_meat_or_fish !== false,
    diet: x.diet === "egg" || x.diet === "vegan" ? x.diet : "vegetarian",
    has_recipe_text: x.has_recipe_text === true,
    title_en: str(x.title_en, 120),
    summary: str(x.summary, 240),
    cuisine: str(x.cuisine, 40) || "Indian",
    region: str(x.region, 40) || null,
    total_minutes: int(x.total_minutes),
    servings: int(x.servings),
    ingredients: ingredients
      .filter((i) => i && typeof i === "object" && str(i.name))
      .slice(0, 60)
      .map((i) => ({
        // Tidied: no other-script name, no shouting capitals, amount filled in from the line (ingclean.ts).
        ...cleanIngredient({
          name: str(i.name, 60).toLowerCase(),
          text: str(i.text, 200) || str(i.name, 60),
          quantity: typeof i.quantity === "number" && Number.isFinite(i.quantity) ? i.quantity : null,
          unit: str(i.unit, 20) || null,
        }),
        optional: i.optional === true,
        category: CATEGORIES.includes(i.category) ? i.category : "other",
      })),
    steps: (Array.isArray(x.steps) ? x.steps : []).map((s) => str(s, 600)).filter(Boolean).slice(0, 40),
    confidence: typeof x.confidence === "number" ? Math.min(1, Math.max(0, x.confidence)) : 0.5,
  };
}
