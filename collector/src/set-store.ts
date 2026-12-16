// Record which branch of a chain is "your store" (uses the Keychain token):
//   npm run set-store -- aldi 20764:360185 "Aldi Bloomingdale (in store)"   (location:shop; shop is optional)
//   npm run set-store -- patel Schaumburg "Patel Brothers Schaumburg"      (store name as on the promotions page)
// Adapters refuse to send prices priced at any other location.

import { updateStore } from "./api";

const [id, storeRef, ...label] = process.argv.slice(2);
if (!id || !storeRef) {
  console.error('Usage: npm run set-store -- <store> <location id> ["label"]   e.g.  npm run set-store -- aldi 20764 "Aldi Bloomingdale"');
  process.exit(1);
}
try {
  const s = await updateStore({ id, store_ref: storeRef, ...(label.length ? { location_label: label.join(" ") } : {}) });
  console.log(`${s.name}: your store is location ${s.store_ref}${s.location_label ? ` (${s.location_label})` : ""}`);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
