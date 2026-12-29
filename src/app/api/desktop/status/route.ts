import { NextResponse, type NextRequest } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { desktopStatus } from "@/lib/desktop";

/**
 * Polled by the Windows app (desktop/main.js) once a minute. Only the app knows the key, which changes every
 * launch; the public link's gate never forwards /api/desktop, so this stays on this computer.
 */
export async function POST(req: NextRequest) {
  const expected = process.env.MAILROOM_DESKTOP_KEY ?? "";
  const given = req.headers.get("x-mailroom-key") ?? "";
  if (process.env.MAILROOM_DESKTOP !== "1" || expected.length < 32 || !safeEqual(given, expected)) {
    return NextResponse.json({ error: "not allowed" }, { status: 403 });
  }
  let after: number | null = null;
  try {
    const body = (await req.json()) as { afterReplyId?: unknown };
    if (typeof body.afterReplyId === "number" && Number.isFinite(body.afterReplyId)) after = body.afterReplyId;
  } catch {
    /* no body: first poll */
  }
  return NextResponse.json(desktopStatus(after), { headers: { "cache-control": "no-store" } });
}
