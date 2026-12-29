export async function GET(req: Request) {
  const missing = new URL(req.url).searchParams.has("missing");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Unsubscribed</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f4f4f5;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
.c{background:#fff;border-radius:16px;padding:32px;max-width:420px;width:100%;box-shadow:0 1px 3px rgba(0,0,0,.08);text-align:center}h1{font-size:20px;margin:0 0 8px}p{color:#52525b;font-size:15px;line-height:1.5}</style></head>
<body><div class="c">${missing ? "<h1>Link not recognised</h1><p>This unsubscribe link isn't valid any more. Reply to the email and ask to be removed, and we will do it by hand.</p>" : "<h1>You're unsubscribed</h1><p>You won't receive any more emails from us. Sorry to see you go.</p>"}</div></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}
