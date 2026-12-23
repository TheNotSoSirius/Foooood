// Does a video actually match what was searched? Used for results from inside one channel: YouTube's
// channel search returns *something* even when the channel has no such recipe (e.g. any aloo dish for
// "dum aloo"), and a wrong "top pick" is worse than none.

// Common spellings of the same ingredient or dish word (Hinglish, English, Hindi).
const VARIANTS: string[][] = [
  ["aloo", "alu", "aaloo", "potato", "potatoes", "आलू"],
  ["dum", "dam", "दम"],
  ["paneer", "panir", "cottage cheese", "पनीर"],
  ["gobi", "gobhi", "cauliflower", "गोभी"],
  ["matar", "mutter", "mattar", "peas", "मटर"],
  ["palak", "spinach", "पालक"],
  ["chole", "chhole", "chana", "channa", "chickpea", "chickpeas", "छोले", "चना"],
  ["bhindi", "okra", "lady finger", "भिंडी"],
  ["baingan", "brinjal", "eggplant", "aubergine", "बैंगन"],
  ["dal", "daal", "dhal", "lentil", "lentils", "दाल"],
  ["rajma", "kidney bean", "kidney beans", "राजमा"],
  ["methi", "fenugreek", "मेथी"],
  ["paratha", "parantha", "parotta", "पराठा"],
  ["biryani", "biriyani", "बिरयानी"],
  ["pulao", "pulav", "pilaf", "पुलाव"],
  ["kadhi", "kadi", "कढ़ी"],
  ["tikki", "patties", "टिक्की"],
  ["egg", "eggs", "anda", "ande", "अंडा", "अंडे"],
  ["mushroom", "mushrooms", "khumb", "khumbi", "मशरूम"],
  ["karela", "bitter gourd", "bitter melon", "करेला"],
  ["onion", "onions", "pyaz", "pyaaz", "kanda", "प्याज", "प्याज़"],
  ["garlic", "lahsun", "lehsun", "लहसुन"],
  ["coriander", "cilantro", "dhania", "dhaniya", "धनिया"],
  ["capsicum", "bell pepper", "shimla mirch", "शिमला मिर्च"],
  ["peanut", "peanuts", "groundnut", "moongphali", "mungfali", "मूंगफली"],
  ["coconut", "nariyal", "नारियल"],
  ["cashew", "cashews", "kaju", "काजू"],
  ["lauki", "bottle gourd", "dudhi", "ghiya", "लौकी"],
  ["tinda", "round gourd", "टिंडा"],
  ["arbi", "colocasia", "taro", "अरबी"],
  ["tofu"],
  ["cream", "malai", "मलाई"],
  ["cheese"],
];

const variantsOf = (word: string): string[] => VARIANTS.find((g) => g.includes(word)) ?? [word];

const IGNORED = new Set(["recipe", "recipes", "how", "to", "make", "the", "a", "and", "with", "easy", "best", "ki", "ka", "ke"]);

/** Searchable text: title + description without link lines ("Dum aloo: https://…" lists other videos). */
function haystack(title: string, description: string | null | undefined): string {
  const desc = (description ?? "")
    .split(/\r?\n/)
    .filter((l) => !/https?:\/\/|www\./i.test(l))
    .join(" ");
  return ` ${title} ${desc} `.toLowerCase();
}

/** Whole-word (Latin) or substring (Devanagari) check for one spelling. */
function hasSpelling(text: string, v: string): boolean {
  if (/[\u0900-\u097F]/.test(v)) return text.includes(v);
  return new RegExp(`(^|[^a-z])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(text);
}

/** Simple singular for user-typed words ("mushrooms" → "mushroom", "tomatoes" → "tomato"). */
const singular = (w: string) => w.replace(/(oes|ies|s)$/, (m) => (m === "ies" ? "y" : m === "oes" ? "o" : ""));

/**
 * Does any of these texts mention the term, in any of its known spellings? Used for "never show me" ingredients.
 * The term can be one word or a phrase ("bitter gourd").
 */
export function mentions(term: string, ...texts: (string | null | undefined)[]): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return false;
  const spellings = new Set([...variantsOf(t), ...variantsOf(singular(t)), t, singular(t)]);
  const text = ` ${texts.filter(Boolean).join(" \n ").toLowerCase()} `
    // "without onion or garlic", "No Onion", "bina pyaz": the dish leaves it out, so it doesn't count.
    .replace(/\b(?:without|no|bina|minus)[\s-]+[a-z]+(?:\s*(?:,|or|and|&)\s*[a-z]+)*/g, " ")
    .replace(/बिना\s+\S+(?:\s+(?:या|और)\s+\S+)*/g, " ");
  return [...spellings].some((v) => v.length >= 2 && hasSpelling(text, v));
}

/** True when every meaningful word of the query (or one of its spellings) appears in the video's title or description. */
export const matchesQuery = (query: string, title: string, description?: string | null): boolean => queryMatcher(query)(title, description);

/** matchesQuery for many titles: the patterns are built once (a shopping list is checked against 10,000+ products). */
export function queryMatcher(query: string): (title: string, description?: string | null) => boolean {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length >= 2 && !IGNORED.has(w));
  if (!words.length) return () => true;
  const tests = words.map((w) =>
    variantsOf(w).map((v): ((text: string) => boolean) => {
      // Whole words for Latin text; Devanagari has no \b in JS regexes, so substring there.
      if (/[ऀ-ॿ]/.test(v)) return (text) => text.includes(v);
      // Plurals count too: "cucumber" finds "Cucumbers", "tomato" finds "Tomatoes", "strawberry" finds
      // "Strawberries" (y → ies, 2026-12-22: strawberries had no price on the list), "leaf" finds "Leaves".
      const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const forms = [`${esc(v)}(s|es)?`];
      if (/[^aeiou]y$/.test(v)) forms.push(`${esc(v.slice(0, -1))}ies`);
      if (/f$/.test(v)) forms.push(`${esc(v.slice(0, -1))}ves`);
      const re = new RegExp(`(^|[^a-z])(${forms.join("|")})([^a-z]|$)`);
      return (text) => re.test(text);
    })
  );
  return (title, description) => {
    const text = haystack(title, description);
    return tests.every((spellings) => spellings.some((t) => t(text)));
  };
}
