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

/** True when every meaningful word of the query (or one of its spellings) appears in the video's title or description. */
export function matchesQuery(query: string, title: string, description?: string | null): boolean {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length >= 2 && !IGNORED.has(w));
  if (!words.length) return true;
  const text = haystack(title, description);
  return words.every((w) =>
    variantsOf(w).some((v) => {
      // Whole words for Latin text; Devanagari has no \b in JS regexes, so substring there.
      if (/[ऀ-ॿ]/.test(v)) return text.includes(v);
      return new RegExp(`(^|[^a-z])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(text);
    })
  );
}
