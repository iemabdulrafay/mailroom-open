import { get, run, sqlNow } from "@/lib/db";
import { logEvent } from "@/lib/contacts";
import { safeEqual, signUrl } from "@/lib/crypto";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const u = new URL(req.url);
  let target = "";
  try {
    target = Buffer.from(u.searchParams.get("u") ?? "", "base64url").toString("utf8");
  } catch {}
  const sig = u.searchParams.get("s") ?? "";
  // Only redirect to links we signed ourselves, so this can't be abused as an open redirect.
  if (!/^https?:\/\//i.test(target) || !safeEqual(sig, signUrl(token, target))) {
    return new Response("Link not found", { status: 404 });
  }
  const m = get<{ id: number; contact_id: number | null }>("SELECT id, contact_id FROM messages WHERE token = ?", token);
  if (m) {
    run(
      "UPDATE messages SET click_count = click_count + 1, clicked_at = COALESCE(clicked_at, ?), opened_at = COALESCE(opened_at, ?) WHERE id = ?",
      sqlNow(),
      sqlNow(),
      m.id,
    );
    if (m.contact_id) logEvent("click", m.contact_id, m.id, target);
  }
  return Response.redirect(target, 302);
}
