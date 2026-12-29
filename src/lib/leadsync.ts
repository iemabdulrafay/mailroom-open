import "server-only";
import fs from "node:fs";
import path from "node:path";
import { get, getSetting, setSetting, sqlNow, tx } from "./db";
import { parseCsv } from "./csv";
import { addTag, addToList, EMAIL_RE, normalizeEmail, upsertContact } from "./contacts";
import { addBlock, blockedBy } from "./blocklist";

/**
 * Automatic lead import from the lead sheet system (its Google Sheet, published as CSV) or from a folder where
 * CSV files are dropped. Runs hourly. New people join the chosen list; if an agent works on that list, the agent
 * contacts them like any other lead. Existing contacts are never overwritten and nobody is re-subscribed.
 */

export type SyncResult = {
  at: string;
  created: number;
  updated: number;
  skipped: number;
  /** Leads left out because they are on the do-not-contact list. */
  onBlockList?: number;
  /** Entries added to the do-not-contact list from the DoNotContact sheet. */
  blocked: number;
  files: number;
  error?: string;
};

const LEAD_FIELDS = ["lead_id", "business_type", "city", "state", "phone", "website", "website_status", "problem_code", "problems", "priority"];
const yes = (v: string | undefined) => /^(y|yes|true|1|x|approved|ok)$/i.test((v ?? "").trim());
const slug = (v: string) => v.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const key = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

export function leadSyncSettings() {
  return {
    on: getSetting("leadsync_on") === "1",
    url: getSetting("leadsync_url"),
    dncUrl: getSetting("leadsync_dnc_url"),
    folder: getSetting("leadsync_folder"),
    listId: Number(getSetting("leadsync_list")) || null,
    onlyApproved: getSetting("leadsync_only_approved", "1") === "1",
    skipSent: getSetting("leadsync_skip_sent", "1") === "1",
  };
}

export function lastSync(): SyncResult | null {
  try {
    return JSON.parse(getSetting("leadsync_last") || "null") as SyncResult | null;
  } catch {
    return null;
  }
}

type Row = { email: string; first_name?: string; last_name?: string; company?: string; fields: Record<string, string>; tags: string[] };

/** Turns one CSV (the lead sheet's Leads tab, or any list with an email column) into contacts to import. */
export function rowsFromCsv(text: string, opts: { onlyApproved: boolean; skipSent: boolean }): Row[] {
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  if (rows.length < 2) return [];
  const head = rows[0].map(key);
  const col = (n: string) => head.indexOf(n);
  const isLeadSheet = ["lead_id", "business_name", "email"].every((c) => head.includes(c));
  const out: Row[] = [];
  for (const r of rows.slice(1)) {
    const v = (n: string) => (col(n) >= 0 ? (r[col(n)] ?? "").trim() : "");
    if (isLeadSheet) {
      if (opts.onlyApproved && !yes(v("approved"))) continue;
      if (opts.skipSent && v("sent_date")) continue;
      const fields: Record<string, string> = {};
      for (const f of LEAD_FIELDS) if (v(f)) fields[f] = v(f);
      out.push({
        email: v("email"),
        company: v("business_name"),
        fields,
        tags: ["lead", v("priority") && `priority-${slug(v("priority"))}`, v("business_type") && slug(v("business_type"))].filter(Boolean) as string[],
      });
    } else {
      const emailCol = head.findIndex((h) => /^(e_?mail|email_address|mail)$/.test(h));
      if (emailCol < 0) return [];
      const pick = (re: RegExp) => {
        const i = head.findIndex((h) => re.test(h));
        return i >= 0 ? (r[i] ?? "").trim() : "";
      };
      const fields: Record<string, string> = {};
      head.forEach((h, i) => {
        if (i !== emailCol && h && (r[i] ?? "").trim() && !/^(first_?name|last_?name|company|business_?name|tags?)$/.test(h)) fields[h] = (r[i] ?? "").trim();
      });
      out.push({
        email: (r[emailCol] ?? "").trim(),
        first_name: pick(/^first_?name$/),
        last_name: pick(/^last_?name$/),
        company: pick(/^(company|business_?name|organi[sz]ation)$/),
        fields,
        tags: pick(/^tags?$/).split(/[,;|]/).map((t) => t.trim()).filter(Boolean),
      });
    }
  }
  return out;
}

async function fetchCsv(url: string): Promise<string> {
  if (!/^https:\/\//i.test(url)) throw new Error("The sheet link must start with https://");
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "follow" });
  if (!res.ok) throw new Error(`The sheet link answered ${res.status}`);
  const text = await res.text();
  if (/^\s*<(!doctype|html)/i.test(text)) throw new Error("The link gives a web page, not CSV: in Google Sheets use File → Share → Publish to web → the tab → CSV");
  return text;
}

function importRows(rows: Row[], listId: number | null, res: SyncResult) {
  tx(() => {
    for (const r of rows) {
      const email = normalizeEmail(r.email);
      if (!EMAIL_RE.test(email)) {
        res.skipped++;
        continue;
      }
      if (blockedBy(email)) {
        res.onBlockList = (res.onBlockList ?? 0) + 1;
        continue;
      }
      const existed = !!get("SELECT 1 FROM contacts WHERE email = ?", email);
      const c = upsertContact({ email, first_name: r.first_name, last_name: r.last_name, company: r.company, fields: r.fields, source: "lead sync" }, false);
      if (existed) res.updated++;
      else res.created++;
      if (listId) addToList(c.id, listId);
      for (const t of r.tags) addTag(c.id, t);
    }
  });
}

export async function syncLeads(): Promise<SyncResult> {
  const s = leadSyncSettings();
  const res: SyncResult = { at: sqlNow(), created: 0, updated: 0, skipped: 0, blocked: 0, files: 0 };
  const problems: string[] = [];
  if (s.listId && !get("SELECT 1 FROM lists WHERE id = ?", s.listId)) problems.push("The chosen list no longer exists");
  // Do-not-contact first, so a lead blocked in this same run is left out.
  if (s.dncUrl) {
    try {
      const rows = parseCsv(await fetchCsv(s.dncUrl));
      const head = (rows[0] ?? []).map(key);
      const vi = Math.max(0, head.indexOf("value"));
      const ri = head.indexOf("reason");
      for (const r of rows.slice(head.includes("value") ? 1 : 0)) if (r[vi]?.trim() && addBlock(r[vi], ri >= 0 ? r[ri] ?? "" : "", "lead sheet")) res.blocked++;
    } catch (e) {
      problems.push(`Do-not-contact sheet: ${(e as Error).message}`);
    }
  }
  if (s.url) {
    try {
      importRows(rowsFromCsv(await fetchCsv(s.url), s), s.listId, res);
      res.files++;
    } catch (e) {
      problems.push(`Leads sheet: ${(e as Error).message}`);
    }
  }
  if (s.folder) {
    try {
      const names = fs.readdirSync(/* turbopackIgnore: true */ s.folder).filter((n) => /\.csv$/i.test(n));
      const done = path.join(/* turbopackIgnore: true */ s.folder, "imported");
      for (const n of names) {
        const file = path.join(/* turbopackIgnore: true */ s.folder, n);
        importRows(rowsFromCsv(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"), s), s.listId, res);
        fs.mkdirSync(/* turbopackIgnore: true */ done, { recursive: true });
        fs.renameSync(/* turbopackIgnore: true */ file, path.join(/* turbopackIgnore: true */ done, `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}-${n}`));
        res.files++;
      }
    } catch (e) {
      problems.push(`Folder: ${(e as Error).message}`);
    }
  }
  if (problems.length) res.error = problems.join(" · ");
  setSetting("leadsync_last", JSON.stringify(res));
  return res;
}

/** Worker: once an hour while switched on. */
export async function hourlyLeadSync() {
  const s = leadSyncSettings();
  if (!s.on || (!s.url && !s.folder && !s.dncUrl)) return;
  const last = lastSync();
  if (last && last.at > sqlNow(new Date(Date.now() - 55 * 60_000))) return;
  await syncLeads();
}
