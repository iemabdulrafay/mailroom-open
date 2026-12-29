import "server-only";
import { getSetting, setSetting } from "./db";
import { decrypt, encrypt } from "./crypto";

/** True when Mailroom runs inside the Windows desktop app (set by the desktop launcher). */
export function isDesktop(): boolean {
  return process.env.MAILROOM_DESKTOP === "1";
}

/** The address links in emails point to. A Settings value wins over APP_URL in .env.local. */
export function publicUrlSetting(): string {
  return getSetting("public_url").trim().replace(/\/+$/, "");
}

export function isLocalAddress(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".local");
  } catch {
    return true;
  }
}

/** API keys: .env.local wins; otherwise the key saved (encrypted) in Settings. */
export const KEY_NAMES = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "COMPAT_API_KEY", "BACKUP_API_KEY", "PAGESPEED_API_KEY", "TELEGRAM_BOT_TOKEN"] as const;
export type KeyName = (typeof KEY_NAMES)[number];

export function apiKey(name: KeyName): string {
  const env = process.env[name];
  if (env) return env;
  const stored = getSetting(`key_${name}`);
  if (!stored) return "";
  try {
    return decrypt(stored);
  } catch {
    return "";
  }
}

/** Where a key comes from, for the Settings page. Never returns the key itself. */
export function keySource(name: KeyName): "env" | "app" | "" {
  if (process.env[name]) return "env";
  return getSetting(`key_${name}`) ? "app" : "";
}

export function saveApiKey(name: KeyName, value: string) {
  setSetting(`key_${name}`, value ? encrypt(value) : "");
}
