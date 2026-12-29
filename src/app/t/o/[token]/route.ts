import { get, run, sqlNow } from "@/lib/db";
import { logEvent } from "@/lib/contacts";

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const m = get<{ id: number; contact_id: number | null; opened_at: string | null }>(
    "SELECT id, contact_id, opened_at FROM messages WHERE token = ? AND status = 'sent'",
    token,
  );
  if (m) {
    run("UPDATE messages SET open_count = open_count + 1, opened_at = COALESCE(opened_at, ?) WHERE id = ?", sqlNow(), m.id);
    if (!m.opened_at && m.contact_id) logEvent("open", m.contact_id, m.id);
  }
  return new Response(GIF, {
    headers: { "content-type": "image/gif", "cache-control": "no-store, no-cache, must-revalidate, max-age=0" },
  });
}
