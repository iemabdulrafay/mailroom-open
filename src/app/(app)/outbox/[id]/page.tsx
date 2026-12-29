import Link from "next/link";
import { notFound } from "next/navigation";
import { get } from "@/lib/db";
import { cancelQueued, retryFailed } from "@/lib/actions/system";
import { Badge, btn, Card, PageHeader, when } from "@/components/ui";
import { Flash } from "@/components/flash";

export default async function MessagePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string }> }) {
  const id = Number((await params).id);
  const sp = await searchParams;
  const m = get<{
    id: number; to_email: string; subject: string; html: string | null; text: string; status: string; error: string | null;
    sent_at: string | null; scheduled_at: string; opened_at: string | null; open_count: number; clicked_at: string | null;
    click_count: number; replied_at: string | null; bounced_at: string | null; message_id: string; contact_id: number | null; from_email: string | null;
  }>("SELECT m.*, s.from_email FROM messages m LEFT JOIN senders s ON s.id = m.sender_id WHERE m.id = ?", id);
  if (!m) notFound();
  return (
    <>
      <PageHeader
        title={m.subject || "(no subject)"}
        sub={<span className="flex items-center gap-2"><Badge>{m.status}</Badge> To {m.to_email} · from {m.from_email ?? "next free account"}</span>}
        actions={
          <>
            <Link href="/outbox" className={btn.secondary}>Outbox</Link>
            {m.contact_id && <Link href={`/contacts/${m.contact_id}`} className={btn.secondary}>Contact</Link>}
            {m.status === "failed" && !m.bounced_at && <form action={retryFailed.bind(null, id)}><button className={btn.primary}>Retry</button></form>}
            {(m.status === "queued" || m.status === "held") && <form action={cancelQueued.bind(null, id)}><button className={btn.danger}>Don&apos;t send</button></form>}
          </>
        }
      />
      <Flash ok={sp.ok} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Details" className="lg:col-span-1">
          <dl className="space-y-2 text-sm">
            {[
              ["Due", when(m.scheduled_at)],
              ["Sent", when(m.sent_at)],
              ["Opened", m.opened_at ? `${when(m.opened_at)} (${m.open_count}×)` : "–"],
              ["Clicked", m.clicked_at ? `${when(m.clicked_at)} (${m.click_count}×)` : "–"],
              ["Replied", when(m.replied_at)],
              ["Bounced", when(m.bounced_at)],
              ["Message-ID", m.message_id],
              ["Problem", m.error ?? "–"],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs uppercase tracking-wide text-zinc-500">{k}</dt>
                <dd className="break-all">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card title="Email" className="lg:col-span-2">
          {m.html ? (
            <iframe title="Email" sandbox="" srcDoc={m.html} className="h-[600px] w-full rounded-lg border border-zinc-100" />
          ) : (
            <pre className="whitespace-pre-wrap font-sans text-sm">{m.text}</pre>
          )}
        </Card>
      </div>
    </>
  );
}
