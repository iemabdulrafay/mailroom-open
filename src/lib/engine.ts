import "server-only";
import { all, get, getSetting, run, sqlNow, tx } from "./db";
import { randomToken, signUrl } from "./crypto";
import { addTracking, renderEmail, type Format } from "./render";
import { advanceStage, type Contact, logEvent, parseFields, suppress } from "./contacts";
import { activeSenders, effectiveDailyLimit, getSender, makeMessageId, sendMail, type Sender } from "./mailer";
import { inSendWindow, nextSendWindow, setHolidaySource, type WindowSpec } from "./schedule";

// Days off for every sequence, from Settings → Sending.
setHolidaySource(() => ({
  us: getSetting("holiday_us", "1") === "1",
  yearEnd: getSetting("holiday_year_end", "1") === "1",
  extra: getSetting("holiday_extra")
    .split(/[\s,;]+/)
    .filter(Boolean),
}));
import { checkAddress, checkContact, CHECK_LABEL, UNDELIVERABLE, type CheckResult } from "./verify";
import { findBlank } from "./blanks";
import { checkInboxes } from "./inbox";
import { blockedBy } from "./blocklist";
import { isLocalAddress, publicUrlSetting } from "./runtime";

export function baseUrl(): string {
  return (publicUrlSetting() || process.env.APP_URL || `http://localhost:${process.env.PORT || 3160}`).replace(/\/+$/, "");
}

/**
 * True when people on the internet can reach Mailroom. Otherwise Mailroom uses "reply mode":
 * no tracking, and opt-out by replying "unsubscribe" instead of a link.
 */
export function linksArePublic(): boolean {
  return !isLocalAddress(baseUrl());
}

export type Audience = { all?: boolean; lists: number[]; tags: string[]; excludeTags: string[] };

export function parseAudience(s: string): Audience {
  try {
    const a = JSON.parse(s);
    return { all: !!a.all, lists: a.lists ?? [], tags: a.tags ?? [], excludeTags: a.excludeTags ?? [] };
  } catch {
    return { lists: [], tags: [], excludeTags: [] };
  }
}

/** Subscribed contacts matching (any list OR any tag) minus excluded tags. */
export function audienceContacts(a: Audience): Contact[] {
  const where: string[] = ["c.status = 'subscribed'"];
  const params: (string | number)[] = [];
  if (!a.all) {
    const any: string[] = [];
    if (a.lists.length) {
      any.push(`c.id IN (SELECT contact_id FROM list_members WHERE list_id IN (${a.lists.map(() => "?").join(",")}))`);
      params.push(...a.lists);
    }
    if (a.tags.length) {
      any.push(`c.id IN (SELECT contact_id FROM contact_tags WHERE tag IN (${a.tags.map(() => "?").join(",")}))`);
      params.push(...a.tags);
    }
    if (!any.length) return [];
    where.push(`(${any.join(" OR ")})`);
  }
  if (a.excludeTags.length) {
    where.push(
      `c.id NOT IN (SELECT contact_id FROM contact_tags WHERE tag IN (${a.excludeTags.map(() => "?").join(",")}))`,
    );
    params.push(...a.excludeTags);
  }
  return all<Contact>(`SELECT c.* FROM contacts c WHERE ${where.join(" AND ")} ORDER BY c.id`, ...params);
}

type CreateMessage = {
  kind: "campaign" | "sequence" | "test" | "reply";
  campaignId?: number | null;
  enrollmentId?: number | null;
  stepId?: number | null;
  contact: Contact;
  sender: Sender | null;
  subject: string;
  body: string;
  format: Format;
  preheader?: string;
  marketing: boolean;
  trackOpens: boolean;
  trackClicks: boolean;
  inReplyTo?: string | null;
  rawSubject?: boolean;
  toOverride?: string;
  noOptOut?: boolean;
  /** "direct" = test send outside the queue; "review" = waits for approval; "ai_pending" = AI writes it first. */
  status?: "queued" | "direct" | "review" | "ai_pending";
};

/** Everything needed to render a message again later (after AI writing or an edit in the review queue). */
export type MessageMeta = {
  format: Format;
  marketing: boolean;
  trackOpens: boolean;
  trackClicks: boolean;
  preheader: string;
  srcSubject: string;
  srcBody: string;
  rawSubject: boolean;
  aiWritten?: boolean;
  /** Failed AI attempts so far, and when to try again (UTC, "YYYY-MM-DD HH:MM:SS"). */
  aiAttempts?: number;
  aiRetryAt?: string;
  /** When the AI service first said its limit was reached for this email (UTC); it waits up to 2 days from then. */
  aiLimitSince?: string;
  /** Personal answers to someone who wrote to us skip the "reply no" P.S. */
  noOptOut?: boolean;
  /** What the AI read on the contact's website, and the quote its personal line rests on (shown in Review). */
  research?: {
    site: string;
    text: string;
    evidence: string;
    evidenceFound: boolean;
    contactName?: string;
    nameSaved?: boolean;
    /** A name the AI greeted them with that couldn't be confirmed on the website. */
    unconfirmedName?: string;
    /** Problems the website check measured (speed, mobile, SSL...). */
    findings?: string[];
  };
};

function renderFor(contact: Contact, token: string, meta: MessageMeta) {
  const base = baseUrl();
  const online = linksArePublic();
  const unsubscribeUrl = online ? `${base}/u/${contact.unsub_token}?m=${token}` : "";
  const r = renderEmail({
    subject: meta.srcSubject,
    body: meta.srcBody,
    format: meta.format,
    preheader: meta.preheader,
    contact: { ...contact, fields: parseFields(contact) },
    unsubscribeUrl,
    footerAddress: getSetting("footer_address"),
    textOptOut: meta.noOptOut ? "" : getSetting("outreach_optout", "P.S. Not the right fit? Just reply \"no\" and I won't email you again."),
    marketing: meta.marketing,
    replyOptOut: !online,
  });
  const html = r.html && online
    ? addTracking(r.html, {
        baseUrl: base,
        token,
        opens: meta.trackOpens,
        clicks: meta.trackClicks,
        sign: (u) => signUrl(token, u),
      })
    : null;
  return { subject: meta.rawSubject ? meta.srcSubject : r.subject, html, text: r.text };
}

export function createMessage(m: CreateMessage): { id: number; messageId: string; subject: string } {
  const token = randomToken(16);
  const meta: MessageMeta = {
    format: m.format,
    marketing: m.marketing,
    trackOpens: m.trackOpens,
    trackClicks: m.trackClicks,
    preheader: m.preheader ?? "",
    srcSubject: m.subject,
    srcBody: m.body,
    rawSubject: !!m.rawSubject,
    noOptOut: !!m.noOptOut,
  };
  const r = renderFor(m.contact, token, meta);
  const messageId = makeMessageId(m.sender?.from_email ?? "pending@mailroom.local", token);
  const ins = run(
    `INSERT INTO messages (kind, campaign_id, enrollment_id, step_id, contact_id, sender_id, to_email,
       subject, html, text, in_reply_to, message_id, token, status, meta)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    m.kind,
    m.campaignId ?? null,
    m.enrollmentId ?? null,
    m.stepId ?? null,
    m.contact.id,
    m.sender?.id ?? null,
    m.toOverride ?? m.contact.email,
    r.subject,
    r.html,
    r.text,
    m.inReplyTo ?? null,
    messageId,
    token,
    m.status ?? "queued",
    JSON.stringify(meta),
  );
  return { id: ins.id, messageId, subject: r.subject };
}

export function messageMeta(raw: string | null | undefined): MessageMeta | null {
  try {
    const m = JSON.parse(raw || "{}");
    return m && m.format ? (m as MessageMeta) : null;
  } catch {
    return null;
  }
}

/**
 * Re-renders a stored message from new source text (keeps its token, so tracking and unsubscribe links stay valid).
 * Keeps a sequence thread's subject in step when the first email's subject changes.
 */
export function rerenderMessage(id: number, srcSubject: string, srcBody: string, extra: Partial<MessageMeta> = {}) {
  const m = get<{ id: number; contact_id: number | null; token: string; meta: string; message_id: string; enrollment_id: number | null }>(
    "SELECT id, contact_id, token, meta, message_id, enrollment_id FROM messages WHERE id = ?",
    id,
  );
  if (!m?.contact_id) throw new Error("Message not found");
  const meta = messageMeta(m.meta);
  if (!meta) throw new Error("This message can't be edited (it was created before editing was possible).");
  const contact = get<Contact>("SELECT * FROM contacts WHERE id = ?", m.contact_id);
  if (!contact) throw new Error("Contact was deleted");
  const next: MessageMeta = { ...meta, ...extra, srcSubject: meta.rawSubject ? meta.srcSubject : srcSubject, srcBody };
  const r = renderFor(contact, m.token, next);
  run("UPDATE messages SET subject = ?, html = ?, text = ?, meta = ? WHERE id = ?", r.subject, r.html, r.text, JSON.stringify(next), id);
  if (m.enrollment_id)
    run("UPDATE enrollments SET thread_subject = ? WHERE id = ? AND thread_message_id = ?", r.subject, m.enrollment_id, m.message_id);
  return r;
}

/** A sequence email that hasn't gone out yet. While one exists, the same contact gets no further step. */
const UNSENT = "(status IN ('queued', 'sending', 'review', 'ai_pending') OR (status = 'failed' AND bounced_at IS NULL))";

/** Once a sequence email has really been sent, start the clock for the next step (not at approval: an email can wait
 *  for days while an account is paused or offline, and the follow-ups would pile up behind it). */
export function scheduleNextStep(enrollmentId: number) {
  const e = get<{ id: number; sequence_id: number; next_step: number; status: string }>(
    "SELECT id, sequence_id, next_step, status FROM enrollments WHERE id = ?",
    enrollmentId,
  );
  if (!e || e.status !== "active") return;
  const next = get<{ delay_days: number; delay_hours: number }>(
    "SELECT delay_days, delay_hours FROM sequence_steps WHERE sequence_id = ? ORDER BY position, id LIMIT 1 OFFSET ?",
    e.sequence_id,
    e.next_step,
  );
  if (!next) return;
  run("UPDATE enrollments SET next_run_at = ? WHERE id = ?", sqlNow(new Date(Date.now() + (next.delay_days * 24 + next.delay_hours) * 3600_000)), e.id);
}

/**
 * Last check before a follow-up goes out: null when it may be sent now, otherwise the time to look at it again.
 * It waits for the email before it, then for the step's own delay after that email was sent. Also untangles
 * follow-ups that older versions let pile up.
 */
function followUpWait(m: { id: number; enrollment_id: number; step_id: number | null }): Date | null {
  if (get(`SELECT 1 FROM messages WHERE enrollment_id = ? AND id < ? AND ${UNSENT} LIMIT 1`, m.enrollment_id, m.id))
    return new Date(Date.now() + 3600_000);
  const last = get<{ at: string | null }>("SELECT MAX(sent_at) AS at FROM messages WHERE enrollment_id = ? AND id < ?", m.enrollment_id, m.id)?.at;
  const step = m.step_id ? get<{ delay_days: number; delay_hours: number }>("SELECT delay_days, delay_hours FROM sequence_steps WHERE id = ?", m.step_id) : undefined;
  if (!last || !step) return null;
  const due = new Date(last.replace(" ", "T") + "Z").getTime() + (step.delay_days * 24 + step.delay_hours) * 3600_000;
  return due > Date.now() + 60_000 ? new Date(due) : null;
}

type Campaign = {
  id: number;
  name: string;
  subject: string;
  preheader: string;
  format: Format;
  body: string;
  sender_id: number | null;
  audience: string;
  status: string;
  scheduled_at: string | null;
  track_opens: number;
  track_clicks: number;
};

/** Turn a scheduled campaign into one queued message per recipient. */
export function launchCampaign(id: number): number {
  const c = get<Campaign>("SELECT * FROM campaigns WHERE id = ?", id);
  if (!c || !["draft", "scheduled"].includes(c.status)) return 0;
  const sender = c.sender_id ? (getSender(c.sender_id) ?? null) : null;
  const contacts = audienceContacts(parseAudience(c.audience));
  return tx(() => {
    for (const contact of contacts) {
      createMessage({
        kind: "campaign",
        campaignId: c.id,
        contact,
        sender,
        subject: c.subject,
        body: c.body,
        format: c.format,
        preheader: c.preheader,
        marketing: true,
        trackOpens: !!c.track_opens,
        trackClicks: !!c.track_clicks,
      });
    }
    run(
      "UPDATE campaigns SET status = 'sending', started_at = ? WHERE id = ?",
      sqlNow(),
      c.id,
    );
    return contacts.length;
  });
}

function startDueCampaigns() {
  const due = all<{ id: number }>(
    "SELECT id FROM campaigns WHERE status = 'scheduled' AND scheduled_at <= ?",
    sqlNow(),
  );
  for (const d of due) launchCampaign(d.id);
}

type Sequence = {
  id: number;
  kind: string;
  sender_id: number | null;
  stop_on_reply: number;
  track_opens: number;
  track_clicks: number;
  window_start: number;
  window_end: number;
  send_days: string;
  active: number;
  require_review: number;
  agent_id: number | null;
  timezone: string;
};
type Step = {
  id: number;
  position: number;
  delay_days: number;
  delay_hours: number;
  subject: string;
  format: Format;
  body: string;
  same_thread: number;
  ai_personalize: number;
  ai_instructions: string;
  subject_b: string;
  ab_winner: string;
};

/** A/B subject test: each variant needs this many first emails sent before a winner is picked. */
export const AB_MIN_SENDS = 30;

/**
 * Reply counts for a step's two subject lines. A reply anywhere in the thread counts for the subject the
 * conversation started with.
 */
export function abResults(stepId: number): { A: { sent: number; replied: number }; B: { sent: number; replied: number } } {
  const rows = all<{ variant: string; sent: number; replied: number }>(
    `SELECT m.variant, COUNT(*) AS sent,
       SUM(CASE WHEN e.status = 'replied' OR EXISTS (SELECT 1 FROM messages r WHERE r.enrollment_id = m.enrollment_id AND r.replied_at IS NOT NULL) THEN 1 ELSE 0 END) AS replied
     FROM messages m JOIN enrollments e ON e.id = m.enrollment_id
     WHERE m.step_id = ? AND m.variant IN ('A', 'B') AND m.status = 'sent'
     GROUP BY m.variant`,
    stepId,
  );
  const pick = (v: string) => {
    const r = rows.find((x) => x.variant === v);
    return { sent: r?.sent ?? 0, replied: r?.replied ?? 0 };
  };
  return { A: pick("A"), B: pick("B") };
}

/** Once both subjects have enough sends, keep the one with the higher reply rate (A on a tie). */
function settleAbTest(step: Step): string {
  if (step.ab_winner || !step.subject_b.trim()) return step.ab_winner;
  const r = abResults(step.id);
  if (r.A.sent < AB_MIN_SENDS || r.B.sent < AB_MIN_SENDS) return "";
  const winner = r.B.replied / r.B.sent > r.A.replied / r.A.sent ? "B" : "A";
  run("UPDATE sequence_steps SET ab_winner = ? WHERE id = ?", winner, step.id);
  step.ab_winner = winner;
  return winner;
}

function queueDueEnrollments() {
  const due = all<{
    id: number;
    sequence_id: number;
    contact_id: number;
    next_step: number;
    thread_message_id: string | null;
    thread_subject: string | null;
  }>(
    `SELECT e.* FROM enrollments e JOIN sequences s ON s.id = e.sequence_id
     WHERE e.status = 'active' AND s.active = 1 AND e.next_run_at IS NOT NULL AND e.next_run_at <= ?
       AND NOT EXISTS (SELECT 1 FROM messages WHERE enrollment_id = e.id AND ${UNSENT})
     ORDER BY e.next_run_at LIMIT 500`,
    sqlNow(),
  );
  const seqCache = new Map<number, { seq: Sequence; steps: Step[]; sender: Sender | null }>();
  // While the AI is over its usage limit, AI-written steps wait here (the contact keeps its place) instead of piling
  // up as unwritten drafts: contacts move on only as fast as the AI can write for them.
  const aiLimited = getSetting("ai_limited_until") > sqlNow();
  for (const e of due) {
    let entry = seqCache.get(e.sequence_id);
    if (!entry) {
      const seq = get<Sequence>("SELECT * FROM sequences WHERE id = ?", e.sequence_id)!;
      const steps = all<Step>(
        "SELECT * FROM sequence_steps WHERE sequence_id = ? ORDER BY position, id",
        e.sequence_id,
      );
      entry = { seq, steps, sender: seq.sender_id ? (getSender(seq.sender_id) ?? null) : null };
      seqCache.set(e.sequence_id, entry);
    }
    const { seq, steps, sender } = entry;
    if (!inSendWindow(seq)) continue;
    const step = steps[e.next_step];
    if (!step) {
      run("UPDATE enrollments SET status = 'completed', finished_at = ?, next_run_at = NULL WHERE id = ?", sqlNow(), e.id);
      continue;
    }
    const contact = get<Contact>("SELECT * FROM contacts WHERE id = ?", e.contact_id);
    if (!contact || contact.status !== "subscribed") {
      run("UPDATE enrollments SET status = 'stopped', finished_at = ? WHERE id = ?", sqlNow(), e.id);
      continue;
    }
    // The address already failed the free check (typo, no mail server…): stop here, before the AI spends a request on it.
    if (contact.email_check && UNDELIVERABLE.includes(contact.email_check as CheckResult)) {
      run("UPDATE enrollments SET status = 'stopped', finished_at = ?, next_run_at = NULL WHERE id = ?", sqlNow(), e.id);
      logEvent("address_check", contact.id, null, `Not emailed: ${CHECK_LABEL[contact.email_check as CheckResult]}`);
      continue;
    }
    if (aiLimited && step.ai_personalize) continue;
    const threaded = e.next_step > 0 && !!step.same_thread && !!e.thread_message_id;
    const held = !!step.ai_personalize || !!seq.require_review;
    // A/B subject test: alternate the two subjects until a winner is settled, then use the winner.
    const testing = !threaded && !!step.subject_b.trim();
    const variant = testing ? settleAbTest(step) || (e.id % 2 ? "A" : "B") : "";
    const subject = variant === "B" ? step.subject_b : step.subject;
    tx(() => {
      const msg = createMessage({
        kind: "sequence",
        enrollmentId: e.id,
        stepId: step.id,
        contact,
        sender,
        subject: threaded ? `Re: ${e.thread_subject}` : subject,
        rawSubject: threaded,
        body: step.body,
        format: step.format,
        marketing: seq.kind !== "outreach",
        trackOpens: !!seq.track_opens,
        trackClicks: !!seq.track_clicks,
        inReplyTo: threaded ? e.thread_message_id : null,
        status: held ? (step.ai_personalize ? "ai_pending" : "review") : "queued",
      });
      if (variant) run("UPDATE messages SET variant = ? WHERE id = ?", variant, msg.id);
      const next = steps[e.next_step + 1];
      // The follow-up is scheduled when this email has really been sent (see scheduleNextStep).
      run(
        `UPDATE enrollments SET next_step = next_step + 1, next_run_at = NULL,
           status = CASE WHEN ? THEN status ELSE 'completed' END,
           finished_at = CASE WHEN ? THEN finished_at ELSE ? END,
           thread_message_id = CASE WHEN ? THEN thread_message_id ELSE ? END,
           thread_subject = CASE WHEN ? THEN thread_subject ELSE ? END
         WHERE id = ?`,
        next ? 1 : 0,
        next ? 1 : 0,
        sqlNow(),
        threaded ? 1 : 0,
        msg.messageId,
        threaded ? 1 : 0,
        msg.subject,
        e.id,
      );
    });
  }
}

type QueuedMessage = {
  id: number;
  kind: string;
  campaign_id: number | null;
  enrollment_id: number | null;
  step_id: number | null;
  contact_id: number | null;
  sender_id: number | null;
  to_email: string;
  subject: string;
  html: string | null;
  text: string;
  in_reply_to: string | null;
  message_id: string;
  token: string;
  attempts: number;
  error: string | null;
};

export function capacity(s: Sender): number {
  const now = Date.now();
  const day = get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND sent_at >= ?",
    s.id,
    sqlNow(new Date(now - 24 * 3600_000)),
  )!.n;
  const minute = get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND sent_at >= ?",
    s.id,
    sqlNow(new Date(now - 60_000)),
  )!.n;
  return Math.max(0, Math.min(effectiveDailyLimit(s) - day, s.per_minute - minute));
}

/** The mail server couldn't be reached at all (no internet, DNS down, connection dropped), as opposed to it refusing the email. */
export function isNetworkError(err: unknown): boolean {
  const e = err as { code?: string; responseCode?: number; message?: string };
  if (e.responseCode) return false; // the server answered: not a connection problem
  const code = e.code ?? "";
  if (["EDNS", "ECONNECTION", "ETIMEDOUT", "ESOCKET", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN"].includes(code)) return true;
  return /getaddrinfo|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|socket hang up|Greeting never received|Connection (timeout|closed)/i.test(e.message ?? "");
}

function isHardBounce(err: unknown): boolean {
  const e = err as { responseCode?: number; response?: string; message?: string };
  const code = e.responseCode ?? 0;
  const text = `${e.response ?? ""} ${e.message ?? ""}`.toLowerCase();
  return (
    code >= 550 &&
    code <= 553 &&
    /(user unknown|no such user|does not exist|recipient.*(rejected|invalid|not found)|mailbox unavailable|address rejected|5\.1\.1)/.test(text)
  );
}

/** Minutes between two sequence emails from the same mailbox: a random gap in this range, so sends look human. */
export function outreachGap(): { min: number; max: number } {
  const min = Math.max(0, Math.min(120, Number(getSetting("outreach_gap_min", "3")) || 0));
  const max = Math.max(min, Math.min(180, Number(getSetting("outreach_gap_max", "8")) || 0));
  return { min, max };
}

/** The gap for one email: fixed per email (from its id), so it doesn't change between worker ticks. */
function gapMinutes(messageId: number, g: { min: number; max: number }): number {
  const r = ((messageId * 2654435761) >>> 0) / 4294967296;
  return g.min + r * (g.max - g.min);
}

async function processQueue() {
  const senders = activeSenders().filter((s) => !s.last_error?.startsWith("AUTH:") && !s.paused_reason);
  const gap = outreachGap();
  const lastSeq = new Map<number, number>();
  const lastSeqSent = (senderId: number): number => {
    if (!lastSeq.has(senderId)) {
      const at = get<{ at: string | null }>("SELECT MAX(sent_at) AS at FROM messages WHERE sender_id = ? AND kind = 'sequence'", senderId)?.at;
      lastSeq.set(senderId, at ? new Date(at.replace(" ", "T") + "Z").getTime() : 0);
    }
    return lastSeq.get(senderId)!;
  };
  // Sequence emails from one mailbox go out one at a time with a few minutes between them, not in a burst.
  const gapOk = (s: Sender, m: { id: number; kind: string }) =>
    m.kind !== "sequence" || gap.max === 0 || Date.now() - lastSeqSent(s.id) >= gapMinutes(m.id, gap) * 60_000;
  const cap = new Map<number, number>(senders.map((s) => [s.id, capacity(s)]));
  const totalCap = [...cap.values()].reduce((a, b) => a + b, 0);
  if (!totalCap) return;

  const windows = new Map<number, WindowSpec | null>();
  const queued = all<QueuedMessage>(
    "SELECT * FROM messages WHERE status = 'queued' AND scheduled_at <= ? ORDER BY scheduled_at, id LIMIT ?",
    sqlNow(),
    Math.max(totalCap * 3, 20),
  );

  for (const m of queued) {
    // Do-not-contact list, then suppression and sequence checks: all at send time, not queue time.
    if (m.kind !== "test" && m.contact_id) {
      const block = blockedBy(m.to_email);
      if (block) {
        run("UPDATE messages SET status = 'skipped', error = ? WHERE id = ?", `On your do-not-contact list (${block.value})`, m.id);
        if (m.enrollment_id)
          run("UPDATE enrollments SET status = 'stopped', finished_at = ?, next_run_at = NULL WHERE id = ? AND status = 'active'", sqlNow(), m.enrollment_id);
        continue;
      }
    }
    if (m.kind !== "test" && m.contact_id) {
      const c = get<{ status: string }>("SELECT status FROM contacts WHERE id = ?", m.contact_id);
      if (!c || c.status !== "subscribed") {
        run("UPDATE messages SET status = 'skipped', error = ? WHERE id = ?", `Contact ${c?.status ?? "deleted"}`, m.id);
        continue;
      }
    }
    // Last guard: a sequence email that still has a fill-in blank ("[one specific detail…]") goes back to Review.
    if (m.kind === "sequence") {
      const blank = findBlank(m.subject, m.text);
      if (blank) {
        run(
          "UPDATE messages SET status = 'review', review_note = ? WHERE id = ?",
          `Not sent: it still has a blank to fill in, ${blank}. Edit it or rewrite it with AI, then approve.`,
          m.id,
        );
        continue;
      }
    }
    if (m.enrollment_id) {
      const e = get<{ status: string; sequence_id: number }>("SELECT status, sequence_id FROM enrollments WHERE id = ?", m.enrollment_id);
      if (!e || !["active", "completed"].includes(e.status)) {
        run("UPDATE messages SET status = 'skipped', error = ? WHERE id = ?", `Sequence ${e?.status ?? "removed"}`, m.id);
        continue;
      }
      // Sequence emails only go out inside the sequence's sending window, including ones approved in Review at night.
      let w = windows.get(e.sequence_id);
      if (w === undefined) {
        w = get<WindowSpec>("SELECT send_days, window_start, window_end, timezone FROM sequences WHERE id = ?", e.sequence_id) ?? null;
        windows.set(e.sequence_id, w);
      }
      if (w && !inSendWindow(w)) {
        const at = nextSendWindow(w);
        run("UPDATE messages SET scheduled_at = ? WHERE id = ?", sqlNow(at ?? new Date(Date.now() + 24 * 3600_000)), m.id);
        continue;
      }
      const wait = followUpWait({ id: m.id, enrollment_id: m.enrollment_id, step_id: m.step_id });
      if (wait) {
        run("UPDATE messages SET scheduled_at = ? WHERE id = ?", sqlNow(wait), m.id);
        continue;
      }
    }
    // Skip addresses that can't receive email (no such domain, no mail server, malformed). Costs no sending quota.
    if (m.contact_id && (m.kind === "campaign" || m.kind === "sequence")) {
      const chk = await checkAddress(m.to_email);
      if (UNDELIVERABLE.includes(chk.result)) {
        run("UPDATE messages SET status = 'skipped', error = ? WHERE id = ?", `${CHECK_LABEL[chk.result]}${chk.detail ? ` (${chk.detail})` : ""}`, m.id);
        run("UPDATE contacts SET email_check = ?, email_checked_at = ? WHERE id = ?", chk.result, sqlNow(), m.contact_id);
        if (m.enrollment_id)
          run("UPDATE enrollments SET status = 'stopped', finished_at = ?, next_run_at = NULL WHERE id = ? AND status = 'active'", sqlNow(), m.enrollment_id);
        continue;
      }
    }

    let sender: Sender | undefined;
    if (m.sender_id) {
      if ((cap.get(m.sender_id) ?? 0) > 0) sender = senders.find((s) => s.id === m.sender_id && gapOk(s, m));
    } else {
      sender = senders.filter((s) => (cap.get(s.id) ?? 0) > 0 && gapOk(s, m)).sort((a, b) => cap.get(b.id)! - cap.get(a.id)!)[0];
    }
    if (!sender) continue;

    const claimed = run(
      "UPDATE messages SET status = 'sending', attempts = attempts + 1, sender_id = ? WHERE id = ? AND status = 'queued'",
      sender.id,
      m.id,
    );
    if (!claimed.changes) continue;
    cap.set(sender.id, (cap.get(sender.id) ?? 1) - 1);

    let messageId = m.message_id;
    if (messageId.endsWith("@mailroom.local>")) {
      messageId = makeMessageId(sender.from_email, m.token);
      run("UPDATE messages SET message_id = ? WHERE id = ?", messageId, m.id);
    }

    const unsub = m.contact_id
      ? get<{ unsub_token: string }>("SELECT unsub_token FROM contacts WHERE id = ?", m.contact_id)
      : undefined;

    try {
      await sendMail(sender, {
        to: m.to_email,
        subject: m.subject,
        html: m.html,
        text: m.text,
        messageId,
        inReplyTo: m.in_reply_to,
        listUnsubscribeUrl: unsub && m.kind !== "test" && linksArePublic() ? `${baseUrl()}/u/${unsub.unsub_token}?m=${m.token}` : undefined,
        listUnsubscribeMailto: !!unsub && m.kind !== "test",
      });
      run("UPDATE messages SET status = 'sent', sent_at = ?, error = NULL WHERE id = ?", sqlNow(), m.id);
      if (m.enrollment_id) scheduleNextStep(m.enrollment_id);
      if (m.kind === "sequence") lastSeq.set(sender.id, Date.now());
      if (sender.last_error) run("UPDATE senders SET last_error = NULL WHERE id = ?", sender.id);
      if (m.contact_id) logEvent("sent", m.contact_id, m.id, m.subject);
      if (m.contact_id && m.kind === "sequence") advanceStage(m.contact_id, "contacted");
    } catch (err) {
      const e = err as { code?: string; message?: string };
      const msg = (e.message ?? String(err)).slice(0, 400);
      if (e.code === "EAUTH") {
        run("UPDATE senders SET last_error = ? WHERE id = ?", "AUTH: " + msg, sender.id);
        run("UPDATE messages SET status = 'queued', error = ?, attempts = attempts - 1 WHERE id = ?", msg, m.id);
        cap.set(sender.id, 0);
        continue;
      }
      // No internet (or the mail server can't be reached for a moment): nothing is wrong with the email itself.
      // It waits and goes out once the connection is back, without using up its 3 tries. The account is only
      // marked as having a problem after 30 minutes of this.
      if (isNetworkError(err)) {
        const since = /^Waiting for internet since (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(m.error ?? "")?.[1] ?? sqlNow();
        run(
          "UPDATE messages SET status = 'queued', attempts = attempts - 1, error = ?, scheduled_at = ? WHERE id = ?",
          `Waiting for internet since ${since} UTC (${msg.slice(0, 200)})`,
          sqlNow(new Date(Date.now() + 5 * 60_000)),
          m.id,
        );
        if (since <= sqlNow(new Date(Date.now() - 30 * 60_000)))
          run("UPDATE senders SET last_error = ? WHERE id = ?", `Can't reach ${sender.smtp_host} to send (no internet?) since ${since} UTC: ${msg.slice(0, 200)}`, sender.id);
        cap.set(sender.id, 0); // the rest wait too: no point trying every email while offline
        continue;
      }
      if (isHardBounce(err)) {
        run("UPDATE messages SET status = 'failed', error = ?, bounced_at = ? WHERE id = ?", msg, sqlNow(), m.id);
        if (m.contact_id) suppress(m.contact_id, "bounced", msg);
        continue;
      }
      if (m.attempts + 1 >= 3) {
        run("UPDATE messages SET status = 'failed', error = ? WHERE id = ?", msg, m.id);
      } else {
        run(
          "UPDATE messages SET status = 'queued', error = ?, scheduled_at = ? WHERE id = ?",
          msg,
          sqlNow(new Date(Date.now() + 10 * 60_000)),
          m.id,
        );
      }
      run("UPDATE senders SET last_error = ? WHERE id = ?", msg, sender.id);
    }
  }
}

/** Bounce guard: the share of bounces at which a sending account is paused, and how much sending it takes to judge. */
export const BOUNCE_PAUSE = { pct: 5, minSent: 30, days: 14 };

/** Bounce rate of one sending account over the last 14 days (or since it was last resumed, if later). */
export function bounceRate(senderId: number): { sent: number; bounced: number; pct: number; sinceResume: boolean } {
  const resumed = getSetting(`bounce_resumed_${senderId}`);
  const window = sqlNow(new Date(Date.now() - BOUNCE_PAUSE.days * 86400_000));
  const since = resumed && resumed > window ? resumed : window;
  const r = get<{ sent: number; bounced: number }>(
    `SELECT COUNT(*) AS sent, SUM(CASE WHEN bounced_at IS NOT NULL THEN 1 ELSE 0 END) AS bounced
     FROM messages WHERE sender_id = ? AND sent_at >= ? AND kind != 'test'`,
    senderId,
    since,
  )!;
  const bounced = r.bounced ?? 0;
  return { sent: r.sent, bounced, pct: r.sent ? (bounced / r.sent) * 100 : 0, sinceResume: since !== window };
}

/**
 * Pauses a sending account whose bounce rate is too high: mailbox providers start sending everything from a domain
 * to spam once bounces pass a few percent. Replies are still checked while paused; the user resumes it by hand.
 */
function bounceGuard() {
  for (const s of activeSenders()) {
    if (s.paused_reason) continue;
    const r = bounceRate(s.id);
    if (r.sent >= BOUNCE_PAUSE.minSent && r.pct >= BOUNCE_PAUSE.pct) {
      run(
        "UPDATE senders SET paused_reason = ? WHERE id = ?",
        `${r.bounced} of the last ${r.sent} emails bounced (${r.pct.toFixed(1)}%). Over ${BOUNCE_PAUSE.pct}% hurts your domain, so Mailroom paused this account.`,
        s.id,
      );
      console.warn(`[mailroom] paused ${s.from_email}: bounce rate ${r.pct.toFixed(1)}%`);
    }
  }
}

function finishCampaigns() {
  run(
    `UPDATE campaigns SET status = 'sent', finished_at = ?
     WHERE status = 'sending' AND NOT EXISTS (
       SELECT 1 FROM messages m WHERE m.campaign_id = campaigns.id AND m.status IN ('queued', 'sending'))`,
    sqlNow(),
  );
}

const state = globalThis as unknown as {
  __mailroomWorker?: { timer: NodeJS.Timeout; running: boolean; lastTick?: string; lastInbox?: number; lastAi?: number; aiBusy?: boolean; lastError?: string; lastBackup?: number; lastAlt?: number; altBusy?: boolean; tgBusy?: boolean; lastLeads?: number; lastCheck?: number; checkBusy?: boolean };
};

/**
 * Checks the addresses of contacts who are next in a sequence, a few at a time in the background, so a typo or a
 * dead domain is caught before the AI writes for them and before anything is sent.
 */
export async function checkUpcomingAddresses(limit = 15): Promise<number> {
  const rows = all<{ id: number }>(
    `SELECT DISTINCT c.id FROM contacts c JOIN enrollments e ON e.contact_id = c.id
     WHERE e.status = 'active' AND c.status = 'subscribed' AND (c.email_check = '' OR c.email_checked_at < datetime('now', '-30 days'))
     ORDER BY e.next_run_at LIMIT ?`,
    limit,
  );
  for (const r of rows) await checkContact(r.id);
  return rows.length;
}

export async function tick(): Promise<void> {
  const w = state.__mailroomWorker;
  if (w?.running) return;
  if (w) w.running = true;
  try {
    // Crashed mid-send last time? Put those back.
    run(
      "UPDATE messages SET status = 'queued' WHERE status = 'sending' AND scheduled_at < ?",
      sqlNow(new Date(Date.now() - 5 * 60_000)),
    );
    if (getSetting("paused") !== "1") {
      startDueCampaigns();
      queueDueEnrollments();
      bounceGuard();
      await processQueue();
      finishCampaigns();
    }
    // AI work (personalised drafts, reply triage, agents) runs in its own background lane so it never holds up sending.
    if (w && !w.aiBusy && Date.now() - (w.lastAi ?? 0) > 20_000) {
      w.lastAi = Date.now();
      w.aiBusy = true;
      void (async () => {
        try {
          const jobs = await import("./ai/jobs");
          const agents = await import("./ai/agents");
          await jobs.processAiPending(5).catch((e) => console.error("[mailroom] AI drafts", e));
          await jobs.triageReplies().catch((e) => console.error("[mailroom] AI replies", e));
          await agents.runDueAgents().catch((e) => console.error("[mailroom] agents", e));
        } finally {
          w.aiBusy = false;
        }
      })();
    }
    if (w && Date.now() - (w.lastInbox ?? 0) > 5 * 60_000) {
      w.lastInbox = Date.now();
      await checkInboxes();
    }
    // Telegram: button taps from your phone, and new Review emails and replies to it (only when a bot token is saved).
    if (w && !w.tgBusy) {
      w.tgBusy = true;
      void import("./telegram")
        .then((t) => t.pollTelegram())
        .catch((e) => console.error("[mailroom] telegram", e))
        .finally(() => (w.tgBusy = false));
    }
    // After a bounce, look on the company's website for another address (one contact a minute, in the background).
    if (w && !w.altBusy && Date.now() - (w.lastAlt ?? 0) > 60_000) {
      w.lastAlt = Date.now();
      w.altBusy = true;
      void import("./altemail")
        .then((a) => a.findAltForBounced())
        .catch((e) => console.error("[mailroom] address finder", e))
        .finally(() => (w.altBusy = false));
    }
    // New leads from the lead system's sheet or a folder (hourly; see lib/leadsync.ts).
    if (w && Date.now() - (w.lastLeads ?? 0) > 5 * 60_000) {
      w.lastLeads = Date.now();
      void import("./leadsync").then((l) => l.hourlyLeadSync()).catch((e) => console.error("[mailroom] lead import", e));
    }
    // Address checks for contacts coming up in a sequence (every 5 minutes, a few at a time).
    if (w && !w.checkBusy && Date.now() - (w.lastCheck ?? 0) > 5 * 60_000) {
      w.lastCheck = Date.now();
      w.checkBusy = true;
      void checkUpcomingAddresses()
        .catch((e) => console.error("[mailroom] address check", e))
        .finally(() => (w.checkBusy = false));
    }
    // Daily database backup (looked at hourly; see lib/backup.ts).
    if (w && Date.now() - (w.lastBackup ?? 0) > 3600_000) {
      w.lastBackup = Date.now();
      await import("./backup").then((b) => b.dailyBackup()).catch((e) => console.error("[mailroom] backup", e));
    }
    if (w) w.lastError = undefined;
  } catch (e) {
    console.error("[mailroom] tick failed", e);
    if (w) w.lastError = String((e as Error).message ?? e);
  } finally {
    if (w) {
      w.running = false;
      w.lastTick = new Date().toISOString();
    }
  }
}

export function startWorker() {
  if (state.__mailroomWorker) return;
  const timer = setInterval(() => void tick(), 15_000);
  timer.unref?.();
  state.__mailroomWorker = { timer, running: false };
  console.log("[mailroom] sending worker started (every 15s)");
  setTimeout(() => void tick(), 3_000);
}

export function workerStatus() {
  const w = state.__mailroomWorker;
  return { running: !!w, lastTick: w?.lastTick ?? null, lastError: w?.lastError ?? null };
}
