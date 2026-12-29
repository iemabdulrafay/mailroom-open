"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { get, run, sqlNow } from "../db";
import { audienceContacts, createMessage, launchCampaign, parseAudience, tick } from "../engine";
import { getSender, sendMail } from "../mailer";
import { EMAIL_RE, type Contact } from "../contacts";
import type { Format } from "../render";

const s = (f: FormData, k: string) => String(f.get(k) ?? "");

type CampaignRow = {
  id: number; name: string; subject: string; preheader: string; format: Format; body: string;
  sender_id: number | null; audience: string; status: string; track_opens: number; track_clicks: number;
};

export async function createCampaign() {
  const r = run("INSERT INTO campaigns (name) VALUES (?)", `Campaign ${new Date().toLocaleDateString()}`);
  redirect(`/campaigns/${r.id}`);
}

function saveFromForm(id: number, form: FormData) {
  const audience = {
    all: form.get("aud_all") === "1",
    lists: form.getAll("aud_lists").map(Number).filter(Boolean),
    tags: form.getAll("aud_tags").map(String).filter(Boolean),
    excludeTags: form.getAll("aud_exclude").map(String).filter(Boolean),
  };
  run(
    `UPDATE campaigns SET name=?, subject=?, preheader=?, format=?, body=?, sender_id=?, audience=?, track_opens=?, track_clicks=?
     WHERE id = ? AND status IN ('draft', 'scheduled')`,
    s(form, "name").trim() || "Untitled campaign",
    s(form, "subject"),
    s(form, "preheader"),
    s(form, "format") || "simple",
    s(form, "body"),
    Number(s(form, "sender_id")) || null,
    JSON.stringify(audience),
    form.get("track_opens") ? 1 : 0,
    form.get("track_clicks") ? 1 : 0,
    id,
  );
}

function problems(c: CampaignRow): string | null {
  if (!c.subject.trim()) return "Add a subject line.";
  if (!c.body.trim()) return "Add some content.";
  if (!audienceContacts(parseAudience(c.audience)).length) return "Nobody matches this audience. Pick at least one list or tag with subscribed contacts.";
  if (c.sender_id && !getSender(c.sender_id)) return "The chosen sending account no longer exists.";
  if (!get("SELECT 1 FROM senders WHERE active = 1")) return "Add an active sending account first (Sending accounts).";
  return null;
}

/** The submit button's name decides what happens after saving. */
export async function campaignSubmit(id: number, form: FormData) {
  saveFromForm(id, form);
  const intent = s(form, "intent");
  const c = get<CampaignRow>("SELECT * FROM campaigns WHERE id = ?", id)!;
  const back = (q: string) => redirect(`/campaigns/${id}?${q}`);

  if (intent === "test") {
    const to = s(form, "test_to").trim().toLowerCase();
    if (!EMAIL_RE.test(to)) back("err=" + encodeURIComponent("Enter a valid address for the test."));
    const firstActive = get<{ id: number }>("SELECT id FROM senders WHERE active = 1 ORDER BY id");
    const sender = c.sender_id ? getSender(c.sender_id) : firstActive ? getSender(firstActive.id) : undefined;
    if (!sender) back("err=" + encodeURIComponent("Add a sending account first."));
    // Use the real contact's data if the test address is a contact, otherwise a placeholder person.
    const contact =
      get<Contact>("SELECT * FROM contacts WHERE email = ?", to) ??
      ({ id: null, email: to, first_name: "Jane", last_name: "Doe", company: "Acme Dental", fields: "{}", unsub_token: "test" } as unknown as Contact);
    const msg = createMessage({
      kind: "test", contact, sender: sender!, subject: `[Test] ${c.subject}`, body: c.body, format: c.format,
      preheader: c.preheader, marketing: true, trackOpens: false, trackClicks: false, toOverride: to,
      status: "direct",
    });
    const row = get<{ html: string | null; text: string; subject: string; message_id: string }>("SELECT * FROM messages WHERE id = ?", msg.id)!;
    let error = "";
    try {
      await sendMail(sender!, { to, subject: row.subject, html: row.html, text: row.text, messageId: row.message_id });
      run("UPDATE messages SET status = 'sent', sent_at = ? WHERE id = ?", sqlNow(), msg.id);
    } catch (e) {
      error = (e as Error).message;
      run("UPDATE messages SET status = 'failed', error = ? WHERE id = ?", error, msg.id);
    }
    back(error ? "err=" + encodeURIComponent("Test failed: " + error) : "ok=" + encodeURIComponent(`Test sent to ${to}`));
  }

  if (intent === "schedule" || intent === "send") {
    const p = problems(c);
    if (p) back("err=" + encodeURIComponent(p));
    if (intent === "schedule") {
      const at = new Date(s(form, "scheduled_at"));
      if (isNaN(at.getTime()) || at.getTime() < Date.now() - 60_000) back("err=" + encodeURIComponent("Pick a date and time in the future."));
      run("UPDATE campaigns SET status = 'scheduled', scheduled_at = ? WHERE id = ?", sqlNow(at), id);
      revalidatePath("/campaigns");
      back("ok=" + encodeURIComponent(`Scheduled for ${at.toLocaleString()}`));
    }
    const n = launchCampaign(id);
    void tick();
    revalidatePath("/campaigns");
    back("ok=" + encodeURIComponent(`Sending to ${n} contacts. Mailroom spreads the sends to stay within your account limits.`));
  }

  revalidatePath("/campaigns");
  back("ok=Saved");
}

export async function unscheduleCampaign(id: number) {
  run("UPDATE campaigns SET status = 'draft', scheduled_at = NULL WHERE id = ? AND status = 'scheduled'", id);
  redirect(`/campaigns/${id}?ok=Back+to+draft`);
}

export async function pauseCampaign(id: number) {
  run("UPDATE campaigns SET status = 'paused' WHERE id = ? AND status = 'sending'", id);
  run("UPDATE messages SET status = 'held' WHERE campaign_id = ? AND status = 'queued'", id);
  redirect(`/campaigns/${id}?ok=Paused`);
}

export async function resumeCampaign(id: number) {
  run("UPDATE campaigns SET status = 'sending' WHERE id = ? AND status = 'paused'", id);
  run("UPDATE messages SET status = 'queued' WHERE campaign_id = ? AND status = 'held'", id);
  void tick();
  redirect(`/campaigns/${id}?ok=Resumed`);
}

export async function cancelCampaign(id: number) {
  run("UPDATE messages SET status = 'skipped', error = 'Campaign cancelled' WHERE campaign_id = ? AND status IN ('queued', 'held')", id);
  run("UPDATE campaigns SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('sending', 'paused')", sqlNow(), id);
  redirect(`/campaigns/${id}?ok=Cancelled.+Emails+already+sent+can%27t+be+recalled.`);
}

export async function duplicateCampaign(id: number) {
  const c = get<CampaignRow>("SELECT * FROM campaigns WHERE id = ?", id);
  if (!c) redirect("/campaigns");
  const r = run(
    `INSERT INTO campaigns (name, subject, preheader, format, body, sender_id, audience, track_opens, track_clicks)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    `${c.name} (copy)`, c.subject, c.preheader, c.format, c.body, c.sender_id, c.audience, c.track_opens, c.track_clicks,
  );
  redirect(`/campaigns/${r.id}`);
}

export async function deleteCampaign(id: number) {
  run("DELETE FROM campaigns WHERE id = ? AND status IN ('draft', 'scheduled', 'sent', 'cancelled')", id);
  revalidatePath("/campaigns");
  redirect("/campaigns?ok=Campaign+deleted");
}

