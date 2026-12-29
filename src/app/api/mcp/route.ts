import { NextResponse, type NextRequest } from "next/server";
import { checkMcpKey } from "@/lib/mcp/connect";
import { callTool, toolList } from "@/lib/mcp/tools";

/**
 * Used only by Mailroom's Claude connector (mcp/mailroom-mcp.mjs) on this computer. Needs the key from mcp.json,
 * answers only to 127.0.0.1/localhost, and the public link's gate never forwards /api/mcp.
 */
export async function POST(req: NextRequest) {
  // Only from this computer: the Host must be a loopback name, and so must every address in x-forwarded-for
  // (Next fills that in with the caller's address).
  const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "");
  const loopback = (ip: string) => ["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"].includes(ip.trim());
  const forwarded = (req.headers.get("x-forwarded-for") ?? "").split(",").filter((x) => x.trim());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(host) || !forwarded.every(loopback)) {
    return NextResponse.json({ error: "not allowed" }, { status: 403 });
  }
  if (!checkMcpKey(req.headers.get("x-mailroom-mcp-key") ?? "")) {
    return NextResponse.json({ error: "Claude access is off in Mailroom, or the key changed. Open Mailroom → Settings → Claude." }, { status: 401 });
  }
  let body: { op?: string; name?: string; args?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  if (body.op === "list") return NextResponse.json({ tools: toolList() });
  if (body.op === "call" && typeof body.name === "string") {
    const r = await callTool(body.name, body.args && typeof body.args === "object" ? body.args : {});
    return NextResponse.json(r, { headers: { "cache-control": "no-store" } });
  }
  return NextResponse.json({ error: "bad request" }, { status: 400 });
}
