import Link from "next/link";
import { all, get, getSetting, sqlNow } from "@/lib/db";
import { dueFollowUps } from "@/lib/followups";
import { Badge, btn, Card, Notice, PageHeader, pct, Stat, Table, td, when } from "@/components/ui";
import { Flash } from "@/components/flash";
import { SendingStatusCard } from "@/components/sending-status";

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const since = (h: number) => sqlNow(new Date(Date.now() - h * 3600_000));
  const one = (sql: string, ...p: (string | number)[]) => get<{ n: number }>(sql, ...p)!.n ?? 0;
  const contacts = one("SELECT COUNT(*) AS n FROM contacts WHERE status = 'subscribed'");
  const newContacts = one("SELECT COUNT(*) AS n FROM contacts WHERE created_at >= ?", since(24 * 7));
  const sent30 = one("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent' AND kind != 'test' AND sent_at >= ?", since(24 * 30));
  const opened30 = one("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent' AND kind != 'test' AND html IS NOT NULL AND opened_at IS NOT NULL AND sent_at >= ?", since(24 * 30));
  const trackable30 = one("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent' AND kind != 'test' AND html IS NOT NULL AND sent_at >= ?", since(24 * 30));
  const replies30 = one("SELECT COUNT(*) AS n FROM messages WHERE replied_at >= ?", since(24 * 30));
  const queued = one("SELECT COUNT(*) AS n FROM messages WHERE status = 'queued'");
  const failed = one("SELECT COUNT(*) AS n FROM messages WHERE status = 'failed' AND sent_at IS NULL AND created_at >= ?", since(24 * 7));
  const senders = all<{ id: number; name: string; from_email: string; daily_limit: number; active: number; last_error: string | null; paused_reason: string }>("SELECT * FROM senders ORDER BY id");
  const usedBy = (id: number) => one("SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND sent_at >= ?", id, since(24));
  const campaigns = all<{ id: number; name: string; status: string; sent: number; opened: number }>(
    `SELECT c.id, c.name, c.status,
       (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.status = 'sent') AS sent,
       (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.opened_at IS NOT NULL) AS opened
     FROM campaigns c ORDER BY c.id DESC LIMIT 5`,
  );
  const replies = all<{ contact_id: number; email: string; subject: string; replied_at: string }>(
    `SELECT m.contact_id, c.email, m.subject, m.replied_at FROM messages m JOIN contacts c ON c.id = m.contact_id
     WHERE m.replied_at IS NOT NULL ORDER BY m.replied_at DESC LIMIT 8`,
  );
  const hasLists = one("SELECT COUNT(*) AS n FROM lists");

  const steps = [
    { done: senders.length > 0, label: "Add a sending account (your Gmail with an App Password)", href: "/senders" },
    { done: hasLists > 0, label: "Create a list", href: "/lists" },
    { done: contacts > 0, label: "Add or import contacts", href: "/contacts/import" },
    { done: !!getSetting("footer_address").trim(), label: "Add your business name and postal address for the email footer", href: "/settings" },
    { done: !!getSetting("ai_profile").trim(), label: "Optional: describe your business so the AI can write for you", href: "/settings#ai" },
  ];

  const toReview = get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE status = 'review'")!.n;
  const followUps = dueFollowUps().length;
  const newReplies = get<{ n: number }>("SELECT COUNT(*) AS n FROM replies WHERE status = 'new'")!.n;
  const questions = get<{ n: number }>("SELECT COUNT(*) AS n FROM agent_notes WHERE kind = 'question'")!.n;

  return (
    <>
      <PageHeader title="Dashboard" />
      <Flash ok={sp.ok} err={sp.err} />
      <SendingStatusCard />
      {(toReview > 0 || newReplies > 0 || questions > 0 || followUps > 0) && (
        <div className="mb-6 flex flex-wrap gap-3">
          {followUps > 0 && <Link href="/deals" className={btn.secondary}>{followUps} follow-up{followUps === 1 ? "" : "s"} due</Link>}
          {toReview > 0 && <Link href="/review" className={btn.primary}>{toReview} email{toReview === 1 ? "" : "s"} waiting for your OK</Link>}
          {newReplies > 0 && <Link href="/inbox" className={btn.secondary}>{newReplies} repl{newReplies === 1 ? "y" : "ies"} to deal with</Link>}
          {questions > 0 && <Link href="/agents" className={btn.secondary}>{questions} question{questions === 1 ? "" : "s"} from your agents</Link>}
        </div>
      )}
      {steps.some((s) => !s.done) && (
        <Card title="Getting started" className="mb-6">
          <ol className="space-y-2 text-sm">
            {steps.map((s, i) => (
              <li key={i} className="flex items-center gap-3">
                <span className={"flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold " + (s.done ? "bg-emerald-100 text-emerald-700" : "bg-zinc-100 text-zinc-600")}>
                  {s.done ? "✓" : i + 1}
                </span>
                {s.done ? <span className="text-zinc-400 line-through">{s.label}</span> : <Link href={s.href} className="text-indigo-700 hover:underline">{s.label}</Link>}
              </li>
            ))}
          </ol>
        </Card>
      )}
      {failed > 0 && (
        <div className="mb-6">
          <Notice tone="error">{failed} {failed === 1 ? "email" : "emails"} failed this week. <Link href="/outbox?status=failed" className="underline">See why</Link></Notice>
        </div>
      )}
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Subscribed contacts" value={contacts.toLocaleString()} sub={`+${newContacts} this week`} />
        <Stat label="Sent, 30 days" value={sent30.toLocaleString()} sub={`${queued} waiting in queue`} />
        <Stat label="Open rate, 30 days" value={pct(opened30, trackable30)} sub="Designed emails only, approximate" />
        <Stat label="Replies, 30 days" value={replies30} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Sending accounts, last 24h" actions={<Link href="/senders" className={btn.ghost}>Manage</Link>}>
          {senders.length === 0 ? (
            <p className="text-sm text-zinc-500">None yet.</p>
          ) : (
            <ul className="space-y-3">
              {senders.map((s) => {
                const used = usedBy(s.id);
                return (
                  <li key={s.id}>
                    <div className="flex justify-between text-sm">
                      <span>{s.from_email} {!s.active && <Badge>off</Badge>} {s.paused_reason && <Badge tone="failed">paused: bounces</Badge>} {s.last_error && <Badge tone="failed">problem</Badge>}</span>
                      <span className="text-zinc-500">{used} / {s.daily_limit}</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full bg-zinc-100">
                      <div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${Math.min(100, (used / s.daily_limit) * 100)}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <Card title="Latest replies">
          {replies.length === 0 ? (
            <p className="text-sm text-zinc-500">No replies detected yet. Replies are found by checking each account&apos;s inbox (IMAP).</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {replies.map((r, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <Link href={`/contacts/${r.contact_id}`} className="truncate text-indigo-700 hover:underline">{r.email}</Link>
                  <span className="shrink-0 text-zinc-500">{when(r.replied_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {campaigns.length > 0 && (
        <div className="mt-6">
          <h2 className="mb-3 text-lg font-semibold">Recent campaigns</h2>
          <Table head={["Campaign", "Status", "Sent", "Opened"]}>
            {campaigns.map((c) => (
              <tr key={c.id}>
                <td className={td}><Link href={`/campaigns/${c.id}`} className="text-indigo-700 hover:underline">{c.name}</Link></td>
                <td className={td}><Badge>{c.status}</Badge></td>
                <td className={td}>{c.sent}</td>
                <td className={td}>{pct(c.opened, c.sent)}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </>
  );
}
