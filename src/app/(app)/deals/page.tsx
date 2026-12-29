import Link from "next/link";
import { all } from "@/lib/db";
import { setStage } from "@/lib/actions/deals";
import { setFollowUp } from "@/lib/actions/leads";
import { dueFollowUps } from "@/lib/followups";
import { STAGES } from "@/lib/stages";
import { PageHeader, Stat, pct, when } from "@/components/ui";
import { Flash } from "@/components/flash";

export const metadata = { title: "Deals" };
export const dynamic = "force-dynamic";

type Row = {
  id: number;
  email: string;
  first_name: string;
  company: string;
  stage: string;
  stage_at: string | null;
  deal_value: number | null;
  follow_up_at: string | null;
  last_label: string | null;
  last_summary: string | null;
};

const money = (n: number) => "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });

function daysSince(s: string | null): string {
  if (!s) return "";
  const d = Math.floor((Date.now() - new Date(s.replace(" ", "T") + "Z").getTime()) / 86_400_000);
  return d <= 0 ? "moved here today" : d === 1 ? "here 1 day" : `here ${d} days`;
}

/** A date n days from today, as YYYY-MM-DD (local time). */
function inDays(n: number): string {
  const d = new Date(Date.now() + n * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default async function DealsPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const rows = all<Row>(
    `SELECT c.id, c.email, c.first_name, c.company, c.stage, c.stage_at, c.deal_value, c.follow_up_at,
       (SELECT r.label FROM replies r WHERE r.contact_id = c.id ORDER BY r.received_at DESC LIMIT 1) AS last_label,
       (SELECT r.summary FROM replies r WHERE r.contact_id = c.id ORDER BY r.received_at DESC LIMIT 1) AS last_summary
     FROM contacts c WHERE c.stage != '' ORDER BY c.stage_at DESC LIMIT 1000`,
  );
  const by = (id: string) => rows.filter((r) => r.stage === id);
  const n = (id: string) => by(id).length;
  const reached = (ids: string[]) => rows.filter((r) => ids.includes(r.stage)).length;
  const contacted = rows.length;
  const replied = reached(["replied", "call", "proposal", "won"]);
  const calls = reached(["call", "proposal", "won"]);
  const wonValue = by("won").reduce((a, r) => a + (r.deal_value ?? 0), 0);
  const due = dueFollowUps();
  const openValue = rows.filter((r) => ["call", "proposal"].includes(r.stage)).reduce((a, r) => a + (r.deal_value ?? 0), 0);

  return (
    <>
      <PageHeader
        title="Deals"
        sub="Where each lead stands. Mailroom moves people to Contacted when a sequence emails them and to Replied when they answer; you move them on from there."
      />
      <Flash ok={sp.ok} err={sp.err} />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="On the board" value={contacted} />
        <Stat label="Replied" value={replied} sub={`${pct(replied, contacted)} of contacted`} />
        <Stat label="Calls booked" value={calls} sub={`${pct(calls, replied)} of replies`} />
        <Stat label="Won" value={n("won")} sub={wonValue ? money(wonValue) : undefined} />
        <Stat label="Open deal value" value={openValue ? money(openValue) : "–"} sub="Call booked + proposal" />
      </div>
      {due.length > 0 && (
        <section className="mb-6 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
          <h2 className="mb-2 text-sm font-semibold text-amber-900">Follow-ups due ({due.length})</h2>
          <ul className="space-y-2">
            {due.slice(0, 20).map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <Link href={`/contacts/${f.id}`} className="font-medium text-zinc-900 hover:text-indigo-700">
                  {f.company || f.first_name || f.email}
                </Link>
                <span className="text-zinc-600">{f.reason}</span>
                <span className="ml-auto flex gap-1">
                  <form action={setFollowUp.bind(null, f.id)}>
                    <input type="hidden" name="back" value="/deals" />
                    <input type="hidden" name="follow_up" value={inDays(3)} />
                    <button className="rounded-md border border-zinc-300 bg-white px-2 py-0.5 text-xs hover:bg-zinc-50">Remind me in 3 days</button>
                  </form>
                  {f.reason.startsWith("Follow-up date") && (
                    <form action={setFollowUp.bind(null, f.id)}>
                      <input type="hidden" name="back" value="/deals" />
                      <input type="hidden" name="follow_up" value="" />
                      <button className="rounded-md bg-zinc-800 px-2 py-0.5 text-xs text-white hover:bg-zinc-700">Done</button>
                    </form>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!rows.length ? (
        <p className="rounded-xl border border-dashed border-zinc-300 bg-white p-8 text-center text-sm text-zinc-500">
          Nobody on the board yet. Contacts appear here once a sequence emails them.
        </p>
      ) : (
        <div className="grid gap-3 overflow-x-auto pb-2 [grid-template-columns:repeat(6,minmax(220px,1fr))]">
          {STAGES.map((s) => (
            <section key={s.id} className="flex min-w-0 flex-col rounded-xl bg-zinc-100/70 p-2">
              <header className="mb-2 px-1">
                <div className="flex items-baseline justify-between">
                  <h2 className="text-sm font-semibold text-zinc-800">{s.label}</h2>
                  <span className="text-xs text-zinc-500">{n(s.id)}</span>
                </div>
                <p className="text-[11px] text-zinc-500">{s.hint}</p>
              </header>
              <div className="space-y-2">
                {by(s.id).slice(0, 100).map((r) => (
                  <div key={r.id} className="rounded-lg border border-zinc-200 bg-white p-2.5 text-sm shadow-sm">
                    <Link href={`/contacts/${r.id}`} className="block truncate font-medium text-zinc-900 hover:text-indigo-700">
                      {r.company || r.first_name || r.email}
                    </Link>
                    <div className="truncate text-xs text-zinc-500">{r.first_name && r.company ? `${r.first_name} · ` : ""}{r.email}</div>
                    {r.last_summary && <p className="mt-1 line-clamp-2 text-xs text-zinc-600">“{r.last_summary}”</p>}
                    <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-400">
                      <span title={when(r.stage_at)}>{daysSince(r.stage_at)}</span>
                      {r.follow_up_at && <span title="Follow-up date">⏰ {r.follow_up_at.slice(5)}</span>}
                      {r.deal_value ? <span className="font-medium text-emerald-700">{money(r.deal_value)}</span> : null}
                    </div>
                    <form action={setStage.bind(null, r.id)} className="mt-2 flex gap-1">
                      <input type="hidden" name="back" value="/deals" />
                      <select name="stage" defaultValue={r.stage} className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-1.5 py-1 text-xs" aria-label="Stage">
                        {STAGES.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                        <option value="">Take off the board</option>
                      </select>
                      <input name="value" inputMode="decimal" placeholder="$" defaultValue={r.deal_value ?? ""} className="w-16 rounded-md border border-zinc-300 px-1.5 py-1 text-xs" aria-label="Deal value in dollars" />
                      <button className="rounded-md bg-zinc-800 px-2 py-1 text-xs font-medium text-white hover:bg-zinc-700">Save</button>
                    </form>
                  </div>
                ))}
                {n(s.id) > 100 && <p className="px-1 text-xs text-zinc-500">…and {n(s.id) - 100} more</p>}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
