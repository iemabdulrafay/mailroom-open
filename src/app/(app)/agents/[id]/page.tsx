import Link from "next/link";
import { notFound } from "next/navigation";
import { Bot, Play, Sparkles } from "lucide-react";
import { all, get } from "@/lib/db";
import { allTags } from "@/lib/contacts";
import { audienceContacts, parseAudience } from "@/lib/engine";
import { aiReady } from "@/lib/ai/provider";
import { isAgentRunning, type Agent } from "@/lib/ai/agents";
import { deleteAgent, deleteAgentNote, runAgentNow, saveAgent, setAgentStatus } from "@/lib/actions/agents";
import { Badge, btn, Card, Field, inputCls, Notice, PageHeader, when } from "@/components/ui";
import { Flash } from "@/components/flash";
import { ConfirmButton } from "@/components/confirm-button";
import { AutoRefresh } from "@/components/auto-refresh";
import type { AgentStep } from "@/lib/ai/provider";

export const metadata = { title: "Agent" };

const STEP_STYLE: Record<AgentStep["type"], string> = {
  thought: "text-zinc-800",
  tool: "font-mono text-xs text-indigo-700",
  result: "font-mono text-xs text-zinc-500",
  final: "font-medium text-zinc-900",
  error: "text-red-600",
};

export default async function AgentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; err?: string }> }) {
  const { id: idStr } = await params;
  const sp = await searchParams;
  const id = Number(idStr);
  const a = get<Agent>("SELECT * FROM agents WHERE id = ?", id);
  if (!a) notFound();
  const aud = parseAudience(a.audience);
  const audienceSize = audienceContacts(aud).length;
  const senders = all<{ id: number; from_email: string; active: number }>("SELECT id, from_email, active FROM senders ORDER BY id");
  const lists = all<{ id: number; name: string; n: number }>(
    "SELECT l.id, l.name, COUNT(m.contact_id) AS n FROM lists l LEFT JOIN list_members m ON m.list_id = l.id GROUP BY l.id ORDER BY l.name",
  );
  const tags = allTags();
  const seqs = all<{ id: number; name: string; active: number; enrolled: number; sent: number; replied: number; waiting: number }>(
    `SELECT q.id, q.name, q.active,
       (SELECT COUNT(*) FROM enrollments e WHERE e.sequence_id = q.id) AS enrolled,
       (SELECT COUNT(*) FROM messages m JOIN enrollments e ON e.id = m.enrollment_id WHERE e.sequence_id = q.id AND m.status = 'sent') AS sent,
       (SELECT COUNT(*) FROM messages m JOIN enrollments e ON e.id = m.enrollment_id WHERE e.sequence_id = q.id AND m.replied_at IS NOT NULL) AS replied,
       (SELECT COUNT(*) FROM messages m JOIN enrollments e ON e.id = m.enrollment_id WHERE e.sequence_id = q.id AND m.status IN ('review','ai_pending')) AS waiting
     FROM sequences q WHERE q.agent_id = ? ORDER BY q.id`,
    id,
  );
  const campaigns = all<{ id: number; name: string; status: string }>("SELECT id, name, status FROM campaigns WHERE agent_id = ? ORDER BY id DESC LIMIT 10", id);
  const notes = all<{ id: number; kind: string; text: string; created_at: string }>("SELECT * FROM agent_notes WHERE agent_id = ? ORDER BY id DESC LIMIT 30", id);
  const runs = all<{ id: number; status: string; summary: string; log: string; started_at: string; finished_at: string | null }>(
    "SELECT * FROM agent_runs WHERE agent_id = ? ORDER BY id DESC LIMIT 10",
    id,
  );
  const live = isAgentRunning(id);
  const ai = aiReady();

  return (
    <>
      {live && <AutoRefresh />}
      <PageHeader
        title={a.name}
        sub={
          <>
            <Link href="/agents" className="text-indigo-700 hover:underline">Agents</Link> ·{" "}
            {a.status === "active" ? `On: runs every ${a.run_every_hours} h` : "Paused: runs only when you click Run now"}
            {a.last_run_at ? ` · last run ${when(a.last_run_at)}` : ""}
          </>
        }
        actions={
          <>
            <form action={runAgentNow.bind(null, id)}>
              <button className={btn.secondary} disabled={live}>
                <Play size={14} /> {live ? "Running…" : "Run now"}
              </button>
            </form>
            <form action={setAgentStatus.bind(null, id, a.status !== "active")}>
              <button className={a.status === "active" ? btn.secondary : btn.primary}>{a.status === "active" ? "Pause agent" : "Switch on"}</button>
            </form>
          </>
        }
      />
      <Flash ok={sp.ok} err={sp.err} />
      {!ai.ok && <div className="mb-4"><Notice tone="warn">This agent can&apos;t run until AI is set up. {ai.reason}</Notice></div>}

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-3">
          <Card title="Goal and rules">
            <form action={saveAgent.bind(null, id)} className="space-y-4">
              <Field label="Name">
                <input name="name" defaultValue={a.name} className={inputCls} />
              </Field>
              <Field label="Goal" hint="What success looks like, in one or two sentences. The agent plans everything around this.">
                <textarea name="goal" rows={3} defaultValue={a.goal} className={inputCls} placeholder="Book 15-minute intro calls with dental clinics that have an outdated website. Offer our website redesign service." />
              </Field>
              <Field label="Instructions (optional)" hint="Tone, what to avoid, what to offer, how many follow-ups, anything else.">
                <textarea name="instructions" rows={4} defaultValue={a.instructions} className={inputCls} placeholder="Friendly and brief. Max 2 follow-ups. Never mention prices; offer a free audit instead. Sign off as Sam." />
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Send from">
                  <select name="sender_id" defaultValue={a.sender_id ?? ""} className={inputCls}>
                    <option value="">Choose…</option>
                    {senders.map((s) => (
                      <option key={s.id} value={s.id}>{s.from_email}{s.active ? "" : " (off)"}</option>
                    ))}
                  </select>
                </Field>
                <Field label="New contacts a day" hint="Max it may start per 24 h">
                  <input type="number" name="daily_new_contacts" min={1} max={200} defaultValue={a.daily_new_contacts} className={inputCls} />
                </Field>
                <Field label="Run every (hours)">
                  <input type="number" name="run_every_hours" min={1} max={168} defaultValue={a.run_every_hours} className={inputCls} />
                </Field>
              </div>
              <div>
                <p className="mb-1 text-sm font-medium text-zinc-700">Who it may contact <span className="font-normal text-zinc-500">({audienceSize} subscribed contacts match)</span></p>
                <div className="grid gap-3 rounded-lg border border-zinc-200 p-3 text-sm sm:grid-cols-3">
                  <div>
                    <p className="mb-1 text-xs font-medium uppercase text-zinc-500">Lists</p>
                    {lists.map((l) => (
                      <label key={l.id} className="flex items-center gap-2">
                        <input type="checkbox" name="aud_lists" value={l.id} defaultChecked={aud.lists.includes(l.id)} /> {l.name} ({l.n})
                      </label>
                    ))}
                    {!lists.length && <p className="text-zinc-500">No lists yet.</p>}
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-medium uppercase text-zinc-500">Or tagged</p>
                    {tags.map((t) => (
                      <label key={t.tag} className="flex items-center gap-2">
                        <input type="checkbox" name="aud_tags" value={t.tag} defaultChecked={aud.tags.includes(t.tag)} /> {t.tag} ({t.n})
                      </label>
                    ))}
                    {!tags.length && <p className="text-zinc-500">No tags yet.</p>}
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-medium uppercase text-zinc-500">But not tagged</p>
                    {tags.map((t) => (
                      <label key={t.tag} className="flex items-center gap-2">
                        <input type="checkbox" name="aud_exclude" value={t.tag} defaultChecked={aud.excludeTags.includes(t.tag)} /> {t.tag}
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <button className={btn.primary}>Save</button>
            </form>
          </Card>

          <Card title="Runs">
            {!runs.length && <p className="text-sm text-zinc-500">No runs yet. Click Run now to try it.</p>}
            <div className="space-y-3">
              {runs.map((r, i) => {
                let log: AgentStep[] = [];
                try {
                  log = JSON.parse(r.log);
                } catch {}
                return (
                  <details key={r.id} open={i === 0} className="rounded-lg border border-zinc-200 p-3">
                    <summary className="cursor-pointer text-sm">
                      <Badge tone={r.status}>{r.status}</Badge> <span className="text-zinc-500">{when(r.started_at)}</span>
                      {r.summary && <span className="mt-1 block text-zinc-800">{r.summary}</span>}
                    </summary>
                    <ol className="mt-3 space-y-1.5 border-t border-zinc-100 pt-3 text-sm">
                      {log.map((s, n) => (
                        <li key={n} className={STEP_STYLE[s.type] + " whitespace-pre-wrap break-words"}>
                          {s.type === "tool" ? "→ " : ""}
                          {s.text}
                        </li>
                      ))}
                      {!log.length && <li className="text-zinc-500">Starting…</li>}
                    </ol>
                  </details>
                );
              })}
            </div>
          </Card>
        </div>

        <div className="space-y-6 lg:col-span-2">
          <Card title="Notes from the agent">
            {!notes.length && <p className="text-sm text-zinc-500">Questions and ideas from the agent show up here.</p>}
            <ul className="space-y-2">
              {notes.map((n) => (
                <li key={n.id} className="rounded-lg bg-zinc-50 p-2.5 text-sm">
                  <div className="mb-1 flex items-center gap-2">
                    <Badge tone={n.kind === "question" ? "question" : n.kind === "suggestion" ? "ai" : "draft"}>{n.kind}</Badge>
                    <span className="text-xs text-zinc-400">{when(n.created_at)}</span>
                    <form action={deleteAgentNote.bind(null, id, n.id)} className="ml-auto">
                      <button className="text-xs text-zinc-400 hover:text-zinc-700">Dismiss</button>
                    </form>
                  </div>
                  <p className="whitespace-pre-wrap text-zinc-800">{n.text}</p>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="What it has made">
            {!seqs.length && !campaigns.length && <p className="text-sm text-zinc-500">Nothing yet.</p>}
            <ul className="space-y-2 text-sm">
              {seqs.map((q) => (
                <li key={q.id}>
                  <Link href={`/sequences/${q.id}`} className="font-medium text-indigo-700 hover:underline">{q.name}</Link>{" "}
                  <Badge tone={q.active ? "active" : "paused"}>{q.active ? "on" : "paused"}</Badge>
                  <div className="text-xs text-zinc-500">
                    {q.enrolled} contacts · {q.sent} sent · {q.replied} replied
                    {q.waiting > 0 && (
                      <>
                        {" · "}
                        <Link href="/review" className="text-violet-700 hover:underline">{q.waiting} waiting for review</Link>
                      </>
                    )}
                  </div>
                </li>
              ))}
              {campaigns.map((c) => (
                <li key={`c${c.id}`}>
                  <Link href={`/campaigns/${c.id}`} className="text-indigo-700 hover:underline">{c.name}</Link> <Badge>{c.status}</Badge>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="What this agent can and can't do">
            <ul className="space-y-1.5 text-sm text-zinc-600">
              <li className="flex gap-2"><Bot size={15} className="mt-0.5 shrink-0" /> Writes and edits its own outreach sequences, chooses contacts from the audience above (up to the daily limit), and drafts answers to replies.</li>
              <li className="flex gap-2"><Sparkles size={15} className="mt-0.5 shrink-0" /> Every email is personalised per contact and held in Review. Nothing is sent until you approve it.</li>
              <li className="flex gap-2"><Bot size={15} className="mt-0.5 shrink-0" /> Can&apos;t send, can&apos;t contact anyone outside its audience, and never re-contacts people who unsubscribed or bounced.</li>
            </ul>
          </Card>

          <form action={deleteAgent.bind(null, id)}>
            <ConfirmButton message="Delete this agent? Its sequences are kept but paused." className={btn.danger}>Delete agent</ConfirmButton>
          </form>
        </div>
      </div>
    </>
  );
}
