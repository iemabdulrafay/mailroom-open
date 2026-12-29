"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, get, run, tx } from "../db";
import { messageMeta, rerenderMessage, tick } from "../engine";
import { approveOne, blankIn, rejectOne } from "../review-core";
import { clearAiLimit } from "../ai/jobs";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").replace(/\r\n/g, "\n");

function back(msg: string, err = false): never {
  revalidatePath("/review");
  revalidatePath("/", "layout");
  redirect(`/review?${err ? "err" : "ok"}=${encodeURIComponent(msg)}`);
}

/** Saves edits (if any) and approves one email. */
export async function approveMessage(id: number, form: FormData) {
  const m = get<{ meta: string; status: string }>("SELECT meta, status FROM messages WHERE id = ?", id);
  if (!m || m.status !== "review") back("That email is no longer waiting for review.", true);
  const meta = messageMeta(m.meta);
  const subject = s(form, "subject");
  const body = s(form, "body");
  if (meta && (subject !== meta.srcSubject || body !== meta.srcBody)) {
    if (!body.trim()) back("The email body is empty.", true);
    rerenderMessage(id, subject, body);
  }
  const blank = blankIn(id);
  if (blank) back(`Not sent: the email still has a blank to fill in, ${blank}. Replace it with real text, or use “Rewrite with AI”.`, true);
  approveOne(id);
  void tick();
  back("Approved and queued");
}

/** Saves edits without approving. */
export async function saveReviewEdit(id: number, form: FormData) {
  if (!get("SELECT 1 FROM messages WHERE id = ? AND status = 'review'", id)) back("That email is no longer waiting for review.", true);
  rerenderMessage(id, s(form, "subject"), s(form, "body"));
  back("Saved");
}

export async function approveAll() {
  const ids = all<{ id: number }>("SELECT id FROM messages WHERE status = 'review' ORDER BY id").map((r) => r.id);
  const n = tx(() => ids.filter((id) => approveOne(id) === "ok").length);
  const left = ids.length - n;
  void tick();
  back(
    `${n} email${n === 1 ? "" : "s"} approved and queued${n > 1 ? ": they go out one by one, a few minutes apart, inside the sending window" : ""}` +
      (left ? `. ${left} left here because ${left === 1 ? "it still has" : "they still have"} a [ … ] blank to fill in.` : ""),
    n === 0 && left > 0,
  );
}

/** Rejects one email; the contact leaves the sequence. */
export async function rejectMessage(id: number) {
  if (!rejectOne(id)) back("That email is no longer waiting for review.", true);
  back("Rejected: this contact won't get the rest of the sequence");
}

/** Puts one held sequence email back to "AI is writing", starting again from the step template. False if it can't be. */
function sendBackToAi(id: number): boolean {
  const m = get<{ meta: string; step_id: number | null }>("SELECT meta, step_id FROM messages WHERE id = ? AND status = 'review'", id);
  const meta = m ? messageMeta(m.meta) : null;
  if (!m || !meta || !m.step_id) return false;
  // Start again from the step template, not the previous AI version.
  const step = get<{ subject: string; body: string }>("SELECT subject, body FROM sequence_steps WHERE id = ?", m.step_id);
  if (step) rerenderMessage(id, meta.rawSubject ? meta.srcSubject : step.subject, step.body, { aiWritten: false, aiAttempts: 0, aiRetryAt: undefined, aiLimitSince: undefined });
  run("UPDATE messages SET status = 'ai_pending', review_note = NULL WHERE id = ?", id);
  return true;
}

/** Sends the email back to the AI for a fresh personalised version. */
export async function regenerateMessage(id: number) {
  if (!get("SELECT 1 FROM messages WHERE id = ? AND status = 'review'", id)) back("That email is no longer waiting for review.", true);
  if (!sendBackToAi(id)) back("Only sequence emails can be rewritten by AI here.", true);
  clearAiLimit(); // you asked for it now: try the AI now, even if Mailroom was waiting out a limit
  void tick();
  back("Sent back to the AI: the new version shows up here in a minute");
}

/**
 * Sends every held email that still has a [ … ] blank back to the AI in one go (emails without a blank, which
 * may hold your edits, are left as they are). The AI writes them a few at a time; they come back here when done.
 */
export async function regenerateBlanks() {
  const ids = all<{ id: number }>("SELECT id FROM messages WHERE status = 'review' AND step_id IS NOT NULL ORDER BY id").map((r) => r.id);
  const n = tx(() => ids.filter((id) => blankIn(id) && sendBackToAi(id)).length);
  if (!n) back("No email here has a [ … ] blank that the AI can fill in.", true);
  clearAiLimit();
  void tick();
  back(`${n} email${n === 1 ? "" : "s"} sent back to the AI. ${n === 1 ? "It shows" : "They show"} up here again when written, a few at a time.`);
}
