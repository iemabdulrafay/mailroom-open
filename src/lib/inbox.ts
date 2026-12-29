import "server-only";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { all, get, getSetting, run, setSetting, sqlNow } from "./db";
import { decrypt } from "./crypto";
import { advanceStage, logEvent, suppress } from "./contacts";
import type { Sender } from "./mailer";

/**
 * Reads each sender's inbox over IMAP to find replies (stops sequences)
 * and bounce notices (suppresses the contact).
 */

const BOUNCE_FROM = /(mailer-daemon|postmaster|mail delivery)/i;
const BOUNCE_SUBJECT = /(undeliver|delivery status notification|mail delivery failed|returned mail|delivery failure|failure notice)/i;

function headerValue(raw: string, name: string): string {
  const m = raw.match(new RegExp(`^${name}:\\s*([\\s\\S]*?)(?=\\r?\\n[^\\s]|$)`, "im"));
  return m ? m[1].replace(/\r?\n\s+/g, " ").trim() : "";
}

function ids(s: string): string[] {
  return s.match(/<[^<>\s]+@[^<>\s]+>/g) ?? [];
}

/** Cuts the quoted earlier conversation off the bottom of a reply. */
function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const cut = lines.findIndex(
    (l) => /^On .{4,200}wrote:\s*$/.test(l.trim()) || /^-{2,}\s*Original Message/i.test(l.trim()) || /^From:\s.+/.test(l.trim()) || l.startsWith(">"),
  );
  return (cut > 0 ? lines.slice(0, cut) : lines).join("\n").trim();
}

/**
 * Plain opt-out replies, handled without AI: the "Unsubscribe" button in mail apps (subject "unsubscribe"),
 * or a short reply such as "unsubscribe", "stop", "remove me" or "no" (the outreach P.S. asks for that word).
 */
export function asksToStop(subject: string, body: string): boolean {
  if (/^\s*unsubscribe\s*$/i.test(subject)) return true;
  const words = body.replace(/\s+/g, " ").trim().toLowerCase();
  if (words.length > 60) return false;
  return /^(please )?(unsubscribe( me)?|stop|remove( me)?( from (your|this) list)?|take me off( your list)?|no( thanks| thank you)?|opt out)[.!]*( thanks?( you)?[.!]*)?$/.test(words);
}

async function saveReply(client: ImapFlow, uid: number, s: Sender, messageRowId: number, contactId: number, subject: string, from: string) {
  try {
    const full = await client.fetchOne(String(uid), { source: true }, { uid: true });
    if (!full || !full.source) return;
    const parsed = await simpleParser(full.source);
    const rfcId = parsed.messageId ?? null;
    if (rfcId && get("SELECT 1 FROM replies WHERE rfc_message_id = ?", rfcId)) return;
    const body = stripQuoted(parsed.text ?? "").slice(0, 20000);
    run(
      "INSERT INTO replies (message_id, contact_id, sender_id, from_email, subject, body, rfc_message_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      messageRowId, contactId, s.id, from, subject, body, rfcId,
    );
    if (asksToStop(subject, body)) suppress(contactId, "unsubscribed", "Asked by reply");
  } catch (e) {
    console.error("[mailroom] could not save reply text:", (e as Error).message);
  }
}

function markReply(messageRowId: number, contactId: number, detail: string) {
  const fresh = run("UPDATE messages SET replied_at = ? WHERE id = ? AND replied_at IS NULL", sqlNow(), messageRowId);
  if (!fresh.changes) return;
  logEvent("reply", contactId, messageRowId, detail);
  advanceStage(contactId, "replied");
  run(
    `UPDATE enrollments SET status = 'replied', finished_at = ?, next_run_at = NULL
     WHERE contact_id = ? AND status IN ('active', 'completed')
       AND sequence_id IN (SELECT id FROM sequences WHERE stop_on_reply = 1)`,
    sqlNow(),
    contactId,
  );
  // Drop any follow-up already queued for this contact from a sequence that stops on reply.
  run(
    `UPDATE messages SET status = 'skipped', error = 'Contact replied'
     WHERE contact_id = ? AND status IN ('queued', 'review', 'ai_pending') AND enrollment_id IN (
       SELECT e.id FROM enrollments e JOIN sequences s ON s.id = e.sequence_id WHERE s.stop_on_reply = 1)`,
    contactId,
  );
}

type OtherKind = "bounce" | "auto" | "other";

function validDate(d: Date | string | null | undefined): Date {
  const t = d ? new Date(d) : null;
  return t && !Number.isNaN(t.getTime()) ? t : new Date();
}

/** Keeps a short record (sender, subject, date; no body) of inbox mail that isn't a reply, for Inbox → Other mail. */
function recordOther(
  s: Sender,
  key: string,
  kind: OtherKind,
  msg: { from: string; fromName: string; subject: string; date?: Date | string | null },
  contactId: number | null = null,
  detail = "",
) {
  run(
    `INSERT OR IGNORE INTO other_mail (sender_id, uid_key, kind, from_email, from_name, subject, contact_id, detail, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    s.id,
    key,
    kind,
    msg.from.slice(0, 200),
    msg.fromName.slice(0, 200),
    msg.subject.slice(0, 300),
    contactId,
    detail.slice(0, 300),
    sqlNow(validDate(msg.date)),
  );
}

/** True when this inbox email answers something Mailroom sent (by thread headers or by the contact's address). */
function isReplyToUs(s: Sender, headers: string, from: string): boolean {
  const refs = [...ids(headerValue(headers, "in-reply-to")), ...ids(headerValue(headers, "references"))];
  if (refs.some((id) => get("SELECT 1 FROM messages WHERE message_id = ? AND sender_id = ?", id, s.id))) return true;
  return !!(from && get("SELECT 1 FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE c.email = ? AND m.sender_id = ? AND m.status = 'sent'", from, s.id));
}

/**
 * The first time a mailbox is read after updating, also lists the last 14 days of mail that isn't a reply, so
 * Inbox → Other mail isn't empty. Read-only: it changes nothing about contacts or sequences.
 */
async function backfillOther(client: ImapFlow, s: Sender, validity: string, upToUid: number) {
  const key = `other_mail_seeded_${s.id}`;
  if (getSetting(key) === validity) return;
  const uids = (((await client.search({ since: new Date(Date.now() - 14 * 86400_000) }, { uid: true })) || []) as number[]).filter((u) => u <= upToUid);
  for (const uid of uids.slice(-200)) {
    const msg = await client.fetchOne(String(uid), { envelope: true, headers: ["in-reply-to", "references", "auto-submitted"] }, { uid: true });
    if (!msg) continue;
    const from = msg.envelope?.from?.[0]?.address?.toLowerCase() ?? "";
    const fromName = msg.envelope?.from?.[0]?.name ?? "";
    const subject = msg.envelope?.subject ?? "";
    const headers = msg.headers?.toString("utf8") ?? "";
    const info = { from, fromName, subject, date: msg.envelope?.date ?? null };
    const k = `${s.id}:${validity}:${uid}`;
    if (BOUNCE_FROM.test(from) || BOUNCE_FROM.test(fromName) || BOUNCE_SUBJECT.test(subject)) recordOther(s, k, "bounce", info);
    else if (/auto-(replied|generated)/i.test(headerValue(headers, "auto-submitted"))) recordOther(s, k, "auto", info);
    else if (!isReplyToUs(s, headers, from)) recordOther(s, k, "other", info);
  }
  setSetting(key, validity);
}

async function checkSender(s: Sender) {
  const client = new ImapFlow({
    host: s.imap_host,
    port: s.imap_port,
    secure: !!s.imap_secure,
    auth: { user: s.smtp_user, pass: decrypt(s.smtp_pass_enc) },
    logger: false,
  });
  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    const mb = client.mailbox;
    const validity = mb && typeof mb === "object" ? String(mb.uidValidity) : "";
    const stateKey = `imap_state_${s.id}`;
    const [savedValidity, savedUid] = getSetting(stateKey).split(":");
    let uids: number[];
    if (savedValidity === validity && savedUid) {
      uids = ((await client.search({ uid: `${Number(savedUid) + 1}:*` }, { uid: true })) || []) as number[];
      uids = uids.filter((u) => u > Number(savedUid));
    } else {
      uids = ((await client.search({ since: new Date(Date.now() - 3 * 86400_000) }, { uid: true })) ||
        []) as number[];
    }
    let maxUid = Number(savedValidity === validity ? savedUid : 0) || 0;

    for (const uid of uids) {
      maxUid = Math.max(maxUid, uid);
      const msg = await client.fetchOne(
        String(uid),
        { envelope: true, headers: ["in-reply-to", "references", "x-failed-recipients", "auto-submitted"] },
        { uid: true },
      );
      if (!msg) continue;
      const from = msg.envelope?.from?.[0]?.address?.toLowerCase() ?? "";
      const fromName = msg.envelope?.from?.[0]?.name ?? "";
      const subject = msg.envelope?.subject ?? "";
      const headers = msg.headers?.toString("utf8") ?? "";
      const info = { from, fromName, subject, date: msg.envelope?.date ?? null };
      const otherKey = `${s.id}:${validity}:${uid}`;

      // Bounces
      if (BOUNCE_FROM.test(from) || BOUNCE_FROM.test(fromName) || BOUNCE_SUBJECT.test(subject)) {
        const full = await client.fetchOne(String(uid), { source: true }, { uid: true });
        const source = full && full.source ? full.source.toString("utf8") : "";
        let hit = false;
        let bounced: number | null = null;
        for (const id of ids(source)) {
          const row = get<{ id: number; contact_id: number }>(
            "SELECT id, contact_id FROM messages WHERE message_id = ? AND bounced_at IS NULL",
            id,
          );
          if (row) {
            run("UPDATE messages SET bounced_at = ? WHERE id = ?", sqlNow(), row.id);
            if (row.contact_id) {
              suppress(row.contact_id, "bounced", subject);
              bounced ??= row.contact_id;
            }
            hit = true;
          }
        }
        if (!hit) {
          const failed = headerValue(headers, "x-failed-recipients").toLowerCase();
          for (const addr of failed.split(/[,\s]+/).filter(Boolean)) {
            const c = get<{ id: number }>("SELECT id FROM contacts WHERE email = ? AND status = 'subscribed'", addr);
            if (c) {
              suppress(c.id, "bounced", subject);
              bounced ??= c.id;
            }
          }
        }
        const who = bounced ? get<{ email: string }>("SELECT email FROM contacts WHERE id = ?", bounced)?.email ?? "" : "";
        recordOther(s, otherKey, "bounce", info, bounced, who ? `${who} marked as bounced; their sequence stopped` : "No Mailroom contact matched");
        continue;
      }
      if (/auto-(replied|generated)/i.test(headerValue(headers, "auto-submitted"))) {
        recordOther(s, otherKey, "auto", info);
        continue;
      }

      // Replies: thread headers first, then sender address.
      const refs = [...ids(headerValue(headers, "in-reply-to")), ...ids(headerValue(headers, "references"))];
      let matched = false;
      for (const id of refs) {
        const row = get<{ id: number; contact_id: number }>(
          "SELECT id, contact_id FROM messages WHERE message_id = ? AND sender_id = ?",
          id,
          s.id,
        );
        if (row?.contact_id) {
          markReply(row.id, row.contact_id, subject);
          await saveReply(client, uid, s, row.id, row.contact_id, subject, from);
          matched = true;
          break;
        }
      }
      if (!matched && from) {
        const row = get<{ id: number; contact_id: number }>(
          `SELECT m.id, m.contact_id FROM messages m JOIN contacts c ON c.id = m.contact_id
           WHERE c.email = ? AND m.sender_id = ? AND m.status = 'sent' ORDER BY m.sent_at DESC LIMIT 1`,
          from,
          s.id,
        );
        if (row) {
          markReply(row.id, row.contact_id, subject);
          await saveReply(client, uid, s, row.id, row.contact_id, subject, from);
          matched = true;
        }
      }
      if (!matched) recordOther(s, otherKey, "other", info);
    }
    setSetting(stateKey, `${validity}:${maxUid}`);
    await backfillOther(client, s, validity, Number(savedValidity === validity ? savedUid : 0) || 0).catch((e) =>
      console.error("[mailroom] other-mail backfill:", (e as Error).message),
    );
    // A good check clears an earlier inbox error (often just a moment without internet). Sending errors stay.
    run(
      "UPDATE senders SET last_imap_check = ?, last_error = CASE WHEN last_error LIKE 'IMAP:%' THEN NULL ELSE last_error END WHERE id = ?",
      sqlNow(),
      s.id,
    );
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
}

export async function checkInboxes() {
  const senders = all<Sender>("SELECT * FROM senders WHERE active = 1 AND imap_host != ''");
  for (const s of senders) {
    try {
      await checkSender(s);
    } catch (e) {
      const msg = (e as Error).message;
      console.error(`[mailroom] inbox check failed for ${s.from_email}:`, msg);
      // A moment without internet (or a mail server hiccup) is normal: only call it a problem once the inbox
      // has been unreachable for 30 minutes. Sign-in and other real errors show at once.
      const network = /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN|socket hang up|timed? ?out|Connection not available|closed unexpectedly/i.test(msg);
      const lastOk = s.last_imap_check ? Date.parse(s.last_imap_check.replace(" ", "T") + "Z") : NaN;
      if (network && Number.isFinite(lastOk) && Date.now() - lastOk < 30 * 60_000) continue;
      const text = network ? `Can't reach ${s.imap_host} (no internet, or the mail server is down) since ${s.last_imap_check ?? "the start"} UTC: ${msg}` : msg;
      run("UPDATE senders SET last_error = ? WHERE id = ?", "IMAP: " + text.slice(0, 400), s.id);
    }
  }
}
