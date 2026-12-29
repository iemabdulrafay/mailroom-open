import { NextResponse, type NextRequest } from "next/server";
import { createSessionValue, SESSION_COOKIE } from "@/lib/session";
import { safeEqual } from "@/lib/crypto";

/**
 * The desktop app opens its window here with a key that changes every launch.
 * It signs the window in, so desktop users never need a password.
 */
export async function GET(req: NextRequest) {
  const expected = process.env.MAILROOM_DESKTOP_KEY ?? "";
  const given = req.nextUrl.searchParams.get("k") ?? "";
  if (process.env.MAILROOM_DESKTOP !== "1" || expected.length < 32 || !safeEqual(given, expected)) {
    return new NextResponse(null, { status: 303, headers: { Location: "/login" } });
  }
  const s = await createSessionValue();
  // Relative redirect: keeps the window on the exact address it opened (127.0.0.1), so the cookie applies.
  const res = new NextResponse(null, { status: 303, headers: { Location: "/" } });
  res.cookies.set(SESSION_COOKIE, s.value, { httpOnly: true, sameSite: "lax", secure: false, maxAge: s.maxAge, path: "/" });
  return res;
}
