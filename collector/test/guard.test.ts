// The stop rules must catch real block pages and must NOT fire on normal store pages.
import { blockReason } from "../src/guard";

let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

ok(blockReason(403, "") === "HTTP 403 (forbidden)", "403 → blocked");
ok(blockReason(429, "") === "HTTP 429 (rate limited)", "429 → blocked");
ok(blockReason(200, "Robot or human?\nActivate and hold the button to confirm that you're human. Press & Hold") !== null, "press-and-hold page");
ok(blockReason(200, "Please verify you are a human") !== null, "verify you are human");
ok(blockReason(200, "Access Denied\nYou don't have permission to access this server.") === "access denied", "access denied");
ok(blockReason(200, "Our systems have detected unusual traffic from your computer network.") !== null, "unusual traffic");
ok(blockReason(200, "One more step\nPlease complete the security check (CAPTCHA) to continue.") === "CAPTCHA", "short CAPTCHA page");

const productPage =
  "Specially Selected Basmati Rice 2 lb $4.99 Add to cart. ".repeat(60) +
  "\nThis site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.";
ok(blockReason(200, productPage) === null, "normal page with reCAPTCHA footer is NOT blocked");
ok(blockReason(200, "Basmati Rice 10 lb $15.99") === null, "short normal page is fine");
ok(blockReason(200, "Results for 'denied access cable'".repeat(1)) === null, "search term containing 'denied' is fine");

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
