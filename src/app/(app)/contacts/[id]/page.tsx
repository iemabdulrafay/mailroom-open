import Link from "next/link";
import { notFound } from "next/navigation";
import { X } from "lucide-react";
import { all, get } from "@/lib/db";
import { parseFields, tagsOf, type Contact } from "@/lib/contacts";
import { checkOneContact } from "@/lib/actions/contacts";
import { setStage } from "@/lib/actions/deals";
import { blockContact, lookForAltEmail, runSiteCheck, setFollowUp, switchToAltEmail } from "@/lib/actions/leads";
import { cachedSiteCheck, contactSite, siteProblems } from "@/lib/sitecheck";
import { blockedBy } from "@/lib/blocklist";
import { STAGES } from "@/lib/stages";
import { CHECK_LABEL, type CheckResult } from "@/lib/verify";
import {
  contactAddList, contactAddTag, contactEnroll, contactRemoveList, contactRemoveTag, deleteContact, setContactStatus,
  updateContact,
} from "@/lib/actions/contacts";
import { Badge, btn, Card, Field, Input, PageHeader, Select, Table, td, Textarea, when } from "@/components/ui";
import { Flash } from "@/components/flash";
import { ConfirmButton } from "@/components/confirm-button";

export default async function ContactPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  const id = Number((await params).id);
  const sp = await searchParams;
  const c = get<Contact>("SELECT * FROM contacts WHERE id = ?", id);
  if (!c) notFound();
  const fields = parseFields(c);
  const tags = tagsOf(id);
  const memberOf = all<{ id: number; name: string }>(
    "SELECT l.id, l.name FROM lists l JOIN list_members m ON m.list_id = l.id WHERE m.contact_id = ? ORDER BY l.name",
    id,
  );
  const lists = all<{ id: number; name: string }>("SELECT id, name FROM lists ORDER BY name");
  const sequences = all<{ id: number; name: string }>("SELECT id, name FROM sequences ORDER BY name");
  const enrollments = all<{ id: number; sequence_id: number; name: string; status: string; next_step: number; next_run_at: string | null }>(
    `SELECT e.id, e.sequence_id, s.name, e.status, e.next_step, e.next_run_at FROM enrollments e
     JOIN sequences s ON s.id = e.sequence_id WHERE e.contact_id = ? ORDER BY e.enrolled_at DESC`,
    id,
  );
  const messages = all<{ id: number; subject: string; status: string; sent_at: string | null; opened_at: string | null; clicked_at: string | null; replied_at: string | null; kind: string; created_at: string }>(
    "SELECT id, subject, status, sent_at, opened_at, clicked_at, replied_at, kind, created_at FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 50",
    id,
  );
  const events = all<{ type: string; detail: string; created_at: string }>(
    "SELECT type, detail, created_at FROM events WHERE contact_id = ? ORDER BY id DESC LIMIT 30",
    id,
  );
  const name = [c.first_name, c.last_name].filter(Boolean).join(" ");
  const site = contactSite(c.email, fields);
  const check = site ? cachedSiteCheck(site) : null;
  const problems = check ? siteProblems(check) : [];
  const block = blockedBy(c.email);

  return (
    <>
      <PageHeader
        title={name || c.email}
        sub={
          <span className="flex items-center gap-2">
            {name && <span>{c.email}</span>} <Badge>{c.status}</Badge> <span>Added {when(c.created_at)} · source: {c.source}</span>
            {c.email_check ? (
              <span className={c.email_check === "ok" ? "text-emerald-700" : c.email_check === "role" || c.email_check === "disposable" ? "text-amber-700" : "text-red-700"}>
                · {CHECK_LABEL[c.email_check as CheckResult] ?? c.email_check}
              </span>
            ) : null}
          </span>
        }
        actions={
          <>
            <form action={setStage.bind(null, c.id)} className="flex items-center gap-1">
              <input type="hidden" name="back" value={`/contacts/${c.id}`} />
              <select name="stage" defaultValue={c.stage ?? ""} aria-label="Deal stage" className="rounded-lg border border-zinc-300 bg-white px-2 py-2 text-sm">
                <option value="">Not on the Deals board</option>
                {STAGES.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <button className={btn.secondary}>Set stage</button>
            </form>
            <form action={checkOneContact.bind(null, c.id)}><button className={btn.secondary}>Check address</button></form>
            <Link href="/contacts" className={btn.secondary}>Back to contacts</Link>
          </>
        }
      />
      <Flash ok={sp.ok} err={sp.err} />
      {block && (
        <p className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          On your <Link href="/contacts/blocked" className="font-medium underline">do-not-contact list</Link> ({block.value}
          {block.reason ? `: ${block.reason}` : ""}). Mailroom won&apos;t email them.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {c.status === "bounced" && (
            <Card title="This address bounced">
              <div className="space-y-3 text-sm">
                {c.alt_email ? (
                  <>
                    <p>
                      Their website lists another address: <b>{c.alt_email}</b>. Check it looks right (the owner&apos;s or office address,
                      not a supplier&apos;s), then switch.
                    </p>
                    <form action={switchToAltEmail.bind(null, c.id)} className="flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-1.5">
                        <input type="checkbox" name="restart" defaultChecked={enrollments.some((e) => e.status === "bounced")} /> Start their sequence again
                        with the new address
                      </label>
                      <button className={btn.primary}>Switch to {c.alt_email}</button>
                    </form>
                  </>
                ) : (
                  <p className="text-zinc-600">
                    {c.alt_checked_at
                      ? `Mailroom looked on ${site || "their website"} ${when(c.alt_checked_at)} and found no other address.`
                      : "Mailroom will look on their website for another address in a minute or two."}
                  </p>
                )}
                {site && (
                  <form action={lookForAltEmail.bind(null, c.id)}>
                    <button className={btn.secondary}>Look on {site} again</button>
                  </form>
                )}
              </div>
            </Card>
          )}

          {site && (
            <Card title={`Website check · ${site}`}>
              <div className="space-y-2 text-sm">
                {!check ? (
                  <p className="text-zinc-500">Not checked yet. It runs on its own before the AI writes their first outreach email.</p>
                ) : !check.ok ? (
                  <p className="text-amber-700">Couldn&apos;t check it: {check.error}</p>
                ) : (
                  <>
                    <p className="text-zinc-600">
                      {check.speed ? `Google PageSpeed (mobile): ${check.speed.score}/100${check.speed.lcpSeconds ? `, main content after ${check.speed.lcpSeconds} s` : ""}. ` : check.speedError ? `${check.speedError}. ` : ""}
                      {check.https ? "https ✓ · " : ""}
                      {check.mobileTag ? "set up for phones ✓ · " : ""}
                      {check.contactForm ? "contact form ✓ · " : ""}
                      {check.clickToCall ? "tap-to-call ✓" : ""}
                    </p>
                    {problems.length > 0 ? (
                      <ul className="list-disc space-y-0.5 pl-5 text-amber-800">
                        {problems.map((p, n) => <li key={n}>{p}</li>)}
                      </ul>
                    ) : (
                      <p className="text-emerald-700">No obvious problems found, so the AI won&apos;t claim any.</p>
                    )}
                    <p className="text-xs text-zinc-400">Checked {when(check.checkedAt)}</p>
                  </>
                )}
                <form action={runSiteCheck.bind(null, c.id)}>
                  <button className={btn.secondary}>{check ? "Check again" : "Check now"}</button>
                </form>
              </div>
            </Card>
          )}
          <Card title="Details">
            <form action={updateContact.bind(null, id)} className="grid gap-4 sm:grid-cols-3">
              <Field label="First name"><Input name="first_name" defaultValue={c.first_name} /></Field>
              <Field label="Last name"><Input name="last_name" defaultValue={c.last_name} /></Field>
              <Field label="Company"><Input name="company" defaultValue={c.company} /></Field>
              <div className="sm:col-span-3">
                <Field label="Custom fields" hint={<>One per line as <code>name: value</code>. Use them in emails as <code>{"{{name}}"}</code>.</>}>
                  <Textarea name="fields" rows={3} defaultValue={Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join("\n")} />
                </Field>
              </div>
              <div className="sm:col-span-3">
                <Field label="Notes"><Textarea name="notes" rows={2} defaultValue={c.notes} className="font-sans" /></Field>
              </div>
              <div><button className={btn.primary}>Save</button></div>
            </form>
          </Card>

          <Card title="Emails">
            {messages.length === 0 ? (
              <p className="text-sm text-zinc-500">No emails yet.</p>
            ) : (
              <Table head={["Subject", "Type", "Status", "Sent", "Engagement"]}>
                {messages.map((m) => (
                  <tr key={m.id}>
                    <td className={td + " max-w-64 truncate"}>
                      <Link className="text-indigo-700 hover:underline" href={`/outbox/${m.id}`}>{m.subject}</Link>
                    </td>
                    <td className={td}>{m.kind}</td>
                    <td className={td}><Badge>{m.status}</Badge></td>
                    <td className={td}>{when(m.sent_at)}</td>
                    <td className={td}>
                      <span className="flex gap-1">
                        {m.opened_at && <Badge tone="sent">opened</Badge>}
                        {m.clicked_at && <Badge tone="completed">clicked</Badge>}
                        {m.replied_at && <Badge tone="replied">replied</Badge>}
                      </span>
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>

          <Card title="Activity">
            {events.length === 0 ? (
              <p className="text-sm text-zinc-500">Nothing yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {events.map((e, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="w-40 shrink-0 text-zinc-500">{when(e.created_at)}</span>
                    <span className="font-medium">{e.type}</span>
                    <span className="truncate text-zinc-500">{e.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card title="Lists">
            <ul className="mb-3 space-y-1 text-sm">
              {memberOf.map((l) => (
                <li key={l.id} className="flex items-center justify-between">
                  <span>{l.name}</span>
                  <form action={contactRemoveList.bind(null, id, l.id)}>
                    <button className={btn.ghost} title="Remove from list"><X size={14} /></button>
                  </form>
                </li>
              ))}
              {!memberOf.length && <li className="text-zinc-500">Not on any list.</li>}
            </ul>
            <form action={contactAddList.bind(null, id)} className="flex gap-2">
              <Select name="list_id">
                {lists.filter((l) => !memberOf.some((m) => m.id === l.id)).map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </Select>
              <button className={btn.secondary}>Add</button>
            </form>
          </Card>

          <Card title="Tags">
            <div className="mb-3 flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <form key={t} action={contactRemoveTag.bind(null, id, t)}>
                  <button className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs text-zinc-700 hover:bg-red-50 hover:text-red-700">
                    {t} <X size={12} />
                  </button>
                </form>
              ))}
              {!tags.length && <span className="text-sm text-zinc-500">No tags.</span>}
            </div>
            <form action={contactAddTag.bind(null, id)} className="flex gap-2">
              <Input name="tag" placeholder="New tag" />
              <button className={btn.secondary}>Add</button>
            </form>
          </Card>

          <Card title="Sequences">
            <ul className="mb-3 space-y-2 text-sm">
              {enrollments.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-2">
                  <Link href={`/sequences/${e.sequence_id}`} className="truncate text-indigo-700 hover:underline">{e.name}</Link>
                  <Badge>{e.status}</Badge>
                </li>
              ))}
              {!enrollments.length && <li className="text-zinc-500">Not in any sequence.</li>}
            </ul>
            {sequences.length > 0 && (
              <form action={contactEnroll.bind(null, id)} className="flex gap-2">
                <Select name="sequence_id">
                  {sequences.map((q) => (
                    <option key={q.id} value={q.id}>{q.name}</option>
                  ))}
                </Select>
                <button className={btn.secondary}>Enroll</button>
              </form>
            )}
          </Card>

          <Card title="Follow-up reminder">
            <form action={setFollowUp.bind(null, c.id)} className="space-y-2 text-sm">
              <input type="hidden" name="back" value={`/contacts/${c.id}`} />
              <Input name="follow_up" type="date" defaultValue={c.follow_up_at ?? ""} aria-label="Follow up on" />
              <p className="text-xs text-zinc-500">Shows on Deals and in the morning reminder on that day. Clear it once done.</p>
              <button className={btn.secondary}>Save date</button>
            </form>
          </Card>

          <Card title="Do not contact">
            <form action={blockContact.bind(null, c.id)} className="space-y-2 text-sm">
              <Input name="reason" placeholder="Why (optional): client, competitor, asked by phone…" />
              <div className="flex flex-wrap gap-2">
                <button name="scope" value="email" className={btn.secondary}>Never email {c.email}</button>
                <button name="scope" value="domain" className={btn.secondary}>Never email anyone @{c.email.split("@")[1]}</button>
              </div>
            </form>
          </Card>

          <Card title="Subscription">
            <form action={setContactStatus.bind(null, id)} className="space-y-3 text-sm">
              <Select name="status" defaultValue={c.status}>
                <option value="subscribed">Subscribed</option>
                <option value="unsubscribed">Unsubscribed</option>
                <option value="bounced">Bounced</option>
              </Select>
              {c.status !== "subscribed" && (
                <label className="flex items-start gap-2 text-zinc-600">
                  <input type="checkbox" name="confirm" value="yes" className="mt-0.5" />
                  This person asked to be subscribed again.
                </label>
              )}
              <button className={btn.secondary}>Update status</button>
            </form>
          </Card>

          <form action={deleteContact.bind(null, id)}>
            <ConfirmButton message="Delete this contact and their email history? This can't be undone." className={btn.danger + " w-full"}>Delete contact</ConfirmButton>
          </form>
        </div>
      </div>
    </>
  );
}
