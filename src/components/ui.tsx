import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export const inputCls =
  "w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm outline-none placeholder:text-zinc-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:bg-zinc-50";

export const btn = {
  primary:
    "inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500 disabled:opacity-50",
  secondary:
    "inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 shadow-sm hover:bg-zinc-50 disabled:opacity-50",
  danger:
    "inline-flex items-center justify-center gap-2 rounded-lg border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50",
  ghost: "inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-zinc-600 hover:bg-zinc-100",
};

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">{title}</h1>
        {sub && <p className="mt-1 text-sm text-zinc-500">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, children, className, actions }: { title?: string; children: ReactNode; className?: string; actions?: ReactNode }) {
  return (
    <section className={cx("rounded-xl border border-zinc-200 bg-white shadow-sm", className)}>
      {title && (
        <div className="flex items-center justify-between border-b border-zinc-100 px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-800">{title}</h2>
          {actions}
        </div>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-zinc-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-zinc-500">{hint}</span>}
    </label>
  );
}

export function Input(props: ComponentProps<"input">) {
  return <input {...props} className={cx(inputCls, props.className)} />;
}

export function Textarea(props: ComponentProps<"textarea">) {
  return <textarea {...props} className={cx(inputCls, "font-mono", props.className)} />;
}

export function Select(props: ComponentProps<"select">) {
  return <select {...props} className={cx(inputCls, props.className)} />;
}

const badgeColors: Record<string, string> = {
  subscribed: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  active: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  sent: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  completed: "bg-sky-50 text-sky-700 ring-sky-600/20",
  replied: "bg-violet-50 text-violet-700 ring-violet-600/20",
  sending: "bg-amber-50 text-amber-700 ring-amber-600/20",
  queued: "bg-amber-50 text-amber-700 ring-amber-600/20",
  scheduled: "bg-amber-50 text-amber-700 ring-amber-600/20",
  draft: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  paused: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  off: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  skipped: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  stopped: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  unsubscribed: "bg-orange-50 text-orange-700 ring-orange-600/20",
  bounced: "bg-red-50 text-red-700 ring-red-600/20",
  failed: "bg-red-50 text-red-700 ring-red-600/20",
  cancelled: "bg-red-50 text-red-700 ring-red-600/20",
  ai: "bg-violet-50 text-violet-700 ring-violet-600/20",
  review: "bg-violet-50 text-violet-700 ring-violet-600/20",
  interested: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  question: "bg-sky-50 text-sky-700 ring-sky-600/20",
  not_now: "bg-amber-50 text-amber-700 ring-amber-600/20",
  not_interested: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  unsubscribe: "bg-orange-50 text-orange-700 ring-orange-600/20",
  out_of_office: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  wrong_person: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  other: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  new: "bg-indigo-50 text-indigo-700 ring-indigo-600/20",
  handled: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  done: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  error: "bg-red-50 text-red-700 ring-red-600/20",
  running: "bg-amber-50 text-amber-700 ring-amber-600/20",
};

export function Badge({ children, tone }: { children: ReactNode; tone?: string }) {
  const key = tone ?? String(children);
  return (
    <span
      className={cx(
        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset",
        badgeColors[key] ?? "bg-indigo-50 text-indigo-700 ring-indigo-600/20",
      )}
    >
      {children}
    </span>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-zinc-900">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-zinc-500">{sub}</div>}
    </div>
  );
}

export function Empty({ title, children, href, cta }: { title: string; children?: ReactNode; href?: string; cta?: string }) {
  return (
    <div className="rounded-xl border border-dashed border-zinc-300 bg-white px-6 py-12 text-center">
      <p className="font-medium text-zinc-800">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-sm text-zinc-500">{children}</p>}
      {href && cta && (
        <Link href={href} className={cx(btn.primary, "mt-4")}>
          {cta}
        </Link>
      )}
    </div>
  );
}

export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white shadow-sm">
      <table className="min-w-full divide-y divide-zinc-200 text-sm">
        <thead className="bg-zinc-50">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="whitespace-nowrap px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-zinc-500">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">{children}</tbody>
      </table>
    </div>
  );
}

export const td = "whitespace-nowrap px-4 py-2.5 text-zinc-700";

export function Notice({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "warn" | "error" | "ok" }) {
  const c = {
    info: "border-sky-200 bg-sky-50 text-sky-800",
    warn: "border-amber-200 bg-amber-50 text-amber-900",
    error: "border-red-200 bg-red-50 text-red-800",
    ok: "border-emerald-200 bg-emerald-50 text-emerald-800",
  }[tone];
  return <div className={cx("rounded-lg border px-4 py-3 text-sm", c)}>{children}</div>;
}

export function pct(n: number, d: number): string {
  if (!d) return "–";
  return `${Math.round((n / d) * 1000) / 10}%`;
}

/** SQLite UTC timestamp → local display. */
export function when(s: string | null | undefined): string {
  if (!s) return "–";
  const d = new Date(s.replace(" ", "T") + "Z");
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
