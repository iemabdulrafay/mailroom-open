#!/usr/bin/env node
// Mailroom's Claude connector (MCP server over stdio). Claude starts this on the same computer as Mailroom.
// It finds Mailroom through mcp.json in Mailroom's data folder (address, key, tool list) and passes every tool
// call to Mailroom's local API. No dependencies: runs on Node 20+ or as Mailroom.exe with ELECTRON_RUN_AS_NODE=1.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const VERSION = "1.0.0";
const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
const dataDir =
  process.env.MAILROOM_DATA_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "Mailroom Open");
const infoFile = path.join(dataDir, "mcp.json");

const INSTRUCTIONS = `Mailroom is the user's own cold-email app. Use these tools to see what is waiting, read and improve emails, answer replies, manage deals and contacts.
Rules:
- Nothing is sent without the user's OK. approve_emails and send_reply really send email: first show the user exactly what will go out, ask, and only after a clear yes call them with user_confirmed: true. Never set user_confirmed on your own.
- Be honest in anything you write for a lead: no invented clients, results, prices or facts about their business. Use only what the contact data or the website check shows.
- Start with get_overview when the user asks what's going on.
- Times from Mailroom are UTC unless marked otherwise.`;

function readInfo() {
  try {
    return JSON.parse(fs.readFileSync(infoFile, "utf8"));
  } catch {
    return null;
  }
}

const NOT_RUNNING =
  "Mailroom isn't reachable. Open the Mailroom app on this computer (it must be running), and check that Settings → Claude says Claude access is on.";

async function mailroom(body) {
  const info = readInfo();
  if (!info?.url || !info?.key) throw new Error(NOT_RUNNING);
  let res;
  try {
    res = await fetch(`${info.url}/api/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-mailroom-mcp-key": info.key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new Error(NOT_RUNNING);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Mailroom answered ${res.status}`);
  return data;
}

async function tools() {
  try {
    return (await mailroom({ op: "list" })).tools;
  } catch {
    // Mailroom closed: list the tools from the last time it ran, so Claude still knows them.
    return readInfo()?.tools ?? [];
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const error = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case "initialize": {
        const asked = params?.protocolVersion;
        return reply(id, {
          protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "mailroom-open", title: "Mailroom Open", version: VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, { tools: await tools() });
      case "tools/call": {
        const name = params?.name;
        if (typeof name !== "string") return error(id, -32602, "Missing tool name");
        try {
          const r = await mailroom({ op: "call", name, args: params?.arguments ?? {} });
          const text = typeof r.result === "string" ? r.result : JSON.stringify(r.result, null, 2);
          return reply(id, { content: [{ type: "text", text }], isError: !r.ok });
        } catch (e) {
          return reply(id, { content: [{ type: "text", text: e.message }], isError: true });
        }
      }
      case "resources/list":
        return reply(id, { resources: [] });
      case "prompts/list":
        return reply(id, { prompts: [] });
      default:
        if (method?.startsWith("notifications/")) return; // initialized, cancelled, ...
        if (isRequest) return error(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    if (isRequest) error(id, -32603, e.message);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return error(null, -32700, "Parse error");
  }
  for (const m of Array.isArray(msg) ? msg : [msg]) void handle(m);
});
rl.on("close", () => process.exit(0));
