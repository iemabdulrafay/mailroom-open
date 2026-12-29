import "server-only";
import { all, get, getSetting, hoursAgo } from "./db";
import { activeSenders, effectiveDailyLimit, type Sender } from "./mailer";
import { BOUNCE_PAUSE, bounceRate, capacity, workerStatus } from "./engine";
import { fullWhen, holidayOn, inSendWindow, nextSendWindow } from "./schedule";
import { aiLimitedUntil } from "./ai/jobs";
import { aiReady } from "./ai/provider";
import { findBlank } from "./blanks";

/**
 * "Why isn't anything sending?" in one place: every reason, in plain words, with where to fix it.
 * Used by the dashboard, the banner on every page, Telegram and Claude (MCP).
 */

export type Blocker = {
  key: string;
  /** stop: nothing goes out until you act. wait: it sorts itself out. todo: something for you to look at. */
  tone: "stop" | "wait" | "todo";
  title: string;
  detail: string;
  href?: string;
  link?: string;
  /** For a paused sending account: the Resume button. */
  resumeSenderId?: number;
};

export type SendingStatus = {
  sending: boolean;
  headline: string;
  queued: number;
  queuedDue: number;
  blockers: Blocker[];
};

const n = (sql: string, ...p: (string | number)[]) => get<{ n: number }>(sql, ...p)!.n ?? 0;

/** Sending accounts paused by the bounce guard (still switched on). */
export function bouncePausedSenders(): Pick<Sender, "id" | "from_email" | "paused_reason">[] {
  return all("SELECT id, from_email, paused_reason FROM senders WHERE active = 1 AND paused_reason != '' ORDER BY id");
}

/** Accounts getting close to the bounce pause, so you can clean the list before it happens. */
export function bounceWarnings(): { id: number; from_email: string; bounced: number; sent: number; pct: number }[] {
  return activeSenders()
    .filter((s) => !s.paused_reason)
    .map((s) => ({ id: s.id, from_email: s.from_email, ...bounceRate(s.id) }))
    .filter((r) => r.bounced > 0 && r.pct >= BOUNCE_PAUSE.pct * 0.6);
}

export function sendingStatus(): SendingStatus {
  const blockers: Blocker[] = [];
  const queued = n("SELECT COUNT(*) AS n FROM messages WHERE status = 'queued'");
  const queuedDue = n("SELECT COUNT(*) AS n FROM messages WHERE status = 'queued' AND scheduled_at <= datetime('now')");
  const senders = all<Sender>("SELECT * FROM senders ORDER BY id");
  const on = senders.filter((s) => s.active);

  if (getSetting("paused") === "1")
    blockers.push({ key: "paused", tone: "stop", title: "All sending is paused", detail: "You paused sending in Settings.", href: "/settings", link: "Settings" });
  if (!on.length)
    blockers.push({ key: "no-sender", tone: "stop", title: "No sending account", detail: "Add (or switch on) the account emails are sent from.", href: "/senders", link: "Sending accounts" });
  for (const s of on) {
    if (s.paused_reason)
      blockers.push({ key: `bounce-${s.id}`, tone: "stop", title: `${s.from_email} is paused for bounces`, detail: s.paused_reason, href: "/senders#bounced", link: "See which bounced", resumeSenderId: s.id });
    else if (s.last_error?.startsWith("AUTH:"))
      blockers.push({ key: `auth-${s.id}`, tone: "stop", title: `${s.from_email} can't sign in`, detail: s.last_error.slice(5).trim(), href: "/senders", link: "Fix the password" });
    else if (s.last_error)
      blockers.push({ key: `err-${s.id}`, tone: "todo", title: `${s.from_email} had a problem`, detail: s.last_error, href: "/senders", link: "Sending accounts" });
  }
  const working = on.filter((s) => !s.paused_reason && !s.last_error?.startsWith("AUTH:"));
  // With another account still sending, a paused one is a to-do, not a full stop.
  if (working.length) for (const b of blockers) if (b.key.startsWith("bounce-") || b.key.startsWith("auth-")) b.tone = "todo";
  if (working.length && queuedDue && working.every((s) => capacity(s) === 0)) {
    const full = working.every((s) => n("SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND sent_at >= ?", s.id, hoursAgo(24)) >= effectiveDailyLimit(s));
    if (full)
      blockers.push({ key: "limit", tone: "wait", title: "Today's sending limit is reached", detail: "The rest go out as the 24-hour count drops. Raising the limit fast hurts your domain.", href: "/senders", link: "Sending accounts" });
  }
  const offline = n("SELECT COUNT(*) AS n FROM messages WHERE status = 'queued' AND error LIKE 'Waiting for internet%'");
  if (offline)
    blockers.push({ key: "offline", tone: "wait", title: "Waiting for the internet", detail: `${offline} email${offline === 1 ? "" : "s"} couldn't reach the mail server. Mailroom tries again every few minutes.` });

  // Sequence windows: queued sequence emails only go out inside their sending hours.
  const seqs = all<{ name: string; send_days: string; window_start: number; window_end: number; timezone: string; queued: number }>(
    `SELECT s.name, s.send_days, s.window_start, s.window_end, s.timezone,
       (SELECT COUNT(*) FROM messages m JOIN sequence_steps st ON st.id = m.step_id WHERE st.sequence_id = s.id AND m.status = 'queued') AS queued
     FROM sequences s WHERE s.active = 1`,
  ).filter((s) => s.queued > 0);
  const closed = seqs.filter((s) => !inSendWindow(s));
  if (closed.length && closed.length === seqs.length) {
    const now = new Date();
    const off = closed.map((s) => holidayOn(now, s.timezone)).find(Boolean);
    const next = closed.map((s) => nextSendWindow(s, now)).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
    blockers.push({
      key: "window",
      tone: "wait",
      title: off ? `Day off: ${off}` : "Outside the sending hours",
      detail: next ? `Sending starts again on ${fullWhen(next)} (your computer's time).` : "Check the sequence's sending days.",
      href: "/sequences",
      link: "Sequences",
    });
  }

  const writing = n("SELECT COUNT(*) AS n FROM messages WHERE status = 'ai_pending'");
  if (writing) {
    const ai = aiReady();
    const until = aiLimitedUntil();
    if (!ai.ok) blockers.push({ key: "ai-off", tone: "stop", title: `${writing} email${writing === 1 ? "" : "s"} wait for the AI, but it isn't set up`, detail: ai.reason ?? "", href: "/settings#ai", link: "Settings → AI" });
    else if (until)
      blockers.push({
        key: "ai-limit",
        tone: "wait",
        title: `The AI reached its usage limit`,
        detail: `${writing} email${writing === 1 ? " is" : "s are"} waiting to be written. Mailroom tries again on ${fullWhen(new Date(until.replace(" ", "T") + "Z"))}.${getSetting("ai_backup_base_url") ? "" : " A backup AI in Settings → AI would keep going."}`,
        href: "/settings#ai-backup",
        link: "Add a backup AI",
      });
    else blockers.push({ key: "ai", tone: "wait", title: `The AI is writing ${writing} email${writing === 1 ? "" : "s"}`, detail: "They come to Review when done.", href: "/review", link: "Review" });
  }
  const review = all<{ subject: string; text: string }>("SELECT subject, text FROM messages WHERE status = 'review'");
  if (review.length) {
    const blanks = review.filter((m) => findBlank(m.subject, m.text)).length;
    blockers.push({
      key: "review",
      tone: "todo",
      title: `${review.length} email${review.length === 1 ? "" : "s"} wait for your OK`,
      detail: blanks ? `${blanks} still ${blanks === 1 ? "has" : "have"} a [ … ] blank: use “Rewrite all with a blank”.` : "Nothing in Review is sent until you approve it.",
      href: "/review",
      link: "Review",
    });
  }
  if (!getSetting("footer_address").trim())
    blockers.push({ key: "address", tone: "todo", title: "No postal address in your emails", detail: "US law (CAN-SPAM) asks for a postal address in marketing email. Add it once in Settings.", href: "/settings#footer", link: "Settings" });
  if (!workerStatus().running) blockers.push({ key: "worker", tone: "stop", title: "The sending worker isn't running", detail: "Restart Mailroom." });

  const stopped = blockers.some((b) => b.tone === "stop" && b.key !== "address");
  const waiting = blockers.some((b) => b.tone === "wait");
  const sending = !stopped && !waiting && queued > 0;
  const headline = stopped
    ? "Nothing can be sent until you fix the red item below"
    : waiting && queued
      ? `${queued} email${queued === 1 ? "" : "s"} queued: waiting, nothing for you to do`
      : sending
        ? `Sending: ${queued} email${queued === 1 ? "" : "s"} queued, going out a few minutes apart`
        : "All caught up: nothing is waiting to be sent";
  return { sending, headline, queued, queuedDue, blockers };
}
