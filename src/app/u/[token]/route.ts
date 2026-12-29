import { unsubscribeByToken } from "@/lib/unsubscribe";

/** RFC 8058 one-click unsubscribe (mail apps POST here) and the confirm button on the page. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const m = new URL(req.url).searchParams.get("m");
  const email = unsubscribeByToken(token, m);
  const accept = req.headers.get("accept") ?? "";
  if (accept.includes("text/html")) {
    return Response.redirect(new URL(`/u/${token}/done${email ? "" : "?missing=1"}`, req.url), 303);
  }
  return new Response(email ? "Unsubscribed" : "Not found", { status: email ? 200 : 404 });
}

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const u = new URL(req.url);
  const m = u.searchParams.get("m") ?? "";
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Unsubscribe</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f4f4f5;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
.c{background:#fff;border-radius:16px;padding:32px;max-width:420px;width:100%;box-shadow:0 1px 3px rgba(0,0,0,.08);text-align:center}
h1{font-size:20px;margin:0 0 8px}p{color:#52525b;font-size:15px;line-height:1.5}button{background:#4f46e5;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:15px;font-weight:600;cursor:pointer;margin-top:12px}</style></head>
<body><form class="c" method="post" action="/u/${encodeURIComponent(token)}${m ? `?m=${encodeURIComponent(m)}` : ""}">
<h1>Unsubscribe?</h1><p>Click the button and you won't get any more emails from us.</p><button type="submit">Unsubscribe me</button></form></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}
