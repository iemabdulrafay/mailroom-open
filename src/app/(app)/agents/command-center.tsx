import Link from "next/link";
import type { ReactNode } from "react";
import {
  Activity, ArrowRight, Bot, BrainCircuit, CheckCheck, CircleAlert, Clock, HeartHandshake, Inbox, ListChecks, Pause,
  PenLine, Play, Plus, Reply, Send, Server, ShieldCheck, Sparkles, UserCheck, Users,
} from "lucide-react";
import type { CommandData, AgentCard } from "@/lib/command";
import { createAgent, runAgentNow, setAgentStatus } from "@/lib/actions/agents";
import { cx } from "@/components/ui";

type Icon = typeof Bot;

const panel = "rounded-2xl border border-white/[0.07] bg-white/[0.025] shadow-[0_1px_0_0_rgba(255,255,255,0.04)_inset]";
const fmt = (n: number) => n.toLocaleString();

function ago(d: Date | null, now: Date): string {
  if (!d) return "–";
  const s = Math.round((d.getTime() - now.getTime()) / 1000);
  const abs = Math.abs(s);
  const unit = abs < 60 ? "now" : abs < 3600 ? `${Math.round(abs / 60)} min` : abs < 86400 ? `${Math.round(abs / 3600)} h` : `${Math.round(abs / 86400)} d`;
  if (unit === "now") return "just now";
  return s < 0 ? `${unit} ago` : `in ${unit}`;
}

/* ------------------------------------------------------------------ */
/* Network map                                                          */
/* ------------------------------------------------------------------ */

type Branch = {
  key: string;
  label: string;
  value: string;
  sub: string;
  x: number;
  y: number;
  icon: Icon;
  color: string; // hex
  href: string;
  live: boolean; // animate the link from the hub
  alert?: boolean;
  satellites: { label: string; href?: string; on?: boolean }[];
};

function NetworkMap({ d }: { d: CommandData }) {
  const cx0 = 400;
  const cy0 = 292;
  const anyAgentOn = d.agents.some((a) => a.status === "active");
  const primarySender = d.senders.find((s) => s.active);
  const branches: Branch[] = [
    {
      key: "agents", label: "AGENTS", value: fmt(d.agents.length), sub: `${d.agents.filter((a) => a.status === "active").length} on`,
      x: 400, y: 118, icon: Bot, color: "#a78bfa", href: "/agents#agents", live: anyAgentOn,
      satellites: d.agents.slice(0, 5).map((a) => ({ label: `${a.name} · ${a.running ? "working" : a.status === "active" ? "on" : "paused"}`, href: `/agents/${a.id}`, on: a.status === "active" })),
    },
    {
      key: "leads", label: "LEADS", value: fmt(d.contacts.neverContacted), sub: `not contacted · ${fmt(d.contacts.subscribed)} total`,
      x: 150, y: 218, icon: Users, color: "#38bdf8", href: "/contacts", live: d.pipeline.picked > 0,
      satellites: [
        { label: `${d.contacts.subscribed} subscribed`, href: "/contacts", on: true },
        { label: `${d.contacts.optedOut} opted out`, href: "/contacts" },
        { label: `${d.contacts.bounced} bounced`, href: "/contacts" },
      ],
    },
    {
      key: "ai", label: "AI WRITER", value: d.ai.ok ? "Ready" : "Off", sub: d.ai.ok ? `${d.ai.provider} · ${d.ai.model}` : "needs setup",
      x: 650, y: 218, icon: BrainCircuit, color: d.ai.ok ? "#818cf8" : "#f87171", href: "/settings", live: d.pipeline.writing > 0, alert: !d.ai.ok,
      satellites: [
        { label: `${d.pipeline.writing} being written`, href: "/review", on: d.pipeline.writing > 0 },
        { label: `${d.sequences} active sequence${d.sequences === 1 ? "" : "s"}`, href: "/sequences", on: d.sequences > 0 },
      ],
    },
    {
      key: "review", label: "REVIEW", value: fmt(d.pipeline.review), sub: "waiting for you",
      x: 640, y: 432, icon: CheckCheck, color: "#f472b6", href: "/review", live: d.pipeline.review > 0, alert: d.pipeline.review > 0,
      satellites: [{ label: `${d.pipeline.queued} approved, queued`, href: "/outbox", on: d.pipeline.queued > 0 }],
    },
    {
      key: "sending", label: "SENDING", value: `${d.sentToday}/${d.dailyCapacity || 0}`, sub: primarySender ? primarySender.from_email : "no account",
      x: 400, y: 486, icon: Send, color: "#34d399", href: "/senders", live: d.pipeline.queued > 0, alert: !primarySender || d.senders.some((s) => s.last_error),
      satellites: d.senders.slice(0, 3).map((s) => ({ label: `${s.from_email} · ${s.sent24h}/${s.daily_limit} today${s.last_error ? " · problem" : ""}`, href: "/senders", on: !!s.active && !s.last_error })),
    },
    {
      key: "inbox", label: "INBOX", value: fmt(d.inbox.open), sub: d.inbox.open ? "to answer" : "all caught up",
      x: 160, y: 432, icon: Inbox, color: "#fbbf24", href: "/inbox", live: d.inbox.open > 0, alert: d.inbox.open > 0,
      satellites: (d.inbox.byLabel.length ? d.inbox.byLabel : [{ label: "replies", n: d.pipeline.replied }]).slice(0, 3).map((l) => ({ label: `${l.n} ${l.label.replace(/_/g, " ")}`, href: "/inbox", on: l.n > 0 })),
    },
  ];

  return (
    <svg viewBox="0 0 800 585" className="mx-auto h-auto max-h-[640px] w-full select-none" role="img" aria-label="Map of agents, leads, AI writer, review, sending and inbox">
      <defs>
        <radialGradient id="mr-hub" cx="50%" cy="40%" r="60%">
          <stop offset="0%" stopColor="#6366f1" stopOpacity="0.55" />
          <stop offset="70%" stopColor="#312e81" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#0b0d18" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="mr-core" cx="40%" cy="35%" r="70%">
          <stop offset="0%" stopColor="#c4b5fd" />
          <stop offset="45%" stopColor="#6366f1" />
          <stop offset="100%" stopColor="#1e1b4b" />
        </radialGradient>
        <filter id="mr-glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="6" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>

      {/* orbit rings with tick marks, like a radar */}
      <circle cx={cx0} cy={cy0} r={232} fill="none" stroke="rgba(255,255,255,0.05)" strokeDasharray="1 7" strokeWidth={6} />
      <g className="mr-spin-slow" style={{ transformOrigin: `${cx0}px ${cy0}px` }}>
        <circle cx={cx0} cy={cy0} r={150} fill="none" stroke="rgba(129,140,248,0.18)" strokeDasharray="2 10" />
      </g>
      <g className="mr-spin-rev" style={{ transformOrigin: `${cx0}px ${cy0}px` }}>
        <circle cx={cx0} cy={cy0} r={112} fill="none" stroke="rgba(167,139,250,0.14)" strokeDasharray="40 18" />
      </g>
      <circle cx={cx0} cy={cy0} r={120} fill="url(#mr-hub)" />

      {/* links hub → branch */}
      {branches.map((b) => {
        const mx = (cx0 + b.x) / 2 + (b.y - cy0) * 0.12;
        const my = (cy0 + b.y) / 2 - (b.x - cx0) * 0.12;
        const path = `M ${cx0} ${cy0} Q ${mx} ${my} ${b.x} ${b.y}`;
        return (
          <g key={`l-${b.key}`}>
            <path d={path} fill="none" stroke={b.color} strokeOpacity={0.22} strokeWidth={1.5} />
            {b.live && <path d={path} fill="none" stroke={b.color} strokeOpacity={0.9} strokeWidth={2} strokeDasharray="3 14" className="mr-flow" />}
            <circle cx={mx * 0.5 + (cx0 + b.x) * 0.25} cy={my * 0.5 + (cy0 + b.y) * 0.25} r={7} fill="#0b0d18" stroke="rgba(255,255,255,0.18)" />
            <path d={`M ${mx * 0.5 + (cx0 + b.x) * 0.25 - 3} ${my * 0.5 + (cy0 + b.y) * 0.25} h 6 M ${mx * 0.5 + (cx0 + b.x) * 0.25} ${my * 0.5 + (cy0 + b.y) * 0.25 - 3} v 6`} stroke="rgba(255,255,255,0.45)" strokeWidth={1.2} />
          </g>
        );
      })}

      {/* satellites */}
      {branches.map((b) =>
        b.satellites.map((s, i) => {
          // Satellites sit on the outer side of their node (away from the hub links) and on the opposite
          // vertical side from the label, so text never collides with them.
          const sides = b.x < cx0 - 50 ? [-1] : b.x > cx0 + 50 ? [1] : [1, -1];
          const s0 = sides[i % sides.length];
          const k = Math.floor(i / sides.length);
          const v = b.y > cy0 + 40 ? -1 : 1; // label below → satellites lean up, else down
          const off = [0.12, 0.72, 1.3][Math.min(k, 2)];
          const ang = s0 > 0 ? v * off : Math.PI - v * off;
          const sx = b.x + Math.cos(ang) * 60;
          const sy = b.y + Math.sin(ang) * 60;
          const dot = (
            <g key={`s-${b.key}-${i}`} className="mr-node">
              <title>{s.label}</title>
              <line x1={b.x} y1={b.y} x2={sx} y2={sy} stroke={b.color} strokeOpacity={0.25} />
              <circle cx={sx} cy={sy} r={9} fill="#0b0d18" stroke={b.color} strokeOpacity={s.on ? 0.9 : 0.35} strokeWidth={1.5} />
              <circle cx={sx} cy={sy} r={3.5} fill={b.color} fillOpacity={s.on ? 1 : 0.35} className={s.on ? "mr-pulse" : undefined} />
            </g>
          );
          return s.href ? <a key={`a-${b.key}-${i}`} href={s.href}>{dot}</a> : dot;
        }),
      )}

      {/* hub (an SVG link: next/link can't render inside <svg>) */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/">
        <g className="mr-node">
          <title>Mailroom</title>
          <circle cx={cx0} cy={cy0} r={58} fill="#0b0d18" stroke="rgba(255,255,255,0.08)" />
          <circle cx={cx0} cy={cy0} r={44} fill="url(#mr-core)" filter="url(#mr-glow)" opacity={0.95} />
          <circle cx={cx0 - 12} cy={cy0 + 6} r={9} fill="#e0e7ff" fillOpacity={0.9} />
          <circle cx={cx0 + 8} cy={cy0 - 8} r={13} fill="#a5b4fc" fillOpacity={0.95} />
          <circle cx={cx0 + 10} cy={cy0 + 14} r={6} fill="#c7d2fe" fillOpacity={0.8} />
        </g>
      </a>

      {/* branch nodes */}
      {branches.map((b) => {
        const I = b.icon;
        const below = b.y > cy0 + 40;
        const labelY = below ? b.y + 52 : b.y - 84;
        return (
          <a key={b.key} href={b.href}>
            <g className="mr-node">
              <title>{`${b.label.toLowerCase()}: ${b.value} ${b.sub}`}</title>
              <circle cx={b.x} cy={b.y} r={34} fill={b.color} fillOpacity={0.08} />
              <circle cx={b.x} cy={b.y} r={25} fill="#0b0d18" stroke={b.color} strokeWidth={2} filter="url(#mr-glow)" />
              {b.alert && <circle cx={b.x} cy={b.y} r={30} fill="none" stroke={b.color} strokeOpacity={0.6} className="mr-ring" />}
              <I x={b.x - 11} y={b.y - 11} width={22} height={22} color={b.color} strokeWidth={2} />
              <text x={b.x} y={labelY} textAnchor="middle" fill="#e4e4e7" fontSize={13} fontWeight={600} letterSpacing={1.5}>{b.label}</text>
              <text x={b.x} y={labelY + 19} textAnchor="middle" fill="#ffffff" fontSize={18} fontWeight={600}>{b.value}</text>
              <text x={b.x} y={labelY + 35} textAnchor="middle" fill="#a1a1aa" fontSize={10.5}>{b.sub.length > 34 ? b.sub.slice(0, 33) + "…" : b.sub}</text>
            </g>
          </a>
        );
      })}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Right column                                                         */
/* ------------------------------------------------------------------ */

function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "warn" | "ok" }) {
  return (
    <div className="rounded-xl border border-white/[0.06] bg-white/[0.03] p-3.5">
      <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={cx("mt-1 text-2xl font-semibold tabular-nums", tone === "warn" ? "text-pink-300" : tone === "ok" ? "text-emerald-300" : "text-white")}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-zinc-500">{sub}</div>}
    </div>
  );
}

function Chart({ series }: { series: CommandData["series"] }) {
  const max = Math.max(4, ...series.map((s) => Math.max(s.sent, s.replies)));
  const total = series.reduce((t, s) => t + s.sent, 0);
  const replies = series.reduce((t, s) => t + s.replies, 0);
  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Last 14 days</h3>
        <div className="flex gap-3 text-[11px] text-zinc-500">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-indigo-400" /> {total} sent</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-amber-300" /> {replies} replies</span>
        </div>
      </div>
      <div className="flex h-24 items-end gap-1.5">
        {series.map((s) => (
          <div key={s.day} className="group relative flex h-full flex-1 items-end gap-px" title={`${s.label}: ${s.sent} sent, ${s.replies} replies`}>
            <div className="flex-1 rounded-t bg-indigo-400/80" style={{ height: `${Math.max(s.sent ? 6 : 2, (s.sent / max) * 100)}%`, opacity: s.sent ? 1 : 0.25 }} />
            <div className="flex-1 rounded-t bg-amber-300/90" style={{ height: `${Math.max(s.replies ? 6 : 2, (s.replies / max) * 100)}%`, opacity: s.replies ? 1 : 0.25 }} />
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[10px] text-zinc-600">
        <span>{series[0]?.label}</span>
        <span>today</span>
      </div>
    </div>
  );
}

const ACTION_BAR = { urgent: "bg-red-400", todo: "bg-pink-400", info: "bg-indigo-400" } as const;

function Actions({ actions }: { actions: CommandData["actions"] }) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
        Needs you <span className="ml-1 rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-300">{actions.filter((a) => a.tone !== "info").length}</span>
      </h3>
      {!actions.length && <p className="text-sm text-zinc-500">Nothing right now. Your agents are on it.</p>}
      <ul className="space-y-2">
        {actions.map((a, i) => (
          <li key={i}>
            <Link href={a.href} className="group flex items-stretch gap-3 rounded-lg bg-white/[0.03] p-2.5 hover:bg-white/[0.06]">
              <span className={cx("w-0.5 shrink-0 rounded-full", ACTION_BAR[a.tone])} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-zinc-100">{a.title}</span>
                <span className="block truncate text-xs text-zinc-500">{a.detail}</span>
              </span>
              <ArrowRight size={15} className="mt-1 shrink-0 text-zinc-600 group-hover:text-zinc-300" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Pipeline (workflow canvas)                                           */
/* ------------------------------------------------------------------ */

function Pipeline({ d }: { d: CommandData }) {
  const stages: { label: string; n: number; icon: Icon; color: string; href: string; hint: string; you?: boolean }[] = [
    { label: "Not contacted", n: d.contacts.neverContacted, icon: Users, color: "#38bdf8", href: "/contacts", hint: "Leads no one has emailed yet" },
    { label: "Picked by agent", n: d.pipeline.picked, icon: UserCheck, color: "#a78bfa", href: "/sequences", hint: "Added to a sequence" },
    { label: "AI writing", n: d.pipeline.writing, icon: PenLine, color: "#818cf8", href: "/review", hint: "Personalised per lead" },
    { label: "Your review", n: d.pipeline.review, icon: CheckCheck, color: "#f472b6", href: "/review", hint: "Approve or reject", you: true },
    { label: "Queued", n: d.pipeline.queued, icon: Clock, color: "#94a3b8", href: "/outbox", hint: "Approved, about to send" },
    { label: "Sent", n: d.pipeline.sent, icon: Send, color: "#34d399", href: "/outbox", hint: "Delivered to the server" },
    { label: "Replied", n: d.pipeline.replied, icon: Reply, color: "#fbbf24", href: "/inbox", hint: "People who answered" },
    { label: "Interested", n: d.pipeline.interested, icon: HeartHandshake, color: "#fb7185", href: "/inbox", hint: "Want to talk" },
  ];
  return (
    <section className={cx(panel, "relative overflow-hidden p-5")}>
      <div className="pointer-events-none absolute inset-0 opacity-[0.35] [background-image:radial-gradient(rgba(255,255,255,0.09)_1px,transparent_1px)] [background-size:18px_18px]" />
      <div className="relative mb-4 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-100"><Activity size={16} className="text-indigo-300" /> Outreach flow</h2>
        <span className="text-xs text-zinc-500">Every email passes your review before it is sent</span>
      </div>
      <ol className="relative grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-8">
        {stages.map((s, i) => {
          const I = s.icon;
          const hot = s.you && s.n > 0;
          return (
            <li key={s.label} className="relative">
              {i < stages.length - 1 && (
                <span className="pointer-events-none absolute -right-3 top-1/2 hidden h-px w-3 -translate-y-1/2 bg-gradient-to-r from-white/25 to-white/5 2xl:block" />
              )}
              <Link
                href={s.href}
                className={cx(
                  "block h-full rounded-xl border bg-[#0d1020]/90 p-3 transition hover:-translate-y-0.5",
                  hot ? "border-pink-400/60 shadow-[0_0_24px_-6px_rgba(244,114,182,0.6)]" : "border-white/[0.08] hover:border-white/20",
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ background: `${s.color}22`, color: s.color }}>
                    <I size={15} />
                  </span>
                  <span className="text-[10px] font-medium text-zinc-600">{String(i + 1).padStart(2, "0")}</span>
                </div>
                <div className="mt-2.5 text-xl font-semibold tabular-nums text-white">{fmt(s.n)}</div>
                <div className="text-xs font-medium text-zinc-300">{s.label}</div>
                <div className="mt-0.5 truncate text-[11px] text-zinc-500">{s.hint}</div>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Agent cards                                                          */
/* ------------------------------------------------------------------ */

function StatusPill({ a }: { a: AgentCard }) {
  const [label, color] = a.running ? ["Working", "bg-sky-400"] : a.status === "active" ? ["On", "bg-emerald-400"] : ["Paused", "bg-zinc-500"];
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] font-medium text-zinc-200">
      <span className="relative flex h-1.5 w-1.5">
        {(a.running || a.status === "active") && <span className={cx("absolute inline-flex h-full w-full animate-ping rounded-full opacity-60", color)} />}
        <span className={cx("relative inline-flex h-1.5 w-1.5 rounded-full", color)} />
      </span>
      {label}
    </span>
  );
}

function AgentCardView({ a, now }: { a: AgentCard; now: Date }) {
  const used = Math.min(100, a.dailyLimit ? (a.usedToday / a.dailyLimit) * 100 : 0);
  const reached = a.audience ? Math.round(((a.audience - a.notContacted) / a.audience) * 100) : 0;
  return (
    <article className={cx(panel, "flex flex-col p-5")}>
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500/30 to-indigo-500/10 text-violet-200 ring-1 ring-violet-400/30">
          <Bot size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/agents/${a.id}`} className="truncate font-semibold text-white hover:underline">{a.name}</Link>
            <StatusPill a={a} />
            {a.questions > 0 && <span className="rounded-full bg-amber-400/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">{a.questions} question{a.questions === 1 ? "" : "s"}</span>}
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-zinc-400">{a.goal || "No goal yet. Open the agent to write one."}</p>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2 text-center sm:grid-cols-6">
        {[
          ["Audience", a.audience],
          ["Not reached", a.notContacted],
          ["Enrolled", a.enrolled],
          ["In review", a.waiting],
          ["Sent", a.sent],
          ["Replied", a.replied],
        ].map(([l, v]) => (
          <div key={l as string} className="rounded-lg bg-white/[0.03] px-1 py-2">
            <div className="text-base font-semibold tabular-nums text-white">{fmt(v as number)}</div>
            <div className="text-[10px] uppercase tracking-wide text-zinc-500">{l}</div>
          </div>
        ))}
      </div>

      <div className="mt-4 space-y-2.5">
        <div>
          <div className="mb-1 flex justify-between text-[11px] text-zinc-500">
            <span>New contacts today</span>
            <span className="tabular-nums text-zinc-300">{a.usedToday} / {a.dailyLimit}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
            <div className="h-full rounded-full bg-gradient-to-r from-violet-400 to-indigo-400" style={{ width: `${used}%` }} />
          </div>
        </div>
        <div>
          <div className="mb-1 flex justify-between text-[11px] text-zinc-500">
            <span>Audience reached</span>
            <span className="tabular-nums text-zinc-300">{reached}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
            <div className="h-full rounded-full bg-gradient-to-r from-sky-400 to-emerald-400" style={{ width: `${reached}%` }} />
          </div>
        </div>
      </div>

      {a.lastRun && (
        <div className="mt-4 rounded-lg border border-white/[0.06] bg-black/20 p-3">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-500">
            <Sparkles size={12} className={a.lastRun.status === "error" ? "text-red-400" : "text-violet-300"} />
            Last run · {ago(a.lastRunAt ? new Date(a.lastRunAt.replace(" ", "T") + "Z") : null, now)}
          </div>
          <p className={cx("line-clamp-3 text-xs leading-relaxed", a.lastRun.status === "error" ? "text-red-300" : "text-zinc-300")}>
            {a.lastRun.summary || (a.lastRun.status === "running" ? "Working now…" : "No summary.")}
          </p>
        </div>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
        <span className="mr-auto flex items-center gap-1 text-[11px] text-zinc-500">
          <Clock size={12} />
          {a.status === "active" ? `Next run ${a.nextRunAt && a.nextRunAt > now ? ago(a.nextRunAt, now) : "within a minute"} · every ${a.everyHours} h` : "Runs only when you click Run now"}
        </span>
        <form action={runAgentNow.bind(null, a.id)}>
          <input type="hidden" name="back" value="dashboard" />
          <button disabled={a.running} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-white/10 disabled:opacity-40">
            <Play size={13} /> {a.running ? "Running…" : "Run now"}
          </button>
        </form>
        <form action={setAgentStatus.bind(null, a.id, a.status !== "active")}>
          <input type="hidden" name="back" value="dashboard" />
          <button className={cx(
            "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium",
            a.status === "active" ? "border border-white/10 bg-white/5 text-zinc-100 hover:bg-white/10" : "bg-indigo-500 text-white hover:bg-indigo-400",
          )}>
            {a.status === "active" ? <><Pause size={13} /> Pause</> : <><Play size={13} /> Switch on</>}
          </button>
        </form>
        <Link href={`/agents/${a.id}`} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-indigo-300 hover:text-indigo-200">
          Open <ArrowRight size={13} />
        </Link>
      </div>
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Activity + system health                                             */
/* ------------------------------------------------------------------ */

const ACT: Record<CommandData["activity"][number]["kind"], { icon: Icon; color: string }> = {
  run: { icon: Sparkles, color: "#a78bfa" },
  error: { icon: CircleAlert, color: "#f87171" },
  note: { icon: ListChecks, color: "#818cf8" },
  question: { icon: CircleAlert, color: "#fbbf24" },
  reply: { icon: Reply, color: "#fbbf24" },
  sent: { icon: Send, color: "#34d399" },
  enrolled: { icon: UserCheck, color: "#38bdf8" },
};

function Feed({ d }: { d: CommandData }) {
  return (
    <section className={cx(panel, "p-5")}>
      <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold text-zinc-100"><Activity size={16} className="text-violet-300" /> Activity</h2>
      {!d.activity.length && <p className="text-sm text-zinc-500">Nothing has happened yet. Agent runs, sent emails and replies show up here.</p>}
      <ol className="relative space-y-4 before:absolute before:bottom-2 before:left-[13px] before:top-2 before:w-px before:bg-white/[0.08]">
        {d.activity.map((e, i) => {
          const { icon: I, color } = ACT[e.kind];
          const body = (
            <>
              <span className="relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0b0d18] ring-1 ring-white/10" style={{ color }}>
                <I size={14} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-sm text-zinc-200">{e.text}</span>
                <span className="text-[11px] text-zinc-500">{ago(e.at, d.now)} · {e.at.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
              </span>
            </>
          );
          return (
            <li key={i}>
              {e.href ? <Link href={e.href} className="flex gap-3 rounded-lg hover:bg-white/[0.03]">{body}</Link> : <div className="flex gap-3">{body}</div>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Health({ d }: { d: CommandData }) {
  const tick = d.worker.lastTick ? new Date(d.worker.lastTick) : null;
  const workerOk = d.worker.running && !!tick && d.now.getTime() - tick.getTime() < 120_000;
  const rows: { icon: Icon; label: string; value: string; ok: boolean; href: string }[] = [
    { icon: Server, label: "Background worker", value: workerOk ? `running · checked ${ago(tick, d.now)}` : "not running", ok: workerOk, href: "/" },
    { icon: BrainCircuit, label: "AI", value: d.ai.ok ? `${d.ai.provider} · ${d.ai.model}` : d.ai.reason ?? "off", ok: d.ai.ok, href: "/settings" },
    ...d.senders.map((s) => ({
      icon: Send,
      label: s.from_email,
      value: s.last_error ? s.last_error.slice(0, 60) : `${s.sent24h}/${s.daily_limit} today · inbox ${s.imap_host ? `checked ${ago(s.last_imap_check ? new Date(s.last_imap_check.replace(" ", "T") + "Z") : null, d.now)}` : "off"}`,
      ok: !!s.active && !s.last_error,
      href: "/senders",
    })),
    {
      icon: ShieldCheck,
      label: "Opt-outs and bounces",
      value: `${d.contacts.optedOut} opted out · ${d.contacts.bounced} bounced · never emailed again`,
      ok: true,
      href: "/contacts",
    },
  ];
  return (
    <section className={cx(panel, "p-5")}>
      <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold text-zinc-100"><ShieldCheck size={16} className="text-emerald-300" /> System health</h2>
      <ul className="space-y-2">
        {rows.map((r, i) => {
          const I = r.icon;
          return (
            <li key={i}>
              <Link href={r.href} className="flex items-center gap-3 rounded-lg bg-white/[0.03] p-2.5 hover:bg-white/[0.06]">
                <I size={16} className="shrink-0 text-zinc-400" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-zinc-200">{r.label}</span>
                  <span className="block truncate text-xs text-zinc-500">{r.value}</span>
                </span>
                <span className={cx("h-2 w-2 shrink-0 rounded-full", r.ok ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" : "bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.8)]")} />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                 */
/* ------------------------------------------------------------------ */

export function CommandCenter({ d, flash }: { d: CommandData; flash?: ReactNode }) {
  const replyRate = d.pipeline.sent ? Math.round((d.pipeline.replied / d.pipeline.sent) * 100) : null;
  return (
    <div className="command-center relative min-h-screen overflow-hidden bg-[#07080f] text-zinc-200">
      <div className="pointer-events-none absolute -left-40 -top-40 h-[520px] w-[520px] rounded-full bg-indigo-600/20 blur-[120px]" />
      <div className="pointer-events-none absolute -right-32 top-60 h-[420px] w-[420px] rounded-full bg-violet-600/15 blur-[120px]" />

      <div className="relative mx-auto max-w-[1500px] space-y-6 p-4 md:p-8">
        {/* header */}
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.25em] text-indigo-300/80">Agent control</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-white md:text-3xl">Your outreach agents</h1>
            <p className="mt-1 text-sm text-zinc-400">Live view of what your agents are doing, what waits for you, and how outreach is going.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-zinc-300">
              <span className={cx("h-1.5 w-1.5 rounded-full", d.ai.ok ? "bg-emerald-400" : "bg-red-400")} />
              {d.ai.ok ? `${d.ai.provider} · ${d.ai.model}` : "AI off"}
            </span>
            <Link href="/review" className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10">
              <CheckCheck size={13} /> {d.pipeline.review} in review
            </Link>
            <form action={createAgent}>
              <button className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500 px-4 py-1.5 text-xs font-semibold text-white shadow-[0_0_20px_-4px_rgba(99,102,241,0.8)] hover:bg-indigo-400">
                <Plus size={14} /> New agent
              </button>
            </form>
          </div>
        </header>

        {flash}

        {/* map + side panel */}
        <div className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_380px]">
          <section className={cx(panel, "relative overflow-hidden p-2 md:p-4")}>
            <div className="absolute left-5 top-4 z-10 flex items-center gap-2 text-xs text-zinc-400">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-50" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
              </span>
              Live · updates every 30 s
            </div>
            <NetworkMap d={d} />
            <p className="px-3 pb-2 text-center text-[11px] text-zinc-600">Click any node to open it. Moving lines show where work is happening.</p>
          </section>

          <aside className={cx(panel, "grid gap-6 p-5 lg:grid-cols-3 2xl:block 2xl:space-y-6")}>
            <div className="grid grid-cols-2 gap-2.5 self-start">
              <Kpi label="Leads left" value={fmt(d.contacts.neverContacted)} sub={`of ${fmt(d.contacts.subscribed)} subscribed`} />
              <Kpi label="In review" value={fmt(d.pipeline.review)} sub={d.pipeline.writing ? `${d.pipeline.writing} being written` : "waiting for you"} tone={d.pipeline.review ? "warn" : undefined} />
              <Kpi label="Sent today" value={`${d.sentToday}/${d.dailyCapacity}`} sub="daily limit" />
              <Kpi label="Replies" value={fmt(d.pipeline.replied)} sub={replyRate === null ? "nothing sent yet" : `${replyRate}% reply rate`} tone={d.pipeline.replied ? "ok" : undefined} />
            </div>
            <Chart series={d.series} />
            <Actions actions={d.actions} />
          </aside>
        </div>

        <Pipeline d={d} />

        {/* agents */}
        <section id="agents" className="space-y-4">
          <div className="flex items-end justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-100"><Bot size={16} className="text-violet-300" /> Agents</h2>
            <span className="text-xs text-zinc-500">Agents plan, pick leads and draft. They can never send on their own.</span>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {d.agents.map((a) => <AgentCardView key={a.id} a={a} now={d.now} />)}
            <form action={createAgent} className="contents">
              <button className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/15 bg-white/[0.015] text-zinc-400 transition hover:border-indigo-400/50 hover:bg-indigo-500/5 hover:text-indigo-200">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/5"><Plus size={20} /></span>
                <span className="text-sm font-medium">New agent</span>
                <span className="max-w-72 text-center text-xs text-zinc-500">Give it a goal, an audience and a daily limit. It works through Review like the others.</span>
              </button>
            </form>
          </div>
        </section>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_420px]">
          <Feed d={d} />
          <Health d={d} />
        </div>
      </div>
    </div>
  );
}
