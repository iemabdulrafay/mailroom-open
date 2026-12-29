import "server-only";
import { sendingStatus } from "../status";
import { all, get, getSetting, hoursAgo, run, setSetting, sqlNow, tx } from "../db";
import {
  addTag,
  addToList,
  EMAIL_RE,
  logEvent,
  normalizeEmail,
  parseFields,
  tagsOf,
  upsertContact,
  type Contact,
} from "../contacts";
import { createMessage, messageMeta, rerenderMessage, tick, workerStatus } from "../engine";
import { getSender } from "../mailer";
import { approveOne, blankIn, rejectOne } from "../review-core";
import { scoreEmail } from "../quality";
import { dueFollowUps } from "../followups";
import { addBlock, blockedBy, blockedContactCount, listBlocks, normalizeBlock, validBlock } from "../blocklist";
import { buildReport, type Bucket } from "../report";
import { STAGE_IDS, stageLabel, type StageId } from "../stages";
import { cachedSiteCheck, contactSite, siteCheckFor, siteProblems } from "../sitecheck";
import { nextSendWindow, upcomingHolidays } from "../schedule";
import { APP_VERSION } from "../version";

/**
 * The tools Claude can use through the Mailroom MCP connector. Each one does what a button in the app does, with
 * the same rules: nothing is sent without approval, approving needs the user's OK in the chat, and passwords or
 * API keys are never readable here.
 */

type Json = Record<string, unknown>;
type Schema = { type: "object"; properties: Record<string, unknown>; required?: string[] };
export type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Schema;
  /** MCP hints for the client: read-only tools need no confirmation, destructive ones should get one. */
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (args: Json) => Promise<unknown> | unknown;
};

export class ToolError extends Error {}
const fail = (msg: string): never => {
  throw new ToolError(msg);
};

// ---------- small helpers ----------

const num = (v: unknown, name: string): number => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) fail(`${name} must be a whole number`);
  return n as number;
};
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v == null ? fallback : String(v));
const ids = (v: unknown, name = "ids"): number[] => {
  const list = Array.isArray(v) ? v : v == null ? [] : [v];
  if (!list.length) fail(`Give at least one id in ${name}`);
  if (list.length > 100) fail("At most 100 at a time");
  return [...new Set(list.map((x) => num(x, name)))];
};
const limitOf = (v: unknown, def: number, max: number) => Math.min(max, Math.max(1, Number(v) || def));

/** A contact by id, email address, or an exact company name that matches only one contact. */
function contactOf(ref: unknown): Contact {
  const s = str(ref).trim();
  if (!s) fail("Say which contact: its id, email address or company name");
  let c: Contact | undefined;
  if (/^\d+$/.test(s)) c = get<Contact>("SELECT * FROM contacts WHERE id = ?", Number(s));
  else if (s.includes("@")) c = get<Contact>("SELECT * FROM contacts WHERE email = ?", normalizeEmail(s));
  else {
    const found = all<Contact>("SELECT * FROM contacts WHERE company = ? COLLATE NOCASE LIMIT 3", s);
    if (found.length > 1) fail(`More than one contact is called "${s}": use the email address or id (find_contacts lists them)`);
    c = found[0];
  }
  return c ?? fail(`No contact matches "${s}". find_contacts searches by name, company or email.`);
}

function contactCard(c: Contact) {
  return {
    id: c.id,
    email: c.email,
    name: [c.first_name, c.last_name].filter(Boolean).join(" ") || null,
    company: c.company || null,
    status: c.status,
    deal_stage: c.stage ? stageLabel(c.stage) : "Not on the Deals board",
  };
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function dayPlus(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Plain-language rights, set in Settings → Claude. */
export function mcpRights() {
  return {
    approve: getSetting("mcp_can_approve", "1") === "1",
    sendReplies: getSetting("mcp_can_send_replies", "1") === "1",
  };
}

const CONFIRM_RULE =
  "Only call this after showing the user what will happen and getting a clear yes in this conversation; then pass user_confirmed: true.";

// ---------- review ----------

type ReviewRow = {
  id: number;
  to_email: string;
  subject: string;
  text: string;
  meta: string;
  status: string;
  step_id: number | null;
  created_at: string;
  scheduled_at: string;
  sent_at: string | null;
  error: string | null;
  review_note: string | null;
  kind: string;
  contact_id: number | null;
  first_name: string | null;
  company: string | null;
  seq_name: string | null;
  steps_before: number | null;
};

const REVIEW_SQL = `SELECT m.id, m.to_email, m.subject, m.text, m.meta, m.status, m.step_id, m.created_at, m.scheduled_at, m.sent_at,
    m.error, m.review_note, m.kind, m.contact_id, c.first_name, c.company, q.name AS seq_name,
    (SELECT COUNT(*) FROM sequence_steps x WHERE x.sequence_id = st.sequence_id AND x.position < st.position) AS steps_before
  FROM messages m
  LEFT JOIN contacts c ON c.id = m.contact_id
  LEFT JOIN sequence_steps st ON st.id = m.step_id
  LEFT JOIN sequences q ON q.id = st.sequence_id`;

function quality(r: ReviewRow, sameSubject = 0) {
  const meta = messageMeta(r.meta);
  return scoreEmail({
    subject: r.subject,
    body: meta?.srcBody ?? r.text,
    format: meta?.format ?? "text",
    firstEmail: r.step_id ? r.steps_before === 0 : !meta?.rawSubject,
    threaded: !!meta?.rawSubject,
    sameSubject,
    firstName: r.first_name ?? "",
    company: r.company ?? "",
  });
}

function researchOf(r: ReviewRow) {
  const rs = messageMeta(r.meta)?.research;
  if (!rs) return null;
  return {
    website: rs.site,
    quote_used: rs.evidence || null,
    quote_found_on_site: rs.evidenceFound,
    website_problems_measured: rs.findings ?? [],
    greeted_name_not_confirmed: rs.unconfirmedName || null,
  };
}

function reviewSummary(r: ReviewRow, sameSubject: number) {
  const q = quality(r, sameSubject);
  return {
    id: r.id,
    to: r.to_email,
    company: r.company || null,
    sequence: r.seq_name ? `${r.seq_name} · email ${(r.steps_before ?? 0) + 1}` : r.kind,
    subject: r.subject,
    quality: `${q.score}/100 (${q.grade})`,
    things_to_check: q.issues.map((i) => i.text),
    blank_to_fill: blankIn(r.id),
    written_at: r.created_at,
    preview: r.text.slice(0, 280),
  };
}

// ---------- tools ----------

export const TOOLS: Tool[] = [
  {
    name: "get_overview",
    title: "Mailroom overview",
    description:
      "What needs attention in Mailroom right now: emails waiting in Review, new replies, follow-ups due, what is queued, sending accounts and whether sending is paused. Start here.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run() {
      const n = (sql: string, ...p: (string | number)[]) => get<{ n: number }>(sql, ...p)!.n;
      const senders = all<{ id: number; from_email: string; daily_limit: number; active: number; paused_reason: string; last_error: string | null }>(
        "SELECT id, from_email, daily_limit, active, paused_reason, last_error FROM senders ORDER BY id",
      ).map((s) => ({
        email: s.from_email,
        sent_last_24h: n("SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND sent_at >= ?", s.id, hoursAgo(24)),
        daily_limit: s.daily_limit,
        state: !s.active ? "switched off" : s.paused_reason ? `paused: ${s.paused_reason}` : "active",
        last_problem: s.last_error || null,
      }));
      const seqs = all<{ send_days: string; window_start: number; window_end: number; timezone: string }>(
        "SELECT s.send_days, s.window_start, s.window_end, s.timezone FROM sequences s WHERE s.active = 1 AND EXISTS (SELECT 1 FROM enrollments e WHERE e.sequence_id = s.id AND e.status = 'active')",
      );
      const next = seqs.map((s) => nextSendWindow(s)).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
      const w = workerStatus();
      const st = sendingStatus();
      return {
        mailroom_version: APP_VERSION,
        is_sending: st.sending,
        why: st.headline,
        blockers: st.blockers.map((b) => ({ kind: b.tone === "stop" ? "blocks sending" : b.tone === "wait" ? "waiting, sorts itself out" : "for the user", what: b.title, detail: b.detail, fix_in: b.link ?? null })),
        sending_paused: getSetting("paused") === "1",
        worker: w.running ? "running" : "not running",
        waiting_in_review: n("SELECT COUNT(*) AS n FROM messages WHERE status = 'review'"),
        being_written_by_ai: n("SELECT COUNT(*) AS n FROM messages WHERE status = 'ai_pending'"),
        queued_to_send: n("SELECT COUNT(*) AS n FROM messages WHERE status = 'queued'"),
        sent_today: n("SELECT COUNT(*) AS n FROM messages WHERE sent_at >= ?", hoursAgo(24)),
        sent_last_7_days: n("SELECT COUNT(*) AS n FROM messages WHERE sent_at >= ?", hoursAgo(24 * 7)),
        new_replies: n("SELECT COUNT(*) AS n FROM replies WHERE status = 'new'"),
        follow_ups_due: dueFollowUps().length,
        next_sending_window_utc: next ? next.toISOString() : null,
        next_days_off: upcomingHolidays(3, getSetting("default_timezone")),
        sending_accounts: senders,
        lists: all("SELECT l.id, l.name, (SELECT COUNT(*) FROM list_members m WHERE m.list_id = l.id) AS contacts FROM lists l ORDER BY l.name"),
      };
    },
  },
  {
    name: "list_review_emails",
    title: "Emails waiting in Review",
    description:
      "Lists the emails waiting for the user's OK, with quality score, things to check and a preview. Nothing in Review is sent until approved.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", description: "How many (default 20, max 100)" } } },
    annotations: { readOnlyHint: true },
    run(a) {
      const rows = all<ReviewRow>(`${REVIEW_SQL} WHERE m.status = 'review' ORDER BY m.id LIMIT ?`, limitOf(a.limit, 20, 100));
      const subjects = new Map<string, number>();
      for (const r of rows) subjects.set(r.subject.trim().toLowerCase(), (subjects.get(r.subject.trim().toLowerCase()) ?? 0) + 1);
      const total = get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE status = 'review'")!.n;
      return { waiting: total, emails: rows.map((r) => reviewSummary(r, (subjects.get(r.subject.trim().toLowerCase()) ?? 1) - 1)) };
    },
  },
  {
    name: "get_email",
    title: "Read one email",
    description:
      "The full text of one email (waiting, queued or sent), exactly as the recipient gets it, with who it is to, its status, the website facts the AI used and the quality check.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    annotations: { readOnlyHint: true },
    run(a) {
      const r = get<ReviewRow>(`${REVIEW_SQL} WHERE m.id = ?`, num(a.id, "id")) ?? fail("No email with that id");
      const q = quality(r);
      return {
        id: r.id,
        status: r.status,
        to: r.to_email,
        contact: r.contact_id ? contactCard(get<Contact>("SELECT * FROM contacts WHERE id = ?", r.contact_id)!) : null,
        sequence: r.seq_name ? `${r.seq_name} · email ${(r.steps_before ?? 0) + 1}` : r.kind,
        subject: r.subject,
        text_they_receive: r.text,
        quality: `${q.score}/100 (${q.grade})`,
        things_to_check: q.issues.map((i) => i.text),
        blank_to_fill: blankIn(r.id),
        website_research: researchOf(r),
        note: r.review_note,
        error: r.error,
        scheduled_at_utc: r.status === "queued" ? r.scheduled_at : null,
        sent_at_utc: r.sent_at,
      };
    },
  },
  {
    name: "approve_emails",
    title: "Approve emails in Review",
    description: `Approves emails waiting in Review. Approved emails go out one by one inside the sending window, a few minutes apart. ${CONFIRM_RULE} Emails that still have a [ ... ] blank are left in Review.`,
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "integer" }, description: "Email ids from list_review_emails" },
        user_confirmed: { type: "boolean", description: "true only if the user said yes to approving these exact emails" },
      },
      required: ["ids", "user_confirmed"],
    },
    annotations: { destructiveHint: true, idempotentHint: true },
    run(a) {
      if (!mcpRights().approve) fail("Approving from Claude is switched off in Mailroom (Settings → Claude). The user can approve in the app or on Telegram.");
      if (a.user_confirmed !== true) fail("Not approved: first show the user these emails and ask them to confirm, then call again with user_confirmed: true.");
      const out = { approved: [] as number[], left_because_of_blank: [] as number[], not_waiting: [] as number[] };
      tx(() => {
        for (const id of ids(a.ids)) {
          const r = approveOne(id);
          if (r === "ok") {
            out.approved.push(id);
            logEvent("approved", get<{ contact_id: number | null }>("SELECT contact_id FROM messages WHERE id = ?", id)?.contact_id ?? null, id, "Approved through Claude");
          } else (r === "blank" ? out.left_because_of_blank : out.not_waiting).push(id);
        }
      });
      if (out.approved.length) void tick();
      return { ...out, note: out.approved.length ? "Queued: they go out inside the sending window, a few minutes apart." : undefined };
    },
  },
  {
    name: "reject_emails",
    title: "Reject emails in Review",
    description:
      "Rejects emails waiting in Review. The email is not sent and the contact gets no more emails from that sequence. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "integer" } }, reason: { type: "string", description: "Why, for the activity log" } },
      required: ["ids"],
    },
    annotations: { destructiveHint: true },
    run(a) {
      const why = str(a.reason).trim().slice(0, 200) || "Rejected through Claude";
      const done: number[] = [];
      const gone: number[] = [];
      for (const id of ids(a.ids)) (rejectOne(id, why) ? done : gone).push(id);
      return { rejected: done, not_waiting: gone };
    },
  },
  {
    name: "edit_review_email",
    title: "Edit an email in Review",
    description:
      "Replaces the subject and/or body of an email waiting in Review (it stays in Review for the user to approve). Write plain text; {{first_name}}-style merge tags work. Never invent facts about the recipient.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, subject: { type: "string" }, body: { type: "string" } },
      required: ["id"],
    },
    annotations: { idempotentHint: true },
    run(a) {
      const id = num(a.id, "id");
      const m = get<{ meta: string }>("SELECT meta FROM messages WHERE id = ? AND status = 'review'", id) ?? fail("That email is not waiting in Review");
      const meta = messageMeta(m.meta) ?? fail("This email can't be edited here");
      const subject = a.subject == null ? meta.srcSubject : str(a.subject).trim();
      const body = a.body == null ? meta.srcBody : str(a.body).replace(/\r\n/g, "\n");
      if (!body.trim()) fail("The body can't be empty");
      if (!subject && !meta.rawSubject) fail("The subject can't be empty");
      rerenderMessage(id, subject, body);
      const r = get<ReviewRow>(`${REVIEW_SQL} WHERE m.id = ?`, id)!;
      return { saved: true, still_in_review: true, ...reviewSummary(r, 0), text_they_receive: r.text };
    },
  },
  {
    name: "rewrite_with_ai",
    title: "Have Mailroom's AI write it again",
    description:
      "Sends an email in Review back to Mailroom's own AI writer for a fresh personalised version (it reads the contact's website again). The new version shows up in Review in a minute or two.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    annotations: {},
    run(a) {
      const id = num(a.id, "id");
      const m = get<{ meta: string; step_id: number | null }>("SELECT meta, step_id FROM messages WHERE id = ? AND status = 'review'", id) ?? fail("That email is not waiting in Review");
      const meta = messageMeta(m.meta);
      if (!meta || !m.step_id) fail("Only sequence emails can be rewritten by Mailroom's AI. Use edit_review_email instead.");
      const step = get<{ subject: string; body: string }>("SELECT subject, body FROM sequence_steps WHERE id = ?", m.step_id!);
      if (step) rerenderMessage(id, meta!.rawSubject ? meta!.srcSubject : step.subject, step.body, { aiWritten: false, aiAttempts: 0, aiRetryAt: undefined });
      run("UPDATE messages SET status = 'ai_pending', review_note = NULL WHERE id = ?", id);
      void tick();
      return { sent_to_ai: true, note: "Check list_review_emails again in a minute or two." };
    },
  },

  // ---------- replies ----------
  {
    name: "list_replies",
    title: "Replies from leads",
    description:
      "Replies people sent to our emails, with Mailroom's AI label (interested, question, not_now, not_interested, unsubscribe, ...), a one-line summary and a drafted answer.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["new", "handled", "all"], description: "Default new" },
        days: { type: "integer", description: "Only the last N days (default 30)" },
        limit: { type: "integer" },
      },
    },
    annotations: { readOnlyHint: true },
    run(a) {
      const status = ["new", "handled", "all"].includes(str(a.status)) ? str(a.status) : "new";
      const rows = all<{ id: number; from_email: string; subject: string; body: string; received_at: string; label: string; summary: string; draft: string; status: string; contact_id: number | null; company: string | null }>(
        `SELECT r.id, r.from_email, r.subject, r.body, r.received_at, r.label, r.summary, r.draft, r.status, r.contact_id, c.company
         FROM replies r LEFT JOIN contacts c ON c.id = r.contact_id
         WHERE r.received_at >= ? ${status === "all" ? "" : "AND r.status = ?"} ORDER BY r.id DESC LIMIT ?`,
        ...([hoursAgo(24 * limitOf(a.days, 30, 3650)), ...(status === "all" ? [] : [status]), limitOf(a.limit, 20, 100)] as (string | number)[]),
      );
      return rows.map((r) => ({
        reply_id: r.id,
        from: r.from_email,
        company: r.company,
        contact_id: r.contact_id,
        received_utc: r.received_at,
        subject: r.subject,
        label: r.label || "not read by AI yet",
        summary: r.summary,
        their_message: r.body.slice(0, 3000),
        drafted_answer: r.draft,
        status: r.status,
      }));
    },
  },
  {
    name: "save_reply_draft",
    title: "Save an answer as a draft",
    description: "Saves an answer to a reply as a draft in Mailroom's Inbox (not sent). The user can send it from the app.",
    inputSchema: { type: "object", properties: { reply_id: { type: "integer" }, text: { type: "string" } }, required: ["reply_id", "text"] },
    annotations: { idempotentHint: true },
    run(a) {
      const id = num(a.reply_id, "reply_id");
      if (!get("SELECT 1 FROM replies WHERE id = ?", id)) fail("No reply with that id");
      run("UPDATE replies SET draft = ? WHERE id = ?", str(a.text).replace(/\r\n/g, "\n"), id);
      return { saved: true };
    },
  },
  {
    name: "send_reply",
    title: "Send an answer to a reply",
    description: `Sends an answer to someone who replied, in the same email thread, from the mailbox they wrote to. This really emails them. ${CONFIRM_RULE}`,
    inputSchema: {
      type: "object",
      properties: { reply_id: { type: "integer" }, text: { type: "string" }, user_confirmed: { type: "boolean" } },
      required: ["reply_id", "text", "user_confirmed"],
    },
    annotations: { destructiveHint: true, openWorldHint: true },
    run(a) {
      if (!mcpRights().sendReplies) fail("Sending answers from Claude is switched off in Mailroom (Settings → Claude). Save it as a draft instead.");
      if (a.user_confirmed !== true) fail("Not sent: show the user the exact answer, get a clear yes, then call again with user_confirmed: true.");
      const id = num(a.reply_id, "reply_id");
      const text = str(a.text).replace(/\r\n/g, "\n").trim();
      if (!text) fail("Write the answer first");
      const r = get<{ message_id: number | null; contact_id: number | null; sender_id: number | null; subject: string; rfc_message_id: string | null }>(
        "SELECT message_id, contact_id, sender_id, subject, rfc_message_id FROM replies WHERE id = ?",
        id,
      ) ?? fail("No reply with that id");
      const contact = r.contact_id ? get<Contact>("SELECT * FROM contacts WHERE id = ?", r.contact_id) : undefined;
      if (!contact) fail("The contact was deleted");
      if (contact!.status !== "subscribed") fail(`This contact is ${contact!.status}; Mailroom won't email them.`);
      const blocked = blockedBy(contact!.email);
      if (blocked) fail(`${contact!.email} is on the do-not-contact list (${blocked.value})`);
      const original = r.message_id ? get<{ sender_id: number | null }>("SELECT sender_id FROM messages WHERE id = ?", r.message_id) : undefined;
      const sender = getSender(r.sender_id ?? original?.sender_id ?? 0) ?? fail("The mailbox for this conversation is gone");
      const subject = /^re:/i.test(r.subject.trim()) ? r.subject.trim() : `Re: ${r.subject.trim()}`;
      const m = tx(() => {
        run("UPDATE replies SET draft = ?, status = 'handled' WHERE id = ?", text, id);
        return createMessage({
          kind: "reply",
          contact: contact!,
          sender,
          subject,
          rawSubject: true,
          body: text,
          format: "text",
          marketing: false,
          trackOpens: false,
          trackClicks: false,
          inReplyTo: r.rfc_message_id,
          noOptOut: true,
        });
      });
      logEvent("answered", contact!.id, m.id, "Answer sent through Claude");
      void tick();
      return { queued: true, email_id: m.id, note: "It goes out within a minute." };
    },
  },
  {
    name: "mark_reply_handled",
    title: "Mark a reply as done",
    description: "Marks a reply as handled (or back to new) in Mailroom's Inbox.",
    inputSchema: { type: "object", properties: { reply_id: { type: "integer" }, handled: { type: "boolean", description: "Default true" } }, required: ["reply_id"] },
    annotations: { idempotentHint: true },
    run(a) {
      const id = num(a.reply_id, "reply_id");
      if (!run("UPDATE replies SET status = ? WHERE id = ?", a.handled === false ? "new" : "handled", id).changes) fail("No reply with that id");
      return { ok: true };
    },
  },

  // ---------- deals and follow-ups ----------
  {
    name: "list_deals",
    title: "Deals board",
    description: "Leads on the Deals board by stage (contacted, replied, call booked, proposal sent, won, lost), with deal values and follow-up dates.",
    inputSchema: { type: "object", properties: { stage: { type: "string", enum: [...STAGE_IDS] } } },
    annotations: { readOnlyHint: true },
    run(a) {
      const stage = str(a.stage);
      const rows = all<{ id: number; email: string; company: string; first_name: string; stage: string; stage_at: string | null; deal_value: number | null; follow_up_at: string | null }>(
        `SELECT id, email, company, first_name, stage, stage_at, deal_value, follow_up_at FROM contacts WHERE stage <> '' ${stage ? "AND stage = ?" : ""} ORDER BY stage_at DESC LIMIT 300`,
        ...(stage ? [stage] : []),
      );
      const by: Record<string, unknown[]> = {};
      for (const r of rows)
        (by[stageLabel(r.stage)] ??= []).push({ contact_id: r.id, company: r.company || null, email: r.email, since_utc: r.stage_at, deal_value: r.deal_value, follow_up: r.follow_up_at });
      return by;
    },
  },
  {
    name: "set_deal_stage",
    title: "Move a lead on the Deals board",
    description: "Moves a contact to a stage on the Deals board (or off it with stage \"none\") and optionally saves the deal value in dollars.",
    inputSchema: {
      type: "object",
      properties: {
        contact: { type: "string", description: "Contact id, email or exact company name" },
        stage: { type: "string", enum: [...STAGE_IDS, "none"] },
        value: { type: "number", description: "Deal value in dollars (optional)" },
      },
      required: ["contact", "stage"],
    },
    annotations: { idempotentHint: true },
    run(a) {
      const c = contactOf(a.contact);
      const stage = str(a.stage) === "none" ? "" : str(a.stage);
      if (stage && !STAGE_IDS.includes(stage as StageId)) fail("Unknown stage");
      const value = typeof a.value === "number" && a.value >= 0 ? Math.round(a.value * 100) / 100 : null;
      run(
        "UPDATE contacts SET stage = ?, stage_at = CASE WHEN stage = ? THEN stage_at ELSE ? END, deal_value = COALESCE(?, deal_value) WHERE id = ?",
        stage,
        stage,
        sqlNow(),
        value,
        c.id,
      );
      if (c.stage !== stage) logEvent("stage", c.id, null, `Moved to ${stageLabel(stage)} through Claude`);
      return { ...contactCard(get<Contact>("SELECT * FROM contacts WHERE id = ?", c.id)!), deal_value: value ?? c.deal_value ?? null };
    },
  },
  {
    name: "list_follow_ups",
    title: "Follow-ups due",
    description: "Deals that need a nudge now: a follow-up date that has come, a reply nobody answered, or a stage that went quiet.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run() {
      return dueFollowUps().map((f) => ({ contact_id: f.id, company: f.company || null, email: f.email, stage: stageLabel(f.stage), why: f.reason, days_overdue: f.overdueDays }));
    },
  },
  {
    name: "set_follow_up",
    title: "Set a follow-up reminder",
    description: "Sets (or clears) the date Mailroom reminds the user about a contact. Give a date (YYYY-MM-DD) or a number of days from today.",
    inputSchema: {
      type: "object",
      properties: {
        contact: { type: "string" },
        date: { type: "string", description: "YYYY-MM-DD" },
        days: { type: "integer", description: "Days from today" },
        clear: { type: "boolean" },
      },
      required: ["contact"],
    },
    annotations: { idempotentHint: true },
    run(a) {
      const c = contactOf(a.contact);
      let date: string | null;
      if (a.clear === true) date = null;
      else if (a.date) {
        date = str(a.date).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) fail("date must look like 2026-12-20");
      } else if (a.days != null) date = dayPlus(Math.min(365, Math.max(0, Number(a.days) || 0)));
      else fail("Give a date, a number of days, or clear: true");
      run("UPDATE contacts SET follow_up_at = ? WHERE id = ?", date!, c.id);
      if (date! && !c.stage) run("UPDATE contacts SET stage = 'contacted', stage_at = ? WHERE id = ?", sqlNow(), c.id);
      return { contact: contactCard(c), follow_up: date!, today: localToday() };
    },
  },

  // ---------- contacts ----------
  {
    name: "find_contacts",
    title: "Search contacts",
    description: "Searches contacts by email, name, company, website or notes. Also filters by list or tag.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, list: { type: "string", description: "List id or name" }, tag: { type: "string" }, limit: { type: "integer" } },
    },
    annotations: { readOnlyHint: true },
    run(a) {
      const q = `%${str(a.query).trim()}%`;
      const where = ["(c.email LIKE ? OR c.first_name LIKE ? OR c.last_name LIKE ? OR c.company LIKE ? OR c.fields LIKE ? OR c.notes LIKE ?)"];
      const params: (string | number)[] = [q, q, q, q, q, q];
      if (a.list) {
        const l = get<{ id: number }>("SELECT id FROM lists WHERE id = ? OR name = ? COLLATE NOCASE", Number(a.list) || -1, str(a.list)) ?? fail("No list by that name");
        where.push("c.id IN (SELECT contact_id FROM list_members WHERE list_id = ?)");
        params.push(l.id);
      }
      if (a.tag) {
        where.push("c.id IN (SELECT contact_id FROM contact_tags WHERE tag = ? COLLATE NOCASE)");
        params.push(str(a.tag));
      }
      const rows = all<Contact>(`SELECT c.* FROM contacts c WHERE ${where.join(" AND ")} ORDER BY c.id DESC LIMIT ?`, ...params, limitOf(a.limit, 25, 200));
      return rows.map((c) => ({ ...contactCard(c), website: contactSite(c.email, parseFields(c)) || null }));
    },
  },
  {
    name: "get_contact",
    title: "Everything about one contact",
    description: "One contact's details, tags, lists, emails sent and received, the latest website check, follow-up date and recent activity.",
    inputSchema: { type: "object", properties: { contact: { type: "string" } }, required: ["contact"] },
    annotations: { readOnlyHint: true },
    run(a) {
      const c = contactOf(a.contact);
      const site = contactSite(c.email, parseFields(c));
      const check = site ? cachedSiteCheck(site) : null;
      return {
        ...contactCard(c),
        fields: parseFields(c),
        notes: c.notes || null,
        tags: tagsOf(c.id),
        lists: all<{ name: string }>("SELECT l.name FROM lists l JOIN list_members m ON m.list_id = l.id WHERE m.contact_id = ?", c.id).map((l) => l.name),
        deal_value: c.deal_value ?? null,
        follow_up: c.follow_up_at ?? null,
        on_do_not_contact: blockedBy(c.email)?.value ?? null,
        better_address_found_after_bounce: c.alt_email || null,
        website: site || null,
        website_check: check ? { checked_utc: check.checkedAt, loaded: check.ok, problems: siteProblems(check), error: check.error ?? null } : null,
        emails: all("SELECT id, kind, subject, status, sent_at, replied_at, bounced_at FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 20", c.id),
        replies: all("SELECT id AS reply_id, received_at, label, summary, status FROM replies WHERE contact_id = ? ORDER BY id DESC LIMIT 10", c.id),
        activity: all("SELECT type, detail, created_at FROM events WHERE contact_id = ? ORDER BY id DESC LIMIT 15", c.id),
      };
    },
  },
  {
    name: "list_lists",
    title: "Contact lists",
    description: "The contact lists in Mailroom with how many contacts each has, and which active agents email them.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run() {
      const agents = all<{ name: string; status: string; audience: string }>("SELECT name, status, audience FROM agents");
      return all<{ id: number; name: string; n: number }>(
        "SELECT l.id, l.name, (SELECT COUNT(*) FROM list_members m WHERE m.list_id = l.id) AS n FROM lists l ORDER BY l.name",
      ).map((l) => ({
        id: l.id,
        name: l.name,
        contacts: l.n,
        agents_using_it: agents
          .filter((g) => {
            try {
              return ((JSON.parse(g.audience) as { lists?: number[] }).lists ?? []).map(Number).includes(l.id);
            } catch {
              return false;
            }
          })
          .map((g) => `${g.name} (${g.status})`),
      }));
    },
  },
  {
    name: "add_contacts",
    title: "Add contacts",
    description:
      "Adds business contacts (up to 500) and optionally puts them on a list and tags them. Existing contacts are not overwritten; invalid addresses and anyone on the do-not-contact list are left out. Note: an active agent working on that list may start emailing them (through Review).",
    inputSchema: {
      type: "object",
      properties: {
        contacts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              email: { type: "string" },
              first_name: { type: "string" },
              last_name: { type: "string" },
              company: { type: "string" },
              website: { type: "string" },
              phone: { type: "string" },
              city: { type: "string" },
              notes: { type: "string", description: "What you know about them (used by the AI writer)" },
            },
            required: ["email"],
          },
        },
        list: { type: "string", description: "List id or name; a new list is made if the name doesn't exist" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["contacts"],
    },
    annotations: {},
    run(a) {
      const rows = Array.isArray(a.contacts) ? (a.contacts as Json[]) : fail("contacts must be a list");
      if (rows.length > 500) fail("At most 500 at a time");
      let listId: number | null = null;
      if (a.list) {
        const name = str(a.list).trim();
        const l = get<{ id: number }>("SELECT id FROM lists WHERE id = ? OR name = ? COLLATE NOCASE", Number(name) || -1, name);
        listId = l ? l.id : /^\d+$/.test(name) ? fail("No list with that id") : run("INSERT INTO lists (name) VALUES (?)", name.slice(0, 120)).id;
      }
      const tags = (Array.isArray(a.tags) ? a.tags : []).map((t) => str(t).trim()).filter(Boolean).slice(0, 10);
      const res = { added: 0, already_known: 0, invalid: [] as string[], on_do_not_contact: [] as string[] };
      tx(() => {
        for (const r of rows) {
          const email = normalizeEmail(str(r.email));
          if (!EMAIL_RE.test(email)) {
            res.invalid.push(str(r.email));
            continue;
          }
          if (blockedBy(email)) {
            res.on_do_not_contact.push(email);
            continue;
          }
          const fields: Record<string, string> = {};
          for (const k of ["website", "phone", "city"]) if (str(r[k]).trim()) fields[k] = str(r[k]).trim();
          const c = upsertContact({ email, first_name: str(r.first_name), last_name: str(r.last_name), company: str(r.company), fields, source: "claude" }, false);
          if (c.created) {
            res.added++;
            if (str(r.notes).trim()) run("UPDATE contacts SET notes = ? WHERE id = ?", str(r.notes).trim().slice(0, 4000), c.id);
          } else res.already_known++;
          if (listId) addToList(c.id, listId);
          for (const t of tags) addTag(c.id, t);
        }
      });
      return { ...res, list_id: listId };
    },
  },
  {
    name: "website_check",
    title: "Check a website",
    description:
      "Measures a website the honest way: https, set up for phones, contact form, tap-to-call, old copyright year, page title/description and Google PageSpeed on mobile. Give a contact or a website address. Results are cached for 14 days unless fresh: true.",
    inputSchema: { type: "object", properties: { contact: { type: "string" }, website: { type: "string" }, fresh: { type: "boolean" } } },
    annotations: { readOnlyHint: true, openWorldHint: true },
    async run(a) {
      let site = str(a.website).trim();
      if (!site) {
        const c = contactOf(a.contact);
        site = contactSite(c.email, parseFields(c)) || fail("No website is known for this contact");
      }
      const check = (await siteCheckFor(site, a.fresh === true)) ?? fail("That doesn't look like a website address");
      return {
        website: check.url,
        loaded: check.ok,
        error: check.error ?? null,
        https: check.https,
        set_up_for_phones: check.mobileTag,
        contact_form_or_link: check.contactForm,
        tap_to_call: check.clickToCall,
        copyright_year: check.copyrightYear,
        title: check.title || null,
        google_pagespeed_mobile: check.speed ? `${check.speed.score}/100${check.speed.lcpSeconds ? `, main content after ${check.speed.lcpSeconds}s` : ""}` : check.speedError ?? null,
        problems_worth_mentioning: siteProblems(check),
        checked_utc: check.checkedAt,
      };
    },
  },

  // ---------- do not contact ----------
  {
    name: "block_contacts",
    title: "Add to do-not-contact",
    description:
      "Adds email addresses or whole domains (acme.com) to the do-not-contact list. Mailroom never emails them: checked when someone joins a sequence, on import and right before sending.",
    inputSchema: {
      type: "object",
      properties: { values: { type: "array", items: { type: "string" } }, reason: { type: "string" } },
      required: ["values"],
    },
    annotations: { idempotentHint: true },
    run(a) {
      const values = (Array.isArray(a.values) ? a.values : [a.values]).map((v) => str(v)).filter(Boolean).slice(0, 500);
      const free = /^(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|aol|proton|protonmail|gmx|msn|me|ymail)\.[a-z.]+$/i;
      const res = { added: [] as string[], already_listed: [] as string[], refused: [] as string[] };
      for (const v of values) {
        const n = normalizeBlock(v);
        if (!validBlock(n) || free.test(n)) res.refused.push(v);
        else if (addBlock(n, str(a.reason).slice(0, 200), "claude")) res.added.push(n);
        else res.already_listed.push(n);
      }
      return { ...res, note: res.refused.length ? "Refused entries are not an address or a domain, or are a free-mail domain like gmail.com (block the full address instead)." : undefined };
    },
  },
  {
    name: "unblock",
    title: "Remove from do-not-contact",
    description: "Removes one address or domain from the do-not-contact list. Confirm with the user first.",
    inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
    annotations: { destructiveHint: true },
    run(a) {
      const v = normalizeBlock(str(a.value));
      if (!run("DELETE FROM blocklist WHERE value = ?", v).changes) fail(`${v} is not on the list`);
      return { removed: v };
    },
  },
  {
    name: "list_blocked",
    title: "Do-not-contact list",
    description: "Everything on the do-not-contact list, with the reason and how many contacts each entry covers.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run() {
      return listBlocks().map((b) => ({ value: b.value, reason: b.reason, source: b.source, added_utc: b.created_at, contacts_covered: blockedContactCount(b.value) }));
    },
  },

  // ---------- results and control ----------
  {
    name: "get_report",
    title: "What's working",
    description:
      "Reply rates split by sequence email, subject version, weekday, time of day and how personal the email was. Groups under 20 sends are marked too_few: don't draw conclusions from them.",
    inputSchema: { type: "object", properties: { days: { type: "integer", description: "30, 90, or 0 for all time (default 30)" } } },
    annotations: { readOnlyHint: true },
    run(a) {
      const r = buildReport(a.days === 0 ? 0 : limitOf(a.days, 30, 3650));
      const b = (x: Bucket) => ({
        group: x.label,
        sent: x.sent,
        replies: x.replied,
        reply_rate: x.sent ? `${Math.round((x.replied / x.sent) * 1000) / 10}%` : "–",
        positive: x.positive,
        bounced: x.bounced,
        too_few: x.sent < 20 || undefined,
      });
      return {
        period_days: r.days || "all time",
        times_shown_in: r.tz,
        totals: b(r.totals),
        typical_hours_to_reply: r.medianReplyHours,
        by_sequence_email: r.bySequenceStep.map(b),
        by_subject_version: r.byVersion.map(b),
        by_weekday: r.byWeekday.map(b),
        by_time: r.byHour.map(b),
        by_how_personal: r.byPersonal.map(b),
        reply_labels: r.labels,
      };
    },
  },
  {
    name: "set_sending_paused",
    title: "Pause or resume all sending",
    description: "Pauses (or resumes) every email Mailroom sends. Nothing is lost: queued emails wait. Use paused: true to stop everything at once.",
    inputSchema: { type: "object", properties: { paused: { type: "boolean" } }, required: ["paused"] },
    annotations: { idempotentHint: true },
    run(a) {
      if (typeof a.paused !== "boolean") fail("paused must be true or false");
      setSetting("paused", a.paused ? "1" : "0");
      if (!a.paused) void tick();
      return { sending_paused: a.paused };
    },
  },
];

/** What the MCP connector lists (no handlers). */
export function toolList() {
  return TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations: { title, ...annotations } }));
}

export async function callTool(name: string, args: Json): Promise<{ ok: boolean; result: unknown }> {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { ok: false, result: `Unknown tool ${name}` };
  try {
    const result = await t.run(args ?? {});
    return { ok: true, result };
  } catch (e) {
    if (e instanceof ToolError) return { ok: false, result: e.message };
    console.error("[mailroom] mcp tool", name, e);
    return { ok: false, result: `Mailroom hit an error: ${(e as Error).message}` };
  }
}
