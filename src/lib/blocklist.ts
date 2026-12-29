import "server-only";
import { all, get, run } from "./db";

/**
 * The do-not-contact list: single addresses ("bob@acme.com") or whole domains ("acme.com", which also covers
 * mail.acme.com). Checked when someone is added to a sequence and again right before each email is sent.
 */

export function normalizeBlock(v: string): string {
  return v.trim().toLowerCase().replace(/^mailto:/, "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").replace(/^@/, "");
}

export function validBlock(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(v) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(v);
}

/** The matching entry when this address is on the do-not-contact list. */
export function blockedBy(email: string): { value: string; reason: string } | null {
  const e = email.trim().toLowerCase();
  const domain = e.split("@")[1] ?? "";
  const parts = domain.split(".");
  const candidates = [e];
  for (let i = 0; i < parts.length - 1; i++) candidates.push(parts.slice(i).join("."));
  return (
    get<{ value: string; reason: string }>(
      `SELECT value, reason FROM blocklist WHERE value IN (${candidates.map(() => "?").join(",")}) LIMIT 1`,
      ...candidates,
    ) ?? null
  );
}

export function addBlock(value: string, reason = "", source = "manual"): boolean {
  const v = normalizeBlock(value);
  if (!validBlock(v)) return false;
  run("INSERT INTO blocklist (value, reason, source) VALUES (?, ?, ?) ON CONFLICT(value) DO UPDATE SET reason = CASE WHEN excluded.reason <> '' THEN excluded.reason ELSE blocklist.reason END", v, reason.slice(0, 200), source);
  return true;
}

export function listBlocks(): { id: number; value: string; reason: string; source: string; created_at: string }[] {
  return all("SELECT id, value, reason, source, created_at FROM blocklist ORDER BY created_at DESC, id DESC");
}

/** Contacts that the list now covers, for the page (how many it affects). */
export function blockedContactCount(value: string): number {
  const v = normalizeBlock(value);
  return v.includes("@")
    ? get<{ n: number }>("SELECT COUNT(*) AS n FROM contacts WHERE email = ?", v)!.n
    : get<{ n: number }>("SELECT COUNT(*) AS n FROM contacts WHERE lower(email) LIKE ? OR lower(email) LIKE ?", `%@${v}`, `%.${v}`)!.n;
}
