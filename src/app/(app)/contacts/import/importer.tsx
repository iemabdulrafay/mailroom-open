"use client";
import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { parseCsv } from "@/lib/csv";
import { importContacts, type ImportRow } from "@/lib/actions/contacts";
import { btn, Card, Field, Input, inputCls, Notice, Select } from "@/components/ui";

const TARGETS = [
  { v: "", label: "Skip this column" },
  { v: "email", label: "Email" },
  { v: "first_name", label: "First name" },
  { v: "last_name", label: "Last name" },
  { v: "full_name", label: "Full name (split)" },
  { v: "company", label: "Company" },
  { v: "tags", label: "Tags" },
  { v: "field", label: "Custom field" },
];

function guess(h: string): string {
  const k = h.toLowerCase().replace(/[^a-z]/g, "");
  if (/^(email|emailaddress|mail|e?mail)$/.test(k)) return "email";
  if (/^(firstname|first|givenname|fname)$/.test(k)) return "first_name";
  if (/^(lastname|last|surname|familyname|lname)$/.test(k)) return "last_name";
  if (/^(name|fullname|contactname)$/.test(k)) return "full_name";
  if (/^(company|organisation|organization|business|companyname)$/.test(k)) return "company";
  if (/^(tags?|labels?)$/.test(k)) return "tags";
  return "field";
}

/** A lead sheet (columns lead_id, business_name, email), downloaded as CSV. */
const LEAD_SHEET_FIELDS = ["lead_id", "business_type", "city", "state", "phone", "website", "website_status", "problem_code", "problems", "priority"];
function isLeadSheet(h: string[]) {
  const k = h.map((x) => x.trim().toLowerCase());
  return ["lead_id", "business_name", "priority", "email"].every((c) => k.includes(c));
}
function leadSheetMap(h: string[]): string[] {
  return h.map((x) => {
    const k = x.trim().toLowerCase();
    if (k === "email") return "email";
    if (k === "business_name") return "company";
    return LEAD_SHEET_FIELDS.includes(k) ? "field" : "";
  });
}
const yes = (v: string | undefined) => /^(y|yes|true|1|x|approved|ok)$/i.test((v ?? "").trim());
const slug = (v: string) => v.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

type Result = Awaited<ReturnType<typeof importContacts>>;

export function Importer({ lists }: { lists: { id: number; name: string }[] }) {
  const [rows, setRows] = useState<string[][]>([]);
  const [hasHeader, setHasHeader] = useState(true);
  const [map, setMap] = useState<string[]>([]);
  const [listId, setListId] = useState("");
  const [tags, setTags] = useState("");
  const [overwrite, setOverwrite] = useState(true);
  const [consent, setConsent] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [leadSheet, setLeadSheet] = useState(false);
  const [onlyApproved, setOnlyApproved] = useState(true);
  const [skipSent, setSkipSent] = useState(true);
  const [pending, start] = useTransition();

  const header = useMemo(() => (hasHeader ? rows[0] ?? [] : (rows[0] ?? []).map((_, i) => `Column ${i + 1}`)), [rows, hasHeader]);
  const col = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name);
  const allData = hasHeader ? rows.slice(1) : rows;
  // Lead sheet: by default only leads you approved, and not ones the lead system already emailed.
  const data = leadSheet
    ? allData.filter((r) => (!onlyApproved || yes(r[col("approved")])) && (!skipSent || !(r[col("sent_date")] ?? "").trim()))
    : allData;

  function load(text: string) {
    const parsed = parseCsv(text);
    setRows(parsed);
    setResult(null);
    setError("");
    const first = parsed[0] ?? [];
    const headerLike = first.some((c) => /mail/i.test(c)) && !first.some((c) => c.includes("@"));
    setHasHeader(headerLike);
    const lead = headerLike && isLeadSheet(first);
    setLeadSheet(lead);
    if (lead && !tags) setTags("lead");
    setMap(lead ? leadSheetMap(first) : first.map((h) => (headerLike ? guess(h) : h.includes("@") ? "email" : "")));
  }

  function build(): ImportRow[] {
    return data.map((r) => {
      const out: ImportRow = { email: "", fields: {} };
      map.forEach((target, i) => {
        const v = (r[i] ?? "").trim();
        if (!target || !v) return;
        if (target === "full_name") {
          const [f, ...rest] = v.split(/\s+/);
          out.first_name ||= f;
          out.last_name ||= rest.join(" ");
        } else if (target === "field") {
          out.fields![header[i].trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || `col${i + 1}`] = v;
        } else (out as Record<string, unknown>)[target] = v;
      });
      if (leadSheet) {
        // Tags from the lead sheet, so agents and sequences can pick e.g. only high-priority leads.
        const extra = [r[col("priority")] && `priority-${slug(r[col("priority")])}`, r[col("business_type")] && slug(r[col("business_type")])].filter(Boolean);
        out.tags = [out.tags, ...extra].filter(Boolean).join(",");
      }
      return out;
    });
  }

  function submit() {
    if (!map.includes("email")) return setError("Pick which column holds the email address.");
    if (!consent) return setError("Confirm that these people agreed to hear from you (or are business contacts you may email).");
    setError("");
    start(async () => {
      try {
        const res = await importContacts(build(), { listId: Number(listId) || null, tags, overwrite });
        setResult(res);
      } catch (e) {
        setError((e as Error).message);
      }
    });
  }

  if (result)
    return (
      <Card>
        <Notice tone="ok">
          Imported: {result.created} new, {result.updated} updated.
          {result.skippedSuppressed > 0 && ` ${result.skippedSuppressed} are unsubscribed or bounced and stay that way.`}
          {result.invalid.length > 0 && ` ${result.invalid.length} invalid emails were skipped.`}
        </Notice>
        {result.invalid.length > 0 && (
          <p className="mt-3 break-all text-xs text-zinc-500">Invalid: {result.invalid.join(", ")}</p>
        )}
        <div className="mt-4 flex gap-2">
          <Link href={listId ? `/contacts?list=${listId}` : "/contacts"} className={btn.primary}>View contacts</Link>
          <button className={btn.secondary} onClick={() => { setRows([]); setResult(null); }}>Import another file</button>
        </div>
      </Card>
    );

  return (
    <div className="space-y-6">
      <Card title="1. Choose a CSV file">
        <input
          type="file"
          accept=".csv,text/csv,.txt"
          className="block text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-4 file:py-2 file:text-sm file:font-medium file:text-indigo-700"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) load(await f.text());
          }}
        />
        <p className="mt-3 text-xs text-zinc-500">Or paste rows:</p>
        <textarea
          className={inputCls + " mt-1 font-mono"}
          rows={4}
          placeholder={"email,first_name,company\njane@example.com,Jane,Acme"}
          onBlur={(e) => e.target.value.trim() && load(e.target.value)}
        />
      </Card>

      {rows.length > 0 && leadSheet && (
        <Card title="Lead sheet found">
          <p className="text-sm text-zinc-700">
            Columns are matched for you: business name as company, website, city, state, phone, problems and priority as fields, and tags
            such as <code>priority-high</code> and the business type.
          </p>
          <div className="mt-3 space-y-2 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={onlyApproved} onChange={(e) => setOnlyApproved(e.target.checked)} /> Only leads marked approved</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={skipSent} onChange={(e) => setSkipSent(e.target.checked)} /> Skip leads the lead system already emailed (sent date filled)</label>
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            {data.length} of {allData.length} rows will be imported. People on your DoNotContact tab are not read from this file: remove them before exporting, or mark them unsubscribed here.
          </p>
        </Card>
      )}

      {rows.length > 0 && (
        <Card title={`2. Match columns (${data.length} rows)`}>
          <label className="mb-4 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)} />
            First row is a header
          </label>
          <div className="overflow-x-auto">
            <table className="text-sm">
              <thead>
                <tr>
                  {header.map((h, i) => (
                    <th key={i} className="min-w-40 p-1 text-left align-top">
                      <div className="mb-1 truncate text-xs font-semibold text-zinc-500">{h}</div>
                      <select
                        className={inputCls}
                        value={map[i] ?? ""}
                        onChange={(e) => setMap((m) => Object.assign([...m], { [i]: e.target.value }))}
                      >
                        {TARGETS.map((t) => (
                          <option key={t.v} value={t.v}>{t.label}</option>
                        ))}
                      </select>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.slice(0, 5).map((r, ri) => (
                  <tr key={ri}>
                    {header.map((_, i) => (
                      <td key={i} className="max-w-48 truncate border-t border-zinc-100 p-1.5 text-zinc-600">{r[i]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {rows.length > 0 && (
        <Card title="3. Options">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Add everyone to list">
              <Select value={listId} onChange={(e) => setListId(e.target.value)}>
                <option value="">No list</option>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Add tags" hint="Comma separated">
              <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. webinar-2026" />
            </Field>
          </div>
          <label className="mt-4 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
            Update names and fields of contacts that already exist
          </label>
          <label className="mt-2 flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            These people agreed to receive email from me, or are business contacts I have a legitimate reason to email.
          </label>
          {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
          <button className={btn.primary + " mt-4"} onClick={submit} disabled={pending}>
            {pending ? "Importing…" : `Import ${data.length} contacts`}
          </button>
        </Card>
      )}
    </div>
  );
}
