// Manage the watch list (what the collector prices) using the Keychain token, so nothing is pasted in Terminal:
//   npm run watch                              show the list
//   npm run watch -- add "basmati rice" onion  add terms
//   npm run watch -- remove onion              remove terms

import { getWatch, updateWatch } from "./api";

const [action, ...terms] = process.argv.slice(2);

try {
  let list: string[];
  if (!action || action === "list") {
    list = (await getWatch()).terms;
  } else if ((action === "add" || action === "remove") && terms.length) {
    list = (await updateWatch(action === "add" ? { add: terms } : { remove: terms })).terms;
  } else {
    console.error('Usage: npm run watch [-- add "basmati rice" onion | -- remove onion]');
    process.exit(1);
  }
  console.log(list.length ? `Watch list (${list.length}):\n  ${list.join("\n  ")}` : "Watch list is empty.");
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
