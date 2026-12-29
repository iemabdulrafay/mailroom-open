import "server-only";
import crypto from "node:crypto";
import { all, get, getSetting, run, setSetting, sqlNow } from "./db";
import { apiKey } from "./runtime";
import { messageMeta } from "./engine";
import { approveOne, rejectOne } from "./review-core";
import { scoreEmail } from "./quality";
import { findBlank } from "./blanks";

/**
 * Approve from your phone with a Telegram bot you create yourself. The laptop asks Telegram for new button taps
 * every few seconds (no public link needed). Only the one chat that paired with a code from Settings can approve.
 * Email text passes through Telegram's servers to reach your phone.
 */

const API = () => (process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/$/, "");

type TgUpdate = {
  update_id: number;
  message?: { message_id: number; chat: { id: number; first_name?: string; username?: string }; text?: string };
  callback_query?: { id: string; from: { id: number }; data?: string; message?: { message_id: number; chat: { id: number } } };
};

export async function tg<T = unknown>(method: string, body: Record<string, unknown> = {}, token = apiKey("TELEGRAM_BOT_TOKEN")): Promise<T> {
  if (!token) throw new Error("No Telegram bot token saved");
  const res = await fetch(`${API()}/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!j.ok) throw new Error(j.description || `Telegram answered ${res.status}`);
  return j.result as T;
}

export function telegramState() {
  return {
    hasToken: !!apiKey("TELEGRAM_BOT_TOKEN"),
    bot: getSetting("telegram_bot"),
    chatId: getSetting("telegram_chat_id"),
    chatName: getSetting("telegram_chat_name"),
    code: getSetting("telegram_pair_code"),
    codeAt: getSetting("telegram_pair_at"),
    sendReview: getSetting("telegram_review", "1") === "1",
    sendReplies: getSetting("telegram_replies", "1") === "1",
    sendAlerts: getSetting("telegram_alerts", "1") === "1",
    error: getSetting("telegram_error"),
    codeFresh: codeValid(getSetting("telegram_pair_code")),
  };
}

/** A pairing code, good for 30 minutes. */
export function newPairCode(): string {
  const code = crypto.randomBytes(6).toString("base64url").replace(/[-_]/g, "x").slice(0, 8).toUpperCase();
  setSetting("telegram_pair_code", code);
  setSetting("telegram_pair_at", sqlNow());
  return code;
}

function codeValid(given: string): boolean {
  const code = getSetting("telegram_pair_code");
  const at = getSetting("telegram_pair_at");
  if (!code || !at || at < sqlNow(new Date(Date.now() - 30 * 60_000))) return false;
  const a = Buffer.from(given.trim().toUpperCase());
  const b = Buffer.from(code);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function reviewText(id: number): { text: string; ok: boolean } | null {
  const m = get<{ id: number; to_email: string; subject: string; text: string; meta: string; review_note: string | null; first_name: string | null; company: string | null; step_id: number | null; steps_before: number | null }>(
    `SELECT m.id, m.to_email, m.subject, m.text, m.meta, m.review_note, c.first_name, c.company, m.step_id,
       (SELECT COUNT(*) FROM sequence_steps x JOIN sequence_steps st ON st.id = m.step_id WHERE x.sequence_id = st.sequence_id AND x.position < st.position) AS steps_before
     FROM messages m LEFT JOIN contacts c ON c.id = m.contact_id WHERE m.id = ? AND m.status = 'review'`,
    id,
  );
  if (!m) return null;
  const meta = messageMeta(m.meta);
  const q = scoreEmail({
    subject: m.subject,
    body: meta?.srcBody ?? m.text,
    format: meta?.format ?? "text",
    firstEmail: m.step_id ? m.steps_before === 0 : !meta?.rawSubject,
    threaded: !!meta?.rawSubject,
    sameSubject: 0,
    firstName: m.first_name ?? "",
    company: m.company ?? "",
  });
  const blank = findBlank(m.subject, m.text);
  const warn: string[] = [];
  if (blank) warn.push(`⚠️ Has a blank to fill in: ${blank}. Fix it on the laptop.`);
  if (meta?.research?.evidence && !meta.research.evidenceFound) warn.push("⚠️ Its personal line isn't backed by the website text: check it.");
  if (meta?.research?.unconfirmedName) warn.push(`⚠️ Greets them as "${meta.research.unconfirmedName}", not confirmed as a name.`);
  const body = m.text.length > 2600 ? m.text.slice(0, 2600) + "\n…" : m.text;
  const text = [
    `📝 Waiting for your OK`,
    `To: ${m.first_name ? `${m.first_name} ` : ""}<${m.to_email}>${m.company ? ` · ${m.company}` : ""}`,
    `Subject: ${m.subject}`,
    "",
    body,
    "",
    `Quality ${q.score}/100${q.issues.length ? ` · ${q.issues.slice(0, 2).map((i) => i.text).join(" ")}` : ""}`,
    ...warn,
  ].join("\n");
  return { text: text.slice(0, 4000), ok: !blank };
}

async function postReviewItems(chatId: string) {
  const ids = all<{ id: number }>(
    "SELECT m.id FROM messages m LEFT JOIN telegram_posts p ON p.message_id = m.id WHERE m.status = 'review' AND p.message_id IS NULL ORDER BY m.id LIMIT 5",
  );
  for (const { id } of ids) {
    const t = reviewText(id);
    if (!t) continue;
    const keyboard = t.ok
      ? [[{ text: "✅ Approve & send", callback_data: `a:${id}` }, { text: "✖️ Reject", callback_data: `r:${id}` }]]
      : [[{ text: "✖️ Reject", callback_data: `r:${id}` }]];
    const sent = await tg<{ message_id: number }>("sendMessage", { chat_id: chatId, text: t.text, reply_markup: { inline_keyboard: keyboard }, disable_web_page_preview: true });
    run("INSERT OR REPLACE INTO telegram_posts (message_id, chat_message_id) VALUES (?, ?)", id, sent.message_id);
  }
}

async function postReplies(chatId: string) {
  const cursor = Number(getSetting("telegram_reply_cursor", "0")) || 0;
  const rows = all<{ id: number; from_email: string; subject: string; summary: string; label: string; ai_status: string; received_at: string; company: string | null }>(
    `SELECT r.id, r.from_email, r.subject, r.summary, r.label, r.ai_status, r.received_at, c.company FROM replies r
     LEFT JOIN contacts c ON c.id = r.contact_id WHERE r.id > ? ORDER BY r.id LIMIT 5`,
    cursor,
  );
  for (const r of rows) {
    // Wait (up to 5 minutes) for the AI to read it, so the message can say what they want.
    if (r.ai_status === "pending" && r.received_at > sqlNow(new Date(Date.now() - 5 * 60_000))) break;
    if (r.label !== "out_of_office") {
      const who = r.company || r.from_email;
      await tg("sendMessage", {
        chat_id: chatId,
        text: `💬 Reply from ${who}${r.label ? ` (${r.label.replace(/_/g, " ")})` : ""}\n${r.summary || r.subject}\n\nAnswer it in Mailroom's Inbox.`,
      });
    }
    setSetting("telegram_reply_cursor", String(r.id));
  }
}

/** Sending-stopped alerts: told once when a problem starts, and once when it is fixed. */
async function postAlerts(chatId: string) {
  const { sendingStatus } = await import("./status");
  const st = sendingStatus();
  const now = st.blockers.filter((b) => b.tone === "stop" || b.key === "ai-limit");
  const before = new Set(getSetting("telegram_alert_keys").split(",").filter(Boolean));
  for (const b of now) {
    if (before.has(b.key)) continue;
    const keyboard = b.resumeSenderId ? [[{ text: "▶️ Resume sending", callback_data: `u:${b.resumeSenderId}` }]] : [];
    await tg("sendMessage", {
      chat_id: chatId,
      text: `${b.tone === "stop" ? "🛑" : "⏳"} ${b.title}\n${b.detail}`.slice(0, 4000),
      ...(keyboard.length ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    });
  }
  const fixed = [...before].filter((k) => !now.some((b) => b.key === k));
  if (fixed.some((k) => !k.startsWith("ai-")))
    await tg("sendMessage", { chat_id: chatId, text: `✅ Sending is back on. ${st.queued} email${st.queued === 1 ? "" : "s"} queued.` });
  setSetting("telegram_alert_keys", now.map((b) => b.key).join(","));
}

async function statusText(): Promise<string> {
  const { sendingStatus } = await import("./status");
  const st = sendingStatus();
  const icon = { stop: "🛑", wait: "⏳", todo: "📝" } as const;
  return [`Mailroom: ${st.headline}.`, ...st.blockers.map((b) => `${icon[b.tone]} ${b.title}`), "", "/review shows the waiting emails again."].join("\n");
}

async function handle(u: TgUpdate, chatId: string) {
  if (u.message?.text) {
    const text = u.message.text.trim();
    const code = text.replace(/^\/start\s*/i, "");
    if (!chatId || String(u.message.chat.id) !== chatId) {
      if (code && codeValid(code)) {
        setSetting("telegram_chat_id", String(u.message.chat.id));
        setSetting("telegram_chat_name", u.message.chat.first_name || u.message.chat.username || "");
        setSetting("telegram_pair_code", "");
        setSetting("telegram_reply_cursor", String(get<{ n: number | null }>("SELECT MAX(id) AS n FROM replies")!.n ?? 0));
        run("DELETE FROM telegram_posts");
        await tg("sendMessage", { chat_id: u.message.chat.id, text: "✅ Connected to Mailroom. Emails waiting in Review will show up here with Approve and Reject buttons." });
      }
      return; // anyone else is ignored
    }
    if (/^\/review/i.test(text)) {
      run("DELETE FROM telegram_posts WHERE message_id IN (SELECT id FROM messages WHERE status = 'review')");
      const n = get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE status = 'review'")!.n;
      await tg("sendMessage", { chat_id: chatId, text: n ? `${n} email${n === 1 ? "" : "s"} waiting. Sending them again.` : "Nothing is waiting in Review." });
    } else {
      await tg("sendMessage", { chat_id: chatId, text: (await statusText()).slice(0, 4000) });
    }
    return;
  }
  const cb = u.callback_query;
  if (!cb) return;
  if (!chatId || String(cb.message?.chat.id) !== chatId || String(cb.from.id) !== chatId) {
    await tg("answerCallbackQuery", { callback_query_id: cb.id, text: "Not allowed" }).catch(() => {});
    return;
  }
  const [act, raw] = (cb.data ?? "").split(":");
  const id = Number(raw);
  let note = "";
  if (act === "a") {
    const r = approveOne(id);
    note = r === "ok" ? "✅ Approved: it goes out in the sending window." : r === "blank" ? "⚠️ Not sent: it still has a blank to fill in." : "This email is no longer waiting.";
  } else if (act === "u") {
    const s = get<{ from_email: string; paused_reason: string }>("SELECT from_email, paused_reason FROM senders WHERE id = ?", id);
    if (!s) note = "That sending account no longer exists.";
    else if (!s.paused_reason) note = `${s.from_email} is already sending.`;
    else {
      run("UPDATE senders SET paused_reason = '' WHERE id = ?", id);
      setSetting(`bounce_resumed_${id}`, sqlNow());
      console.log(`[mailroom] sending resumed for ${s.from_email} from Telegram`);
      note = `▶️ Sending is ON again for ${s.from_email}.`;
    }
  } else if (act === "r") {
    note = rejectOne(id, "Rejected from Telegram") ? "✖️ Rejected: they won't get the rest of the sequence." : "This email is no longer waiting.";
  }
  await tg("answerCallbackQuery", { callback_query_id: cb.id, text: note.slice(0, 190) }).catch(() => {});
  if (cb.message)
    await tg("editMessageReplyMarkup", { chat_id: chatId, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
  if (cb.message) await tg("sendMessage", { chat_id: chatId, text: note, reply_to_message_id: cb.message.message_id }).catch(() => {});
}

/** Called by the worker every tick while a token is saved. */
export async function pollTelegram() {
  if (!apiKey("TELEGRAM_BOT_TOKEN")) return;
  try {
    const offset = Number(getSetting("telegram_offset", "0")) || 0;
    const updates = await tg<TgUpdate[]>("getUpdates", { offset, timeout: 0, allowed_updates: ["message", "callback_query"] });
    let chatId = getSetting("telegram_chat_id");
    for (const u of updates) {
      setSetting("telegram_offset", String(u.update_id + 1));
      await handle(u, chatId);
      chatId = getSetting("telegram_chat_id");
    }
    if (chatId) {
      if (getSetting("telegram_review", "1") === "1") await postReviewItems(chatId);
      if (getSetting("telegram_replies", "1") === "1") await postReplies(chatId);
      if (getSetting("telegram_alerts", "1") === "1") await postAlerts(chatId);
    }
    if (getSetting("telegram_error")) setSetting("telegram_error", "");
  } catch (e) {
    setSetting("telegram_error", String((e as Error).message ?? e).slice(0, 300));
  }
}
