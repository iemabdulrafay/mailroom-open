"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { get, run, sqlNow } from "../db";
import { logEvent } from "../contacts";
import { STAGE_IDS, stageLabel, type StageId } from "../stages";

/** Moves one contact to a stage on the Deals board (or off it), and saves the deal value if given. */
export async function setStage(contactId: number, form: FormData) {
  const stage = String(form.get("stage") ?? "");
  const back = String(form.get("back") ?? "/deals");
  const safeBack = back.startsWith("/") && !back.startsWith("//") ? back : "/deals";
  if (stage !== "" && !STAGE_IDS.includes(stage as StageId)) redirect(`${safeBack}${safeBack.includes("?") ? "&" : "?"}err=Unknown+stage`);
  const c = get<{ stage: string }>("SELECT stage FROM contacts WHERE id = ?", contactId);
  if (!c) redirect(`${safeBack}${safeBack.includes("?") ? "&" : "?"}err=Contact+not+found`);
  const raw = String(form.get("value") ?? "").replace(/[^0-9.]/g, "");
  const value = raw ? Math.round(Number(raw) * 100) / 100 : null;
  run(
    "UPDATE contacts SET stage = ?, stage_at = CASE WHEN stage = ? THEN stage_at ELSE ? END, deal_value = COALESCE(?, deal_value) WHERE id = ?",
    stage,
    stage,
    sqlNow(),
    value,
    contactId,
  );
  if (c.stage !== stage) logEvent("stage", contactId, null, `Moved to ${stageLabel(stage)} by hand`);
  revalidatePath("/deals");
  revalidatePath(`/contacts/${contactId}`);
  redirect(safeBack);
}
