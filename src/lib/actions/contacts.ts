"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, get, run, sqlNow, tx } from "../db";
import { checkContact, UNDELIVERABLE, type CheckResult } from "../verify";
import {
  addTag, addToList, enroll, EMAIL_RE, logEvent, normalizeEmail, removeFromList, removeTag, suppress, upsertContact,
} from "../contacts";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function createContact(form: FormData) {
  const email = normalizeEmail(s(form, "email"));
  if (!EMAIL_RE.test(email)) redirect(`/contacts?err=${encodeURIComponent("That email address doesn't look valid.")}`);
  const { id, created } = upsertContact({
    email,
    first_name: s(form, "first_name"),
    last_name: s(form, "last_name"),
    company: s(form, "company"),
    source: "manual",
  });
  const listId = Number(s(form, "list_id"));
  if (listId) addToList(id, listId);
  for (const t of s(form, "tags").split(",")) addTag(id, t);
  revalidatePath("/contacts");
  redirect(created ? `/contacts/${id}?ok=Contact+added` : `/contacts/${id}?ok=Contact+already+existed+and+was+updated`);
}

export async function updateContact(id: number, form: FormData) {
  const fieldsRaw = s(form, "fields");
  const fields: Record<string, string> = {};
  for (const line of fieldsRaw.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) fields[line.slice(0, i).trim().toLowerCase().replace(/\s+/g, "_")] = line.slice(i + 1).trim();
  }
  run(
    `UPDATE contacts SET first_name = ?, last_name = ?, company = ?, fields = ?, notes = ?, updated_at = ? WHERE id = ?`,
    s(form, "first_name"),
    s(form, "last_name"),
    s(form, "company"),
    JSON.stringify(fields),
    s(form, "notes"),
    sqlNow(),
    id,
  );
  revalidatePath(`/contacts/${id}`);
  redirect(`/contacts/${id}?ok=Saved`);
}

export async function setContactStatus(id: number, form: FormData) {
  const status = s(form, "status");
  if (status === "unsubscribed" || status === "bounced") suppress(id, status, "Changed by you");
  if (status === "subscribed") {
    if (s(form, "confirm") !== "yes")
      redirect(`/contacts/${id}?err=${encodeURIComponent("Tick the box to confirm this person asked to be re-subscribed.")}`);
    run("UPDATE contacts SET status = 'subscribed', updated_at = ? WHERE id = ?", sqlNow(), id);
    logEvent("resubscribed", id, null, "Changed by you");
  }
  revalidatePath(`/contacts/${id}`);
  redirect(`/contacts/${id}?ok=Status+updated`);
}

export async function deleteContact(id: number) {
  run("DELETE FROM contacts WHERE id = ?", id);
  revalidatePath("/contacts");
  redirect("/contacts?ok=Contact+deleted");
}

export async function contactAddList(id: number, form: FormData) {
  const listId = Number(s(form, "list_id"));
  if (listId) addToList(id, listId);
  revalidatePath(`/contacts/${id}`);
  redirect(`/contacts/${id}`);
}

export async function contactRemoveList(id: number, listId: number) {
  removeFromList(id, listId);
  revalidatePath(`/contacts/${id}`);
  redirect(`/contacts/${id}`);
}

export async function contactAddTag(id: number, form: FormData) {
  for (const t of s(form, "tag").split(",")) addTag(id, t);
  revalidatePath(`/contacts/${id}`);
  redirect(`/contacts/${id}`);
}

export async function contactRemoveTag(id: number, tag: string) {
  removeTag(id, tag);
  revalidatePath(`/contacts/${id}`);
  redirect(`/contacts/${id}`);
}

export async function contactEnroll(id: number, form: FormData) {
  const seq = Number(s(form, "sequence_id"));
  const ok = seq ? enroll(seq, id) : false;
  revalidatePath(`/contacts/${id}`);
  redirect(
    ok
      ? `/contacts/${id}?ok=Enrolled`
      : `/contacts/${id}?err=${encodeURIComponent("Not enrolled: already in that sequence, or the contact isn't subscribed.")}`,
  );
}

function checkSummary(results: (CheckResult | null)[]): string {
  const bad = results.filter((r) => r && UNDELIVERABLE.includes(r)).length;
  const warn = results.filter((r) => r === "role" || r === "disposable").length;
  const unknown = results.filter((r) => r === "unknown").length;
  return `${results.length} checked: ${results.length - bad - warn - unknown} look fine, ${bad} can't receive email${warn ? `, ${warn} shared or throwaway` : ""}${unknown ? `, ${unknown} couldn't be checked (try again later)` : ""}.`;
}

/** Checks addresses that were never checked (or not for 30 days), up to 300 at a time. */
export async function checkUncheckedAddresses(form: FormData) {
  const back = s(form, "back") || "/contacts";
  const rows = all<{ id: number }>(
    "SELECT id FROM contacts WHERE status = 'subscribed' AND (email_check = '' OR email_checked_at < datetime('now', '-30 days')) ORDER BY id LIMIT 300",
  );
  const results: (CheckResult | null)[] = [];
  for (const r of rows) results.push(await checkContact(r.id));
  revalidatePath("/contacts");
  const sep = back.includes("?") ? "&" : "?";
  redirect(`${back}${sep}ok=${encodeURIComponent(rows.length ? checkSummary(results) + (rows.length === 300 ? " Click again for the next 300." : "") : "Every subscribed address has been checked in the last 30 days.")}`);
}

export async function checkOneContact(id: number) {
  const r = await checkContact(id);
  revalidatePath(`/contacts/${id}`);
  redirect(`/contacts/${id}?ok=${encodeURIComponent(checkSummary([r]))}`);
}

export async function bulkContacts(form: FormData) {
  const ids = form.getAll("ids").map(Number).filter(Boolean);
  const action = s(form, "bulk_action");
  const back = s(form, "back") || "/contacts";
  if (!ids.length) redirect(back);
  if (action === "check") {
    const results: (CheckResult | null)[] = [];
    for (const id of ids.slice(0, 500)) results.push(await checkContact(id));
    revalidatePath("/contacts");
    const sep = back.includes("?") ? "&" : "?";
    redirect(`${back}${sep}ok=${encodeURIComponent(checkSummary(results))}`);
  }
  let done = 0;
  tx(() => {
    for (const id of ids) {
      if (action === "add_list") done += addToList(id, Number(s(form, "list_id"))) ? 1 : 0;
      else if (action === "remove_list") {
        removeFromList(id, Number(s(form, "list_id")));
        done++;
      }
      else if (action === "add_tag") done += addTag(id, s(form, "tag")) ? 1 : 0;
      else if (action === "remove_tag") {
        removeTag(id, s(form, "tag"));
        done++;
      }
      else if (action === "enroll") done += enroll(Number(s(form, "sequence_id")), id) ? 1 : 0;
      else if (action === "unsubscribe") {
        suppress(id, "unsubscribed", "Bulk change by you");
        done++;
      }
      else if (action === "delete") done += run("DELETE FROM contacts WHERE id = ?", id).changes;
    }
  });
  revalidatePath("/contacts");
  const sep = back.includes("?") ? "&" : "?";
  redirect(`${back}${sep}ok=${encodeURIComponent(`${done} of ${ids.length} contacts updated`)}`);
}

export type ImportRow = {
  email: string;
  first_name?: string;
  last_name?: string;
  company?: string;
  tags?: string;
  fields?: Record<string, string>;
};

export async function importContacts(
  rows: ImportRow[],
  opts: { listId: number | null; tags: string; overwrite: boolean },
): Promise<{ created: number; updated: number; invalid: string[]; skippedSuppressed: number }> {
  let created = 0;
  let updated = 0;
  let skippedSuppressed = 0;
  const invalid: string[] = [];
  const extraTags = opts.tags.split(",").map((t) => t.trim()).filter(Boolean);
  tx(() => {
    for (const r of rows) {
      const email = normalizeEmail(r.email ?? "");
      if (!EMAIL_RE.test(email)) {
        if (email) invalid.push(email);
        continue;
      }
      const res = upsertContact({ ...r, email, source: "import" }, opts.overwrite);
      if (res.created) created++;
      else updated++;
      const st = get<{ status: string }>("SELECT status FROM contacts WHERE id = ?", res.id);
      if (st?.status !== "subscribed") skippedSuppressed++;
      if (opts.listId) addToList(res.id, opts.listId);
      for (const t of [...extraTags, ...(r.tags ?? "").split(/[,;|]/)]) addTag(res.id, t);
    }
  });
  revalidatePath("/contacts");
  return { created, updated, invalid: invalid.slice(0, 50), skippedSuppressed };
}

export async function createList(form: FormData) {
  const name = s(form, "name");
  if (name) run("INSERT INTO lists (name, description) VALUES (?, ?)", name, s(form, "description"));
  revalidatePath("/lists");
  redirect("/lists?ok=List+created");
}

export async function updateList(id: number, form: FormData) {
  run("UPDATE lists SET name = ?, description = ? WHERE id = ?", s(form, "name"), s(form, "description"), id);
  revalidatePath("/lists");
  redirect("/lists?ok=List+saved");
}

export async function deleteList(id: number) {
  run("DELETE FROM lists WHERE id = ?", id);
  revalidatePath("/lists");
  redirect("/lists?ok=List+deleted+(contacts+were+kept)");
}
