import Link from "next/link";
import { Plus } from "lucide-react";
import { all } from "@/lib/db";
import { createCampaign } from "@/lib/actions/campaigns";
import { Badge, btn, Empty, PageHeader, pct, Table, td, when } from "@/components/ui";
import { Flash } from "@/components/flash";

export const metadata = { title: "Campaigns" };

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  const sp = await searchParams;
  const rows = all<{
    id: number; name: string; subject: string; status: string; scheduled_at: string | null; started_at: string | null;
    created_at: string; total: number; sent: number; opened: number; clicked: number;
  }>(
    `SELECT c.*,
       (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id) AS total,
       (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.status = 'sent') AS sent,
       (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.opened_at IS NOT NULL) AS opened,
       (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.clicked_at IS NOT NULL) AS clicked
     FROM campaigns c ORDER BY c.id DESC`,
  );
  return (
    <>
      <PageHeader
        title="Campaigns"
        sub="One email sent to a list or tag, such as a newsletter or announcement."
        actions={
          <form action={createCampaign}>
            <button className={btn.primary}><Plus size={16} /> New campaign</button>
          </form>
        }
      />
      <Flash ok={sp.ok} />
      {rows.length === 0 ? (
        <Empty title="No campaigns yet">Create one, pick who gets it, write it (or load a template), send yourself a test, then send or schedule.</Empty>
      ) : (
        <Table head={["Campaign", "Status", "Sent", "Opened", "Clicked", "Date"]}>
          {rows.map((c) => (
            <tr key={c.id} className="hover:bg-zinc-50">
              <td className={td}>
                <Link href={`/campaigns/${c.id}`} className="font-medium text-indigo-700 hover:underline">{c.name}</Link>
                <div className="max-w-80 truncate text-xs text-zinc-500">{c.subject}</div>
              </td>
              <td className={td}><Badge>{c.status}</Badge></td>
              <td className={td}>{c.total ? `${c.sent} / ${c.total}` : "–"}</td>
              <td className={td}>{pct(c.opened, c.sent)}</td>
              <td className={td}>{pct(c.clicked, c.sent)}</td>
              <td className={td}>{when(c.started_at ?? c.scheduled_at ?? c.created_at)}</td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
