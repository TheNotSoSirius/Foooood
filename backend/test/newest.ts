import type Database from "better-sqlite3";
import { readFileSync } from "node:fs";

const sql = readFileSync(new URL("../migrations/0031_current_price.sql", import.meta.url), "utf8");
const update = sql.slice(sql.indexOf("UPDATE products SET"));

/** Tests that insert price_observations by hand: put each product's newest price on the product, as migration 0031 does. */
export const useNewestPrices = (raw: Database.Database) => raw.exec(update);
