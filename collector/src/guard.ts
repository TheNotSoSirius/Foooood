// Politeness and stopping rules. The collector NEVER tries to get around bot protection: when a site shows a
// CAPTCHA, a "press and hold" check, an access-denied page or rate-limits us, that store stops for this run
// and the backend marks its prices stale (the app falls back to receipts).

import type { Page } from "playwright";

export class BlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedError";
  }
}

// Phrases that only appear on challenge / block pages.
const BLOCK_PATTERNS: [RegExp, string][] = [
  [/press\s*(&|and)\s*hold/i, "press-and-hold check"],
  [/are you a (robot|human)|verify (that )?you('| a)re (a )?human|confirm you are human/i, "human check"],
  [/unusual (traffic|activity)/i, "unusual-traffic page"],
  [/access (is )?denied|request (was )?blocked|you have been blocked/i, "access denied"],
  [/too many requests/i, "rate limited"],
];

/** Pure check on an HTTP status + page text, so it can be unit tested without a browser. */
export function blockReason(status: number | undefined, text: string): string | null {
  if (status === 403) return "HTTP 403 (forbidden)";
  if (status === 429) return "HTTP 429 (rate limited)";
  // Ordinary pages often carry a footer like "This site is protected by reCAPTCHA"; that isn't a challenge.
  const cleaned = text.replace(/[^.\n]*protected by (re)?captcha[^.\n]*/gi, " ");
  for (const [re, label] of BLOCK_PATTERNS) if (re.test(cleaned)) return label;
  // The word CAPTCHA only counts on a short page (a challenge page), not inside a full product listing.
  if (/captcha|hcaptcha|turnstile/i.test(cleaned) && cleaned.trim().length < 2000) return "CAPTCHA";
  return null;
}

export async function checkPage(page: Page, status?: number): Promise<void> {
  // Only the visible text near the top matters; whole pages can be huge.
  const text = (await page.locator("body").innerText({ timeout: 5000 }).catch(() => "")).slice(0, 4000);
  const title = await page.title().catch(() => "");
  const reason = blockReason(status, `${title}\n${text}`);
  if (reason) throw new BlockedError(`${reason} on ${new URL(page.url()).hostname}`);
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 2–5 seconds, so we browse at a person's pace. */
export const politePause = () => sleep(2000 + Math.random() * 3000);
