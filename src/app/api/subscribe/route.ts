import { get, getSetting, run, sqlNow } from "@/lib/db";
import { addTag, addToList, EMAIL_RE, fireTriggers, logEvent, normalizeEmail, upsertContact } from "@/lib/contacts";

/**
 * Public signup endpoint for website forms.
 * POST form-data or JSON: email (required), first_name, last_name, company, list (list id), tags, redirect.
 * A hidden "website" field is a honeypot: bots fill it, people don't.
 */
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

export function OPTIONS() {
  return new Response(null, { status: 204, headers: cors });
}

export async function POST(req: Request) {
  const type = req.headers.get("content-type") ?? "";
  let data: Record<string, string> = {};
  try {
    if (type.includes("application/json")) data = await req.json();
    else Object.entries(Object.fromEntries((await req.formData()).entries())).forEach(([k, v]) => (data[k] = String(v)));
  } catch {
    return Response.json({ ok: false, error: "Bad request" }, { status: 400, headers: cors });
  }
  const back = data.redirect && /^https?:\/\//.test(data.redirect) ? data.redirect : "";
  const respond = (ok: boolean, error?: string) =>
    back && !type.includes("application/json")
      ? Response.redirect(back, 303)
      : Response.json(ok ? { ok } : { ok, error }, { status: ok ? 200 : 400, headers: cors });

  if (data.website) return respond(true); // honeypot
  const key = getSetting("signup_key");
  if (key && data.key !== key) return respond(false, "Invalid form key");
  const email = normalizeEmail(data.email ?? "");
  if (!EMAIL_RE.test(email)) return respond(false, "Please enter a valid email address.");

  const { id } = upsertContact({
    email,
    first_name: data.first_name ?? data.name?.split(" ")[0],
    last_name: data.last_name,
    company: data.company,
    source: "signup form",
  });
  // Signing up again is a fresh opt-in, so someone who unsubscribed earlier is subscribed again (bounced stays bounced).
  if (run("UPDATE contacts SET status = 'subscribed', updated_at = ? WHERE id = ? AND status = 'unsubscribed'", sqlNow(), id).changes)
    logEvent("resubscribed", id, null, "Signed up again on a form");
  const listId = Number(data.list) || 0;
  if (listId && get("SELECT 1 FROM lists WHERE id = ?", listId)) addToList(id, listId);
  for (const t of (data.tags ?? "").split(",")) addTag(id, t);
  fireTriggers("signup", listId ? String(listId) : "", id);
  return respond(true);
}
