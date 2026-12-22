// Store websites and where each store's browser profile lives on the Mac.
// A profile keeps the store branch the owner picked (cookies), so every run prices the right location.
// Profiles are outside the repo: ~/Library/Application Support/Foooood/profiles/<store>.

import { homedir } from "node:os";
import { join } from "node:path";

export const STORE_SITES: Record<string, string> = {
  aldi: "https://www.aldi.us/",
  patel: "https://www.patelbros.com/",
  jewel: "https://www.jewelosco.com/",
  walmart: "https://www.walmart.com/",
  woodmans: "https://shopwoodmans.com/",
};

export const profileDir = (storeId: string) =>
  process.env.FOOOOOD_PROFILES
    ? join(process.env.FOOOOOD_PROFILES, storeId)
    : join(homedir(), "Library", "Application Support", "Foooood", "profiles", storeId);

/**
 * Cookies saved by `npm run capture`, including SESSION cookies. Browsers drop session cookies when the window
 * closes, and some stores (Aldi) keep the chosen store in one, so the collector loads this file back in.
 */
export const cookieFile = (storeId: string) => join(profileDir(storeId), "foooood-cookies.json");

/** A normal desktop browser in the owner's own time zone. Nothing is faked to slip past checks. */
export const BROWSER_OPTIONS = {
  locale: "en-US",
  timezoneId: "America/Chicago",
  viewport: { width: 1280, height: 900 },
} as const;
