// Ingredient lines tidied (2026-12-22): no other-script name, no shouting, amount filled in.
import { cleanIngredient, parseAmount } from "../src/ingclean";
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const c = (name: string, text: string, quantity: number | null = null, unit: string | null = null) => cleanIngredient({ name, text, quantity, unit });
let r = c("urad dal", "URAD DAL | उड़द दाल 1/2 CUP");
ok(r.name === "urad dal" && r.text === "Urad dal 1/2 cup" && r.quantity === 0.5 && r.unit === "cup", `bilingual capitals line (${JSON.stringify(r)})`);
r = c("URAD DAL | उड़द दाल 1/2 CUP", "URAD DAL | उड़द दाल 1/2 CUP");
ok(r.name === "urad dal", "a name holding the whole line is cut down to the item");
r = c("green chilli", "GREEN CHILLI | हरी मिर्च 2 NOS. (CHOPPED)");
ok(r.quantity === 2 && r.unit === "piece" && r.text === "Green chilli 2 nos. (chopped)", "nos. → pieces");
r = c("salt", "SALT | नमक A LARGE PINCH");
ok(r.name === "salt" && r.quantity === null, "no number: no amount");
r = c("potato", "4 medium potatoes, boiled", 4, "piece");
ok(r.text === "4 medium potatoes, boiled" && r.quantity === 4 && r.unit === "piece", "a normal line is left alone");
r = c("5 spice powder", "5 spice powder 1 tsp");
ok(r.name === "5 spice powder" && r.quantity === 1 && r.unit === "tsp", "a number in the name stays; the amount with a unit wins");
ok(parseAmount("½ tsp garam masala")?.quantity === 0.5, "½ understood");
console.log(failures ? `${failures} FAILED` : "all passed");
if (failures) process.exit(1);
