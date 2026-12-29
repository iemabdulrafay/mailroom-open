import "server-only";
import { all, get, getSetting, hoursAgo, run, sqlNow, tx } from "../db";
import { enroll, parseFields, type Contact } from "../contacts";
import { audienceContacts, parseAudience } from "../engine";
import { agent, aiErrorText, aiReady, type AgentStep, type AgentTool } from "./provider";
import { agencyProfile } from "./writer";

/**
 * Goal-driven agents. Each run, the agent looks at how its outreach is going and decides what to do:
 * write or adjust sequences, pick contacts to enrol, draft answers to replies, leave notes.
 * It can never send anything itself: its sequences hold every email for approval, its campaigns stay drafts,
 * and its reply drafts wait in the Inbox for the user to send.
 */

export type Agent = {
  id: number;
  name: string;
  goal: string;
  instructions: string;
  sender_id: number | null;
  audience: string;
  daily_new_contacts: number;
  run_every_hours: number;
  status: string;
  last_run_at: string | null;
};

const MAX_SEQUENCES = 3;
const MAX_STEPS = 5;

const g = globalThis as unknown as { __mrAgentRuns?: Set<number> };
const running = (g.__mrAgentRuns ??= new Set());

export function isAgentRunning(id: number) {
  return running.has(id);
}

function systemPrompt(a: Agent): string {
  const profile = agencyProfile();
  return `You are "${a.name}", an outreach agent inside Mailroom, a small email tool used by one business.

Your goal: ${a.goal || "(no goal written yet: do nothing except add a note asking the user to write one)"}
${a.instructions ? `\nInstructions from the user:\n${a.instructions}\n` : ""}
Business profile (the only source of facts about the sender):
${profile || "(empty: use [placeholders] for anything about the sender, and add a note asking the user to fill in Settings → AI → Business profile)"}

How you work:
- You run on a schedule. Each run, call get_overview first, then decide what is worth doing now. Small, careful steps beat big ones.
- You cannot send email. Every email from your sequences is personalised by AI for each contact and then waits in the user's Review queue; the user approves or rejects it. Campaigns you create stay drafts. Reply drafts wait in the Inbox for the user to send.
- Write templates as plain text, short and human (under 120 words for a first email, under 70 for follow-ups). Each step's "instructions" tell the personaliser what to do for that step.
- Honesty and law: never invent facts, clients, results, prices or claims; never pretend to know the reader; no fake "Re:"; no false urgency. Only contact people in your audience. Anyone who asked to stop is already removed and must never be targeted again.
- Enrol at most your daily limit of new contacts (get_overview tells you how many are left today). Don't enrol more while many emails are still waiting for review.
- If something needs the user (missing facts, a decision, a sender not set up), say so with add_note and kind "question".
- End every run by calling finish with a two- or three-sentence summary of what you did and what you plan next.`;
}

function agentSequenceIds(agentId: number): number[] {
  return all<{ id: number }>("SELECT id FROM sequences WHERE agent_id = ?", agentId).map((r) => r.id);
}

function ownsSequence(agentId: number, seqId: number) {
  return !!get("SELECT 1 FROM sequences WHERE id = ? AND agent_id = ?", seqId, agentId);
}

function enrolledToday(agentId: number): number {
  return get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM enrollments e JOIN sequences s ON s.id = e.sequence_id WHERE s.agent_id = ? AND e.enrolled_at >= ?",
    agentId,
    hoursAgo(24),
  )!.n;
}

/** Audience contacts not yet in any of this agent's sequences. */
function freshContacts(a: Agent): Contact[] {
  const seqs = agentSequenceIds(a.id);
  const taken = new Set(
    seqs.length
      ? all<{ contact_id: number }>(`SELECT contact_id FROM enrollments WHERE sequence_id IN (${seqs.map(() => "?").join(",")})`, ...seqs).map((r) => r.contact_id)
      : [],
  );
  return audienceContacts(parseAudience(a.audience)).filter((c) => !taken.has(c.id));
}

function seqStats(seqId: number) {
  const m = get<Record<string, number>>(
    `SELECT COUNT(*) AS total,
       SUM(status = 'sent') AS sent, SUM(status IN ('review','ai_pending')) AS waiting_review,
       SUM(status = 'skipped') AS rejected_or_skipped, SUM(status = 'failed') AS failed,
       SUM(opened_at IS NOT NULL) AS opened, SUM(replied_at IS NOT NULL) AS replied, SUM(bounced_at IS NOT NULL) AS bounced
     FROM messages WHERE enrollment_id IN (SELECT id FROM enrollments WHERE sequence_id = ?)`,
    seqId,
  )!;
  const e = get<Record<string, number>>(
    `SELECT COUNT(*) AS enrolled, SUM(status = 'active') AS active, SUM(status = 'replied') AS replied, SUM(status = 'completed') AS completed
     FROM enrollments WHERE sequence_id = ?`,
    seqId,
  )!;
  const fix = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v ?? 0]));
  return { messages: fix(m), enrollments: fix(e) };
}

function tools(a: Agent, runId: number, stop: { done: boolean; summary: string }): AgentTool[] {
  const str = (v: unknown, max = 4000) => String(v ?? "").slice(0, max);
  return [
    {
      name: "get_overview",
      description: "Current state: your sequences with stats, contacts left to reach, today's enrol allowance, replies waiting, review queue size.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      run: () => {
        const seqs = all<{ id: number; name: string; active: number }>("SELECT id, name, active FROM sequences WHERE agent_id = ? ORDER BY id", a.id);
        const sender = a.sender_id ? get<{ from_email: string; active: number; last_error: string | null }>("SELECT from_email, active, last_error FROM senders WHERE id = ?", a.sender_id) : undefined;
        return {
          sender: sender ? { email: sender.from_email, active: !!sender.active, problem: sender.last_error || null } : "No sender chosen for this agent: emails cannot go out.",
          sequences: seqs.map((s) => ({
            id: s.id,
            name: s.name,
            active: !!s.active,
            steps: all("SELECT id, position, delay_days, subject, body, ai_instructions FROM sequence_steps WHERE sequence_id = ? ORDER BY position", s.id),
            ...seqStats(s.id),
          })),
          contacts_not_yet_contacted: freshContacts(a).length,
          enrol_allowance_left_today: Math.max(0, a.daily_new_contacts - enrolledToday(a.id)),
          replies_needing_attention: replyRows(a.id, true).length,
          review_queue_waiting: get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE status IN ('review','ai_pending')")!.n,
        };
      },
    },
    {
      name: "list_contacts",
      description: "Contacts in your audience who are not yet in any of your sequences. Returns name, company, email domain and custom fields.",
      parameters: {
        type: "object",
        properties: { limit: { type: "integer", description: "Max 50" } },
        additionalProperties: false,
      },
      run: (i) =>
        freshContacts(a)
          .slice(0, Math.min(50, Number(i.limit) || 25))
          .map((c) => ({
            id: c.id,
            name: [c.first_name, c.last_name].filter(Boolean).join(" "),
            company: c.company,
            domain: c.email.split("@")[1],
            fields: parseFields(c),
            notes: c.notes?.slice(0, 300) ?? "",
          })),
    },
    {
      name: "list_templates",
      description: "The user's saved email templates, for ideas and tone.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      run: () => all<{ id: number; name: string; subject: string; body: string }>("SELECT id, name, subject, body FROM templates ORDER BY id").map((t) => ({ ...t, body: t.body.slice(0, 1500) })),
    },
    {
      name: "create_sequence",
      description: `Create an outreach sequence (max ${MAX_SEQUENCES} per agent, ${MAX_STEPS} steps). Step 1 starts the thread; later steps reply in the same thread. Every email is personalised per contact and held for the user's approval.`,
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" },
          steps: {
            type: "array",
            items: {
              type: "object",
              properties: {
                delay_days: { type: "integer", description: "Days after the previous step (0 for step 1)" },
                subject: { type: "string", description: "Only used by step 1. May use {{first_name}} or {{company}}." },
                body: { type: "string", description: "Plain-text template. Merge tags like {{first_name|there}} allowed." },
                instructions: { type: "string", description: "What the personaliser should do for this step" },
              },
              required: ["delay_days", "body"],
            },
          },
        },
        required: ["name", "steps"],
      },
      run: (i) => {
        if (agentSequenceIds(a.id).length >= MAX_SEQUENCES) throw new Error(`You already have ${MAX_SEQUENCES} sequences. Update one instead.`);
        const steps = (Array.isArray(i.steps) ? i.steps : []).slice(0, MAX_STEPS) as Record<string, unknown>[];
        if (!steps.length) throw new Error("At least one step is needed.");
        const id = tx(() => {
          const r = run(
            `INSERT INTO sequences (name, kind, sender_id, trigger_type, stop_on_reply, track_opens, track_clicks, window_start, window_end, send_days, active, require_review, agent_id, timezone)
             VALUES (?, 'outreach', ?, 'manual', 1, 0, 0, 9, 17, '1,2,3,4,5', 1, 1, ?, ?)`,
            `${a.name}: ${str(i.name, 80)}`,
            a.sender_id,
            a.id,
            getSetting("default_timezone"),
          );
          steps.forEach((s, n) =>
            run(
              `INSERT INTO sequence_steps (sequence_id, position, delay_days, subject, format, body, same_thread, ai_personalize, ai_instructions)
               VALUES (?, ?, ?, ?, 'text', ?, 1, 1, ?)`,
              r.id,
              n,
              n === 0 ? 0 : Math.max(1, Math.min(30, Number(s.delay_days) || 3)),
              n === 0 ? str(s.subject, 150) : "",
              str(s.body),
              str(s.instructions, 1000),
            ),
          );
          return r.id;
        });
        return { sequence_id: id, steps: steps.length };
      },
    },
    {
      name: "update_step",
      description: "Change a step of one of your sequences. Affects emails written from now on.",
      parameters: {
        type: "object",
        properties: {
          step_id: { type: "integer" },
          subject: { type: "string" },
          body: { type: "string" },
          instructions: { type: "string" },
          delay_days: { type: "integer" },
        },
        required: ["step_id"],
        additionalProperties: false,
      },
      run: (i) => {
        const step = get<{ id: number; sequence_id: number; subject: string; body: string; ai_instructions: string; delay_days: number; position: number }>(
          "SELECT * FROM sequence_steps WHERE id = ?",
          Number(i.step_id),
        );
        if (!step || !ownsSequence(a.id, step.sequence_id)) throw new Error("That step is not in one of your sequences.");
        run(
          "UPDATE sequence_steps SET subject = ?, body = ?, ai_instructions = ?, delay_days = ? WHERE id = ?",
          step.position === 0 && i.subject !== undefined ? str(i.subject, 150) : step.subject,
          i.body !== undefined ? str(i.body) : step.body,
          i.instructions !== undefined ? str(i.instructions, 1000) : step.ai_instructions,
          step.position > 0 && i.delay_days !== undefined ? Math.max(1, Math.min(30, Number(i.delay_days) || 3)) : step.delay_days,
          step.id,
        );
        return "Updated.";
      },
    },
    {
      name: "set_sequence_active",
      description: "Pause (false) or resume (true) one of your sequences.",
      parameters: {
        type: "object",
        properties: { sequence_id: { type: "integer" }, active: { type: "boolean" } },
        required: ["sequence_id", "active"],
        additionalProperties: false,
      },
      run: (i) => {
        if (!ownsSequence(a.id, Number(i.sequence_id))) throw new Error("Not your sequence.");
        run("UPDATE sequences SET active = ? WHERE id = ?", i.active ? 1 : 0, Number(i.sequence_id));
        return i.active ? "Resumed." : "Paused.";
      },
    },
    {
      name: "enroll_contacts",
      description: "Start one of your sequences for these contacts (ids from list_contacts). Limited by today's allowance.",
      parameters: {
        type: "object",
        properties: { sequence_id: { type: "integer" }, contact_ids: { type: "array", items: { type: "integer" } } },
        required: ["sequence_id", "contact_ids"],
        additionalProperties: false,
      },
      run: (i) => {
        const seqId = Number(i.sequence_id);
        if (!ownsSequence(a.id, seqId)) throw new Error("Not your sequence.");
        if (!get("SELECT 1 FROM sequences WHERE id = ? AND active = 1", seqId)) throw new Error("That sequence is paused. Resume it first.");
        let left = Math.max(0, a.daily_new_contacts - enrolledToday(a.id));
        if (!left) return "Today's allowance is used up. Try again next run.";
        const allowed = new Set(freshContacts(a).map((c) => c.id));
        const ids = (Array.isArray(i.contact_ids) ? i.contact_ids : []).map(Number);
        const done: number[] = [];
        const refused: number[] = [];
        for (const cid of ids) {
          if (!left) break;
          if (allowed.has(cid) && enroll(seqId, cid)) {
            done.push(cid);
            left--;
          } else refused.push(cid);
        }
        return { enrolled: done.length, refused_not_in_audience_or_already_enrolled: refused, allowance_left_today: left };
      },
    },
    {
      name: "list_recent_replies",
      description: "Replies to your sequences that are not handled yet, with the AI label, summary and current draft answer.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      run: () => replyRows(a.id, true),
    },
    {
      name: "draft_reply",
      description: "Write or replace the draft answer to a reply. The user reads it in the Inbox and decides whether to send it.",
      parameters: {
        type: "object",
        properties: { reply_id: { type: "integer" }, text: { type: "string" } },
        required: ["reply_id", "text"],
        additionalProperties: false,
      },
      run: (i) => {
        const ok = replyRows(a.id, false).some((r) => r.id === Number(i.reply_id));
        if (!ok) throw new Error("That reply is not to one of your sequences.");
        run("UPDATE replies SET draft = ? WHERE id = ?", str(i.text, 6000), Number(i.reply_id));
        return "Draft saved for the user to review.";
      },
    },
    {
      name: "create_campaign_draft",
      description: "Create a newsletter-style campaign as a DRAFT for the user to review and send themselves. Uses your audience.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" },
          subject: { type: "string" },
          body: { type: "string", description: 'Mailroom "simple" format: blank line = paragraph, **bold**, [text](url), # Heading' },
        },
        required: ["name", "subject", "body"],
        additionalProperties: false,
      },
      run: (i) => {
        const r = run(
          "INSERT INTO campaigns (name, subject, format, body, sender_id, audience, status, agent_id) VALUES (?, ?, 'simple', ?, ?, ?, 'draft', ?)",
          `${a.name}: ${str(i.name, 80)}`,
          str(i.subject, 150),
          str(i.body, 20000),
          a.sender_id,
          a.audience,
          a.id,
        );
        note(a.id, runId, "suggestion", `Drafted a campaign "${str(i.name, 80)}" for you to review (Campaigns → #${r.id}).`);
        return { campaign_id: r.id, status: "draft (the user decides whether to send)" };
      },
    },
    {
      name: "add_note",
      description: "Leave a note for the user on the agent page. kind: note (what you noticed), suggestion (an idea), question (you need their input).",
      parameters: {
        type: "object",
        properties: { kind: { type: "string", enum: ["note", "suggestion", "question"] }, text: { type: "string" } },
        required: ["kind", "text"],
        additionalProperties: false,
      },
      run: (i) => {
        note(a.id, runId, ["note", "suggestion", "question"].includes(String(i.kind)) ? String(i.kind) : "note", str(i.text, 2000));
        return "Noted.";
      },
    },
    {
      name: "finish",
      description: "End this run with a short summary of what you did and what you plan next time.",
      parameters: {
        type: "object",
        properties: { summary: { type: "string" } },
        required: ["summary"],
        additionalProperties: false,
      },
      run: (i) => {
        stop.done = true;
        stop.summary = str(i.summary, 2000);
        return "Run finished.";
      },
    },
  ];
}

function replyRows(agentId: number, openOnly: boolean) {
  return all<{ id: number; from_email: string; subject: string; body: string; label: string; summary: string; draft: string; status: string }>(
    `SELECT r.id, r.from_email, r.subject, substr(r.body, 1, 1500) AS body, r.label, r.summary, r.draft, r.status
     FROM replies r JOIN messages m ON m.id = r.message_id JOIN enrollments e ON e.id = m.enrollment_id JOIN sequences s ON s.id = e.sequence_id
     WHERE s.agent_id = ? ${openOnly ? "AND r.status = 'new'" : ""} ORDER BY r.id DESC LIMIT 30`,
    agentId,
  );
}

function note(agentId: number, runId: number, kind: string, text: string) {
  run("INSERT INTO agent_notes (agent_id, run_id, kind, text) VALUES (?, ?, ?, ?)", agentId, runId, kind, text);
}

/** Runs one agent now. Returns the run id. Safe to call without awaiting. */
export async function runAgent(agentId: number): Promise<number | null> {
  if (running.has(agentId)) return null;
  const a = get<Agent>("SELECT * FROM agents WHERE id = ?", agentId);
  if (!a) return null;
  running.add(agentId);
  const runId = run("INSERT INTO agent_runs (agent_id) VALUES (?)", agentId).id;
  run("UPDATE agents SET last_run_at = ? WHERE id = ?", sqlNow(), agentId);
  const log: AgentStep[] = [];
  const save = () => run("UPDATE agent_runs SET log = ? WHERE id = ?", JSON.stringify(log.slice(-200)), runId);
  const stop = { done: false, summary: "" };
  try {
    const ready = aiReady();
    if (!ready.ok) throw new Error(ready.reason);
    const previous = all<{ summary: string; started_at: string }>(
      "SELECT summary, started_at FROM agent_runs WHERE agent_id = ? AND id != ? AND summary != '' ORDER BY id DESC LIMIT 5",
      agentId,
      runId,
    );
    const notes = all<{ kind: string; text: string }>("SELECT kind, text FROM agent_notes WHERE agent_id = ? ORDER BY id DESC LIMIT 10", agentId);
    const prompt = [
      `Run started ${new Date().toUTCString()}.`,
      previous.length ? `Your earlier runs (newest first):\n${previous.map((p) => `- ${p.started_at} UTC: ${p.summary}`).join("\n")}` : "This is your first run.",
      notes.length ? `Your recent notes to the user:\n${notes.map((n) => `- [${n.kind}] ${n.text.slice(0, 300)}`).join("\n")}` : "",
      "Do this run's work now.",
    ]
      .filter(Boolean)
      .join("\n\n");
    const final = await agent({
      system: systemPrompt(a),
      prompt,
      tools: tools(a, runId, stop),
      maxSteps: 25,
      onStep: (s) => {
        log.push(s);
        save();
      },
      shouldStop: () => stop.done,
    });
    save();
    run(
      "UPDATE agent_runs SET status = 'done', summary = ?, finished_at = ? WHERE id = ?",
      (stop.summary || final || "Run ended.").slice(0, 2000),
      sqlNow(),
      runId,
    );
  } catch (e) {
    log.push({ type: "error", text: aiErrorText(e) });
    save();
    run("UPDATE agent_runs SET status = 'error', summary = ?, finished_at = ? WHERE id = ?", aiErrorText(e).slice(0, 500), sqlNow(), runId);
  } finally {
    running.delete(agentId);
  }
  return runId;
}

/** Called by the worker: runs at most one due agent per call. */
export async function runDueAgents() {
  // Runs left "running" by a restart are closed.
  run("UPDATE agent_runs SET status = 'error', summary = 'Interrupted (Mailroom restarted)', finished_at = ? WHERE status = 'running' AND started_at < ?", sqlNow(), hoursAgo(1));
  if (!aiReady().ok) return;
  const due = all<Agent>("SELECT * FROM agents WHERE status = 'active' ORDER BY COALESCE(last_run_at, '') LIMIT 20").find(
    (a) => !running.has(a.id) && (!a.last_run_at || a.last_run_at < hoursAgo(Math.max(1, a.run_every_hours))),
  );
  if (due) await runAgent(due.id);
}
