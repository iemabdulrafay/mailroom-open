import Link from "next/link";
import { buildReport, type Bucket } from "@/lib/report";
import { Card, PageHeader, Stat, pct } from "@/components/ui";

export const metadata = { title: "What's working" };
export const dynamic = "force-dynamic";

/** Under this many emails a difference is mostly luck, so the page says so instead of crowning a winner. */
const ENOUGH = 20;

const PERIODS = [
  { d: 30, label: "30 days" },
  { d: 90, label: "90 days" },
  { d: 0, label: "All time" },
];

function Rows({ rows, empty }: { rows: Bucket[]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-zinc-500">{empty}</p>;
  const best = Math.max(...rows.filter((r) => r.sent >= ENOUGH).map((r) => r.replied / r.sent), 0);
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-xs text-zinc-500">
          <th className="py-1 pr-3 font-medium"></th>
          <th className="py-1 pr-3 text-right font-medium">Sent</th>
          <th className="py-1 pr-3 text-right font-medium">Replies</th>
          <th className="w-2/5 py-1 pr-3 font-medium">Reply rate</th>
          <th className="py-1 pr-3 text-right font-medium">Positive</th>
          <th className="py-1 text-right font-medium">Bounced</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const rate = r.sent ? r.replied / r.sent : 0;
          const few = r.sent < ENOUGH;
          return (
            <tr key={r.key} className="border-t border-zinc-100">
              <td className="py-1.5 pr-3">{r.label}</td>
              <td className="py-1.5 pr-3 text-right tabular-nums">{r.sent}</td>
              <td className="py-1.5 pr-3 text-right tabular-nums">{r.replied}</td>
              <td className="py-1.5 pr-3">
                <div className="flex items-center gap-2">
                  <div className="h-2 flex-1 rounded-full bg-zinc-100">
                    <div
                      className={"h-2 rounded-full " + (few ? "bg-zinc-300" : rate === best && best > 0 ? "bg-emerald-500" : "bg-indigo-400")}
                      style={{ width: `${Math.min(100, rate * 100 * 4)}%` }}
                    />
                  </div>
                  <span className={"w-24 text-right text-xs tabular-nums " + (few ? "text-zinc-400" : "text-zinc-700")}>
                    {pct(r.replied, r.sent)}
                    {few ? " (too few)" : ""}
                  </span>
                </div>
              </td>
              <td className="py-1.5 pr-3 text-right tabular-nums">{r.positive}</td>
              <td className={"py-1.5 text-right tabular-nums " + (r.sent && r.bounced / r.sent > 0.03 ? "text-red-600" : "")}>{r.bounced}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const sp = await searchParams;
  const days = PERIODS.some((p) => String(p.d) === sp.days) ? Number(sp.days) : 90;
  const r = buildReport(days);
  const t = r.totals;
  return (
    <>
      <PageHeader
        title="What's working"
        sub="Reply rates of the emails you sent, split by step, subject version, day, time and how personal they were. A reply counts when someone answers that email; positive means the AI read it as interested or a question."
        actions={
          <div className="flex gap-1">
            {PERIODS.map((p) => (
              <Link
                key={p.d}
                href={`/reports?days=${p.d}`}
                className={"rounded-lg px-3 py-1.5 text-sm " + (p.d === days ? "bg-zinc-900 text-white" : "border border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50")}
              >
                {p.label}
              </Link>
            ))}
          </div>
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Emails sent" value={t.sent} />
        <Stat label="Replies" value={t.replied} sub={`${pct(t.replied, t.sent)} reply rate`} />
        <Stat label="Positive replies" value={t.positive} sub={`${pct(t.positive, t.sent)} of sent`} />
        <Stat label="Bounced" value={t.bounced} sub={`${pct(t.bounced, t.sent)} (keep under 2%)`} />
        <Stat label="Typical time to reply" value={r.medianReplyHours === null ? "–" : r.medianReplyHours < 48 ? `${r.medianReplyHours} h` : `${Math.round(r.medianReplyHours / 24)} days`} />
      </div>
      {t.sent < 50 && (
        <p className="mb-6 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-600">
          Only {t.sent} email{t.sent === 1 ? "" : "s"} so far. Groups under {ENOUGH} emails are greyed out: with so few, one reply more or less changes
          the rate a lot, so don&apos;t change what you do because of them yet. Cold email usually gets 1 to 5% replies.
        </p>
      )}
      <div className="space-y-6">
        <Card title="By sequence email">
          <Rows rows={r.bySequenceStep} empty="No sequence emails sent in this period." />
        </Card>
        {r.byVersion.length > 0 && (
          <Card title="Subject line A/B tests">
            <Rows rows={r.byVersion} empty="" />
          </Card>
        )}
        <Card title="How personal the email was">
          <Rows rows={r.byPersonal} empty="No sequence emails sent in this period." />
        </Card>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title={`By day sent (${r.tz})`}>
            <Rows rows={r.byWeekday} empty="Nothing sent yet." />
          </Card>
          <Card title={`By time sent (${r.tz})`}>
            <Rows rows={r.byHour} empty="Nothing sent yet." />
          </Card>
        </div>
        {r.labels.length > 0 && (
          <Card title="What the replies said">
            <ul className="flex flex-wrap gap-3 text-sm">
              {r.labels.map((l) => (
                <li key={l.label} className="rounded-lg bg-zinc-100 px-3 py-1">
                  {l.label.replace(/_/g, " ")}: <b>{l.n}</b>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}
