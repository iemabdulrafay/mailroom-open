import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dbFile, getSetting, setSetting } from "../db";
import { decrypt, encrypt, safeEqual } from "../crypto";
import { toolList } from "./tools";

/**
 * Connects Claude (the desktop app or Claude Code) to Mailroom through MCP.
 *
 * The connector is a tiny program (mcp/mailroom-mcp.mjs) that Claude starts on this computer. It finds Mailroom
 * through mcp.json in Mailroom's data folder: the local address, a secret key, and the tool list. The key is
 * kept encrypted in the database too, so the file can be written again whenever Mailroom starts on a new port.
 * Only this Windows user can read the data folder, and the API answers on 127.0.0.1 only.
 */

export const MCP_FILE = "mcp.json";

export function mcpFile(): string {
  return path.join(/* turbopackIgnore: true */ path.dirname(dbFile()), MCP_FILE);
}

export function mcpEnabled(): boolean {
  return getSetting("mcp_on") === "1" && !!getSetting("mcp_key_enc");
}

function currentKey(): string {
  const enc = getSetting("mcp_key_enc");
  if (!enc) return "";
  try {
    return decrypt(enc);
  } catch {
    return "";
  }
}

export function checkMcpKey(given: string): boolean {
  if (!mcpEnabled()) return false;
  const key = currentKey();
  return key.length >= 32 && safeEqual(given, key);
}

function localUrl(): string {
  const port = process.env.PORT || (process.env.MAILROOM_DESKTOP === "1" ? "" : "3160");
  return port ? `http://127.0.0.1:${port}` : "";
}

/** Writes (or removes) mcp.json so the connector can find this Mailroom. Called on start and on every change. */
export function writeMcpFile() {
  const file = mcpFile();
  try {
    if (!mcpEnabled() || !localUrl()) {
      fs.rmSync(/* turbopackIgnore: true */ file, { force: true });
      return;
    }
    const data = {
      note: "Written by Mailroom for its Claude connector. Keep it private: the key lets programs on this computer use Mailroom.",
      url: localUrl(),
      key: currentKey(),
      tools: toolList(),
      written_at: new Date().toISOString(),
    };
    fs.writeFileSync(/* turbopackIgnore: true */ file, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    if (getSetting("mcp_file_error")) setSetting("mcp_file_error", "");
  } catch (e) {
    setSetting("mcp_file_error", (e as Error).message.slice(0, 300));
  }
}

export function enableMcp(on: boolean) {
  if (on && !currentKey()) setSetting("mcp_key_enc", encrypt(crypto.randomBytes(32).toString("base64url")));
  setSetting("mcp_on", on ? "1" : "0");
  writeMcpFile();
}

/** A new key: anything set up with the old one stops working until Claude restarts the connector. */
export function rotateMcpKey() {
  setSetting("mcp_key_enc", encrypt(crypto.randomBytes(32).toString("base64url")));
  writeMcpFile();
}

/** Where the connector script is: next to the app when installed, or in the project folder in development. */
export function connectorScript(): string {
  const candidates = [
    process.env.MAILROOM_MCP_SCRIPT ?? "",
    path.join(/* turbopackIgnore: true */ process.cwd(), "..", "mcp", "mailroom-mcp.mjs"),
    path.join(/* turbopackIgnore: true */ process.cwd(), "mcp", "mailroom-mcp.mjs"),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(/* turbopackIgnore: true */ p)) ?? candidates[candidates.length - 1];
}

/**
 * How Claude should start the connector. Installed, Mailroom.exe runs it as plain Node (no Node install needed);
 * in development it is the node on PATH.
 */
export function connectorCommand(): { command: string; args: string[]; env: Record<string, string> } {
  const exe = process.env.MAILROOM_EXE ?? "";
  const dataDir = path.dirname(dbFile());
  const env: Record<string, string> = { MAILROOM_DATA_DIR: dataDir };
  if (exe) return { command: exe, args: [connectorScript()], env: { ...env, ELECTRON_RUN_AS_NODE: "1" } };
  return { command: "node", args: [connectorScript()], env };
}

const CLAUDE_CONFIG = "claude_desktop_config.json";

export type ClaudeAccount = {
  /** Shown to the user: "main account" or the folder name of an extra account, e.g. "Claude-Account-2". */
  name: string;
  file: string;
  exists: boolean;
  hasMailroom: boolean;
};

function readConfig(file: string): Record<string, unknown> | null {
  try {
    const raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
    return raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

function subfolders(dir: string, pattern: RegExp): string[] {
  try {
    return fs
      .readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && pattern.test(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/**
 * Every Claude desktop account on this Windows user, each with its own config file:
 *  - the main account: %APPDATA%\Claude (always listed, even before the file exists)
 *  - extra accounts: Claude started with --user-data-dir keeps its config in that folder, e.g. %LOCALAPPDATA%\Claude-Account-2
 *  - the Microsoft Store version, if Windows redirected its AppData into the package folder
 * Extra folders only count when they already have a config file, so unrelated "Claude-…" folders are left alone.
 */
export function claudeDesktopAccounts(): ClaudeAccount[] {
  const appData = process.env.APPDATA ?? "";
  const local = process.env.LOCALAPPDATA ?? "";
  const found: { name: string; file: string; always?: boolean }[] = [];
  if (appData) found.push({ name: "main account", file: path.join(/* turbopackIgnore: true */ appData, "Claude", CLAUDE_CONFIG), always: true });
  for (const base of [local, appData]) {
    if (!base) continue;
    for (const d of subfolders(base, /^claude([-_ ].+)?$/i)) found.push({ name: d, file: path.join(/* turbopackIgnore: true */ base, d, CLAUDE_CONFIG) });
  }
  if (local) {
    for (const d of subfolders(path.join(/* turbopackIgnore: true */ local, "Packages"), /^Claude_/i))
      found.push({ name: "Microsoft Store app", file: path.join(/* turbopackIgnore: true */ local, "Packages", d, "LocalCache", "Roaming", "Claude", CLAUDE_CONFIG) });
  }
  const seen = new Set<string>();
  const out: ClaudeAccount[] = [];
  for (const f of found) {
    const key = path.resolve(f.file).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const exists = fs.existsSync(/* turbopackIgnore: true */ f.file);
    if (!exists && !f.always) continue;
    const servers = (readConfig(f.file)?.mcpServers ?? {}) as Record<string, unknown>;
    out.push({ name: f.name, file: f.file, exists, hasMailroom: exists && !!servers["mailroom-open"] });
  }
  return out;
}

/** The main account's config file (kept for the manual steps). */
export function claudeDesktopConfigFile(): string {
  return path.join(/* turbopackIgnore: true */ process.env.APPDATA ?? "", "Claude", CLAUDE_CONFIG);
}

/** True when every Claude account that has a config file already has Mailroom. */
export function claudeDesktopHasMailroom(): boolean {
  const withFile = claudeDesktopAccounts().filter((a) => a.exists);
  return withFile.length > 0 && withFile.every((a) => a.hasMailroom);
}

function addToConfig(file: string): void {
  let config: Record<string, unknown> = {};
  if (fs.existsSync(/* turbopackIgnore: true */ file)) {
    const raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
    try {
      config = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      throw new Error("its config file isn't valid JSON, so Mailroom left it alone");
    }
    fs.copyFileSync(/* turbopackIgnore: true */ file, `${file}.before-mailroom.bak`);
  } else fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
  const servers = (config.mcpServers && typeof config.mcpServers === "object" ? config.mcpServers : {}) as Record<string, unknown>;
  servers["mailroom-open"] = connectorCommand();
  config.mcpServers = servers;
  fs.writeFileSync(/* turbopackIgnore: true */ file, JSON.stringify(config, null, 2), "utf8");
}

/**
 * Adds (or updates) the "mailroom-open" entry in every Claude desktop account's config, keeping everything else in each.
 * A copy of each old file is kept next to it. The main account's file is created if no account has one yet.
 * Only run when the user clicks the button. Returns the accounts it added Mailroom to, and any it couldn't.
 */
export function addToClaudeDesktop(): { added: string[]; failed: string[] } {
  if (!process.env.APPDATA) throw new Error("Couldn't find the Windows app data folder");
  const accounts = claudeDesktopAccounts();
  const targets = accounts.some((a) => a.exists) ? accounts.filter((a) => a.exists) : accounts.filter((a) => a.name === "main account");
  const added: string[] = [];
  const failed: string[] = [];
  for (const a of targets) {
    try {
      addToConfig(a.file);
      added.push(a.name);
    } catch (e) {
      failed.push(`${a.name}: ${(e as Error).message}`);
    }
  }
  if (!added.length) throw new Error(`Couldn't add Mailroom to Claude (${failed.join("; ")}). Use the manual steps instead.`);
  return { added, failed };
}

/** The one-line command for Claude Code (terminal). */
export function claudeCodeCommand(): string {
  const c = connectorCommand();
  const q = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  const env = Object.entries(c.env).map(([k, v]) => `-e ${k}=${q(v)}`).join(" ");
  return `claude mcp add mailroom-open --scope user ${env} -- ${q(c.command)} ${c.args.map(q).join(" ")}`;
}
