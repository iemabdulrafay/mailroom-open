import Link from "next/link";
import { notFound } from "next/navigation";
import { all, get } from "@/lib/db";
import { allTags } from "@/lib/contacts";
import { audienceContacts, linksArePublic, parseAudience } from "@/lib/engine";
import type { Format } from "@/lib/render";
import {
  campaignSubmit, cancelCampaign, deleteCampaign, duplicateCampaign, pauseCampaign, resumeCampaign, unscheduleCampaign,
} from "@/lib/actions/campaigns";
import { Badge, btn, Card, Field, Input, Notice, PageHeader, pct, Select, Stat, Table, td, when } from "@/components/ui";
import { Flash } from "@/components/flash";
import { ConfirmButton } from "@/components/confirm-button";
import { EmailEditor, type TemplateOption } from "@/components/email-editor";

/** Value for a datetime-local input: the saved time, or one hour from now. */
function toLocalInput(saved: string | null): string {
  const d = saved ? new Date(saved.replace(" ", "T") + "Z") : new Date(new Date().getTime() + 3600_000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

type Campaign = {
  id: number; name: string; subject: string; preheader: string; format: Format; body: string; sender_id: number | null;
  audience: string; status: string; scheduled_at: string | null; track_opens: number; track_clicks: number;
  started_at: string | null; finished_at: string | null;
};

export default async function CampaignPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  const id = Number((await params).id);
  const sp = await searchParams;
  const c = get<Campaign>("SELECT * FROM campaigns WHERE id = ?", id);
  if (!c) notFound();
  const editable = c.status === "draft" || c.status === "scheduled";

  return (
    <>
      <PageHeader
        title={c.name}
        sub={
          <span className="flex items-center gap-2">
            <Badge>{c.status}</Badge>
            {c.status === "scheduled" && <span>Sends {when(c.scheduled_at)}</span>}
            {c.started_at && <span>Started {when(c.started_at)}</span>}
            {c.finished_at && <span>· Finished {when(c.finished_at)}</span>}
          </span>
        }
        actions={
          <>
            <Link href="/campaigns" className={btn.secondary}>All campaigns</Link>
            <form action={duplicateCampaign.bind(null, id)}><button className={btn.secondary}>Duplicate</button></form>
            {c.status === "scheduled" && (
              <form action={unscheduleCampaign.bind(null, id)}><button className={btn.secondary}>Unschedule</button></form>
            )}
            {c.status === "sending" && (
              <form action={pauseCampaign.bind(null, id)}><button className={btn.secondary}>Pause</button></form>
            )}
            {c.status === "paused" && (
              <form action={resumeCampaign.bind(null, id)}><button className={btn.primary}>Resume</button></form>
            )}
            {(c.status === "sending" || c.status === "paused") && (
              <form action={cancelCampaign.bind(null, id)}>
                <ConfirmButton message="Cancel the rest of this campaign? Emails already sent stay sent." className={btn.danger}>Cancel</ConfirmButton>
              </form>
            )}
            {["draft", "scheduled", "sent", "cancelled"].includes(c.status) && (
              <form action={deleteCampaign.bind(null, id)}>
                <ConfirmButton message="Delete this campaign and its stats? This can't be undone." className={btn.danger}>Delete</ConfirmButton>
              </form>
            )}
          </>
        }
      />
      <Flash ok={sp.ok} err={sp.err} />
      {editable ? <Editor c={c} /> : <Report c={c} />}
    </>
  );
}

function Editor({ c }: { c: Campaign }) {
  const aud = parseAudience(c.audience);
  const recipients = audienceContacts(aud).length;
  const lists = all<{ id: number; name: string; n: number }>(
    `SELECT l.id, l.name, COUNT(c.id) AS n FROM lists l LEFT JOIN list_members m ON m.list_id = l.id
     LEFT JOIN contacts c ON c.id = m.contact_id AND c.status = 'subscribed' GROUP BY l.id ORDER BY l.name`,
  );
  const tags = allTags();
  const senders = all<{ id: number; name: string; from_email: string; daily_limit: number }>(
    "SELECT id, name, from_email, daily_limit FROM senders WHERE active = 1 ORDER BY id",
  );
  const templates = all<TemplateOption>("SELECT id, name, subject, format, body FROM templates ORDER BY name");
  const totalDaily = senders.reduce((a, s) => a + s.daily_limit, 0);
  const localValue = toLocalInput(c.scheduled_at);
  const isLocal = !linksArePublic();

  return (
    <form action={campaignSubmit.bind(null, c.id)} className="space-y-6">
      {/* Pressing Enter in a field just saves. */}
      <button name="intent" value="save" tabIndex={-1} aria-hidden className="absolute -left-[9999px]" />
      <Card title="1. Who gets it">
        <div className="mb-4 max-w-md">
          <Field label="Campaign name (internal)"><Input name="name" defaultValue={c.name} /></Field>
        </div>
        <label className="mb-4 flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" name="aud_all" value="1" defaultChecked={aud.all} /> Everyone who is subscribed
        </label>
        <div className="grid gap-6 md:grid-cols-3">
          <div>
            <div className="mb-2 text-sm font-medium text-zinc-700">Lists</div>
            <div className="max-h-56 space-y-1 overflow-auto">
              {lists.map((l) => (
                <label key={l.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="aud_lists" value={l.id} defaultChecked={aud.lists.includes(l.id)} />
                  {l.name} <span className="text-zinc-400">({l.n})</span>
                </label>
              ))}
              {!lists.length && <p className="text-sm text-zinc-500">No lists yet.</p>}
            </div>
          </div>
          <div>
            <div className="mb-2 text-sm font-medium text-zinc-700">…or contacts tagged</div>
            <div className="max-h-56 space-y-1 overflow-auto">
              {tags.map((t) => (
                <label key={t.tag} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="aud_tags" value={t.tag} defaultChecked={aud.tags.includes(t.tag)} />
                  {t.tag} <span className="text-zinc-400">({t.n})</span>
                </label>
              ))}
              {!tags.length && <p className="text-sm text-zinc-500">No tags yet.</p>}
            </div>
          </div>
          <div>
            <div className="mb-2 text-sm font-medium text-zinc-700">Leave out anyone tagged</div>
            <div className="max-h-56 space-y-1 overflow-auto">
              {tags.map((t) => (
                <label key={t.tag} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="aud_exclude" value={t.tag} defaultChecked={aud.excludeTags.includes(t.tag)} />
                  {t.tag}
                </label>
              ))}
            </div>
          </div>
        </div>
        <p className="mt-4 text-sm">
          <strong>{recipients.toLocaleString()}</strong> subscribed contacts match (as last saved). Unsubscribed and bounced contacts are always left out.
        </p>
      </Card>

      <Card title="2. Sender & tracking">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Send from" hint={`Rotating uses every active account (up to ${totalDaily.toLocaleString()} emails per 24h combined).`}>
            <Select name="sender_id" defaultValue={c.sender_id ?? ""}>
              <option value="">Rotate across all active accounts</option>
              {senders.map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({s.from_email}, {s.daily_limit}/day)</option>
              ))}
            </Select>
          </Field>
          <div className="space-y-2 pt-6 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" name="track_opens" defaultChecked={!!c.track_opens} /> Track opens</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="track_clicks" defaultChecked={!!c.track_clicks} /> Track link clicks</label>
          </div>
        </div>
        {recipients > totalDaily && totalDaily > 0 && (
          <div className="mt-4">
            <Notice tone="warn">
              {recipients.toLocaleString()} recipients is more than your accounts can send in 24 hours ({totalDaily.toLocaleString()}). The campaign will take about {Math.ceil(recipients / totalDaily)} days to finish.
            </Notice>
          </div>
        )}
        {isLocal && (
          <div className="mt-4">
            <Notice tone="info">
              Reply mode: Mailroom isn&apos;t reachable online, so emails say &ldquo;reply &lsquo;unsubscribe&rsquo; to stop&rdquo; instead of a link,
              and open/click tracking is off. Set a public address in Settings to turn on links and tracking.
            </Notice>
          </div>
        )}
      </Card>

      <Card title="3. Content">
        <EmailEditor subject={c.subject} body={c.body} format={c.format} preheader={c.preheader} templates={templates} showPreheader />
      </Card>

      <Card title="4. Test and send">
        <div className="grid gap-6 md:grid-cols-3">
          <div className="space-y-2">
            <Field label="Send a test to"><Input name="test_to" type="email" placeholder="you@yourdomain.com" /></Field>
            <button name="intent" value="test" className={btn.secondary}>Save & send test</button>
          </div>
          <div className="space-y-2">
            <Field label="Schedule for"><Input name="scheduled_at" type="datetime-local" defaultValue={localValue} /></Field>
            <button name="intent" value="schedule" className={btn.secondary}>Save & schedule</button>
          </div>
          <div className="space-y-2">
            <div className="text-sm font-medium text-zinc-700">Send now</div>
            <p className="text-xs text-zinc-500">Saves first, then starts sending to {recipients.toLocaleString()} contacts.</p>
            <ConfirmButton
              name="intent"
              value="send"
              message={`Start sending this campaign to ${recipients} contacts now? Sent emails can't be recalled.`}
              className={btn.primary}
            >
              Send now
            </ConfirmButton>
          </div>
        </div>
        <div className="mt-6 border-t border-zinc-100 pt-4">
          <button name="intent" value="save" className={btn.secondary}>Save draft</button>
        </div>
      </Card>
    </form>
  );
}

function Report({ c }: { c: Campaign }) {
  const st = get<Record<string, number>>(
    `SELECT COUNT(*) AS total,
       SUM(status = 'sent') AS sent, SUM(status IN ('queued', 'sending', 'held')) AS waiting, SUM(status = 'failed') AS failed,
       SUM(status = 'skipped') AS skipped, SUM(opened_at IS NOT NULL) AS opened, SUM(clicked_at IS NOT NULL) AS clicked,
       SUM(replied_at IS NOT NULL) AS replied, SUM(bounced_at IS NOT NULL) AS bounced
     FROM messages WHERE campaign_id = ?`,
    c.id,
  )!;
  const unsub = get<{ n: number }>(
    "SELECT COUNT(DISTINCT e.contact_id) AS n FROM events e JOIN messages m ON m.id = e.message_id WHERE m.campaign_id = ? AND e.type = 'unsubscribe'",
    c.id,
  )!.n;
  const links = all<{ detail: string; n: number; people: number }>(
    `SELECT e.detail, COUNT(*) AS n, COUNT(DISTINCT e.contact_id) AS people FROM events e JOIN messages m ON m.id = e.message_id
     WHERE m.campaign_id = ? AND e.type = 'click' GROUP BY e.detail ORDER BY people DESC LIMIT 20`,
    c.id,
  );
  const recipients = all<{ id: number; to_email: string; status: string; sent_at: string | null; opened_at: string | null; clicked_at: string | null; error: string | null; contact_id: number | null }>(
    "SELECT id, to_email, status, sent_at, opened_at, clicked_at, error, contact_id FROM messages WHERE campaign_id = ? ORDER BY id LIMIT 300",
    c.id,
  );
  const n = (k: string) => st[k] ?? 0;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat label="Sent" value={`${n("sent")} / ${n("total")}`} sub={n("waiting") ? `${n("waiting")} waiting` : undefined} />
        <Stat label="Opened" value={pct(n("opened"), n("sent"))} sub={`${n("opened")} people (approximate)`} />
        <Stat label="Clicked" value={pct(n("clicked"), n("sent"))} sub={`${n("clicked")} people`} />
        <Stat label="Unsubscribed" value={unsub} sub={`${n("bounced")} bounced · ${n("failed")} failed`} />
      </div>
      <Card title="Email">
        <p className="text-sm"><span className="text-zinc-500">Subject:</span> {c.subject}</p>
        <details className="mt-2">
          <summary className="cursor-pointer text-sm text-zinc-500">Show content</summary>
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 text-xs">{c.body}</pre>
        </details>
      </Card>
      {links.length > 0 && (
        <Card title="Links clicked">
          <Table head={["Link", "People", "Clicks"]}>
            {links.map((l) => (
              <tr key={l.detail}>
                <td className={td + " max-w-xl truncate"}>{l.detail}</td>
                <td className={td}>{l.people}</td>
                <td className={td}>{l.n}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      <Card title={`Recipients${n("total") > 300 ? " (first 300)" : ""}`}>
        <Table head={["Email", "Status", "Sent", "Opened", "Clicked", "Note"]}>
          {recipients.map((r) => (
            <tr key={r.id}>
              <td className={td}>
                {r.contact_id ? <Link className="text-indigo-700 hover:underline" href={`/contacts/${r.contact_id}`}>{r.to_email}</Link> : r.to_email}
              </td>
              <td className={td}><Badge>{r.status}</Badge></td>
              <td className={td}>{when(r.sent_at)}</td>
              <td className={td}>{r.opened_at ? "✓" : ""}</td>
              <td className={td}>{r.clicked_at ? "✓" : ""}</td>
              <td className={td + " max-w-64 truncate text-xs text-zinc-500"}>{r.error}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
