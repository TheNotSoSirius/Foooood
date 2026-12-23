// Diet filter: the owner eats vegetarian + eggs and never wants meat, poultry, fish or seafood.
// Fast keyword check on video text, run before anything reaches the app. M3 adds a second check:
// Claude reads the actual ingredient list.
//
// Strict on purpose: a vegetarian video wrongly hidden is a small loss; a meat video shown is not OK.

// Whole words (English + common Hinglish transliterations). Eggs are allowed, so egg/anda are not here.
const LATIN_TERMS = [
  // poultry
  "chicken", "chickens", "murgh", "murg", "murgi", "murghi", "kombdi", "turkey", "duck", "quail",
  // red meat & cuts
  "mutton", "lamb", "goat", "beef", "veal", "pork", "bacon", "salami", "sausage", "sausages", "pepperoni",
  "meat", "meats", "meatball", "meatballs", "gosht", "ghosht", "keema", "kheema", "qeema", "nalli", "paya",
  "kaleji", "kalegi", "bheja", "boti", "raan", "liver", "steak", "brisket", "ribs", "chops", "venison", "rabbit",
  "bakra", "bakre",
  // fish & seafood
  "fish", "fishes", "seafood", "prawn", "prawns", "shrimp", "shrimps", "crab", "crabs", "lobster", "squid",
  "calamari", "octopus", "oyster", "oysters", "mussel", "mussels", "clam", "clams", "scallop", "scallops",
  "tuna", "salmon", "sardine", "sardines", "mackerel", "anchovy", "anchovies", "pomfret", "rohu", "hilsa",
  "ilish", "surmai", "bangda", "basa", "tilapia", "katla", "kolambi", "jhinga", "jhinge", "machli", "machhli",
  "machhi", "macchi", "macchli", "maach", "meen", "chemmeen", "eral", "bombil",
  // other
  "gelatin", "gelatine", "lard", "nonveg", "non-veg",
];

// Hindi / Devanagari spellings. Matched as whole words (not inside a longer Devanagari word), so that
// चिकनाई (grease) and चिकनी (smooth) don't count as चिकन. Common verbs are left out on purpose:
// पाया ("found") and भेजा ("sent") would hide normal vegetarian titles.
const DEVANAGARI_TERMS = [
  "चिकन", "मुर्ग", "मुर्गा", "मुर्गी", "मटन", "गोश्त", "कीमा", "क़ीमा", "मीट", "मछली", "मच्छी", "फिश", "झींगा",
  "झींगे", "प्रॉन", "प्रॉन्स", "बकरा", "बकरे", "नॉनवेज", "नॉन-वेज", "नल्ली", "कलेजी", "सी फूड",
];

// Phrases that contain a meat word but are vegetarian ("soya keema", "veg mutton", "meat-free").
const VEG_QUALIFIER = String.raw`(?:soya|soy|veg|vegan|vegetarian|mock|fake|faux|plant[- ]based|jackfruit|kathal|paneer|mushroom|tofu|without|no|bina|सोया|वेज|बिना|कटहल|पनीर)`;

const termAlternation = LATIN_TERMS.map((t) => t.replace(/[-]/g, "[- ]?")).join("|");
const LATIN_RE = new RegExp(String.raw`\b(?:${termAlternation})\b`, "gi");
const VEG_PHRASE_RE = new RegExp(
  String.raw`\b${VEG_QUALIFIER}\s+(?:style\s+|wala\s+|ka\s+|ki\s+|ke\s+)?(?:${termAlternation})\b`,
  "gi"
);
const MEAT_FREE_RE = /\bmeat[- ]?(?:free|less)\b|\bno[- ]meat\b|\bfish[- ]?(?:free|less)\b/gi;
const DEV = "\\u0900-\\u097F";
const devTerms = DEVANAGARI_TERMS.join("|");
const DEVANAGARI_RE = new RegExp(`(?<![${DEV}])(?:${devTerms})(?![${DEV}])`, "g");
const DEVANAGARI_VEG_PHRASE_RE = new RegExp(`(?:सोया|वेज|कटहल|पनीर|बिना)\\s*(?:${devTerms})(?![${DEV}])`, "g");

/** Drop description lines that are links to other videos ("Chicken biryani: https://…"), which say nothing about this one. */
function relevantDescription(description: string): string {
  return description
    .split(/\r?\n/)
    .filter((line) => !/https?:\/\/|www\./i.test(line))
    .join("\n");
}

/** The meat/fish word that matched, or null if the text looks vegetarian. */
export function nonVegMatch(title: string, description = ""): string | null {
  const text = `${title}\n${relevantDescription(description)}`
    .replace(VEG_PHRASE_RE, " ")
    .replace(MEAT_FREE_RE, " ")
    .replace(DEVANAGARI_VEG_PHRASE_RE, " ");
  LATIN_RE.lastIndex = 0;
  const latin = LATIN_RE.exec(text);
  if (latin) return latin[0].toLowerCase();
  DEVANAGARI_RE.lastIndex = 0;
  return DEVANAGARI_RE.exec(text)?.[0] ?? null;
}

export const isNonVeg = (title: string, description?: string | null) => nonVegMatch(title, description ?? "") !== null;

// Store products only (not video titles, where "ham" is Hinglish for "we"): cured meats that turn up in the dairy and
// bakery aisles ("Ham & Cheese Croissant"), read since 2026-12-22. Deli, frozen, canned and snack kinds since 2026-12-23,
// when every food department was added. Strict on purpose: hiding a veggie dog is fine, showing a hot dog is not.
const PRODUCT_MEAT_RE = new RegExp(
  String.raw`\b(?:` +
    [
      // cured, deli and canned meat
      "hams?", "prosciutto", "pancetta", "guanciale", "chorizos?", "pastrami", "jerky", "bratwursts?", "brats?", "kielbasas?",
      "bologna", "pepperoni", "andouille", "capicola", "capocollo", "mortadella", "soppressata", "bresaola", "liverwurst",
      "braunschweiger", "salamis?", "cold cuts?", "charcuterie", "spam", "corned", "slim jims?", "p[aâ]t[eé]", "foie gras", "smokies",
      // hot dogs and burgers (the buns and pickles for them are fine)
      "hot[ -]?dogs?(?! (?:buns?|rolls?|relish))", "corn[ -]?dogs?", "franks(?! ?red)", "frankfurters?", "wieners?",
      "(?:ham|cheese)burgers?(?! (?:buns?|rolls?|dill|pickles?|slices?|seasoning))", "cheesesteaks?", "sirloin", "ribeye", "angus", "wagyu", "meatloaf",
      // poultry and prepared meat
      "wings", "wingettes?", "drumettes?", "tenders", "cornish hens?", "rotisserie", "gyros?", "carnitas", "barbacoa", "al pastor", "carne", "pollo",
      "bone broth", "chicharr[oó]n(?:es)?", "cracklins?", "oxtails?", "tripe", "gizzards?", "giblets?", "tallow", "suet",
      // fish and seafood
      // canned chili is beef unless it says vegetarian
      "(?<!(?:vegetarian|vegan|veggie|meatless) )chili (?:with|no|without) beans?",
      "cod", "halibut", "trout", "catfish", "haddock", "pollock", "herrings?", "flounder", "swai", "walleye", "perch", "mahi", "eel", "caviar", "roe",
      "lox", "surimi", "krab", "crabmeat", "crawfish", "clamato", "shellfish", "kippers?", "escargots?",
    ].join("|") +
    String.raw`)(?![\w])`,
  "i"
);

export function isNonVegProduct(name: string): boolean {
  return isNonVeg(name) || PRODUCT_MEAT_RE.test(name);
}
