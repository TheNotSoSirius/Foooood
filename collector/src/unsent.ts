// Results that couldn't be sent (backend down, a rejected batch…) are kept on the Mac and sent again on the next run,
// so a failed send never throws away a run's work (flyer reads cost Claude credits).
//   ~/Library/Application Support/Foooood/unsent/<store>-<time>.json   (FOOOOOD_UNSENT_DIR overrides, for tests)

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { StoreResult } from "./types";

const MAX_AGE_DAYS = 7; // older results are stale: dropped instead of sent

export const unsentDir = () => process.env.FOOOOOD_UNSENT_DIR ?? join(homedir(), "Library", "Application Support", "Foooood", "unsent");

/** Keep a result on disk before sending it; returns the file to delete once it's sent. */
export function keep(result: StoreResult): string {
  mkdirSync(unsentDir(), { recursive: true });
  const file = join(unsentDir(), `${result.store_id}-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify(result));
  return file;
}

/**
 * After a send: done with the file, or, when some prices didn't fit in the day's database budget, keep the prices for
 * the next run (the saved ones are skipped there as unchanged; deals and flyers are already in). Its age still counts
 * from the original run, so a leftover never outlives MAX_AGE_DAYS.
 */
export function settle(file: string, result: StoreResult, deferred = 0) {
  if (!deferred) return forget(file);
  const { mtime } = statSync(file);
  writeFileSync(file, JSON.stringify({ ...result, deals: undefined, flyers: undefined }));
  utimesSync(file, mtime, mtime);
}

export const forget = (file: string) => {
  try {
    unlinkSync(file);
  } catch {
    /* already gone */
  }
};

/** Results left by earlier runs, oldest first. Files older than a week are deleted. */
export function leftovers(log: (m: string) => void = () => {}): { file: string; result: StoreResult }[] {
  let names: string[];
  try {
    names = readdirSync(unsentDir()).filter((n) => n.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const out: { file: string; result: StoreResult }[] = [];
  for (const n of names) {
    const file = join(unsentDir(), n);
    if (Date.now() - statSync(file).mtimeMs > MAX_AGE_DAYS * 86400000) {
      log(`dropping unsent ${n} (older than ${MAX_AGE_DAYS} days)`);
      forget(file);
      continue;
    }
    try {
      out.push({ file, result: JSON.parse(readFileSync(file, "utf8")) as StoreResult });
    } catch {
      log(`dropping unreadable ${n}`);
      forget(file);
    }
  }
  return out;
}
