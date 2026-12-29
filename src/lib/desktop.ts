import "server-only";
import { all, get, getSetting, setSetting, sqlNow } from "./db";
import { inSendWindow, nextSendWindow, type WindowSpec } from "./schedule";
import { dueFollowUps } from "./followups";

/**
 * What the Windows app asks for every minute: counts for the tray, new replies to notify about, whether a
 * morning reminder is due, and whether sending is about to happen (so it can keep the computer awake).
 */

export type DesktopStatus = {
  review: number;
  followUps: number;
  newReplies: number;
  replies: { id: number; from: string; company: string; label: string; summary: string; subject: string }[];
  maxReplyId: number;
  remind: boolean;
  sendingSoon: boolean;
  nextWindowAt: string | null;
  notify: boolean;
  keepAwake: boolean;
};

function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Sequences that still have people waiting for their next email. */
function liveSequences(): (WindowSpec & { id: number; soonest: string | null })[] {
  return all<WindowSpec & { id: number; soonest: string | null }>(
    `SELECT s.id, s.send_days, s.window_start, s.window_end, s.timezone, MIN(e.next_run_at) AS soonest
     FROM sequences s JOIN enrollments e ON e.sequence_id = s.id
     WHERE s.active = 1 AND e.status = 'active'
     GROUP BY s.id`,
  );
}

export function desktopStatus(afterReplyId: number | null): DesktopStatus {
  const now = new Date();
  const review = get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE status = 'review'")!.n;
  const followUps = dueFollowUps().length;
  const maxReplyId = get<{ n: number | null }>("SELECT MAX(id) AS n FROM replies")!.n ?? 0;
  // First poll after launch: no notifications for replies that came in before.
  const replies =
    afterReplyId == null
      ? []
      : all<{ id: number; from: string; company: string | null; label: string | null; summary: string | null; subject: string | null }>(
          `SELECT r.id, r.from_email AS "from", c.company, r.label, r.summary, r.subject
           FROM replies r LEFT JOIN contacts c ON c.id = r.contact_id
           WHERE r.id > ? AND COALESCE(r.label, '') NOT IN ('out_of_office')
           ORDER BY r.id DESC LIMIT 5`,
          afterReplyId,
        ).map((r) => ({ id: r.id, from: r.from, company: r.company ?? "", label: r.label ?? "", summary: r.summary ?? "", subject: r.subject ?? "" }));
  const newReplies =
    afterReplyId == null ? 0 : get<{ n: number }>("SELECT COUNT(*) AS n FROM replies WHERE id > ? AND COALESCE(label, '') <> 'out_of_office'", afterReplyId)!.n;

  const paused = getSetting("paused") === "1";
  const seqs = paused ? [] : liveSequences();
  let next: Date | null = null;
  for (const s of seqs) {
    const at = nextSendWindow(s, now);
    if (at && (!next || at < next)) next = at;
  }
  const soon = sqlNow(new Date(now.getTime() + 30 * 60_000));
  const sendingSoon =
    !paused &&
    (seqs.some((s) => s.soonest && s.soonest <= soon && inSendWindow(s, now)) ||
      !!get("SELECT 1 FROM messages WHERE status IN ('queued', 'sending') AND (scheduled_at IS NULL OR scheduled_at <= ?) LIMIT 1", soon));

  // Morning reminder: once a day, only when something waits in Review or a follow-up is due.
  const mode = getSetting("review_reminder", "auto");
  let remind = false;
  if ((review > 0 || followUps > 0) && mode !== "off" && getSetting("review_reminded_on") !== localDay(now)) {
    // Auto: an hour before the next window; with no window coming (only follow-ups), from 9 am this computer's time.
    if (mode === "auto") remind = next ? next.getTime() - now.getTime() <= 60 * 60_000 : review === 0 && now.getHours() >= 9;
    else if (/^\d{2}:\d{2}$/.test(mode)) {
      const [h, m] = mode.split(":").map(Number);
      const at = new Date(now);
      at.setHours(h, m, 0, 0);
      // Within 3 hours after the set time, so opening the laptop at night doesn't nag.
      remind = now >= at && now.getTime() - at.getTime() < 3 * 3600_000;
    }
    if (remind) setSetting("review_reminded_on", localDay(now));
  }

  return {
    review,
    followUps,
    newReplies,
    replies,
    maxReplyId,
    remind,
    sendingSoon,
    nextWindowAt: next ? next.toISOString() : null,
    notify: getSetting("desktop_notify") !== "0",
    keepAwake: getSetting("desktop_keep_awake") !== "0",
  };
}
