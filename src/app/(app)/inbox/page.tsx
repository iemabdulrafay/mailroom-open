import Link from "next/link";
import { Sparkles } from "lucide-react";
import { all, get } from "@/lib/db";
import { aiReady } from "@/lib/ai/provider";
import { REPLY_LABELS } from "@/lib/ai/writer";
import { markOtherSeen, retriageReply, saveDraft, sendReply, setReplyStatus } from "@/lib/actions/inbox";
import { Badge, btn, Empty, inputCls, Notice, PageHeader, when } from "@/components/ui";
import { Flash } from "@/components/flash";

export const metadata = { title: "Inbox" };

const LABEL_TEXT: Record<string, string> = {
  interested: "Interested",
  question: "Question",
  not_now: "Not now",
  not_interested: "Not interested",
  unsubscribe: "Asked to stop",
  out_of_office: "Out of office",
  wrong_person: "Wrong person",
  other: "Other",
};

type Row = {
  id: number;
  from_email: string;
  subject: string;
  body: string;
  received_at: string;
  label: string;
  summary: string;
  draft: string;
  ai_status: string;
  ai_error: string | null;
  status: string;
  contact_id: number | null;
  first_name: string | null;
  company: string | null;
  contact_status: string | null;
  seq_name: string | null;
  agent_name: string | null;
  campaign_name: string | null;
};

type Other = { id: number; kind: string; from_email: string; from_name: string; subject: string; contact_id: number | null; detail: string; received_at: string; seen: number; account: string | null };

const OTHER_KIND: Record<string, { label: string; tone: string; note: string }> = {
  bounce: { label: "Bounce", tone: "failed", note: "An email couldn't be delivered." },
  auto: { label: "Auto-reply", tone: "draft", note: "An automatic message, such as an away notice." },
  other: { label: "Other mail", tone: "draft", note: "Not a reply to anything Mailroom sent." },
};

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; label?: string; show?: string }> }) {
  const sp = await searchParams;
  const show = sp.show === "handled" ? "handled" : sp.show === "other" ? "other" : "new";
  const otherNew = get<{ n: number }>("SELECT COUNT(*) AS n FROM other_mail WHERE seen = 0")!.n;
  if (show === "other") return <OtherMail ok={sp.ok} err={sp.err} otherNew={otherNew} />;
  const label = REPLY_LABELS.includes(sp.label as (typeof REPLY_LABELS)[number]) ? sp.label : "";
  const counts = Object.fromEntries(
    all<{ label: string; n: number }>("SELECT label, COUNT(*) AS n FROM replies WHERE status = ? GROUP BY label", show).map((r) => [r.label, r.n]),
  ) as Record<string, number>;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const rows = all<Row>(
    `SELECT r.*, c.first_name, c.company, c.status AS contact_status, q.name AS seq_name, a.name AS agent_name, cp.name AS campaign_name
     FROM replies r
     LEFT JOIN contacts c ON c.id = r.contact_id
     LEFT JOIN messages m ON m.id = r.message_id
     LEFT JOIN enrollments e ON e.id = m.enrollment_id
     LEFT JOIN sequences q ON q.id = e.sequence_id
     LEFT JOIN agents a ON a.id = q.agent_id
     LEFT JOIN campaigns cp ON cp.id = m.campaign_id
     WHERE r.status = ? ${label ? "AND r.label = ?" : ""}
     ORDER BY r.received_at DESC LIMIT 100`,
    ...(label ? [show, label] : [show]),
  );
  const ai = aiReady();
  const pending = rows.filter((r) => r.ai_status === "pending").length;

  return (
    <>
      <PageHeader
        title="Inbox"
        sub="Replies to your emails, read by AI: a label, a one-line summary and a draft answer. You decide what gets sent."
      />
      <Flash ok={sp.ok} err={sp.err} />
      {!ai.ok && pending > 0 && (
        <div className="mb-4">
          <Notice tone="warn">{pending} repl{pending === 1 ? "y is" : "ies are"} waiting to be read by AI. {ai.reason}</Notice>
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        {(["new", "handled"] as const).map((s) => (
          <Link key={s} href={`/inbox?show=${s}`} className={"rounded-full px-3 py-1 text-sm " + (show === s && !label ? "bg-zinc-800 text-white" : "bg-white text-zinc-600 ring-1 ring-zinc-200")}>
            {s === "new" ? "To do" : "Done"}
            {show === s ? ` (${total})` : ""}
          </Link>
        ))}
        <Link href="/inbox?show=other" className="rounded-full bg-white px-3 py-1 text-sm text-zinc-600 ring-1 ring-zinc-200">
          Bounces &amp; other mail{otherNew ? ` (${otherNew} new)` : ""}
        </Link>
        <span className="mx-1 self-center text-zinc-300">|</span>
        {REPLY_LABELS.filter((l) => counts[l]).map((l) => (
          <Link key={l} href={`/inbox?show=${show}&label=${l}`} className={"rounded-full px-3 py-1 text-sm " + (label === l ? "bg-zinc-800 text-white" : "bg-white text-zinc-600 ring-1 ring-zinc-200")}>
            {LABEL_TEXT[l]} ({counts[l]})
          </Link>
        ))}
      </div>
      {!rows.length && (
        <Empty title={show === "new" ? "No replies to deal with" : "Nothing marked done yet"}>
          Mailroom checks each sending account&apos;s inbox every 5 minutes (when IMAP is filled in on the sending account). Replies to your campaigns and sequences show up here.
          Bounces, auto-replies and other mail are under <Link href="/inbox?show=other" className="underline">Bounces &amp; other mail</Link>.
        </Empty>
      )}
      <div className="space-y-4">
        {rows.map((r) => (
          <form key={r.id} id={`r${r.id}`} action={sendReply.bind(null, r.id)} className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              {r.label ? <Badge tone={r.label}>{LABEL_TEXT[r.label] ?? r.label}</Badge> : <Badge tone="draft">not read yet</Badge>}
              {r.contact_id ? (
                <Link href={`/contacts/${r.contact_id}`} className="font-medium text-zinc-900 hover:underline">
                  {r.first_name || r.from_email}
                </Link>
              ) : (
                <span className="font-medium">{r.from_email}</span>
              )}
              {r.company && <span className="text-zinc-500">· {r.company}</span>}
              <span className="text-zinc-400">· re: {r.seq_name ?? r.campaign_name ?? "your email"}</span>
              {r.agent_name && <Badge tone="ai">agent: {r.agent_name}</Badge>}
              {r.contact_status && r.contact_status !== "subscribed" && <Badge tone={r.contact_status}>{r.contact_status}</Badge>}
              <span className="ml-auto text-xs text-zinc-400">{when(r.received_at)}</span>
            </div>
            {r.summary && (
              <p className="mb-2 flex items-start gap-1.5 text-sm text-violet-900">
                <Sparkles size={14} className="mt-0.5 shrink-0" /> {r.summary}
              </p>
            )}
            {r.ai_error && <p className="mb-2 text-xs text-red-600">AI couldn&apos;t read this: {r.ai_error}</p>}
            <details className="mb-3" open={!r.summary}>
              <summary className="cursor-pointer text-xs text-zinc-500">Their message: “{r.subject}”</summary>
              <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 font-sans text-sm text-zinc-800">{r.body || "(empty)"}</pre>
            </details>
            {r.label === "unsubscribe" ? (
              <p className="text-sm text-zinc-600">They asked to stop, so Mailroom unsubscribed them. No answer needed.</p>
            ) : (
              <>
                <textarea
                  name="draft"
                  defaultValue={r.draft}
                  rows={Math.min(14, Math.max(4, r.draft.split("\n").length + 1))}
                  placeholder="Write your answer…"
                  className={inputCls + " font-sans"}
                  aria-label="Your answer"
                />
                <p className="mt-1 text-xs text-zinc-500">Sent as a plain reply in the same thread, from the account they wrote to.</p>
              </>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {r.label !== "unsubscribe" && r.contact_status === "subscribed" && <button className={btn.primary}>Send answer</button>}
              {r.label !== "unsubscribe" && (
                <button formAction={saveDraft.bind(null, r.id)} className={btn.secondary}>
                  Save draft
                </button>
              )}
              <button formAction={retriageReply.bind(null, r.id)} className={btn.secondary}>
                <Sparkles size={14} /> {r.label ? "AI: read again" : "AI: read now"}
              </button>
              <button formAction={setReplyStatus.bind(null, r.id, r.status === "new" ? "handled" : "new")} className={btn.ghost + " ml-auto"}>
                {r.status === "new" ? "Mark done (no answer)" : "Move back to To do"}
              </button>
            </div>
          </form>
        ))}
      </div>
    </>
  );
}

function OtherMail({ ok, err, otherNew }: { ok?: string; err?: string; otherNew: number }) {
  const rows = all<Other>(
    `SELECT o.*, s.from_email AS account FROM other_mail o LEFT JOIN senders s ON s.id = o.sender_id ORDER BY o.received_at DESC LIMIT 200`,
  );
  return (
    <>
      <PageHeader
        title="Inbox"
        sub="Bounces, automatic replies and other mail in your sending accounts. Mailroom already acted on bounces; nothing here needs an answer from Mailroom."
      />
      <Flash ok={ok} err={err} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Link href="/inbox" className="rounded-full bg-white px-3 py-1 text-sm text-zinc-600 ring-1 ring-zinc-200">To do</Link>
        <Link href="/inbox?show=handled" className="rounded-full bg-white px-3 py-1 text-sm text-zinc-600 ring-1 ring-zinc-200">Done</Link>
        <span className="rounded-full bg-zinc-800 px-3 py-1 text-sm text-white">Bounces &amp; other mail{otherNew ? ` (${otherNew} new)` : ""}</span>
        {otherNew > 0 && (
          <form action={markOtherSeen} className="ml-auto"><button className={btn.ghost}>Mark all as seen</button></form>
        )}
      </div>
      {!rows.length ? (
        <Empty title="Nothing here yet">Mail that isn&apos;t a reply (bounce notices, away messages, newsletters) is listed here after the next inbox check.</Empty>
      ) : (
        <div className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 bg-white">
          {rows.map((o) => {
            const k = OTHER_KIND[o.kind] ?? OTHER_KIND.other;
            return (
              <div key={o.id} className={"flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3 text-sm " + (o.seen ? "" : "bg-indigo-50/40")}>
                <Badge tone={k.tone}>{k.label}</Badge>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-zinc-900">{o.subject || "(no subject)"}</div>
                  <div className="truncate text-xs text-zinc-500">
                    From {o.from_name ? `${o.from_name} <${o.from_email}>` : o.from_email}
                    {o.account ? ` · to ${o.account}` : ""}
                  </div>
                  {(o.detail || o.contact_id) && (
                    <div className="mt-0.5 text-xs text-zinc-600">
                      {o.detail}
                      {o.contact_id ? <> · <Link href={`/contacts/${o.contact_id}`} className="text-indigo-700 underline">open contact</Link></> : null}
                    </div>
                  )}
                </div>
                <span className="shrink-0 text-xs text-zinc-400">{when(o.received_at)}</span>
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-3 text-xs text-zinc-500">Only the sender, subject and date are kept here. Open your webmail to read these emails.</p>
    </>
  );
}
