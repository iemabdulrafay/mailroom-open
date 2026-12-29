import "server-only";
import nodemailer, { type SendMailOptions, type Transporter } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { ImapFlow } from "imapflow";
import { decrypt } from "./crypto";
import { all, get, setSetting } from "./db";

export type Sender = {
  id: number;
  name: string;
  from_name: string;
  from_email: string;
  reply_to: string;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: number;
  smtp_user: string;
  smtp_pass_enc: string;
  imap_host: string;
  imap_port: number;
  imap_secure: number;
  daily_limit: number;
  per_minute: number;
  active: number;
  last_imap_check: string | null;
  last_error: string | null;
  warmup: number;
  warmup_start: number;
  warmup_step: number;
  warmup_since: string | null;
  /** 1 = put a copy of each sent email in the mailbox's Sent folder over IMAP. */
  save_sent: number;
  /** Set when Mailroom stopped sending from this account by itself (too many bounces). Empty = sending normally. */
  paused_reason: string;
};

/**
 * Daily limit for today. With warm-up on, a new mailbox starts low and rises a little each day
 * (start + step × days since warm-up began) until it reaches the normal daily limit.
 */
export function effectiveDailyLimit(s: Sender, now = new Date()): number {
  if (!s.warmup) return s.daily_limit;
  const since = s.warmup_since ? new Date(s.warmup_since.replace(" ", "T") + "Z").getTime() : now.getTime();
  const days = Math.max(0, Math.floor((now.getTime() - since) / 86_400_000));
  return Math.min(s.daily_limit, Math.max(1, s.warmup_start) + Math.max(0, s.warmup_step) * days);
}

const cache = globalThis as unknown as {
  __mailroomTransports?: Map<number, { key: string; t: Transporter }>;
};

function transportFor(s: Sender): Transporter {
  cache.__mailroomTransports ??= new Map();
  const key = [s.smtp_host, s.smtp_port, s.smtp_secure, s.smtp_user, s.smtp_pass_enc].join("|");
  const hit = cache.__mailroomTransports.get(s.id);
  if (hit && hit.key === key) return hit.t;
  hit?.t.close();
  const t = nodemailer.createTransport({
    host: s.smtp_host,
    port: s.smtp_port,
    secure: !!s.smtp_secure,
    auth: { user: s.smtp_user, pass: decrypt(s.smtp_pass_enc) },
    pool: true,
    maxConnections: 1,
    maxMessages: 50,
  });
  cache.__mailroomTransports.set(s.id, { key, t });
  return t;
}

export function getSender(id: number): Sender | undefined {
  return get<Sender>("SELECT * FROM senders WHERE id = ?", id);
}

export function activeSenders(): Sender[] {
  return all<Sender>("SELECT * FROM senders WHERE active = 1 ORDER BY id");
}

export async function verifySender(s: Sender): Promise<void> {
  await transportFor(s).verify();
}

export type OutgoingMail = {
  to: string;
  subject: string;
  html: string | null;
  text: string;
  messageId: string;
  inReplyTo?: string | null;
  listUnsubscribeUrl?: string;
  /** Add a mailto List-Unsubscribe header (mail apps show an "Unsubscribe" button that emails the sender). */
  listUnsubscribeMailto?: boolean;
};

export async function sendMail(s: Sender, m: OutgoingMail) {
  const headers: Record<string, string> = {};
  const mailto = `<mailto:${s.reply_to || s.from_email}?subject=unsubscribe>`;
  if (m.listUnsubscribeUrl) {
    headers["List-Unsubscribe"] = `<${m.listUnsubscribeUrl}>, ${mailto}`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  } else if (m.listUnsubscribeMailto) {
    headers["List-Unsubscribe"] = mailto;
  }
  const opts: SendMailOptions = {
    from: { name: s.from_name, address: s.from_email },
    replyTo: s.reply_to || undefined,
    to: m.to,
    subject: m.subject,
    text: m.text,
    html: m.html ?? undefined,
    messageId: m.messageId,
    inReplyTo: m.inReplyTo ?? undefined,
    references: m.inReplyTo ?? undefined,
    headers,
  };
  const info = await transportFor(s).sendMail(opts);
  if (s.imap_host && s.save_sent && !savesOwnCopy(s)) void queueSentCopy(s, opts);
  return info;
}

/** Gmail puts mail sent through its SMTP server in Sent by itself; a second copy would show twice. */
export function savesOwnCopy(s: Pick<Sender, "smtp_host">): boolean {
  return /(^|\.)(gmail|googlemail)\.com$/i.test(s.smtp_host.trim());
}

const sentState = globalThis as unknown as {
  __mailroomSentCopies?: Map<number, { sender: Sender; raw: Buffer[]; busy: boolean }>;
};

/**
 * SMTP doesn't keep a copy of what was sent, so webmail's Sent folder stays empty. This adds the same email there
 * over IMAP, one connection per batch. It never affects sending: a failure is only noted on the Sending accounts page.
 */
async function queueSentCopy(s: Sender, opts: SendMailOptions) {
  try {
    const raw = await new MailComposer({ ...opts, date: new Date() }).compile().build();
    sentState.__mailroomSentCopies ??= new Map();
    const q = sentState.__mailroomSentCopies.get(s.id) ?? { sender: s, raw: [], busy: false };
    q.sender = s;
    q.raw.push(raw);
    sentState.__mailroomSentCopies.set(s.id, q);
    if (!q.busy) await drainSentCopies(q);
  } catch (e) {
    setSetting(`sent_copy_error_${s.id}`, ((e as Error).message ?? String(e)).slice(0, 200));
  }
}

async function drainSentCopies(q: { sender: Sender; raw: Buffer[]; busy: boolean }) {
  q.busy = true;
  const s = q.sender;
  const client = new ImapFlow({
    host: s.imap_host,
    port: s.imap_port,
    secure: !!s.imap_secure,
    auth: { user: s.smtp_user, pass: decrypt(s.smtp_pass_enc) },
    logger: false,
  });
  try {
    await client.connect();
    const boxes = await client.list();
    const sent =
      boxes.find((b) => b.specialUse === "\\Sent") ??
      boxes.find((b) => /^(inbox[./])?(sent|sent items|sent messages|sent mail)$/i.test(b.path));
    if (!sent) throw new Error("this mailbox has no Sent folder");
    while (q.raw.length) {
      await client.append(sent.path, q.raw[0], ["\\Seen"]);
      q.raw.shift();
    }
    setSetting(`sent_copy_error_${s.id}`, "");
  } catch (e) {
    q.raw.length = 0; // don't pile up copies while the mailbox refuses them
    setSetting(`sent_copy_error_${s.id}`, ((e as Error).message ?? String(e)).slice(0, 200));
  } finally {
    q.busy = false;
    await client.logout().catch(() => {});
  }
  // Emails sent while this batch was being saved.
  if (q.raw.length) await drainSentCopies(q);
}

/** Message-IDs use the sender's own domain so they look like any other mail from it. */
export function makeMessageId(fromEmail: string, token: string): string {
  const domain = fromEmail.split("@")[1] || "mailroom.local";
  return `<${token}@${domain}>`;
}
