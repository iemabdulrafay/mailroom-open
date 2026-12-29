import Link from "next/link";
import { all, get } from "@/lib/db";
import { retryFailed, runNow } from "@/lib/actions/system";
import { workerStatus } from "@/lib/engine";
import { Badge, btn, PageHeader, Table, td, when } from "@/components/ui";
import { Flash } from "@/components/flash";

export const metadata = { title: "Outbox" };

const TABS = ["queued", "sent", "failed", "skipped", "held"] as const;

export default async function OutboxPage({ searchParams }: { searchParams: Promise<{ status?: string; ok?: string }> }) {
  const sp = await searchParams;
  const status = TABS.includes(sp.status as (typeof TABS)[number]) ? sp.status! : "queued";
  const counts = Object.fromEntries(
    all<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM messages GROUP BY status").map((r) => [r.status, r.n]),
  ) as Record<string, number>;
  const rows = all<{ id: number; kind: string; to_email: string; subject: string; status: string; scheduled_at: string; sent_at: string | null; error: string | null; sender: string | null; source: string | null }>(
    `SELECT m.id, m.kind, m.to_email, m.subject, m.status, m.scheduled_at, m.sent_at, m.error, s.from_email AS sender,
       COALESCE(c.name, q.name) AS source
     FROM messages m LEFT JOIN senders s ON s.id = m.sender_id LEFT JOIN campaigns c ON c.id = m.campaign_id
     LEFT JOIN enrollments e ON e.id = m.enrollment_id LEFT JOIN sequences q ON q.id = e.sequence_id
     WHERE m.status = ? ORDER BY ${status === "sent" ? "m.sent_at DESC" : "m.scheduled_at, m.id"} LIMIT 300`,
    status,
  );
  const w = workerStatus();
  const nextDue = get<{ t: string | null }>("SELECT MIN(scheduled_at) AS t FROM messages WHERE status = 'queued'")!.t;

  return (
    <>
      <PageHeader
        title="Outbox"
        sub={
          <>
            Every email Mailroom has queued or sent. Worker: {w.running ? `running, last run ${w.lastTick ? new Date(w.lastTick).toLocaleTimeString() : "starting…"}` : "not running"}
            {w.lastError ? ` · error: ${w.lastError}` : ""}
            {status === "queued" && nextDue ? ` · next due ${when(nextDue)}` : ""}
          </>
        }
        actions={
          <>
            {status === "failed" && (counts.failed ?? 0) > 0 && (
              <form action={retryFailed.bind(null, undefined)}><button className={btn.secondary}>Retry all failed</button></form>
            )}
            <form action={runNow}><button className={btn.secondary}>Process queue now</button></form>
          </>
        }
      />
      <Flash ok={sp.ok} />
      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Link key={t} href={`/outbox?status=${t}`} className={"rounded-full px-3 py-1 text-sm " + (status === t ? "bg-zinc-800 text-white" : "bg-white text-zinc-600 ring-1 ring-zinc-200")}>
            {t === "held" ? "paused" : t} ({counts[t] ?? 0})
          </Link>
        ))}
      </div>
      <Table head={["To", "Subject", "From", "Source", status === "sent" ? "Sent" : "Due", "Note"]}>
        {rows.map((m) => (
          <tr key={m.id} className="hover:bg-zinc-50">
            <td className={td}>{m.to_email}</td>
            <td className={td + " max-w-64 truncate"}>
              <Link href={`/outbox/${m.id}`} className="text-indigo-700 hover:underline">{m.subject || "(no subject)"}</Link>
            </td>
            <td className={td}>{m.sender ?? "rotating"}</td>
            <td className={td}>{m.kind === "test" ? <Badge tone="draft">test</Badge> : (m.source ?? m.kind)}</td>
            <td className={td}>{when(status === "sent" ? m.sent_at : m.scheduled_at)}</td>
            <td className={td + " max-w-72 truncate text-xs text-zinc-500"} title={m.error ?? ""}>{m.error}</td>
          </tr>
        ))}
      </Table>
      {!rows.length && <p className="mt-3 text-sm text-zinc-500">Nothing here.</p>}
    </>
  );
}
