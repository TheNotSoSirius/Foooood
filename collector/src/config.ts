// Where the backend is, and the admin token (kept in the macOS Keychain, never in a file or git).

import { execFileSync } from "node:child_process";

export const API_BASE = process.env.FOOOOOD_API ?? "https://foooood-api.smitthakkar.workers.dev";

export const KEYCHAIN_SERVICE = "foooood-admin";
export const KEYCHAIN_ACCOUNT = "foooood";

export function adminToken(): string {
  if (process.env.FOOOOOD_ADMIN_TOKEN) return process.env.FOOOOOD_ADMIN_TOKEN;
  try {
    return execFileSync("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    throw new Error(
      `No admin token found. Store it once with:\n  security add-generic-password -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w\n(it asks for the token; paste it, then press Enter)`
    );
  }
}
