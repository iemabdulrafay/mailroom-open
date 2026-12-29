import "server-only";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { getSetting, setSetting } from "./db";
import { decrypt } from "./crypto";

/**
 * "Public link": makes the tracking and unsubscribe links in emails reachable from the internet through a Cloudflare
 * Tunnel, without renting a server or opening a port on the router.
 *
 * Safety: the tunnel never reaches the app itself. It reaches a small gate on this computer that lets through only
 * the public paths (open pixel, click links, unsubscribe, signup form) and answers everything else with 404.
 *
 * Two modes:
 *  - quick: a free trycloudflare.com address. No account needed, but the address changes every time it starts,
 *    so links in emails sent before a restart stop working.
 *  - token: your own Cloudflare Tunnel and hostname (e.g. mail.yourdomain.com). The address never changes.
 *    In Cloudflare, point the tunnel's public hostname at http://localhost:<gate port>.
 */

const PUBLIC_PATHS = [/^\/t\//, /^\/u\//, /^\/api\/subscribe\/?$/, /^\/favicon\.ico$/];
export const DEFAULT_GATE_PORT = 47199;

type State = {
  gate?: http.Server;
  gatePort?: number;
  child?: ChildProcess;
  mode?: "quick" | "token";
  url?: string;
  status: "off" | "starting" | "on" | "error";
  error?: string;
  log: string[];
};
const g = globalThis as unknown as { __mailroomTunnel?: State };
const st = (): State => (g.__mailroomTunnel ??= { status: "off", log: [] });

function note(line: string) {
  const s = st();
  s.log.push(`${new Date().toLocaleTimeString()} ${line.trim().slice(0, 300)}`);
  if (s.log.length > 40) s.log.splice(0, s.log.length - 40);
}

export function tunnelStatus() {
  const s = st();
  return { status: s.status, mode: s.mode ?? null, url: s.url ?? "", error: s.error ?? "", gatePort: s.gatePort ?? null, log: [...s.log] };
}

/** Where cloudflared is: the path saved in Settings, the usual install folders, or the PATH. */
export function findCloudflared(): string | null {
  const saved = getSetting("cloudflared_path").trim();
  if (saved) return fs.existsSync(/*turbopackIgnore: true*/ saved) ? saved : null;
  const candidates = [
    "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
    "C:\\Program Files\\cloudflared\\cloudflared.exe",
    path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WinGet", "Links", "cloudflared.exe"),
  ];
  for (const c of candidates) if (c && fs.existsSync(/*turbopackIgnore: true*/ c)) return c;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const name of ["cloudflared.exe", "cloudflared"]) {
      const p = path.join(/*turbopackIgnore: true*/ dir, name);
      if (dir && fs.existsSync(/*turbopackIgnore: true*/ p)) return p;
    }
  }
  return null;
}

function appPort(): number {
  return Number(process.env.PORT) || 3160;
}

/** The gate: forwards only the public paths to the app on 127.0.0.1. */
function startGate(port: number): Promise<number> {
  const s = st();
  if (s.gate && s.gatePort) return Promise.resolve(s.gatePort);
  const gate = http.createServer((req, res) => {
    const url = req.url ?? "/";
    const pathname = url.split("?")[0];
    if (!PUBLIC_PATHS.some((r) => r.test(pathname)) || !["GET", "POST", "HEAD"].includes(req.method ?? "")) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const headers = { ...req.headers };
    delete headers.cookie; // nobody on the internet gets a session
    headers["x-forwarded-for"] = String(req.headers["cf-connecting-ip"] ?? req.socket.remoteAddress ?? "");
    const up = http.request({ host: "127.0.0.1", port: appPort(), method: req.method, path: url, headers }, (r) => {
      const h = { ...r.headers };
      delete h["set-cookie"];
      res.writeHead(r.statusCode ?? 502, h);
      r.pipe(res);
    });
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Mailroom is not running right now. Please try again later.");
    });
    req.pipe(up);
  });
  return new Promise((resolve, reject) => {
    gate.once("error", reject);
    gate.listen(port, "127.0.0.1", () => {
      const a = gate.address();
      s.gate = gate;
      s.gatePort = typeof a === "object" && a ? a.port : port;
      note(`Gate listening on 127.0.0.1:${s.gatePort} (public paths only)`);
      resolve(s.gatePort);
    });
  });
}

export async function startTunnel(): Promise<{ ok: boolean; message: string }> {
  const s = st();
  if (s.child && s.status !== "error" && s.status !== "off") return { ok: true, message: "The public link is already running." };
  const exe = findCloudflared();
  if (!exe) {
    s.status = "error";
    s.error = "cloudflared is not installed";
    return { ok: false, message: "cloudflared isn't installed. Install it (see the steps on this page), then try again." };
  }
  const tokenEnc = getSetting("tunnel_token");
  let token = "";
  try {
    token = tokenEnc ? decrypt(tokenEnc) : "";
  } catch {
    token = "";
  }
  const mode: "quick" | "token" = token && getSetting("tunnel_mode") === "token" ? "token" : "quick";
  const hostname = getSetting("tunnel_hostname").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (mode === "token" && !hostname) return { ok: false, message: "Enter your tunnel's public hostname (e.g. mail.yourdomain.com) first." };

  let gatePort: number;
  try {
    gatePort = await startGate(mode === "token" ? Number(getSetting("tunnel_gate_port")) || DEFAULT_GATE_PORT : 0);
  } catch (e) {
    s.status = "error";
    s.error = `Could not open the gate port: ${(e as Error).message}`;
    return { ok: false, message: s.error };
  }

  s.mode = mode;
  s.status = "starting";
  s.error = undefined;
  s.url = mode === "token" ? `https://${hostname}` : undefined;
  const args = mode === "token" ? ["tunnel", "--no-autoupdate", "run"] : ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${gatePort}`];
  // The token goes in the environment, not the command line, so other programs can't read it from the process list.
  const child = spawn(/*turbopackIgnore: true*/ exe, args, { env: { ...process.env, ...(mode === "token" ? { TUNNEL_TOKEN: token } : {}) }, windowsHide: true });
  s.child = child;
  note(`Started cloudflared (${mode === "token" ? "your own tunnel" : "quick link"})`);

  const onOutput = (buf: Buffer) => {
    for (const line of buf.toString().split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (/ERR|error|failed/i.test(line)) note(line.replace(/eyJ[A-Za-z0-9_-]{20,}/g, "***"));
      const quick = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (mode === "quick" && quick && s.url !== quick[0]) {
        s.url = quick[0];
        s.status = "on";
        setSetting("public_url", s.url);
        note(`Public link: ${s.url}`);
      }
      if (mode === "token" && /Registered tunnel connection/i.test(line) && s.status !== "on") {
        s.status = "on";
        setSetting("public_url", s.url ?? "");
        note(`Connected: ${s.url}`);
      }
    }
  };
  child.stdout?.on("data", onOutput);
  child.stderr?.on("data", onOutput);
  child.on("exit", (code) => {
    if (s.child === child) {
      s.child = undefined;
      if (s.status !== "off") {
        s.status = "error";
        s.error = `cloudflared stopped (exit code ${code ?? "?"})`;
        note(s.error);
      }
    }
  });
  child.on("error", (e) => {
    s.status = "error";
    s.error = e.message;
    note(`Could not start cloudflared: ${e.message}`);
  });

  // Wait up to 25 s for the address, so the page can show it straight away.
  const now = (): State["status"] => st().status;
  for (let i = 0; i < 50 && now() === "starting"; i++) await new Promise((r) => setTimeout(r, 500));
  if (now() === "on") return { ok: true, message: `Public link is on: ${s.url}` };
  if (now() === "starting") return { ok: true, message: "Still connecting. Refresh this page in a moment." };
  return { ok: false, message: s.error ?? "The public link could not start." };
}

export function stopTunnel(clearUrl = true) {
  const s = st();
  s.status = "off";
  s.child?.kill();
  s.child = undefined;
  s.gate?.close();
  s.gate = undefined;
  s.gatePort = undefined;
  if (clearUrl && s.url && getSetting("public_url") === s.url) setSetting("public_url", "");
  s.url = undefined;
  note("Stopped");
}

/** Called once at startup: brings the public link back if the user switched "start with Mailroom" on. */
export function autoStartTunnel() {
  // A quick link gets a new address on every start: clear the old one so no new email carries a dead link.
  if (/trycloudflare\.com/.test(getSetting("public_url"))) setSetting("public_url", "");
  if (getSetting("tunnel_auto") !== "1") return;
  void startTunnel().catch(() => {});
}

process.once("exit", () => {
  try {
    st().child?.kill();
  } catch {}
});
