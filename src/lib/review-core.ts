import "server-only";
import { get, run, sqlNow, tx } from "./db";
import { logEvent } from "./contacts";
import { findBlank } from "./blanks";

/** Approve and reject for emails waiting in Review, shared by the Review page and Telegram. */

/** The blank still in a waiting email, if any: such emails can't be approved until it is filled in. */
export function blankIn(id: number): string | null {
  const m = get<{ subject: string; text: string }>("SELECT subject, text FROM messages WHERE id = ?", id);
  return m ? findBlank(m.subject, m.text) : null;
}

export function approveOne(id: number): "ok" | "blank" | "gone" {
  const m = get<{ id: number }>("SELECT id FROM messages WHERE id = ? AND status = 'review'", id);
  if (!m) return "gone";
  if (blankIn(id)) return "blank";
  run("UPDATE messages SET status = 'queued', scheduled_at = ?, review_note = NULL WHERE id = ?", sqlNow(), id);
  return "ok";
}

/** Rejects one email; the contact leaves the sequence. */
export function rejectOne(id: number, why = "Rejected in review"): boolean {
  const m = get<{ enrollment_id: number | null; contact_id: number | null }>("SELECT enrollment_id, contact_id FROM messages WHERE id = ? AND status IN ('review','ai_pending')", id);
  if (!m) return false;
  tx(() => {
    run("UPDATE messages SET status = 'skipped', error = ? WHERE id = ?", why, id);
    if (m.enrollment_id) run("UPDATE enrollments SET status = 'stopped', finished_at = ?, next_run_at = NULL WHERE id = ? AND status = 'active'", sqlNow(), m.enrollment_id);
  });
  logEvent("rejected", m.contact_id, id, why);
  return true;
}
