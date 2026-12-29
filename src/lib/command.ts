import "server-only";
import { fullWhen, nextSendWindow } from "./schedule";
import { all, get, hoursAgo, parseSqlDate } from "./db";
import { aiConfig, aiReady, providerName } from "./ai/provider";
import { isAgentRunning } from "./ai/agents";
import { audienceContacts, parseAudience, workerStatus } from "./engine";

/**
 * Everything the agent dashboard (/agents) shows, read from the database in one go.
 * Numbers are live; nothing here changes data.
 */

export type AgentCard = {
  id: number;
  name: string;
  goal: string;
  status: string;
  running: boolean;
  dailyLimit: number;
  usedToday: number;
  everyHours: number;
  lastRunAt: string | null;
  nextRunAt: Date | null;
  lastRun: { status: string; summary: string } | null;
  audience: number;
  notContacted: number;
  enrolled: number;
  waiting: number;
  sent: number;
  replied: number;
  questions: number;
  sender: string | null;
};

export type Activity = { at: Date; kind: "run" | "error" | "note" | "question" | "reply" | "sent" | "enrolled"; text: string; href?: string };
export type Action = { tone: "urgent" | "todo" | "info"; title: string; detail: string; href: string };


export function commandData() {
  const now = new Date();
  const ai = aiReady();
  const cfg = aiConfig();
  const model = cfg.provider === "claude" ? cfg.claudeModel : cfg.provider === "openai" ? cfg.openaiModel : cfg.compatModel;
  const worker = workerStatus();

  // ---- agents ----
  const agentRows = all<{
    id: number; name: string; goal: string; status: string; audience: string; daily_new_contacts: number;
    run_every_hours: number; last_run_at: string | null; sender: string | null;
  }>("SELECT a.*, s.from_email AS sender FROM agents a LEFT JOIN senders s ON s.id = a.sender_id ORDER BY a.id");

  const agents: AgentCard[] = agentRows.map((a) => {
    const n = (sql: string, ...p: (string | number)[]) => get<{ n: number }>(sql, ...p)!.n ?? 0;
    const audience = audienceContacts(parseAudience(a.audience));
    const reached = new Set(
      all<{ contact_id: number }>(
        "SELECT e.contact_id FROM enrollments e JOIN sequences s ON s.id = e.sequence_id WHERE s.agent_id = ?",
        a.id,
      ).map((r) => r.contact_id),
    );
    const lastRun = get<{ status: string; summary: string }>(
      "SELECT status, summary FROM agent_runs WHERE agent_id = ? ORDER BY id DESC LIMIT 1",
      a.id,
    );
    const last = parseSqlDate(a.last_run_at);
    const msgs = (cond: string) =>
      n(
        `SELECT COUNT(*) AS n FROM messages m JOIN enrollments e ON e.id = m.enrollment_id JOIN sequences s ON s.id = e.sequence_id
         WHERE s.agent_id = ? AND ${cond}`,
        a.id,
      );
    return {
      id: a.id,
      name: a.name,
      goal: a.goal,
      status: a.status,
      running: isAgentRunning(a.id),
      dailyLimit: a.daily_new_contacts,
      usedToday: n(
        "SELECT COUNT(*) AS n FROM enrollments e JOIN sequences s ON s.id = e.sequence_id WHERE s.agent_id = ? AND e.enrolled_at >= ?",
        a.id,
        hoursAgo(24),
      ),
      everyHours: a.run_every_hours,
      lastRunAt: a.last_run_at,
      nextRunAt: a.status !== "active" ? null : last ? new Date(last.getTime() + a.run_every_hours * 3600_000) : now,
      lastRun: lastRun ?? null,
      audience: audience.length,
      notContacted: audience.filter((c) => !reached.has(c.id)).length,
      enrolled: reached.size,
      waiting: msgs("m.status IN ('review','ai_pending')"),
      sent: msgs("m.status = 'sent'"),
      replied: msgs("m.replied_at IS NOT NULL"),
      questions: n("SELECT COUNT(*) AS n FROM agent_notes WHERE agent_id = ? AND kind = 'question'", a.id),
      sender: a.sender,
    };
  });

  // ---- whole-app numbers ----
  const one = (sql: string, ...p: (string | number)[]) => get<{ n: number }>(sql, ...p)!.n ?? 0;
  const contacts = {
    total: one("SELECT COUNT(*) AS n FROM contacts"),
    subscribed: one("SELECT COUNT(*) AS n FROM contacts WHERE status = 'subscribed'"),
    optedOut: one("SELECT COUNT(*) AS n FROM contacts WHERE status = 'unsubscribed'"),
    bounced: one("SELECT COUNT(*) AS n FROM contacts WHERE status = 'bounced'"),
    neverContacted: one(
      `SELECT COUNT(*) AS n FROM contacts c WHERE c.status = 'subscribed'
         AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.contact_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = c.id AND m.status = 'sent')`,
    ),
  };
  const pipeline = {
    picked: one("SELECT COUNT(*) AS n FROM enrollments"),
    writing: one("SELECT COUNT(*) AS n FROM messages WHERE status = 'ai_pending'"),
    review: one("SELECT COUNT(*) AS n FROM messages WHERE status = 'review'"),
    queued: one("SELECT COUNT(*) AS n FROM messages WHERE status IN ('queued','sending')"),
    sent: one("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent' AND kind != 'test'"),
    replied: one("SELECT COUNT(DISTINCT contact_id) AS n FROM replies WHERE contact_id IS NOT NULL"),
    interested: one("SELECT COUNT(DISTINCT contact_id) AS n FROM replies WHERE label = 'interested'"),
  };
  const inbox = {
    open: one("SELECT COUNT(*) AS n FROM replies WHERE status = 'new'"),
    byLabel: all<{ label: string; n: number }>(
      "SELECT label, COUNT(*) AS n FROM replies WHERE status = 'new' AND label != '' GROUP BY label ORDER BY n DESC",
    ),
  };
  const senders = all<{ id: number; from_email: string; active: number; daily_limit: number; last_error: string | null; last_imap_check: string | null; imap_host: string }>(
    "SELECT id, from_email, active, daily_limit, last_error, last_imap_check, imap_host FROM senders ORDER BY id",
  ).map((s) => ({
    ...s,
    sent24h: one("SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND status = 'sent' AND sent_at >= ?", s.id, hoursAgo(24)),
  }));
  const sentToday = senders.reduce((t, s) => t + s.sent24h, 0);
  const dailyCapacity = senders.filter((s) => s.active).reduce((t, s) => t + s.daily_limit, 0);

  // ---- last 14 days ----
  const series: { day: string; label: string; sent: number; replies: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    series.push({
      day: d.toDateString(),
      label: d.toLocaleDateString(undefined, { weekday: "short", day: "numeric" }),
      sent: 0,
      replies: 0,
    });
  }
  const bucket = (s: string | null) => {
    const d = parseSqlDate(s);
    return d ? series.find((x) => x.day === d.toDateString()) : undefined;
  };
  for (const r of all<{ sent_at: string }>("SELECT sent_at FROM messages WHERE status = 'sent' AND kind != 'test' AND sent_at >= ?", hoursAgo(15 * 24)))
  {
    const b = bucket(r.sent_at);
    if (b) b.sent++;
  }
  for (const r of all<{ received_at: string }>("SELECT received_at FROM replies WHERE received_at >= ?", hoursAgo(15 * 24)))
  {
    const b = bucket(r.received_at);
    if (b) b.replies++;
  }

  // ---- when the next emails get written ----
  const windows = all<{ name: string; send_days: string; window_start: number; window_end: number; timezone: string }>(
    "SELECT name, send_days, window_start, window_end, timezone FROM sequences WHERE active = 1",
  )
    .map((s) => ({ name: s.name, at: nextSendWindow(s, now) }))
    .filter((w): w is { name: string; at: Date } => !!w.at)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const nextWindow = windows[0] ?? null;

  // ---- activity feed ----
  const activity: Activity[] = [];
  const push = (at: string | null, a: Omit<Activity, "at">) => {
    const d = parseSqlDate(at);
    if (d) activity.push({ at: d, ...a });
  };
  for (const r of all<{ agent_id: number; name: string; status: string; summary: string; started_at: string; finished_at: string | null }>(
    "SELECT r.agent_id, a.name, r.status, r.summary, r.started_at, r.finished_at FROM agent_runs r JOIN agents a ON a.id = r.agent_id ORDER BY r.id DESC LIMIT 8",
  ))
    push(r.finished_at ?? r.started_at, {
      kind: r.status === "error" ? "error" : "run",
      text: `${r.name}: ${r.status === "running" ? "working now…" : r.summary || "run finished"}`,
      href: `/agents/${r.agent_id}`,
    });
  for (const n of all<{ agent_id: number; kind: string; text: string; created_at: string }>(
    "SELECT agent_id, kind, text, created_at FROM agent_notes ORDER BY id DESC LIMIT 8",
  ))
    push(n.created_at, { kind: n.kind === "question" ? "question" : "note", text: n.text, href: `/agents/${n.agent_id}` });
  for (const r of all<{ from_email: string; label: string; summary: string; received_at: string }>(
    "SELECT from_email, label, summary, received_at FROM replies ORDER BY id DESC LIMIT 8",
  ))
    push(r.received_at, {
      kind: "reply",
      text: `${r.from_email}${r.label ? ` · ${r.label.replace(/_/g, " ")}` : ""}${r.summary ? `: ${r.summary}` : ""}`,
      href: "/inbox",
    });
  for (const m of all<{ to_email: string; subject: string; sent_at: string }>(
    "SELECT to_email, subject, sent_at FROM messages WHERE status = 'sent' AND kind != 'test' ORDER BY sent_at DESC LIMIT 8",
  ))
    push(m.sent_at, { kind: "sent", text: `Sent to ${m.to_email}: ${m.subject}`, href: "/outbox" });
  for (const e of all<{ name: string; n: number; at: string }>(
    `SELECT s.name, COUNT(*) AS n, MAX(e.enrolled_at) AS at FROM enrollments e JOIN sequences s ON s.id = e.sequence_id
     GROUP BY s.id, substr(e.enrolled_at, 1, 13) ORDER BY at DESC LIMIT 6`,
  ))
    push(e.at, { kind: "enrolled", text: `${e.n} contact${e.n === 1 ? "" : "s"} added to ${e.name}` });
  activity.sort((a, b) => b.at.getTime() - a.at.getTime());

  // ---- what needs you ----
  const actions: Action[] = [];
  if (!ai.ok) actions.push({ tone: "urgent", title: "AI is not ready", detail: ai.reason ?? "Check Settings → AI.", href: "/settings" });
  for (const s of senders.filter((s) => s.last_error))
    actions.push({ tone: "urgent", title: `${s.from_email} has a problem`, detail: s.last_error!.slice(0, 140), href: "/senders" });
  if (!senders.some((s) => s.active)) actions.push({ tone: "urgent", title: "No sending account", detail: "Add one so approved emails can go out.", href: "/senders" });
  if (pipeline.review) actions.push({ tone: "todo", title: `${pipeline.review} email${pipeline.review === 1 ? "" : "s"} waiting for your approval`, detail: "Read, edit if needed, then approve or reject.", href: "/review" });
  if (inbox.open) actions.push({ tone: "todo", title: `${inbox.open} repl${inbox.open === 1 ? "y" : "ies"} to answer`, detail: "Each has a summary and a draft answer.", href: "/inbox" });
  for (const a of agents.filter((a) => a.questions))
    actions.push({ tone: "todo", title: `${a.name} has a question`, detail: "Open the agent to answer it in its goal or instructions.", href: `/agents/${a.id}` });
  if (pipeline.writing) actions.push({ tone: "info", title: `AI is writing ${pipeline.writing} email${pipeline.writing === 1 ? "" : "s"}`, detail: "They move to Review when ready.", href: "/review" });
  if (nextWindow && nextWindow.at > now)
    actions.push({
      tone: "info",
      title: `Next emails are written on ${fullWhen(nextWindow.at)}`,
      detail: `Sending window of “${nextWindow.name}”. Keep Mailroom running then.`,
      href: "/sequences",
    });

  return {
    now,
    ai: { ok: ai.ok, reason: ai.reason, provider: providerName(), model },
    worker: { running: worker.running, lastTick: worker.lastTick, lastError: worker.lastError },
    agents,
    contacts,
    pipeline,
    inbox,
    senders,
    sentToday,
    dailyCapacity,
    series,
    nextWindow,
    activity: activity.slice(0, 12),
    actions,
    sequences: one("SELECT COUNT(*) AS n FROM sequences WHERE active = 1"),
  };
}

export type CommandData = ReturnType<typeof commandData>;
