import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";

// Public routes: tracking pixel/links, unsubscribe pages, the signup endpoint and login.
const PUBLIC = [/^\/t\//, /^\/u\//, /^\/api\/subscribe/, /^\/login/, /^\/desktop-login/, /^\/api\/desktop\//, /^\/api\/mcp$/,/^\/_next\//, /^\/favicon/];

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((r) => r.test(pathname))) return NextResponse.next();
  if (await verifySessionValue(req.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  // Redirect to the exact host the browser used (127.0.0.1 vs localhost) so it keeps its cookie: the server may
  // name itself differently. Next rejects relative Location headers in the proxy, so build the URL from Host.
  const target = "/login" + (pathname === "/" ? "" : `?next=${encodeURIComponent(pathname)}`);
  const host = req.headers.get("host") ?? "";
  const base = /^[a-z0-9.\-]+(:\d{1,5})?$|^\[[0-9a-f:.]+\](:\d{1,5})?$/i.test(host) ? `${req.nextUrl.protocol}//${host}` : req.nextUrl.origin;
  return NextResponse.redirect(new URL(target, base), 307);
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
