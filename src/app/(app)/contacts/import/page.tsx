import { all } from "@/lib/db";
import { btn, Card, Field, Input, PageHeader, when } from "@/components/ui";
import { Flash } from "@/components/flash";
import { lastSync, leadSyncSettings } from "@/lib/leadsync";
import { runLeadSync, saveLeadSync } from "@/lib/actions/leadsync";
import { Importer } from "./importer";

export const metadata = { title: "Import contacts" };

export default async function ImportPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const lists = all<{ id: number; name: string }>("SELECT id, name FROM lists ORDER BY name");
  const s = leadSyncSettings();
  const last = lastSync();
  // An active agent whose audience includes the import list (or the lead tag) will email new leads.
  const agentOnList = all<{ name: string; audience: string }>("SELECT name, audience FROM agents WHERE status = 'active'").find((a) => {
    try {
      const au = JSON.parse(a.audience) as { lists?: number[]; tags?: string[] };
      return (!!s.listId && (au.lists ?? []).map(Number).includes(s.listId)) || (au.tags ?? []).includes("lead");
    } catch {
      return false;
    }
  });
  return (
    <>
      <PageHeader
        title="Import contacts"
        sub="Upload a CSV file, or let Mailroom pick up new leads on its own. Existing contacts are matched by email. Anyone who unsubscribed or bounced stays suppressed."
      />
      <Flash ok={sp.ok} err={sp.err} />
      <Importer lists={lists} />

      <div id="auto" className="mt-6" />
      <Card title="Automatic import (lead sheet or a folder)">
        <form action={saveLeadSync} className="space-y-3 text-sm">
          <p className="text-zinc-600">
            Every hour Mailroom reads new leads and adds them to a list. Existing contacts are never overwritten. Use one or more of these:
          </p>
          <Field
            label="Leads sheet, published as CSV"
            hint="In the lead system's Google Sheet: File → Share → Publish to web → choose the Leads tab and CSV → Publish, then paste the link."
          >
            <Input name="url" defaultValue={s.url} placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?gid=0&single=true&output=csv" />
          </Field>
          <Field label="Do-not-contact sheet, published as CSV (optional)" hint="The DoNotContact tab the same way. Its addresses and domains join Mailroom's do-not-contact list.">
            <Input name="dnc_url" defaultValue={s.dncUrl} placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?gid=…&output=csv" />
          </Field>
          <Field label="Folder to watch (optional)" hint="Any .csv file saved here is imported, then moved into an “imported” folder inside it.">
            <Input name="folder" defaultValue={s.folder} placeholder="D:\Leads\to-import" />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Add new leads to the list">
              <select name="list" defaultValue={s.listId ?? ""} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2">
                <option value="">No list</option>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </Field>
            <div className="space-y-1 pt-6">
              <label className="flex items-center gap-2">
                <input type="checkbox" name="only_approved" defaultChecked={s.onlyApproved} /> Only leads marked approved in the sheet
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="skip_sent" defaultChecked={s.skipSent} /> Skip leads the lead system already emailed
              </label>
            </div>
          </div>
          {agentOnList && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
              The agent “{agentOnList.name}” works on this list, so it will start emailing new leads from it (within its daily limit, and
              through Review if its sequence holds emails).
            </p>
          )}
          <label className="flex items-start gap-2">
            <input type="checkbox" name="on" defaultChecked={s.on} className="mt-1" />
            <span>
              Import every hour. These are business contacts I may email (their published business address), and every email
              offers an easy way to opt out.
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button className={btn.primary}>Save</button>
            <button formAction={runLeadSync} className={btn.secondary}>Save and import now</button>
          </div>
          {last && (
            <p className={"text-xs " + (last.error ? "text-amber-700" : "text-zinc-500")}>
              Last import {when(last.at)}: {last.created} new, {last.updated} already known
              {last.skipped ? `, ${last.skipped} without a valid email` : ""}
              {last.onBlockList ? `, ${last.onBlockList} left out (on your do-not-contact list)` : ""}
              {last.blocked ? `, ${last.blocked} do-not-contact entries` : ""}.{last.error ? ` Problem: ${last.error}` : ""}
            </p>
          )}
        </form>
      </Card>
    </>
  );
}
