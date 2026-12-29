"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, get, getSetting, run, sqlNow, tx } from "../db";
import { isValidTimezone } from "../schedule";
import { enroll } from "../contacts";
import { audienceContacts, tick } from "../engine";

const s = (f: FormData, k: string) => String(f.get(k) ?? "");

export async function createSequence(form: FormData) {
  const kind = s(form, "kind") === "marketing" ? "marketing" : "outreach";
  const name = s(form, "name").trim() || (kind === "outreach" ? "New outreach sequence" : "New automation");
  const sender = get<{ id: number }>("SELECT id FROM senders WHERE active = 1 ORDER BY id");
  const id = tx(() => {
    const r = run(
      `INSERT INTO sequences (name, kind, sender_id, trigger_type, stop_on_reply, track_opens, track_clicks, window_start, window_end, send_days, timezone)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      name,
      kind,
      sender?.id ?? null,
      kind === "outreach" ? "manual" : "list_join",
      1,
      kind === "outreach" ? 0 : 1,
      kind === "outreach" ? 0 : 1,
      kind === "outreach" ? 9 : 0,
      kind === "outreach" ? 17 : 24,
      kind === "outreach" ? "1,2,3,4,5" : "0,1,2,3,4,5,6",
      getSetting("default_timezone"),
    );
    if (kind === "outreach") {
      run("INSERT INTO sequence_steps (sequence_id, position, delay_days, subject, format, body) VALUES (?, 0, 0, ?, 'text', ?)",
        r.id, "Quick question, {{first_name}}", "Hi {{first_name|there}},\n\n…\n\nBest,\nYour name");
      run("INSERT INTO sequence_steps (sequence_id, position, delay_days, subject, format, body) VALUES (?, 1, 3, '', 'text', ?)",
        r.id, "Hi {{first_name|there}}, just bumping this in case it got buried.\n\nBest,\nYour name");
    } else {
      run("INSERT INTO sequence_steps (sequence_id, position, delay_days, subject, format, body, same_thread) VALUES (?, 0, 0, ?, 'simple', ?, 0)",
        r.id, "Welcome, {{first_name|friend}}!", "# Welcome, {{first_name|friend}}\n\nThanks for signing up.");
    }
    return r.id;
  });
  revalidatePath("/sequences");
  redirect(`/sequences/${id}`);
}

export async function saveSequence(id: number, form: FormData) {
  const days = form.getAll("send_days").map(String).join(",") || "1,2,3,4,5";
  const ws = Math.min(23, Math.max(0, Number(s(form, "window_start")) || 0));
  const we = Math.min(24, Math.max(ws + 1, Number(s(form, "window_end")) || 24));
  const tz = s(form, "timezone").trim();
  if (!isValidTimezone(tz)) redirect(`/sequences/${id}?err=${encodeURIComponent(`"${tz}" is not a time zone. Pick one from the list, e.g. America/Chicago.`)}`);
  run(
    `UPDATE sequences SET name=?, sender_id=?, trigger_type=?, trigger_value=?, stop_on_reply=?, require_review=?, track_opens=?, track_clicks=?,
       window_start=?, window_end=?, send_days=?, timezone=? WHERE id = ?`,
    s(form, "name").trim() || "Untitled sequence",
    Number(s(form, "sender_id")) || null,
    s(form, "trigger_type") || "manual",
    s(form, s(form, "trigger_type") === "tag_added" ? "trigger_tag" : "trigger_list").trim(),
    form.get("stop_on_reply") ? 1 : 0,
    form.get("require_review") ? 1 : 0,
    form.get("track_opens") ? 1 : 0,
    form.get("track_clicks") ? 1 : 0,
    ws,
    we,
    days,
    tz,
    id,
  );
  revalidatePath(`/sequences/${id}`);
  redirect(`/sequences/${id}?ok=Settings+saved`);
}

export async function setSequenceActive(id: number, active: boolean) {
  if (active) {
    const seq = get<{ sender_id: number | null }>("SELECT sender_id FROM sequences WHERE id = ?", id);
    if (!seq?.sender_id) redirect(`/sequences/${id}?err=${encodeURIComponent("Choose a sending account and save before turning it on.")}`);
    if (!get("SELECT 1 FROM sequence_steps WHERE sequence_id = ?", id)) redirect(`/sequences/${id}?err=Add+at+least+one+step+first.`);
  }
  run("UPDATE sequences SET active = ? WHERE id = ?", active ? 1 : 0, id);
  if (active) void tick();
  revalidatePath(`/sequences/${id}`);
  redirect(`/sequences/${id}?ok=${active ? "Sequence+is+on" : "Sequence+paused.+Nobody+gets+new+steps+until+you+turn+it+on."}`);
}

export async function saveStep(sequenceId: number, stepId: number, form: FormData) {
  // Changing either subject line restarts its A/B test.
  const old = get<{ subject: string; subject_b: string }>("SELECT subject, subject_b FROM sequence_steps WHERE id = ?", stepId);
  const subjectB = s(form, "subject_b").trim();
  if (old && (old.subject !== s(form, "subject") || old.subject_b !== subjectB)) run("UPDATE sequence_steps SET ab_winner = '' WHERE id = ?", stepId);
  run(
    `UPDATE sequence_steps SET delay_days=?, delay_hours=?, subject=?, subject_b=?, format=?, body=?, same_thread=?, ai_personalize=?, ai_instructions=? WHERE id = ? AND sequence_id = ?`,
    Math.max(0, Number(s(form, "delay_days")) || 0),
    Math.max(0, Number(s(form, "delay_hours")) || 0),
    s(form, "subject"),
    subjectB,
    s(form, "format") || "text",
    s(form, "body"),
    form.get("same_thread") ? 1 : 0,
    form.get("ai_personalize") ? 1 : 0,
    s(form, "ai_instructions").trim(),
    stepId,
    sequenceId,
  );
  revalidatePath(`/sequences/${sequenceId}`);
  redirect(`/sequences/${sequenceId}?ok=Step+saved#step-${stepId}`);
}

export async function addStep(sequenceId: number) {
  const last = get<{ p: number | null }>("SELECT MAX(position) AS p FROM sequence_steps WHERE sequence_id = ?", sequenceId);
  const seq = get<{ kind: string }>("SELECT kind FROM sequences WHERE id = ?", sequenceId);
  const r = run(
    "INSERT INTO sequence_steps (sequence_id, position, delay_days, subject, format, body, same_thread) VALUES (?, ?, 3, '', ?, '', ?)",
    sequenceId,
    (last?.p ?? -1) + 1,
    seq?.kind === "outreach" ? "text" : "simple",
    seq?.kind === "outreach" ? 1 : 0,
  );
  redirect(`/sequences/${sequenceId}#step-${r.id}`);
}

export async function deleteStep(sequenceId: number, stepId: number) {
  tx(() => {
    const step = get<{ position: number }>("SELECT position FROM sequence_steps WHERE id = ?", stepId);
    if (!step) return;
    const index = get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sequence_steps WHERE sequence_id = ? AND (position < ? OR (position = ? AND id < ?))",
      sequenceId, step.position, step.position, stepId,
    )!.n;
    run("DELETE FROM sequence_steps WHERE id = ?", stepId);
    // People already past this step shift back by one so nobody skips a later step.
    run("UPDATE enrollments SET next_step = next_step - 1 WHERE sequence_id = ? AND next_step > ?", sequenceId, index);
  });
  redirect(`/sequences/${sequenceId}?ok=Step+removed`);
}

export async function moveStep(sequenceId: number, stepId: number, dir: -1 | 1) {
  const steps = all<{ id: number }>("SELECT id FROM sequence_steps WHERE sequence_id = ? ORDER BY position, id", sequenceId);
  const i = steps.findIndex((x) => x.id === stepId);
  const j = i + dir;
  if (i >= 0 && j >= 0 && j < steps.length) {
    [steps[i], steps[j]] = [steps[j], steps[i]];
    tx(() => steps.forEach((x, k) => run("UPDATE sequence_steps SET position = ? WHERE id = ?", k, x.id)));
  }
  redirect(`/sequences/${sequenceId}#step-${stepId}`);
}

export async function enrollAudience(sequenceId: number, form: FormData) {
  const contacts = audienceContacts({
    lists: form.getAll("aud_lists").map(Number).filter(Boolean),
    tags: form.getAll("aud_tags").map(String).filter(Boolean),
    excludeTags: [],
  });
  let added = 0;
  tx(() => {
    for (const c of contacts) if (enroll(sequenceId, c.id)) added++;
  });
  revalidatePath(`/sequences/${sequenceId}`);
  redirect(
    `/sequences/${sequenceId}?ok=${encodeURIComponent(
      `${added} contacts enrolled${contacts.length - added ? ` (${contacts.length - added} were already in it)` : ""}.`,
    )}`,
  );
}

export async function stopEnrollment(sequenceId: number, enrollmentId: number) {
  run("UPDATE enrollments SET status = 'stopped', finished_at = ?, next_run_at = NULL WHERE id = ? AND status = 'active'", sqlNow(), enrollmentId);
  run("UPDATE messages SET status = 'skipped', error = 'Stopped by you' WHERE enrollment_id = ? AND status = 'queued'", enrollmentId);
  redirect(`/sequences/${sequenceId}?ok=Stopped`);
}

/** Ends an A/B test early and keeps the chosen subject for everyone from now on. */
export async function pickAbWinner(sequenceId: number, stepId: number, winner: "A" | "B") {
  run("UPDATE sequence_steps SET ab_winner = ? WHERE id = ? AND sequence_id = ?", winner === "B" ? "B" : "A", stepId, sequenceId);
  redirect(`/sequences/${sequenceId}?ok=${encodeURIComponent(`Subject ${winner} is kept from now on.`)}#step-${stepId}`);
}

export async function deleteSequence(id: number) {
  run("DELETE FROM sequences WHERE id = ?", id);
  revalidatePath("/sequences");
  redirect("/sequences?ok=Sequence+deleted");
}
