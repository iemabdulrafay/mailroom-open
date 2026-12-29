import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowDown, ArrowUp } from "lucide-react";
import { all, get, getSetting } from "@/lib/db";
import { abResults, AB_MIN_SENDS } from "@/lib/engine";
import { computerTimezone, timezoneNow, timezoneOptions } from "@/lib/schedule";
import { allTags } from "@/lib/contacts";
import type { Format } from "@/lib/render";
import {
  addStep, deleteSequence, deleteStep, enrollAudience, moveStep, pickAbWinner, saveSequence, saveStep, setSequenceActive, stopEnrollment,
} from "@/lib/actions/sequences";
import { Badge, btn, Card, Field, Input, inputCls, Notice, PageHeader, pct, Select, Stat, Table, td, when } from "@/components/ui";
import { Flash } from "@/components/flash";
import { ConfirmButton } from "@/components/confirm-button";
import { EmailEditor, type TemplateOption } from "@/components/email-editor";

type Seq = {
  id: number; name: string; kind: string; sender_id: number | null; trigger_type: string; trigger_value: string;
  stop_on_reply: number; require_review: number; track_opens: number; track_clicks: number; window_start: number; window_end: number;
  send_days: string; active: number; timezone: string;
};
type Step = { id: number; position: number; delay_days: number; delay_hours: number; subject: string; format: Format; body: string; same_thread: number; ai_personalize: number; ai_instructions: string; subject_b: string; ab_winner: string };
type StepStats = { step_id: number; sent: number; opened: number; clicked: number; replied: number; bounced: number; skipped: number; waiting: number };

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default async function SequencePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; err?: string; status?: string }>;
}) {
  const id = Number((await params).id);
  const sp = await searchParams;
  const seq = get<Seq>("SELECT * FROM sequences WHERE id = ?", id);
  if (!seq) notFound();
  const steps = all<Step>("SELECT * FROM sequence_steps WHERE sequence_id = ? ORDER BY position, id", id);
  const senders = all<{ id: number; name: string; from_email: string }>("SELECT id, name, from_email FROM senders ORDER BY id");
  const lists = all<{ id: number; name: string }>("SELECT id, name FROM lists ORDER BY name");
  const tags = allTags();
  const templates = all<TemplateOption>("SELECT id, name, subject, format, body FROM templates ORDER BY name");
  const outreach = seq.kind === "outreach";
  const days = seq.send_days.split(",");

  const counts = Object.fromEntries(
    all<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM enrollments WHERE sequence_id = ? GROUP BY status", id).map((r) => [r.status, r.n]),
  ) as Record<string, number>;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const sent = get<{ n: number; opened: number }>(
    "SELECT COUNT(*) AS n, SUM(m.opened_at IS NOT NULL) AS opened FROM messages m JOIN enrollments e ON e.id = m.enrollment_id WHERE e.sequence_id = ? AND m.status = 'sent'",
    id,
  )!;
  const stepStats = new Map(
    all<StepStats>(
      `SELECT step_id, SUM(status = 'sent') AS sent, SUM(opened_at IS NOT NULL) AS opened, SUM(clicked_at IS NOT NULL) AS clicked,
         SUM(replied_at IS NOT NULL) AS replied, SUM(bounced_at IS NOT NULL) AS bounced, SUM(status = 'skipped') AS skipped,
         SUM(status IN ('queued', 'review', 'ai_pending', 'sending')) AS waiting
       FROM messages WHERE step_id IN (SELECT id FROM sequence_steps WHERE sequence_id = ?) GROUP BY step_id`,
      id,
    ).map((r) => [r.step_id, r]),
  );
  const zones = timezoneOptions();
  const here = computerTimezone();
  const defaultTz = getSetting("default_timezone");
  const filter = sp.status ?? "";
  const enrollments = all<{ id: number; contact_id: number; email: string; first_name: string; status: string; next_step: number; next_run_at: string | null; waiting: number; enrolled_at: string }>(
    `SELECT e.id, e.contact_id, c.email, c.first_name, e.status, e.next_step, e.next_run_at, e.enrolled_at,
       EXISTS (SELECT 1 FROM messages m WHERE m.enrollment_id = e.id AND (m.status IN ('queued', 'sending', 'review', 'ai_pending') OR (m.status = 'failed' AND m.bounced_at IS NULL))) AS waiting
     FROM enrollments e JOIN contacts c ON c.id = e.contact_id WHERE e.sequence_id = ? ${filter ? "AND e.status = ?" : ""}
     ORDER BY e.id DESC LIMIT 200`,
    ...(filter ? [id, filter] : [id]),
  );

  return (
    <>
      <PageHeader
        title={seq.name}
        sub={
          <span className="flex items-center gap-2">
            <Badge>{seq.active ? "active" : "off"}</Badge> {outreach ? "Outreach sequence" : "Automation"}
          </span>
        }
        actions={
          <>
            <Link href="/sequences" className={btn.secondary}>All sequences</Link>
            <form action={setSequenceActive.bind(null, id, !seq.active)}>
              <button className={seq.active ? btn.secondary : btn.primary}>{seq.active ? "Pause" : "Turn on"}</button>
            </form>
            <form action={deleteSequence.bind(null, id)}>
              <ConfirmButton message="Delete this sequence, its steps and its history? This can't be undone." className={btn.danger}>Delete</ConfirmButton>
            </form>
          </>
        }
      />
      <Flash ok={sp.ok} err={sp.err} />
      {!seq.active && (
        <div className="mb-6">
          <Notice tone="warn">This sequence is off. Contacts can be enrolled, but nothing is sent until you turn it on.</Notice>
        </div>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat label="Enrolled" value={total} sub={`${counts.active ?? 0} in progress`} />
        <Stat label="Emails sent" value={sent.n} sub={seq.track_opens ? `${pct(sent.opened ?? 0, sent.n)} opened` : "Open tracking off"} />
        <Stat label="Replied" value={counts.replied ?? 0} sub={pct(counts.replied ?? 0, total)} />
        <Stat label="Finished / stopped" value={(counts.completed ?? 0) + (counts.stopped ?? 0)} sub={`${(counts.unsubscribed ?? 0) + (counts.bounced ?? 0)} unsubscribed or bounced`} />
      </div>

      {steps.length > 0 && (
        <div className="mb-6">
          <Card title="Results by step">
            <Table head={["Step", "Sent", "Replied", "Reply rate", seq.track_opens ? "Opened" : "", "Bounced", "Skipped", "Waiting"].filter(Boolean)}>
              {steps.map((st, i) => {
                const r = stepStats.get(st.id);
                return (
                  <tr key={st.id}>
                    <td className={td}>Step {i + 1}{i > 0 && st.same_thread ? " (follow-up)" : ""}</td>
                    <td className={td}>{r?.sent ?? 0}</td>
                    <td className={td}>{r?.replied ?? 0}</td>
                    <td className={td}>{pct(r?.replied ?? 0, r?.sent ?? 0)}</td>
                    {!!seq.track_opens && <td className={td}>{pct(r?.opened ?? 0, r?.sent ?? 0)}</td>}
                    <td className={td}>{r?.bounced ?? 0}</td>
                    <td className={td}>{r?.skipped ?? 0}</td>
                    <td className={td}>{r?.waiting ?? 0}</td>
                  </tr>
                );
              })}
            </Table>
            <p className="mt-2 text-xs text-zinc-500">
              A reply counts for the step it answered. Skipped means the contact left, the sequence stopped, or the address can&apos;t receive email.
            </p>
          </Card>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {steps.map((st, i) => {
            const threaded = i > 0 && !!st.same_thread;
            return (
              <Card
                key={st.id}
                title={`Step ${i + 1} · ${i === 0 ? (st.delay_days || st.delay_hours ? `${st.delay_days}d ${st.delay_hours}h after enrolling` : "right after enrolling") : `${st.delay_days}d ${st.delay_hours}h after step ${i}`}`}
                actions={
                  <div className="flex gap-1">
                    <form action={moveStep.bind(null, id, st.id, -1)}><button className={btn.ghost} title="Move up" disabled={i === 0}><ArrowUp size={14} /></button></form>
                    <form action={moveStep.bind(null, id, st.id, 1)}><button className={btn.ghost} title="Move down" disabled={i === steps.length - 1}><ArrowDown size={14} /></button></form>
                    <form action={deleteStep.bind(null, id, st.id)}>
                      <ConfirmButton message="Delete this step?" className={btn.ghost}>Delete</ConfirmButton>
                    </form>
                  </div>
                }
              >
                <form id={`step-${st.id}`} action={saveStep.bind(null, id, st.id)} className="space-y-4">
                  <div className="flex flex-wrap items-end gap-3">
                    <Field label="Wait (days)"><Input name="delay_days" type="number" min={0} defaultValue={st.delay_days} className="w-24" /></Field>
                    <Field label="+ hours"><Input name="delay_hours" type="number" min={0} max={23} defaultValue={st.delay_hours} className="w-24" /></Field>
                    {i > 0 && (
                      <label className="mb-2 flex items-center gap-2 text-sm">
                        <input type="checkbox" name="same_thread" defaultChecked={!!st.same_thread} /> Reply in the same thread (subject becomes &quot;Re: …&quot;)
                      </label>
                    )}
                  </div>
                  <EmailEditor
                    subject={st.subject}
                    body={st.body}
                    format={st.format}
                    templates={templates}
                    formats={outreach ? ["text", "simple"] : ["simple", "html", "text"]}
                    marketing={!outreach}
                    subjectHint={threaded ? "Ignored while “same thread” is ticked: it uses Re: + the first email's subject." : undefined}
                  />
                  {!threaded ? (
                    <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-sm">
                      <Field label="Subject B (optional A/B test)" hint={`Half the contacts get subject A (above), half get B. After ${AB_MIN_SENDS} sends each, the one with more replies is kept for everyone.`}>
                        <Input name="subject_b" defaultValue={st.subject_b} placeholder="Leave empty for no test" />
                      </Field>
                      {st.subject_b.trim() !== "" && (() => {
                        const ab = abResults(st.id);
                        return (
                          <div className="mt-2 space-y-1 text-xs text-zinc-700">
                            {(["A", "B"] as const).map((v) => (
                              <div key={v} className="flex flex-wrap items-center gap-2">
                                <b>{v}</b> {ab[v].sent} sent · {ab[v].replied} replied ({pct(ab[v].replied, ab[v].sent)})
                                {st.ab_winner === v && <Badge>kept</Badge>}
                              </div>
                            ))}
                            {!st.ab_winner && st.ai_personalize ? <p className="text-zinc-500">With AI personalisation on, the AI starts from the chosen subject and may reword it.</p> : null}
                          </div>
                        );
                      })()}
                    </div>
                  ) : (
                    <input type="hidden" name="subject_b" value={st.subject_b} />
                  )}
                  <div className="rounded-lg border border-violet-200 bg-violet-50/50 p-3 text-sm">
                    <label className="flex items-center gap-2 font-medium text-violet-900">
                      <input type="checkbox" name="ai_personalize" defaultChecked={!!st.ai_personalize} /> AI personalises this email for each contact
                    </label>
                    <p className="mt-1 text-xs text-zinc-600">
                      Uses the text above as the plan, then rewrites it for each person from their contact details (and, for the first email, their website). Every personalised email waits in Review for your OK.
                    </p>
                    <textarea
                      name="ai_instructions"
                      defaultValue={st.ai_instructions}
                      rows={2}
                      placeholder="Optional: e.g. “Mention one specific thing from their website. Keep it under 90 words.”"
                      className={inputCls + " mt-2 font-sans"}
                    />
                  </div>
                  <button className={btn.primary}>Save step {i + 1}</button>
                </form>
                {!threaded && st.subject_b.trim() !== "" && !st.ab_winner && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-3 text-xs text-zinc-600">
                    End the test now and keep:
                    <form action={pickAbWinner.bind(null, id, st.id, "A")}><button className={btn.ghost}>Subject A</button></form>
                    <form action={pickAbWinner.bind(null, id, st.id, "B")}><button className={btn.ghost}>Subject B</button></form>
                  </div>
                )}
              </Card>
            );
          })}
          <form action={addStep.bind(null, id)}>
            <button className={btn.secondary + " w-full border-dashed"}>+ Add a step</button>
          </form>
        </div>

        <div className="space-y-6">
          <Card title="Settings">
            <form action={saveSequence.bind(null, id)} className="space-y-4">
              <Field label="Name"><Input name="name" defaultValue={seq.name} /></Field>
              <Field label="Send from" hint="Every email in a sequence uses the same account so replies stay in one thread.">
                <Select name="sender_id" defaultValue={seq.sender_id ?? ""}>
                  <option value="">Choose…</option>
                  {senders.map((s) => (
                    <option key={s.id} value={s.id}>{s.name} ({s.from_email})</option>
                  ))}
                </Select>
              </Field>
              <Field label="Starts when">
                <Select name="trigger_type" defaultValue={seq.trigger_type}>
                  <option value="manual">I enroll contacts myself</option>
                  <option value="list_join">A contact joins a list</option>
                  <option value="tag_added">A contact gets a tag</option>
                  <option value="signup">Someone signs up on a form</option>
                </Select>
              </Field>
              <Field label="List (for “joins a list” or a form for that list)">
                <Select name="trigger_list" defaultValue={seq.trigger_type !== "tag_added" ? seq.trigger_value : ""}>
                  <option value="">Any / not used</option>
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Tag (for “gets a tag”)">
                <Input name="trigger_tag" list="tag-options" defaultValue={seq.trigger_type === "tag_added" ? seq.trigger_value : ""} />
                <datalist id="tag-options">{tags.map((t) => <option key={t.tag} value={t.tag} />)}</datalist>
              </Field>
              <div className="space-y-2 text-sm">
                <label className="flex items-center gap-2"><input type="checkbox" name="stop_on_reply" defaultChecked={!!seq.stop_on_reply} /> Stop when they reply</label>
                <label className="flex items-center gap-2"><input type="checkbox" name="require_review" defaultChecked={!!seq.require_review} /> Hold every email for my approval (Review)</label>
                <label className="flex items-center gap-2"><input type="checkbox" name="track_opens" defaultChecked={!!seq.track_opens} /> Track opens (designed emails only)</label>
                <label className="flex items-center gap-2"><input type="checkbox" name="track_clicks" defaultChecked={!!seq.track_clicks} /> Track clicks (designed emails only)</label>
              </div>
              <div>
                <div className="mb-1 text-sm font-medium text-zinc-700">Send only on</div>
                <div className="flex flex-wrap gap-2 text-sm">
                  {DAYS.map((d, i) => (
                    <label key={d} className="flex items-center gap-1">
                      <input type="checkbox" name="send_days" value={i} defaultChecked={days.includes(String(i))} /> {d}
                    </label>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="From hour"><Input name="window_start" type="number" min={0} max={23} defaultValue={seq.window_start} /></Field>
                <Field label="Until hour"><Input name="window_end" type="number" min={1} max={24} defaultValue={seq.window_end} /></Field>
              </div>
              <Field label="Time zone" hint={`Hours and days above are in this zone. ${seq.timezone ? `It's ${timezoneNow(seq.timezone)} there now.` : `Empty = this computer (${here || "local time"}).`}`}>
                <Select name="timezone" defaultValue={seq.timezone}>
                  <option value="">This computer{here ? ` (${here})` : ""}</option>
                  {defaultTz && defaultTz !== seq.timezone && <option value={defaultTz}>{defaultTz} (your default)</option>}
                  {zones.map((z) => <option key={z} value={z}>{z}</option>)}
                </Select>
              </Field>
              <button className={btn.primary}>Save settings</button>
            </form>
          </Card>

          <Card title="Enroll contacts">
            <form action={enrollAudience.bind(null, id)} className="space-y-3 text-sm">
              <div className="max-h-40 space-y-1 overflow-auto">
                {lists.map((l) => (
                  <label key={l.id} className="flex items-center gap-2"><input type="checkbox" name="aud_lists" value={l.id} /> List: {l.name}</label>
                ))}
                {tags.map((t) => (
                  <label key={t.tag} className="flex items-center gap-2"><input type="checkbox" name="aud_tags" value={t.tag} /> Tag: {t.tag} ({t.n})</label>
                ))}
              </div>
              <p className="text-xs text-zinc-500">Only subscribed contacts are added, and nobody is added twice. You can also enroll people from the Contacts page.</p>
              <button className={btn.secondary}>Enroll</button>
            </form>
          </Card>
        </div>
      </div>

      <div className="mt-8">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-semibold">People in this sequence</h2>
          {["", "active", "replied", "completed", "stopped", "unsubscribed", "bounced"].map((s) => (
            <Link key={s} href={`/sequences/${id}${s ? `?status=${s}` : ""}`} className={"rounded-full px-3 py-1 text-xs " + (filter === s ? "bg-zinc-800 text-white" : "bg-white text-zinc-600 ring-1 ring-zinc-200")}>
              {s || "all"} {s ? `(${counts[s] ?? 0})` : `(${total})`}
            </Link>
          ))}
        </div>
        <Table head={["Contact", "Status", "Next step", "Next send", "Enrolled", ""]}>
          {enrollments.map((e) => (
            <tr key={e.id}>
              <td className={td}><Link className="text-indigo-700 hover:underline" href={`/contacts/${e.contact_id}`}>{e.email}</Link></td>
              <td className={td}><Badge>{e.status}</Badge></td>
              <td className={td}>{e.status === "active" ? `Step ${e.next_step + 1} of ${steps.length}` : "–"}</td>
              <td className={td}>{e.status !== "active" ? "–" : e.waiting ? "After the email before it is sent" : when(e.next_run_at)}</td>
              <td className={td}>{when(e.enrolled_at)}</td>
              <td className={td}>
                {e.status === "active" && (
                  <form action={stopEnrollment.bind(null, id, e.id)}><button className={btn.ghost}>Stop</button></form>
                )}
              </td>
            </tr>
          ))}
        </Table>
        {!enrollments.length && <p className="mt-3 text-sm text-zinc-500">Nobody here yet.</p>}
      </div>
    </>
  );
}
