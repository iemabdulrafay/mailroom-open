"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { get, run, sqlNow } from "../db";

const s = (f: FormData, k: string) => String(f.get(k) ?? "");

export async function createTemplate() {
  const r = run("INSERT INTO templates (name, format, body) VALUES ('Untitled template', 'simple', '')");
  redirect(`/templates/${r.id}`);
}

export async function saveTemplate(id: number, form: FormData) {
  run(
    "UPDATE templates SET name = ?, subject = ?, format = ?, body = ?, updated_at = ? WHERE id = ?",
    s(form, "name").trim() || "Untitled template",
    s(form, "subject"),
    s(form, "format") || "simple",
    s(form, "body"),
    sqlNow(),
    id,
  );
  revalidatePath("/templates");
  redirect(`/templates/${id}?ok=Saved`);
}

export async function duplicateTemplate(id: number) {
  const t = get<{ name: string; subject: string; format: string; body: string }>("SELECT * FROM templates WHERE id = ?", id);
  if (!t) redirect("/templates");
  const r = run("INSERT INTO templates (name, subject, format, body) VALUES (?, ?, ?, ?)", `${t.name} (copy)`, t.subject, t.format, t.body);
  redirect(`/templates/${r.id}`);
}

export async function deleteTemplate(id: number) {
  run("DELETE FROM templates WHERE id = ?", id);
  revalidatePath("/templates");
  redirect("/templates?ok=Template+deleted");
}
