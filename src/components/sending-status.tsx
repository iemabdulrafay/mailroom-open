import Link from "next/link";
import { CircleCheck, CircleAlert, Clock, ListTodo } from "lucide-react";
import { sendingStatus, type Blocker } from "@/lib/status";
import { resumeSender } from "@/lib/actions/senders";
import { btn, Card } from "./ui";

const look: Record<Blocker["tone"], { icon: React.ReactNode; row: string }> = {
  stop: { icon: <CircleAlert size={18} className="shrink-0 text-red-600" />, row: "border-red-200 bg-red-50" },
  wait: { icon: <Clock size={18} className="shrink-0 text-amber-600" />, row: "border-amber-200 bg-amber-50" },
  todo: { icon: <ListTodo size={18} className="shrink-0 text-indigo-600" />, row: "border-zinc-200 bg-white" },
};

/** Dashboard box: is Mailroom sending, and if not, every reason why, with the fix next to it. */
export function SendingStatusCard() {
  const st = sendingStatus();
  const order = { stop: 0, wait: 1, todo: 2 };
  const blockers = [...st.blockers].sort((a, b) => order[a.tone] - order[b.tone]);
  const stopped = blockers.some((b) => b.tone === "stop");
  return (
    <Card title="Is Mailroom sending?" className="mb-6">
      <p className={"mb-3 flex items-center gap-2 text-sm font-semibold " + (stopped ? "text-red-700" : st.sending || !st.queued ? "text-emerald-700" : "text-amber-800")}>
        {stopped ? <CircleAlert size={18} /> : st.sending || !st.queued ? <CircleCheck size={18} /> : <Clock size={18} />}
        {st.headline}
      </p>
      {blockers.length > 0 && (
        <ul className="space-y-2">
          {blockers.map((b) => (
            <li key={b.key} className={"flex flex-wrap items-start gap-3 rounded-lg border p-3 text-sm " + look[b.tone].row}>
              {look[b.tone].icon}
              <div className="min-w-0 flex-1">
                <p className="font-medium text-zinc-900">{b.title}</p>
                {b.detail && <p className="mt-0.5 text-zinc-700">{b.detail}</p>}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {b.resumeSenderId && (
                  <form action={resumeSender.bind(null, b.resumeSenderId)}>
                    <input type="hidden" name="back" value="/" />
                    <button className={btn.primary}>Resume sending</button>
                  </form>
                )}
                {b.href && (
                  <Link href={b.href} className={btn.secondary}>
                    {b.link ?? "Open"}
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
