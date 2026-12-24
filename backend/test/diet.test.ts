// Diet filter tests: real titles from the owner's channels (Dec 2026) plus tricky cases.
import { isNonVegProduct, nonVegMatch, recipeHasMeat } from "../src/diet";

let failures = 0;
const check = (title: string, expectNonVeg: boolean, description = "") => {
  const m = nonVegMatch(title, description);
  const pass = (m !== null) === expectNonVeg;
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${expectNonVeg ? "HIDE" : "keep"}  ${title.slice(0, 70)}${m ? `  [${m}]` : ""}`);
};

// --- Must be hidden: meat, poultry, fish, seafood (real titles first)
check("Burnt Chilli Chicken Recipe | VIRAL TRICK For Soft & Juicy Chicken | बर्न्ट चिली चिकन | Sanjyot Keer", true);
check("Chicken Onion Stir Fry Recipe | Quick And Easy Chicken Stir Fry", true);
check("Murgh Makhani | Restaurant style", true);
check("Mutton Rogan Josh", true);
check("Dhaba Style Keema Pav", true);
check("Amritsari Fish Fry", true);
check("Goan Prawn Curry | Kolambi", true);
check("मटन करी बनाने का आसान तरीका", true);
check("मछली फ्राई", true);
check("चिकन बिरयानी", true);
check("Non-Veg Thali for Sunday", true);
check("Nonveg special", true);
check("Homemade Gelatin Jelly", true);
check("Pepperoni Pizza", true);
check("Egg & Bacon Breakfast", true);
check("Biryani", true, "Ingredients:\n500 g mutton\n2 cups basmati rice");
check("Classic Curry", true, "#chicken #curry");
check("Thai Curry", true, "Add the prawns and simmer for 3 minutes.");

// --- A vegetable beside a meat word is still meat (got through until 2026-12-24)
for (const t of [
  "Mushroom Chicken Gravy", "Paneer Chicken Recipe", "Tofu Beef Stir Fry", "Jackfruit Mutton Curry", "Veg Fish Fry", "Soy Chicken", "Soya Chicken Curry",
  "Veg Mutton Biryani", "Veg Non-Veg Thali", "Vegetarian Non-Veg Combo", "Chicken Keema with Soya Keema", "पनीर चिकन", "नॉनवेज कीमा", "वेज मटन", "Baked Cod with Lemon",
]) check(t, true);
check("Baked Paneer Bites", false, "Masala box, COD available all over India");

// --- Must be kept: vegetarian (real titles first)
check("ठंड में खास ट्रिक से बनाएं गुब्बारे जैसी फूली मटर कचौड़ी, न बेले न फटे | MATAR KACHORI RECIPE", false);
check("Gond Ladoo Recipe | Winter Special Healthy Ladoo with Dry Fruits", false);
check("गाजर मूली गोभी मिर्ची लहसुन का झटपट अचार बिना धूप वाला | Mixed Veg Achaar Pickle | Kabitaskitchen", false);
check("Make Authentic Sindhi Dal Pakwan at Home With Chef Jaaie LIVE! @sanjeevkapoorkhazana", false);
check("1 Laddu Roz = 100 Guna Takat! Winter Superfood Alsi Ke Laddu Recipe | Kunal Kapur Recipes", false);
check("अमृतसरी छोले ka secret masala बिना प्याज़ | Amritsari Chole with Achari Aloo | Chef Ranveer Brar", false);
check("सरसों का साग, मक्की की रोटी बिना टूटे फूली-फूली । Sarson Ka Saag Makki Ki Roti Recipe,Winter Special", false);
check("Magic Rasam for Winter | Ajwain Leaves & Toor Dal Rasam - Warm & Comforting South Indian Doddapatre", false);
check("Kadhai Paneer Recipe | Paneer Masala", false);
check("Paneer Tikka in Air Fryer", false);

// --- Eggs are allowed
check("Egg Curry | Anda Curry Dhaba Style", false);
check("अंडा भुर्जी", false);
check("Eggless Chocolate Cake", false);

// --- Vegetarian dishes that borrow a meat word
check("Soya Keema Matar", false);
check("Veg Keema", false);
check("Jackfruit Biryani", false);
check("Veg Seekh Kebab with Soya Keema", false);
check("Oyster Mushroom Masala", false);
check("Beetroot Salad with Goat Cheese", false);
check("Kathal Ki Sabzi (Vegetarian Mutton)", false);
check("Meat-free Monday Rajma", false);
check("सोया कीमा", false);
check("Mushroom Keema Pav", false);

// --- Words that only look like meat words
check("Chickpea Salad | Kabuli Chana", false);
check("चिकनाई के बिना पराठा (oil-free paratha)", false);
check("Ham banayenge aloo paratha", false);
check("Sweet Potato Chaat | Shakarkandi", false);
check("मीठा पुलाव | Meetha Pulao", false);

// --- Links to other videos in the description don't count
check(
  "Palak Paneer",
  false,
  "Palak paneer with fresh spinach.\n\nMore recipes:\nChicken biryani: https://youtu.be/abc\nFish curry - www.example.com/fish"
);

// --- Store products (every food department, 2026-12-23): meat and fish in any aisle is never kept
const MEAT = [
  "Ball Park Hot Dogs, 8 ct", "Classic Hot-Dogs", "State Fair Corn Dogs", "Oscar Mayer Wieners", "Beef Franks", "Nathan's Famous Skinless Franks",
  "Smithfield Ham Steak", "Hard Salami Slices", "Genoa Salame & Capocollo", "Prosciutto di Parma", "Boar's Head Mortadella", "Braunschweiger", "Pâté de Campagne",
  "Red Baron Pepperoni Pizza", "Digiorno Three Meat Pizza", "Hot Pockets Ham & Cheese", "Buffalo Style Wings", "Crispy Tenders", "White Castle Cheeseburgers",
  "Frozen Hamburgers 12 ct", "Philly Cheesesteak Sandwich", "Kirkwood Chicken Nuggets", "Angus Patties", "Stouffer's Meatloaf",
  "SPAM Classic", "Hormel Corned Hash", "Slim Jim Original", "Jack Link's Jerky", "Chicharrones", "Vienna Sausage", "Starkist Tuna", "King Oscar Sardines",
  "Gorton's Beer Battered Cod", "Wild Alaskan Pollock Fillets", "Crab Rangoon", "Herring in Wine Sauce", "Clamato Juice", "Kettle & Fire Bone Broth", "Chicken Broth 32 oz",
  "Brookdale Chili with Beans", "Beef Ravioli", "New England Clam Chowder", "Pork Rinds", "Turkey Gravy", "Anchovy Paste", "Rotisserie Seasoned Deli", "Italian Charcuterie Tray", "Jet-Puffed Marshmallows", "Gummy Bears", "Jell-O Strawberry", "Worcestershire Sauce", "Caesar Salad Kit", "Paneer Chicken Bowl", "Fresh Atlantic Cod", "Pollo Asado Burrito",
];
const VEG = [
  "Dandies Vegan Marshmallows", "Oyster Mushrooms 8 oz", "Goat Cheese Log",
  "Brownberry Hot Dog Buns", "Hamburger Buns 8 ct", "Hamburger Dill Pickle Chips", "Hot Dog Relish", "Frank's RedHot Sauce", "Franks Red Hot Sauce", "Eggland's Best Eggs",
  "Amul Paneer 200 g", "Vegetable Broth 32 oz", "Black Bean Burgers", "Amy's Vegetarian Chili with Beans", "Mild Chili Beans", "Green Giant Frozen Peas", "Cheese Ravioli", "Margherita Pizza", "Kettle Cooked Potato Chips",
  "Champagne Mangoes", "Shampignon Mushrooms", "Graham Crackers", "Coconut Milk", "Toor Dal 4 lb", "Tomato Soup", "Vanilla Drumstick Cones", "Haldiram's Samosa", "Tender Coconut Water",
  "Basmati Rice", "Peanut Butter", "Codfather Potato Seasoning", "Hammond's Candy Canes", "Meatless Lasagna", "Sourdough Bread", "Kidney Beans",
];
for (const n of MEAT) {
  const hit = isNonVegProduct(n);
  console.log(`${hit ? "PASS" : "FAIL"}  meat product hidden: ${n}`);
  if (!hit) failures++;
}
for (const n of VEG) {
  const hit = isNonVegProduct(n);
  console.log(`${hit ? "FAIL" : "PASS"}  veg product kept: ${n}`);
  if (hit) failures++;
}

// --- Claude's own ingredient list is checked again
const list = (...names: string[]) => ({ title: "Hot and Sour Soup", ingredients: names.map((name) => ({ name, text: name })) });
for (const [r, meat] of [[list("cabbage", "chicken stock"), true], [list("bacon"), true], [list("cabbage", "soy sauce", "kidney beans", "oyster mushroom", "egg"), false],
  [{ title: "Aloo Paratha", ingredients: [{ name: "potato", text: "ham lenge 2 aloo" }] }, false]] as const) {
  const hit = recipeHasMeat(r as any);
  console.log(`${hit === meat ? "PASS" : "FAIL"}  recipe ${meat ? "refused" : "kept"}: ${r.ingredients.map((i) => i.name).join(", ")}`);
  if (hit !== meat) failures++;
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
