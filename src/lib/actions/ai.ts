"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { setSetting } from "../db";
import { KEY_NAMES, saveApiKey } from "../runtime";
import { AiNotConfigured, aiErrorText, aiReady, backupConfig, providerName, text } from "../ai/provider";
import { compatText } from "../ai/compat";
import { clearAiLimit } from "../ai/jobs";
import { writeEmail, type WriteMode } from "../ai/writer";
import type { Format } from "../render";

export type AiWriteResult = { ok: true; subject?: string; body?: string; subjects?: string[] } | { ok: false; error: string };

export async function aiWrite(input: {
  mode: WriteMode;
  brief: string;
  subject: string;
  body: string;
  format: Format;
  marketing: boolean;
}): Promise<AiWriteResult> {
  const ready = aiReady();
  if (!ready.ok) return { ok: false, error: ready.reason! };
  if (input.mode === "draft" && !input.brief.trim()) return { ok: false, error: "Write a short brief first: what is the email about and what should the reader do?" };
  try {
    const r = await writeEmail({ ...input, kind: input.marketing ? "marketing" : "outreach" });
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: aiErrorText(e) };
  }
}

export async function saveAiSettings(form: FormData) {
  const v = (k: string) => String(form.get(k) ?? "").trim();
  setSetting("ai_enabled", form.get("ai_enabled") ? "1" : "0");
  const provider = v("ai_provider");
  setSetting("ai_provider", provider === "openai" || provider === "compat" ? provider : "claude");
  setSetting("ai_compat_preset", v("ai_compat_preset"));
  setSetting("ai_compat_base_url", v("ai_compat_base_url"));
  setSetting("ai_compat_model", v("ai_compat_model"));
  setSetting("ai_claude_model", v("ai_claude_model"));
  setSetting("ai_openai_model", v("ai_openai_model"));
  setSetting("ai_claude_profile", form.get("ai_claude_profile") ? "1" : "0");
  setSetting("ai_profile", v("ai_profile").slice(0, 6000));
  for (const k of KEY_NAMES) {
    const val = v(`key_${k}`);
    if (val) saveApiKey(k, val.slice(0, 500));
    else if (form.get(`clear_key_${k}`)) saveApiKey(k, "");
  }
  revalidatePath("/settings");
  redirect("/settings?ok=AI+settings+saved#ai");
}

/** The backup AI, used by itself when the main one reaches its limit. */
export async function saveBackupAi(form: FormData) {
  const v = (k: string) => String(form.get(k) ?? "").trim();
  setSetting("ai_backup_enabled", form.get("ai_backup_enabled") ? "1" : "0");
  setSetting("ai_backup_preset", v("ai_backup_preset"));
  setSetting("ai_backup_base_url", v("ai_backup_base_url"));
  setSetting("ai_backup_model", v("ai_backup_model"));
  const key = v("key_BACKUP_API_KEY");
  if (key) saveApiKey("BACKUP_API_KEY", key.slice(0, 500));
  else if (form.get("clear_key_BACKUP_API_KEY")) saveApiKey("BACKUP_API_KEY", "");
  clearAiLimit(); // a new backup can write right away
  revalidatePath("/settings");
  redirect("/settings?ok=Backup+AI+saved#ai-backup");
}

/** Sends one tiny request to the backup AI. */
export async function testBackupAi() {
  const b = backupConfig();
  if (!b) redirect(`/settings?err=${encodeURIComponent("Choose a service and model for the backup AI (and paste its key), then Save.")}#ai-backup`);
  let msg: string;
  try {
    const out = await compatText(b, { system: "Reply with the single word OK.", prompt: "Say OK.", maxTokens: 20 });
    msg = `?ok=${encodeURIComponent(`Backup AI works (${b.model} answered “${out.slice(0, 40)}”).`)}`;
  } catch (e) {
    msg = `?err=${encodeURIComponent(`Backup AI failed: ${(e as Error).message.slice(0, 300)}`)}`;
  }
  redirect(`/settings${msg}#ai-backup`);
}

export async function testAi() {
  let msg: string;
  try {
    const ready = aiReady();
    if (!ready.ok) throw new AiNotConfigured(ready.reason);
    const out = await text({ system: "You are a connection test.", prompt: "Reply with exactly: Mailroom AI is working.", maxTokens: 2000, effort: "low" });
    msg = `ok=${encodeURIComponent(`${providerName()} answered: ${out.slice(0, 120)}`)}`;
  } catch (e) {
    msg = `err=${encodeURIComponent(aiErrorText(e))}`;
  }
  redirect(`/settings?${msg}#ai`);
}
