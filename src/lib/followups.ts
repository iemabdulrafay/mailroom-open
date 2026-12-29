import "server-only";
import { all } from "./db";

/**
 * Deals that need a nudge from you: a date you set has come, a reply nobody answered, or a stage that has gone
 * quiet for too long. Only leads on the Deals board count.
 */

export type FollowUp = { id: number; company: string; email: string; first_name: string; stage: string; reason: string; overdueDays: number };

const DAY = 86_400_000;
const sqlTime = (s: string) => new Date(s.replace(" ", "T") + (s.length <= 10 ? "T00:00:00" : "Z")).getTime();

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function dueFollowUps(): FollowUp[] {
  const today = localToday();
  const now = Date.now();
  const rows = all<{
    id: number;
    company: string;
    email: string;
    first_name: string;
    stage: string;
    stage_at: string | null;
    follow_up_at: string | null;
    open_reply_at: string | null;
  }>(
    `SELECT c.id, c.company, c.email, c.first_name, c.stage, c.stage_at, c.follow_up_at,
       (SELECT MIN(r.received_at) FROM replies r WHERE r.contact_id = c.id AND r.status = 'new'
          AND COALESCE(r.label, '') NOT IN ('out_of_office', 'unsubscribe', 'not_interested', 'wrong_person')) AS open_reply_at
     FROM contacts c WHERE c.stage NOT IN ('', 'won', 'lost')`,
  );
  const out: FollowUp[] = [];
  for (const r of rows) {
    const days = (s: string | null) => (s ? Math.floor((now - sqlTime(s)) / DAY) : 0);
    const base = { id: r.id, company: r.company, email: r.email, first_name: r.first_name, stage: r.stage };
    if (r.follow_up_at) {
      // A date you set wins over the automatic rules, until it comes.
      if (r.follow_up_at <= today) out.push({ ...base, reason: `Follow-up date you set (${r.follow_up_at})`, overdueDays: days(r.follow_up_at) });
      continue;
    }
    if (r.open_reply_at && days(r.open_reply_at) >= 1)
      out.push({ ...base, reason: `They replied ${days(r.open_reply_at)} day${days(r.open_reply_at) === 1 ? "" : "s"} ago and haven't had an answer`, overdueDays: days(r.open_reply_at) });
    else if (r.stage === "proposal" && days(r.stage_at) >= 5)
      out.push({ ...base, reason: `Proposal sent ${days(r.stage_at)} days ago: check in`, overdueDays: days(r.stage_at) - 5 });
    else if (r.stage === "call" && days(r.stage_at) >= 7)
      out.push({ ...base, reason: `Call booked ${days(r.stage_at)} days ago: move them on (proposal, won or lost)`, overdueDays: days(r.stage_at) - 7 });
    else if (r.stage === "replied" && !r.open_reply_at && days(r.stage_at) >= 4)
      out.push({ ...base, reason: `Replied ${days(r.stage_at)} days ago and nothing has happened since`, overdueDays: days(r.stage_at) - 4 });
  }
  return out.sort((a, b) => b.overdueDays - a.overdueDays);
}
