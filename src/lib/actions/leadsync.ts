"use server";
import fs from "node:fs";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { get, setSetting } from "../db";
import { syncLeads } from "../leadsync";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function save(form: FormData): string | null {
  const url = s(form, "url");
  const dnc = s(form, "dnc_url");
  const folder = s(form, "folder");
  for (const u of [url, dnc]) if (u && !/^https:\/\/\S+$/i.test(u)) return "Sheet links must start with https://";
  if (folder) {
    if (!path.isAbsolute(folder)) return "Give the folder's full path, like D:\\Leads\\to-import";
    try {
      if (!fs.statSync(/* turbopackIgnore: true */ folder).isDirectory()) return "That path is not a folder";
    } catch {
      return "That folder doesn't exist";
    }
  }
  const list = Number(s(form, "list")) || 0;
  if (list && !get("SELECT 1 FROM lists WHERE id = ?", list)) return "Pick a list";
  setSetting("leadsync_url", url);
  setSetting("leadsync_dnc_url", dnc);
  setSetting("leadsync_folder", folder);
  setSetting("leadsync_list", list ? String(list) : "");
  setSetting("leadsync_only_approved", form.get("only_approved") ? "1" : "0");
  setSetting("leadsync_skip_sent", form.get("skip_sent") ? "1" : "0");
  setSetting("leadsync_on", form.get("on") ? "1" : "0");
  return null;
}

export async function saveLeadSync(form: FormData) {
  const err = save(form);
  revalidatePath("/contacts/import");
  redirect(`/contacts/import?${err ? `err=${encodeURIComponent(err)}` : "ok=Saved"}#auto`);
}

export async function runLeadSync(form: FormData) {
  const err = save(form);
  if (err) redirect(`/contacts/import?err=${encodeURIComponent(err)}#auto`);
  if (!form.get("on")) redirect(`/contacts/import?err=${encodeURIComponent("Tick the box confirming these are business contacts you may email first")}#auto`);
  const r = await syncLeads();
  revalidatePath("/contacts");
  revalidatePath("/contacts/import");
  const msg = `Imported: ${r.created} new, ${r.updated} already known${r.onBlockList ? `, ${r.onBlockList} left out (do not contact)` : ""}${r.blocked ? `, ${r.blocked} do-not-contact entries` : ""}`;
  redirect(`/contacts/import?${r.error ? `err=${encodeURIComponent(`${msg}. Problem: ${r.error}`)}` : `ok=${encodeURIComponent(msg)}`}#auto`);
}
