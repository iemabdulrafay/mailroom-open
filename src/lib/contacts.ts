import "server-only";
import { all, get, run, sqlNow } from "./db";
import { randomToken } from "./crypto";

export type Contact = {
  id: number;
  email: string;
  first_name: string;
  last_name: string;
  company: string;
  fields: string;
  status: string;
  source: string;
  unsub_token: string;
  notes: string;
  created_at: string;
  updated_at: string;
  email_check?: string;
  email_checked_at?: string | null;
  stage?: string;
  stage_at?: string | null;
  deal_value?: number | null;
  alt_email?: string;
  alt_checked_at?: string | null;
  follow_up_at?: string | null;
};

export const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;

export function normalizeEmail(e: string): string {
  return e.trim().toLowerCase();
}

export function parseFields(c: Pick<Contact, "fields">): Record<string, string> {
  try {
    return JSON.parse(c.fields || "{}");
  } catch {
    return {};
  }
}

export type ContactInput = {
  email: string;
  first_name?: string;
  last_name?: string;
  company?: string;
  fields?: Record<string, string>;
  source?: string;
};

/**
 * Insert or update by email. Never re-subscribes someone who unsubscribed or bounced.
 * Returns the id and whether the row is new.
 */
export function upsertContact(input: ContactInput, overwrite = true): { id: number; created: boolean } {
  const email = normalizeEmail(input.email);
  if (!EMAIL_RE.test(email)) throw new Error(`Invalid email: ${input.email}`);
  const existing = get<Contact>("SELECT * FROM contacts WHERE email = ?", email);
  if (!existing) {
    const r = run(
      `INSERT INTO contacts (email, first_name, last_name, company, fields, source, unsub_token)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      email,
      input.first_name?.trim() ?? "",
      input.last_name?.trim() ?? "",
      input.company?.trim() ?? "",
      JSON.stringify(input.fields ?? {}),
      input.source ?? "manual",
      randomToken(18),
    );
    return { id: r.id, created: true };
  }
  if (overwrite) {
    const fields = { ...parseFields(existing), ...(input.fields ?? {}) };
    const pick = (v: string | undefined, old: string) => (v && v.trim() ? v.trim() : old);
    run(
      `UPDATE contacts SET first_name = ?, last_name = ?, company = ?, fields = ?, updated_at = ? WHERE id = ?`,
      pick(input.first_name, existing.first_name),
      pick(input.last_name, existing.last_name),
      pick(input.company, existing.company),
      JSON.stringify(fields),
      sqlNow(),
      existing.id,
    );
  }
  return { id: existing.id, created: false };
}

export function addToList(contactId: number, listId: number): boolean {
  const r = run(
    "INSERT OR IGNORE INTO list_members (list_id, contact_id) VALUES (?, ?)",
    listId,
    contactId,
  );
  if (r.changes) fireTriggers("list_join", String(listId), contactId);
  return r.changes > 0;
}

export function removeFromList(contactId: number, listId: number) {
  run("DELETE FROM list_members WHERE list_id = ? AND contact_id = ?", listId, contactId);
}

export function addTag(contactId: number, tag: string): boolean {
  const t = tag.trim();
  if (!t) return false;
  const r = run("INSERT OR IGNORE INTO contact_tags (contact_id, tag) VALUES (?, ?)", contactId, t);
  if (r.changes) fireTriggers("tag_added", t.toLowerCase(), contactId);
  return r.changes > 0;
}

export function removeTag(contactId: number, tag: string) {
  run("DELETE FROM contact_tags WHERE contact_id = ? AND tag = ?", contactId, tag);
}

export function tagsOf(contactId: number): string[] {
  return all<{ tag: string }>("SELECT tag FROM contact_tags WHERE contact_id = ? ORDER BY tag", contactId).map(
    (r) => r.tag,
  );
}

export function allTags(): { tag: string; n: number }[] {
  return all("SELECT tag, COUNT(*) AS n FROM contact_tags GROUP BY tag COLLATE NOCASE ORDER BY tag");
}

export function logEvent(type: string, contactId: number | null, messageId: number | null, detail = "") {
  run(
    "INSERT INTO events (type, contact_id, message_id, detail) VALUES (?, ?, ?, ?)",
    type,
    contactId,
    messageId,
    detail.slice(0, 500),
  );
}

/** Stops every running sequence for a contact and drops queued mail to them. */
/**
 * Moves a contact forward on the Deals board when something happens (an email sent, a reply). Only moves from
 * "not contacted" to "contacted" to "replied"; stages set by hand (call, proposal, won, lost) are never changed.
 */
export function advanceStage(contactId: number, to: "contacted" | "replied") {
  const order = to === "contacted" ? 1 : 2;
  const r = run(
    `UPDATE contacts SET stage = ?, stage_at = ? WHERE id = ? AND (
       stage = '' OR (stage = 'contacted' AND ? > 1))`,
    to,
    sqlNow(),
    contactId,
    order,
  );
  if (r.changes) logEvent("stage", contactId, null, to);
}

export function suppress(contactId: number, status: "unsubscribed" | "bounced", detail = "") {
  run("UPDATE contacts SET status = ?, updated_at = ? WHERE id = ?", status, sqlNow(), contactId);
  run(
    "UPDATE enrollments SET status = ?, finished_at = ? WHERE contact_id = ? AND status = 'active'",
    status,
    sqlNow(),
    contactId,
  );
  run(
    "UPDATE messages SET status = 'skipped', error = ? WHERE contact_id = ? AND status = 'queued'",
    `Contact ${status}`,
    contactId,
  );
  logEvent(status === "bounced" ? "bounce" : "unsubscribe", contactId, null, detail);
}

/** Enrolls a contact. Returns false if already enrolled or not mailable. */
export function enroll(sequenceId: number, contactId: number): boolean {
  const c = get<{ status: string; email: string }>("SELECT status, email FROM contacts WHERE id = ?", contactId);
  if (!c || c.status !== "subscribed") return false;
  // The do-not-contact list (lib/blocklist.ts); checked again at send time.
  if (get("SELECT 1 FROM blocklist WHERE value = lower(?) OR value = lower(substr(?, instr(?, '@') + 1))", c.email, c.email, c.email)) return false;
  const first = get<{ delay_days: number; delay_hours: number }>(
    "SELECT delay_days, delay_hours FROM sequence_steps WHERE sequence_id = ? ORDER BY position LIMIT 1",
    sequenceId,
  );
  const delayMs = first ? (first.delay_days * 24 + first.delay_hours) * 3600_000 : 0;
  const r = run(
    `INSERT OR IGNORE INTO enrollments (sequence_id, contact_id, next_step, next_run_at)
     VALUES (?, ?, 0, ?)`,
    sequenceId,
    contactId,
    sqlNow(new Date(Date.now() + delayMs)),
  );
  if (r.changes) logEvent("enrolled", contactId, null, `sequence ${sequenceId}`);
  return r.changes > 0;
}

/** Automations: sequences whose trigger matches get the contact enrolled. */
export function fireTriggers(type: "list_join" | "tag_added" | "signup", value: string, contactId: number) {
  const seqs = all<{ id: number; trigger_value: string }>(
    "SELECT id, trigger_value FROM sequences WHERE active = 1 AND trigger_type = ?",
    type,
  );
  for (const s of seqs) {
    if (s.trigger_value.trim().toLowerCase() === value.trim().toLowerCase() || (type === "signup" && !s.trigger_value)) {
      enroll(s.id, contactId);
    }
  }
}
