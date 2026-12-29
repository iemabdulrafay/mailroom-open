"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { get, run, sqlNow, tx } from "../db";
import { logEvent, parseFields, type Contact } from "../contacts";
import { contactSite, siteCheckFor } from "../sitecheck";
import { findAltEmail } from "../altemail";
import { addBlock, normalizeBlock, validBlock } from "../blocklist";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
function go(path: string, msg: string, err = false): never {
  revalidatePath(path.split("?")[0]);
  redirect(`${path}${path.includes("?") ? "&" : "?"}${err ? "err" : "ok"}=${encodeURIComponent(msg)}`);
}

export async function runSiteCheck(contactId: number) {
  const c = get<Contact>("SELECT * FROM contacts WHERE id = ?", contactId);
  if (!c) go("/contacts", "Contact not found", true);
  const site = contactSite(c.email, parseFields(c));
  if (!site) go(`/contacts/${contactId}`, "No website known for this contact: add a website field, or use their company email address.", true);
  const r = await siteCheckFor(site, true);
  go(`/contacts/${contactId}`, r?.ok ? `Checked ${site}` : `Couldn't check ${site}: ${r?.error ?? "no answer"}`, !r?.ok);
}

export async function lookForAltEmail(contactId: number) {
  const found = await findAltEmail(contactId);
  go(`/contacts/${contactId}`, found ? `Found ${found} on their website` : "No other address found on their website", !found);
}

/** Uses the address found after a bounce: the contact can be emailed again, and the sequence starts over. */
export async function switchToAltEmail(contactId: number, form: FormData) {
  const c = get<Contact>("SELECT * FROM contacts WHERE id = ?", contactId);
  if (!c?.alt_email) go(`/contacts/${contactId}`, "No other address to switch to", true);
  if (get("SELECT 1 FROM contacts WHERE email = ? AND id <> ?", c.alt_email, contactId))
    go(`/contacts/${contactId}`, `${c.alt_email} is already another contact`, true);
  const restart = !!form.get("restart");
  tx(() => {
    run(
      "UPDATE contacts SET email = ?, status = 'subscribed', alt_email = '', email_check = '', email_checked_at = NULL, updated_at = ? WHERE id = ?",
      c.alt_email!,
      sqlNow(),
      contactId,
    );
    logEvent("email_changed", contactId, null, `${c.email} bounced; switched to ${c.alt_email}`);
    if (restart) {
      // The sequence they bounced out of starts again from the first email, as a new thread.
      run(
        `UPDATE enrollments SET status = 'active', next_step = 0, next_run_at = ?, finished_at = NULL, thread_message_id = NULL, thread_subject = NULL
         WHERE id = (SELECT id FROM enrollments WHERE contact_id = ? AND status = 'bounced' ORDER BY id DESC LIMIT 1)`,
        sqlNow(),
        contactId,
      );
    }
  });
  go(`/contacts/${contactId}`, restart ? `Switched to ${c.alt_email}; the sequence starts again in its next sending window` : `Switched to ${c.alt_email}`);
}

export async function setFollowUp(contactId: number, form: FormData) {
  const date = s(form, "follow_up");
  const back = s(form, "back") || "/deals";
  const safe = back.startsWith("/") && !back.startsWith("//") ? back : "/deals";
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) go(safe, "Pick a date", true);
  run("UPDATE contacts SET follow_up_at = ? WHERE id = ?", date || null, contactId);
  if (date) logEvent("follow_up", contactId, null, `Follow up on ${date}`);
  revalidatePath("/deals");
  revalidatePath("/");
  go(safe, date ? `Reminder set for ${date}` : "Follow-up done");
}

/** Never email this contact (or anyone at their domain) again. */
export async function blockContact(contactId: number, form: FormData) {
  const c = get<Contact>("SELECT * FROM contacts WHERE id = ?", contactId);
  if (!c) go("/contacts", "Contact not found", true);
  const domain = form.get("scope") === "domain";
  const value = domain ? c.email.split("@")[1] : c.email;
  if (domain && /^(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|aol)\./i.test(value))
    go(`/contacts/${contactId}`, `${value} is a free email service: block just this address instead`, true);
  addBlock(value, s(form, "reason") || `Blocked from ${c.company || c.email}`);
  run("UPDATE messages SET status = 'skipped', error = 'On your do-not-contact list' WHERE contact_id = ? AND status IN ('queued', 'review', 'ai_pending')", contactId);
  run("UPDATE enrollments SET status = 'stopped', finished_at = ?, next_run_at = NULL WHERE contact_id = ? AND status = 'active'", sqlNow(), contactId);
  logEvent("blocked", contactId, null, `Added ${value} to the do-not-contact list`);
  go(`/contacts/${contactId}`, `${value} is on the do-not-contact list`);
}

export async function addBlockEntries(form: FormData) {
  const reason = s(form, "reason");
  const values = s(form, "values").split(/[\s,;]+/).map(normalizeBlock).filter(Boolean);
  const bad = values.filter((v) => !validBlock(v));
  let added = 0;
  for (const v of values) if (validBlock(v) && addBlock(v, reason)) added++;
  go("/contacts/blocked", `${added} added${bad.length ? `; not an address or domain: ${bad.slice(0, 5).join(", ")}` : ""}`, added === 0);
}

export async function removeBlockEntry(id: number) {
  run("DELETE FROM blocklist WHERE id = ?", id);
  go("/contacts/blocked", "Removed from the list");
}
