"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { get, run, setSetting, sqlNow } from "../db";
import { scheduleNextStep, tick } from "../engine";
import { encrypt, randomToken } from "../crypto";
import { isValidTimezone } from "../schedule";
import { DEFAULT_GATE_PORT, startTunnel, stopTunnel } from "../tunnel";
import { backupNow } from "../backup";
import { saveApiKey } from "../runtime";
import { newPairCode, tg } from "../telegram";
import { addToClaudeDesktop, enableMcp, mcpEnabled, rotateMcpKey } from "../mcp/connect";
import path from "node:path";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveSettings(form: FormData) {
  setSetting("footer_address", s(form, "footer_address"));
  setSetting("outreach_optout", s(form, "outreach_optout"));
  revalidatePath("/settings");
  redirect("/settings?ok=Saved");
}

export async function savePublicUrl(form: FormData) {
  let url = s(form, "public_url").replace(/\/+$/, "");
  if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
  if (url) {
    try {
      new URL(url);
    } catch {
      redirect("/settings?err=That+address+is+not+a+valid+web+address");
    }
  }
  setSetting("public_url", url);
  revalidatePath("/", "layout");
  redirect("/settings?ok=Address+saved");
}

export async function setPaused(paused: boolean) {
  setSetting("paused", paused ? "1" : "0");
  revalidatePath("/", "layout");
  redirect(`/settings?ok=${paused ? "Sending+paused" : "Sending+resumed"}`);
}

export async function rotateSignupKey(enable: boolean) {
  setSetting("signup_key", enable ? randomToken(12) : "");
  redirect("/settings?ok=Form+key+updated#forms");
}

export async function runNow() {
  await tick();
  revalidatePath("/outbox");
  redirect("/outbox?ok=Queue+processed");
}

export async function retryFailed(id?: number) {
  if (id) run("UPDATE messages SET status = 'queued', attempts = 0, error = NULL, scheduled_at = ? WHERE id = ? AND status = 'failed' AND bounced_at IS NULL", sqlNow(), id);
  else run("UPDATE messages SET status = 'queued', attempts = 0, error = NULL, scheduled_at = ? WHERE status = 'failed' AND bounced_at IS NULL AND kind != 'test'", sqlNow());
  void tick();
  revalidatePath("/outbox");
  redirect("/outbox?ok=Queued+again");
}

export async function cancelQueued(id: number) {
  const r = run("UPDATE messages SET status = 'skipped', error = 'Cancelled by you' WHERE id = ? AND status IN ('queued', 'held')", id);
  const enrollmentId = r.changes ? get<{ enrollment_id: number | null }>("SELECT enrollment_id FROM messages WHERE id = ?", id)?.enrollment_id : null;
  if (enrollmentId) {
    // The sequence goes on with its next step. If nothing was ever sent, there is nothing to follow up on: it stops.
    if (get("SELECT 1 FROM messages WHERE enrollment_id = ? AND sent_at IS NOT NULL LIMIT 1", enrollmentId)) scheduleNextStep(enrollmentId);
    else run("UPDATE enrollments SET status = 'stopped', finished_at = ?, next_run_at = NULL WHERE id = ? AND status = 'active'", sqlNow(), enrollmentId);
  }
  revalidatePath("/outbox");
  redirect(`/outbox/${id}?ok=Cancelled`);
}

export async function saveDefaultTimezone(form: FormData) {
  const tz = s(form, "default_timezone");
  if (!isValidTimezone(tz)) redirect("/settings?err=Pick+a+time+zone+from+the+list#timezone");
  setSetting("default_timezone", tz);
  redirect("/settings?ok=Default+time+zone+saved#timezone");
}

export async function saveTunnelSettings(form: FormData) {
  const mode = s(form, "tunnel_mode") === "token" ? "token" : "quick";
  setSetting("tunnel_mode", mode);
  setSetting("tunnel_hostname", s(form, "tunnel_hostname").replace(/^https?:\/\//, "").replace(/\/+$/, ""));
  setSetting("tunnel_auto", form.get("tunnel_auto") ? "1" : "0");
  setSetting("cloudflared_path", s(form, "cloudflared_path"));
  const port = Number(s(form, "tunnel_gate_port"));
  setSetting("tunnel_gate_port", port >= 1024 && port <= 65535 ? String(port) : String(DEFAULT_GATE_PORT));
  const token = s(form, "tunnel_token");
  if (token) setSetting("tunnel_token", encrypt(token));
  if (form.get("clear_tunnel_token")) setSetting("tunnel_token", "");
  redirect("/settings?ok=Public+link+settings+saved#public-link");
}

export async function startTunnelAction() {
  const r = await startTunnel();
  revalidatePath("/", "layout");
  redirect(`/settings?${r.ok ? "ok" : "err"}=${encodeURIComponent(r.message)}#public-link`);
}

export async function stopTunnelAction() {
  stopTunnel(true);
  revalidatePath("/", "layout");
  redirect("/settings?ok=Public+link+stopped.+Mailroom+is+back+in+reply+mode.#public-link");
}

export async function saveBackupSettings(form: FormData) {
  const dir = s(form, "backup_dir");
  if (dir && !path.isAbsolute(dir)) redirect("/settings?err=Give+the+full+folder+path,+for+example+D:%5CBackups%5CMailroom#backups");
  const keep = Number(s(form, "backup_keep") || 14);
  if (!Number.isInteger(keep) || keep < 1 || keep > 365) redirect("/settings?err=Keep+between+1+and+365+backups#backups");
  setSetting("backup_dir", dir);
  setSetting("backup_keep", String(keep));
  setSetting("backup_off", form.get("backup_on") ? "0" : "1");
  revalidatePath("/settings");
  redirect("/settings?ok=Backup+settings+saved#backups");
}

export async function runBackupNow() {
  let file = "";
  try {
    file = backupNow();
  } catch (e) {
    redirect(`/settings?err=${encodeURIComponent("Backup failed: " + String((e as Error).message ?? e))}#backups`);
  }
  revalidatePath("/settings");
  redirect(`/settings?ok=${encodeURIComponent("Backed up to " + file)}#backups`);
}

export async function saveDesktopPrefs(form: FormData) {
  const reminder = s(form, "review_reminder");
  const at = s(form, "reminder_time");
  if (reminder === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) redirect("/settings?err=Pick+a+reminder+time#desktop");
  setSetting("desktop_notify", form.get("desktop_notify") ? "1" : "0");
  setSetting("desktop_keep_awake", form.get("desktop_keep_awake") ? "1" : "0");
  setSetting("review_reminder", reminder === "off" ? "off" : reminder === "time" ? at : "auto");
  revalidatePath("/settings");
  redirect("/settings?ok=Desktop+settings+saved#desktop");
}

export async function saveSendingRules(form: FormData) {
  const min = Number(s(form, "gap_min"));
  const max = Number(s(form, "gap_max"));
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max < min || max > 180)
    redirect("/settings?err=The+gap+must+be+0+to+180+minutes,+with+the+second+number+at+least+the+first#sending");
  const extra = s(form, "holiday_extra")
    .split(/[\s,;]+/)
    .filter(Boolean);
  const bad = extra.find((d) => !/^(\d{4}-)?\d{2}-\d{2}$/.test(d));
  if (bad) redirect(`/settings?err=${encodeURIComponent(`"${bad}" is not a date: use 2026-12-26, or 07-03 for every year`)}#sending`);
  setSetting("outreach_gap_min", String(min));
  setSetting("outreach_gap_max", String(max));
  setSetting("holiday_us", form.get("holiday_us") ? "1" : "0");
  setSetting("holiday_year_end", form.get("holiday_year_end") ? "1" : "0");
  setSetting("holiday_extra", extra.join(", "));
  revalidatePath("/settings");
  redirect("/settings?ok=Sending+rules+saved#sending");
}

/** Saves the bot token from @BotFather after checking it with Telegram. */
export async function saveTelegram(form: FormData) {
  const token = s(form, "telegram_token");
  if (token) {
    if (!/^\d{5,15}:[A-Za-z0-9_-]{30,}$/.test(token)) redirect("/settings?err=That+doesn%27t+look+like+a+bot+token+from+%40BotFather#telegram");
    try {
      const me = await tg<{ username: string }>("getMe", {}, token);
      saveApiKey("TELEGRAM_BOT_TOKEN", token);
      setSetting("telegram_bot", me.username);
      setSetting("telegram_offset", "0");
    } catch (e) {
      redirect(`/settings?err=${encodeURIComponent(`Telegram didn't accept the token: ${(e as Error).message}`)}#telegram`);
    }
  }
  setSetting("telegram_review", form.get("telegram_review") ? "1" : "0");
  setSetting("telegram_replies", form.get("telegram_replies") ? "1" : "0");
  setSetting("telegram_alerts", form.get("telegram_alerts") ? "1" : "0");
  revalidatePath("/settings");
  redirect(`/settings?ok=${token ? "Bot+saved.+Now+connect+your+phone" : "Saved"}#telegram`);
}

export async function connectTelegram() {
  newPairCode();
  revalidatePath("/settings");
  redirect("/settings#telegram");
}

export async function disconnectTelegram(form: FormData) {
  setSetting("telegram_chat_id", "");
  setSetting("telegram_chat_name", "");
  setSetting("telegram_pair_code", "");
  if (form.get("forget")) {
    saveApiKey("TELEGRAM_BOT_TOKEN", "");
    setSetting("telegram_bot", "");
  }
  revalidatePath("/settings");
  redirect("/settings?ok=Telegram+disconnected#telegram");
}

/** Claude access (MCP connector): on/off and what Claude may do. */
export async function saveClaudeAccess(form: FormData) {
  const on = !!form.get("mcp_on");
  setSetting("mcp_can_approve", form.get("mcp_can_approve") ? "1" : "0");
  setSetting("mcp_can_send_replies", form.get("mcp_can_send_replies") ? "1" : "0");
  enableMcp(on);
  revalidatePath("/settings");
  redirect(`/settings?ok=${on ? "Claude+access+is+on" : "Claude+access+is+off"}#claude`);
}

export async function newClaudeKey() {
  rotateMcpKey();
  revalidatePath("/settings");
  redirect("/settings?ok=New+key+made.+Restart+Claude+so+it+picks+it+up#claude");
}

/** Adds the connector to the Claude desktop app's config (the user clicked the button). */
export async function connectClaudeDesktop() {
  let msg: string;
  try {
    if (!mcpEnabled()) enableMcp(true);
    const r = addToClaudeDesktop();
    const where = r.added.length > 1 ? ` (${r.added.length} Claude accounts: ${r.added.join(", ")})` : "";
    const missed = r.failed.length ? ` Not added to ${r.failed.join("; ")}.` : "";
    msg = "ok=" + encodeURIComponent(`Added to the Claude desktop app${where}. Quit Claude completely (tray icon → Quit) and open it again.${missed}`);
  } catch (e) {
    msg = "err=" + encodeURIComponent((e as Error).message);
  }
  revalidatePath("/settings");
  redirect(`/settings?${msg}#claude`);
}
