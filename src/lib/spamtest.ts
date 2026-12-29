import "server-only";
import { get, getSetting, setSetting, sqlNow } from "./db";
import { getSender, makeMessageId, sendMail } from "./mailer";
import { randomToken } from "./crypto";

/**
 * Spam test: sends one real email (the last one Mailroom sent, or one waiting in Review) to a spam-test address,
 * such as the one mail-tester.com shows you, so you see your score before mailing real leads.
 */

export type SpamTest = { to: string; at: string; subject: string; score?: string; checkedAt?: string; error?: string };

export function lastSpamTest(senderId: number): SpamTest | null {
  try {
    return JSON.parse(getSetting(`spamtest_${senderId}`) || "null") as SpamTest | null;
  } catch {
    return null;
  }
}

/** mail-tester.com addresses look like test-abc123@srv1.mail-tester.com; the result page is mail-tester.com/<local part>. */
export function mailTesterId(to: string): string | null {
  const m = to.trim().toLowerCase().match(/^([a-z0-9._-]+)@(srv\d*\.)?mail-tester\.com$/);
  return m ? m[1] : null;
}

export async function sendSpamTest(senderId: number, to: string, source: "sent" | "review"): Promise<SpamTest> {
  const sender = getSender(senderId);
  if (!sender) throw new Error("Sending account not found");
  const m = get<{ subject: string; html: string | null; text: string }>(
    source === "review"
      ? "SELECT subject, html, text FROM messages WHERE status = 'review' ORDER BY id LIMIT 1"
      : "SELECT subject, html, text FROM messages WHERE status = 'sent' AND kind IN ('sequence', 'campaign') AND sender_id = ? ORDER BY sent_at DESC LIMIT 1",
    ...(source === "review" ? [] : [senderId]),
  );
  if (!m) throw new Error(source === "review" ? "Nothing is waiting in Review" : "This account hasn't sent a sequence or campaign email yet");
  await sendMail(sender, {
    to,
    subject: m.subject,
    html: m.html,
    text: m.text,
    messageId: makeMessageId(sender.from_email, randomToken(12)),
    listUnsubscribeMailto: true,
  });
  const t: SpamTest = { to, at: sqlNow(), subject: m.subject };
  setSetting(`spamtest_${senderId}`, JSON.stringify(t));
  return t;
}

/** Reads the score back from mail-tester.com (its JSON result). Other services: open their page. */
export async function fetchSpamScore(senderId: number): Promise<SpamTest | null> {
  const t = lastSpamTest(senderId);
  const id = t ? mailTesterId(t.to) : null;
  if (!t || !id) return t;
  try {
    const res = await fetch(`https://www.mail-tester.com/${encodeURIComponent(id)}&format=json`, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
    const body = await res.text();
    let score = "";
    try {
      const j = JSON.parse(body) as { displayedMark?: string; mark?: number | string };
      score = j.displayedMark ? String(j.displayedMark) : j.mark !== undefined ? `${j.mark}/10` : "";
    } catch {
      score = "";
    }
    const next: SpamTest = score
      ? { ...t, score, checkedAt: sqlNow(), error: undefined }
      : { ...t, checkedAt: sqlNow(), error: "No score yet: mail-tester may still be waiting for the email. Try again in a minute, or open the result page." };
    setSetting(`spamtest_${senderId}`, JSON.stringify(next));
    return next;
  } catch (e) {
    const next = { ...t, checkedAt: sqlNow(), error: `Couldn't reach mail-tester.com (${(e as Error).message})` };
    setSetting(`spamtest_${senderId}`, JSON.stringify(next));
    return next;
  }
}
