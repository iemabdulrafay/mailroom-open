import "server-only";
import { all, getSetting, sqlNow } from "./db";
import { messageMeta } from "./engine";
import { findQuote } from "./evidence";

/** "What's working": reply rates of sent emails, split the ways that help decide what to change. */

export type Bucket = { key: string; label: string; sent: number; replied: number; positive: number; bounced: number };
export type Report = {
  days: number;
  tz: string;
  totals: Bucket;
  medianReplyHours: number | null;
  bySequenceStep: Bucket[];
  byVersion: Bucket[];
  byWeekday: Bucket[];
  byHour: Bucket[];
  byPersonal: Bucket[];
  labels: { label: string; n: number }[];
};

const POSITIVE = ["interested", "question"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function bucket(map: Map<string, Bucket>, key: string, label: string): Bucket {
  let b = map.get(key);
  if (!b) {
    b = { key, label, sent: 0, replied: 0, positive: 0, bounced: 0 };
    map.set(key, b);
  }
  return b;
}

export function buildReport(days: number): Report {
  const since = days > 0 ? sqlNow(new Date(Date.now() - days * 86400_000)) : "0000";
  const tz = getSetting("default_timezone");
  const rows = all<{
    id: number;
    kind: string;
    sent_at: string;
    replied_at: string | null;
    bounced_at: string | null;
    variant: string;
    meta: string;
    seq_name: string | null;
    seq_tz: string | null;
    position: number | null;
    label: string | null;
  }>(
    `SELECT m.id, m.kind, m.sent_at, m.replied_at, m.bounced_at, m.variant, m.meta, q.name AS seq_name, q.timezone AS seq_tz,
       (SELECT COUNT(*) FROM sequence_steps x WHERE x.sequence_id = st.sequence_id AND x.position < st.position) AS position,
       (SELECT r.label FROM replies r WHERE r.message_id = m.id ORDER BY r.id LIMIT 1) AS label
     FROM messages m
     LEFT JOIN sequence_steps st ON st.id = m.step_id
     LEFT JOIN sequences q ON q.id = st.sequence_id
     WHERE m.kind IN ('sequence', 'campaign') AND m.sent_at IS NOT NULL AND m.sent_at >= ?
     ORDER BY m.sent_at LIMIT 20000`,
    since,
  );

  const totals: Bucket = { key: "all", label: "All", sent: 0, replied: 0, positive: 0, bounced: 0 };
  const steps = new Map<string, Bucket>();
  const versions = new Map<string, Bucket>();
  const weekdays = new Map<string, Bucket>();
  const hours = new Map<string, Bucket>();
  const personal = new Map<string, Bucket>();
  const labels = new Map<string, number>();
  const replyHours: number[] = [];

  const zonesUsed = new Set<string>();
  for (const r of rows) {
    const sentAt = new Date(r.sent_at.replace(" ", "T") + "Z");
    const replied = !!r.replied_at;
    const positive = replied && POSITIVE.includes(r.label ?? "");
    const add = (b: Bucket) => {
      b.sent++;
      if (replied) b.replied++;
      if (positive) b.positive++;
      if (r.bounced_at) b.bounced++;
    };
    add(totals);
    if (replied && r.replied_at) replyHours.push((new Date(r.replied_at.replace(" ", "T") + "Z").getTime() - sentAt.getTime()) / 3600_000);
    if (replied) labels.set(r.label || "not read yet", (labels.get(r.label || "not read yet") ?? 0) + 1);

    if (r.kind === "sequence" && r.seq_name) {
      const step = (r.position ?? 0) + 1;
      add(bucket(steps, `${r.seq_name}|${step}`, `${r.seq_name} · email ${step}`));
      if (r.variant) add(bucket(versions, `${r.seq_name}|${step}|${r.variant}`, `${r.seq_name} · email ${step} · subject ${r.variant}`));
    } else if (r.kind === "campaign") add(bucket(steps, "campaigns", "Campaigns"));

    // Day and hour in the sequence's time zone (where the reader is), else the default zone or this computer.
    const zone = r.seq_tz || tz || undefined;
    zonesUsed.add(zone ?? "");
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long", hour: "numeric", hourCycle: "h23" }).formatToParts(sentAt);
    const wd = parts.find((p) => p.type === "weekday")?.value ?? DAYS[sentAt.getDay()];
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
    add(bucket(weekdays, String(DAYS.indexOf(wd)), wd));
    const block = Math.floor(h / 2) * 2;
    add(bucket(hours, String(block).padStart(2, "0"), `${String(block).padStart(2, "0")}:00–${String(block + 2).padStart(2, "0")}:00`));

    const meta = messageMeta(r.meta);
    if (r.kind === "sequence") {
      const rs = meta?.research;
      const usedProblem = !!rs?.evidence && (rs.findings ?? []).some((f) => findQuote(f, rs.evidence));
      const kind = !meta?.aiWritten
        ? ["template", "Template text (no AI)"]
        : usedProblem
          ? ["problem", "AI, mentions a measured website problem"]
          : rs?.evidence
            ? ["site", "AI, mentions something from their website"]
            : ["ai", "AI, nothing specific from their website"];
      add(bucket(personal, kind[0], kind[1]));
    }
  }

  replyHours.sort((a, b) => a - b);
  const median = replyHours.length ? replyHours[Math.floor(replyHours.length / 2)] : null;
  return {
    days,
    tz: zonesUsed.size > 1 ? "each sequence's own time zone" : [...zonesUsed][0] || "this computer's time",
    totals,
    medianReplyHours: median === null ? null : Math.round(median * 10) / 10,
    bySequenceStep: [...steps.values()].sort((a, b) => a.label.localeCompare(b.label)),
    byVersion: [...versions.values()].sort((a, b) => a.label.localeCompare(b.label)),
    byWeekday: [...weekdays.values()].sort((a, b) => Number(a.key) - Number(b.key)),
    byHour: [...hours.values()].sort((a, b) => a.key.localeCompare(b.key)),
    byPersonal: [...personal.values()],
    labels: [...labels].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n),
  };
}
