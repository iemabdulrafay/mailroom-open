"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { get, run } from "../db";
import { type Contact } from "../contacts";
import { createMessage, tick } from "../engine";
import { getSender } from "../mailer";
import { aiErrorText, aiReady } from "../ai/provider";
import { classifyReply } from "../ai/writer";

function back(q: string): never {
  revalidatePath("/inbox");
  revalidatePath("/", "layout");
  redirect(`/inbox?${q}`);
}

type Reply = { id: number; message_id: number | null; contact_id: number | null; sender_id: number | null; from_email: string; subject: string; body: string; rfc_message_id: string | null; status: string };

/** Sends the (edited) answer in the same thread. The user clicked Send, so it goes straight to the queue. */
export async function sendReply(id: number, form: FormData) {
  const r = get<Reply>("SELECT * FROM replies WHERE id = ?", id);
  if (!r) back("err=Reply+not+found");
  const text = String(form.get("draft") ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) back(`err=${encodeURIComponent("Write the answer first.")}#r${id}`);
  const contact = r.contact_id ? get<Contact>("SELECT * FROM contacts WHERE id = ?", r.contact_id) : undefined;
  if (!contact) back("err=The+contact+was+deleted");
  if (contact.status !== "subscribed") back(`err=${encodeURIComponent(`This contact is ${contact.status}; Mailroom won't email them.`)}`);
  const original = r.message_id ? get<{ sender_id: number | null }>("SELECT sender_id FROM messages WHERE id = ?", r.message_id) : undefined;
  const sender = getSender(r.sender_id ?? original?.sender_id ?? 0) ?? null;
  if (!sender) back("err=The+sending+account+for+this+thread+is+gone");
  const subject = /^re:/i.test(r.subject.trim()) ? r.subject.trim() : `Re: ${r.subject.trim()}`;
  run("UPDATE replies SET draft = ? WHERE id = ?", text, id);
  createMessage({
    kind: "reply",
    contact,
    sender,
    subject,
    rawSubject: true,
    body: text,
    format: "text",
    marketing: false,
    trackOpens: false,
    trackClicks: false,
    inReplyTo: r.rfc_message_id,
    noOptOut: true,
  });
  run("UPDATE replies SET status = 'handled' WHERE id = ?", id);
  void tick();
  back("ok=Answer+queued+to+send");
}

export async function saveDraft(id: number, form: FormData) {
  run("UPDATE replies SET draft = ? WHERE id = ?", String(form.get("draft") ?? ""), id);
  back(`ok=Draft+saved#r${id}`);
}

export async function setReplyStatus(id: number, status: "new" | "handled") {
  run("UPDATE replies SET status = ? WHERE id = ?", status, id);
  back(`ok=${status === "handled" ? "Marked+as+done" : "Moved+back+to+new"}`);
}

/** Runs the AI triage again for one reply, right now. */
export async function retriageReply(id: number) {
  const ready = aiReady();
  if (!ready.ok) back(`err=${encodeURIComponent(ready.reason ?? "AI is not set up")}`);
  const r = get<Reply>("SELECT * FROM replies WHERE id = ?", id);
  if (!r) back("err=Reply+not+found");
  const original = r.message_id ? (get<{ text: string }>("SELECT text FROM messages WHERE id = ?", r.message_id)?.text ?? "") : "";
  try {
    const out = await classifyReply({ from: r.from_email, subject: r.subject, body: r.body, original });
    run("UPDATE replies SET label = ?, summary = ?, draft = ?, ai_status = 'done', ai_error = NULL, ai_attempts = 0 WHERE id = ?", out.label, out.summary, out.draft, id);
  } catch (e) {
    back(`err=${encodeURIComponent(aiErrorText(e))}`);
  }
  back(`ok=AI+read+it+again#r${id}`);
}

/** Marks everything under Inbox → Other mail as seen. */
export async function markOtherSeen() {
  run("UPDATE other_mail SET seen = 1 WHERE seen = 0");
  back("show=other&ok=Marked+as+seen");
}
