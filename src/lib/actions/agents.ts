"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { get, run } from "../db";
import { isAgentRunning, runAgent } from "../ai/agents";
import { aiReady } from "../ai/provider";

const s = (f: FormData, k: string) => String(f.get(k) ?? "");

export async function createAgent() {
  const sender = get<{ id: number }>("SELECT id FROM senders WHERE active = 1 ORDER BY id");
  const r = run("INSERT INTO agents (name, sender_id) VALUES (?, ?)", "New agent", sender?.id ?? null);
  redirect(`/agents/${r.id}`);
}

export async function saveAgent(id: number, form: FormData) {
  const audience = {
    all: form.get("aud_all") === "1",
    lists: form.getAll("aud_lists").map(Number).filter(Boolean),
    tags: form.getAll("aud_tags").map(String).filter(Boolean),
    excludeTags: form.getAll("aud_exclude").map(String).filter(Boolean),
  };
  run(
    `UPDATE agents SET name = ?, goal = ?, instructions = ?, sender_id = ?, audience = ?, daily_new_contacts = ?, run_every_hours = ? WHERE id = ?`,
    s(form, "name").trim() || "Agent",
    s(form, "goal").trim(),
    s(form, "instructions").trim(),
    Number(s(form, "sender_id")) || null,
    JSON.stringify(audience),
    Math.min(200, Math.max(1, Number(s(form, "daily_new_contacts")) || 20)),
    Math.min(168, Math.max(1, Number(s(form, "run_every_hours")) || 24)),
    id,
  );
  // Keep the agent's sequences on the same sending account.
  run("UPDATE sequences SET sender_id = ? WHERE agent_id = ?", Number(s(form, "sender_id")) || null, id);
  revalidatePath(`/agents/${id}`);
  redirect(`/agents/${id}?ok=Saved`);
}

/** Where to go after a button: the dashboard (/agents) when the form says so, otherwise the agent's own page. */
function backTo(id: number, form?: FormData) {
  return form?.get("back") === "dashboard" ? "/agents" : `/agents/${id}`;
}

export async function setAgentStatus(id: number, active: boolean, form?: FormData) {
  const back = backTo(id, form);
  const a = get<{ goal: string; sender_id: number | null }>("SELECT goal, sender_id FROM agents WHERE id = ?", id);
  if (active && !a?.goal.trim()) redirect(`${back}?err=${encodeURIComponent("Write the agent's goal first.")}`);
  if (active && !a?.sender_id) redirect(`${back}?err=${encodeURIComponent("Choose a sending account first.")}`);
  run("UPDATE agents SET status = ? WHERE id = ?", active ? "active" : "paused", id);
  // Pausing an agent also pauses its sequences; switching it on turns them back on so it can keep working.
  run("UPDATE sequences SET active = ? WHERE agent_id = ?", active ? 1 : 0, id);
  revalidatePath("/agents");
  redirect(`${back}?ok=${active ? "Agent+switched+on+(its+sequences+too)" : "Agent+paused+(its+sequences+too)"}`);
}

export async function runAgentNow(id: number, form?: FormData) {
  const back = backTo(id, form);
  const ready = aiReady();
  if (!ready.ok) redirect(`${back}?err=${encodeURIComponent(ready.reason ?? "AI is not set up")}`);
  if (!get("SELECT 1 FROM agents WHERE id = ? AND goal != ''", id)) redirect(`${back}?err=${encodeURIComponent("Write the agent's goal first.")}`);
  if (isAgentRunning(id)) redirect(`${back}?err=Already+running`);
  void runAgent(id); // runs in the background; the page shows progress
  redirect(`${back}?ok=Run+started`);
}

export async function deleteAgentNote(agentId: number, noteId: number) {
  run("DELETE FROM agent_notes WHERE id = ? AND agent_id = ?", noteId, agentId);
  redirect(`/agents/${agentId}`);
}

export async function deleteAgent(id: number) {
  run("UPDATE sequences SET active = 0, agent_id = NULL WHERE agent_id = ?", id);
  run("UPDATE campaigns SET agent_id = NULL WHERE agent_id = ?", id);
  run("DELETE FROM agents WHERE id = ?", id);
  revalidatePath("/agents");
  redirect("/agents?ok=Agent+deleted+(its+sequences+were+kept+and+paused)");
}
