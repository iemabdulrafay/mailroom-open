"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ImapFlow } from "imapflow";
import { get, run, setSetting, sqlNow } from "../db";
import { tick } from "../engine";
import { clearHealthCache } from "../health";
import { decrypt, encrypt, randomToken } from "../crypto";
import { getSender, makeMessageId, sendMail, verifySender } from "../mailer";
import { EMAIL_RE } from "../contacts";
import { fetchSpamScore, sendSpamTest } from "../spamtest";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const n = (f: FormData, k: string, d: number) => {
  const v = Number(s(f, k));
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : d;
};

export async function saveSender(id: number | null, form: FormData) {
  const pass = String(form.get("smtp_pass") ?? "");
  const values = [
    s(form, "name") || s(form, "from_email"),
    s(form, "from_name"),
    s(form, "from_email").toLowerCase(),
    s(form, "reply_to").toLowerCase(),
    s(form, "smtp_host"),
    n(form, "smtp_port", 465),
    form.get("smtp_secure") ? 1 : 0,
    s(form, "smtp_user"),
    s(form, "imap_host"),
    n(form, "imap_port", 993),
    form.get("imap_secure") ? 1 : 0,
    n(form, "daily_limit", 400),
    n(form, "per_minute", 5),
    form.get("active") ? 1 : 0,
  ] as const;
  if (!EMAIL_RE.test(values[2])) redirect(`/senders?err=${encodeURIComponent("The From email isn't valid.")}`);

  if (id) {
    run(
      `UPDATE senders SET name=?, from_name=?, from_email=?, reply_to=?, smtp_host=?, smtp_port=?, smtp_secure=?, smtp_user=?,
         imap_host=?, imap_port=?, imap_secure=?, daily_limit=?, per_minute=?, active=?, last_error=NULL WHERE id=?`,
      ...values,
      id,
    );
    if (pass) run("UPDATE senders SET smtp_pass_enc = ? WHERE id = ?", encrypt(pass), id);
  } else {
    if (!pass) redirect(`/senders?err=${encodeURIComponent("Enter the SMTP password (for Gmail: an App Password).")}`);
    const r = run(
      `INSERT INTO senders (name, from_name, from_email, reply_to, smtp_host, smtp_port, smtp_secure, smtp_user,
         imap_host, imap_port, imap_secure, daily_limit, per_minute, active, smtp_pass_enc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...values,
      encrypt(pass),
    );
    id = r.id;
  }
  // Warm-up: starting it (again) resets day 1 to today.
  const was = get<{ warmup: number }>("SELECT warmup FROM senders WHERE id = ?", id);
  const warm = form.get("warmup") ? 1 : 0;
  run(
    "UPDATE senders SET warmup = ?, warmup_start = ?, warmup_step = ?, warmup_since = CASE WHEN ? = 1 AND (? = 0 OR warmup_since IS NULL) THEN ? ELSE warmup_since END WHERE id = ?",
    warm,
    Math.max(1, n(form, "warmup_start", 10)),
    Math.max(0, n(form, "warmup_step", 5)),
    warm,
    was?.warmup ?? 0,
    sqlNow(),
    id,
  );
  run("UPDATE senders SET save_sent = ? WHERE id = ?", form.get("save_sent") ? 1 : 0, id);
  revalidatePath("/senders");
  redirect(`/senders?ok=${encodeURIComponent("Saved. Use “Test connection” to check the login.")}#sender-${id}`);
}

export async function deleteSender(id: number) {
  run("DELETE FROM senders WHERE id = ?", id);
  revalidatePath("/senders");
  redirect("/senders?ok=Sending+account+removed");
}

export async function testSender(id: number) {
  const sender = getSender(id);
  if (!sender) redirect("/senders");
  const results: string[] = [];
  let failed = false;
  try {
    await verifySender(sender);
    results.push("SMTP login OK");
  } catch (e) {
    failed = true;
    results.push(`SMTP failed: ${(e as Error).message}`);
  }
  if (sender.imap_host) {
    const client = new ImapFlow({
      host: sender.imap_host,
      port: sender.imap_port,
      secure: !!sender.imap_secure,
      auth: { user: sender.smtp_user, pass: decrypt(sender.smtp_pass_enc) },
      logger: false,
    });
    try {
      await client.connect();
      await client.logout();
      results.push("IMAP login OK (reply and bounce checks will work)");
    } catch (e) {
      failed = true;
      results.push(`IMAP failed: ${(e as Error).message}`);
    }
  }
  run("UPDATE senders SET last_error = ? WHERE id = ?", failed ? results.join(" · ") : null, id);
  revalidatePath("/senders");
  redirect(`/senders?${failed ? "err" : "ok"}=${encodeURIComponent(`${sender.from_email}: ${results.join(" · ")}`)}#sender-${id}`);
}

export async function sendTestFromSender(id: number, form: FormData) {
  const to = s(form, "to").toLowerCase();
  const sender = getSender(id);
  if (!sender || !EMAIL_RE.test(to)) redirect(`/senders?err=${encodeURIComponent("Enter a valid address to send the test to.")}`);
  try {
    await sendMail(sender, {
      to,
      subject: "Mailroom test email",
      text: `This is a test from your Mailroom sending account "${sender.name}". If you can read this, sending works.`,
      html: null,
      messageId: makeMessageId(sender.from_email, randomToken(12)),
    });
  } catch (e) {
    redirect(`/senders?err=${encodeURIComponent(`Test failed: ${(e as Error).message}`)}#sender-${id}`);
  }
  redirect(`/senders?ok=${encodeURIComponent(`Test email sent to ${to}.`)}#sender-${id}`);
}

/** Starts sending again from an account the bounce guard paused. Bounces before now no longer count. */
/** Resumes an account the bounce guard paused. Checks it really saved, and says so either way. */
export async function resumeSender(id: number, form?: FormData) {
  const back = String(form?.get("back") ?? "") === "/" ? "/" : "/senders";
  const s = get<{ from_email: string }>("SELECT from_email FROM senders WHERE id = ?", id);
  if (!s) redirect(`${back}?err=${encodeURIComponent("That sending account no longer exists.")}`);
  run("UPDATE senders SET paused_reason = '' WHERE id = ?", id);
  setSetting(`bounce_resumed_${id}`, sqlNow());
  const still = get<{ paused_reason: string }>("SELECT paused_reason FROM senders WHERE id = ?", id)?.paused_reason;
  revalidatePath("/", "layout");
  if (still) redirect(`${back}?err=${encodeURIComponent(`Couldn't resume ${s.from_email}. Restart Mailroom and try again.`)}`);
  console.log(`[mailroom] sending resumed for ${s.from_email} by you`);
  void tick();
  redirect(
    `${back}?ok=${encodeURIComponent(`Sending is ON again for ${s.from_email}. Queued emails go out in the sending hours, a few minutes apart. Addresses that bounced are already stopped.`)}${back === "/senders" ? `#sender-${id}` : ""}`,
  );
}

/** Looks up SPF, DKIM and DMARC again instead of using the hour-old result. */
export async function recheckHealth() {
  clearHealthCache();
  revalidatePath("/senders");
  redirect("/senders?ok=Checked+the+DNS+records+again");
}

/** Sends one real email to a spam-test address (e.g. from mail-tester.com) to see the score. */
export async function runSpamTest(id: number, form: FormData) {
  const to = s(form, "to").toLowerCase();
  const source = form.get("source") === "review" ? "review" : "sent";
  if (!EMAIL_RE.test(to)) redirect(`/senders?err=${encodeURIComponent("Paste the test address the spam-test site shows you.")}#spamtest-${id}`);
  try {
    await sendSpamTest(id, to, source);
  } catch (e) {
    redirect(`/senders?err=${encodeURIComponent(`Spam test not sent: ${(e as Error).message}`)}#spamtest-${id}`);
  }
  revalidatePath("/senders");
  redirect(`/senders?ok=${encodeURIComponent(`Test sent to ${to}. Wait about a minute, then get the score.`)}#spamtest-${id}`);
}

export async function refreshSpamScore(id: number) {
  const t = await fetchSpamScore(id);
  revalidatePath("/senders");
  redirect(`/senders?${t?.score ? `ok=${encodeURIComponent(`Spam score: ${t.score}`)}` : `err=${encodeURIComponent(t?.error ?? "No test sent yet")}`}#spamtest-${id}`);
}
