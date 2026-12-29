// Builds the Mailroom server in "standalone" mode and copies it to desktop/server-build,
// leaving out anything private: .env files, the data folder and databases.
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const distDir = "next-desktop";
const out = path.resolve(here, "..", "server-build");

if (!process.argv.includes("--skip-build")) {
console.log("Building Mailroom (standalone)…");
execSync("npx next build", {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, MAILROOM_STANDALONE: "1", NEXT_TELEMETRY_DISABLED: "1" },
});
}
// Links (symlinks / junctions) count as folders when they point to one.
const isDir = (p) => fs.statSync(p).isDirectory();

const standalone = path.join(root, distDir, "standalone");
if (!fs.existsSync(path.join(standalone, "server.js"))) throw new Error("standalone/server.js was not produced");

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(standalone, out, { recursive: true });
fs.cpSync(path.join(root, distDir, "static"), path.join(out, distDir, "static"), { recursive: true });
if (fs.existsSync(path.join(root, "public"))) fs.cpSync(path.join(root, "public"), path.join(out, "public"), { recursive: true });

// Turbopack links some packages with absolute paths into the build folder. Replace each link with a
// real copy so the app works on any computer.
function unlink(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (fs.lstatSync(p).isSymbolicLink()) {
      let target = fs.realpathSync(p);
      if (target.startsWith(standalone)) target = path.join(out, path.relative(standalone, target));
      fs.rmSync(p, { recursive: true, force: true });
      fs.cpSync(target, p, { recursive: true, dereference: true });
      console.log("Replaced link:", path.relative(out, p));
    } else if (e.isDirectory()) unlink(p);
  }
}
unlink(out);

// Never ship private files.
const removed = [];
function scrub(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const isPrivate =
      /^\.env/.test(e.name) ||
      (isDir(p) && e.name === "data" && dir === out) ||
      /\.(db|db-wal|db-shm|sqlite)$/i.test(e.name) ||
      e.name === "tsconfig.tsbuildinfo";
    if (isPrivate) {
      fs.rmSync(p, { recursive: true, force: true });
      removed.push(path.relative(out, p));
    } else if (isDir(p)) scrub(p);
  }
}
scrub(out);
if (removed.length) console.log("Removed private files:", removed.join(", "));

// Third-party notices: the license text of every package shipped in the server.
{
  const names = [];
  const nm = path.join(out, "node_modules");
  for (const e of fs.readdirSync(nm)) {
    if (e.startsWith("@")) for (const s of fs.readdirSync(path.join(nm, e))) names.push(`${e}/${s}`);
    else if (!e.startsWith(".")) names.push(e);
  }
  const parts = ["THIRD-PARTY NOTICES FOR MAILROOM\n(Electron's own notices are in LICENSE and LICENSES.chromium.html next to Mailroom.exe.)\n"];
  for (const n of names.sort()) {
    const dir = path.join(root, "node_modules", n);
    let pkg = {};
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    } catch {}
    const file = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => /^(licen[sc]e|copying)(\.|$)/i.test(f)) : undefined;
    const text = file ? fs.readFileSync(path.join(dir, file), "utf8").trim() : `License: ${pkg.license ?? "see package"}`;
    parts.push(`${"=".repeat(72)}\n${n}${pkg.version ? ` ${pkg.version}` : ""} (${pkg.license ?? "unknown"})\n${"=".repeat(72)}\n${text}\n`);
  }
  fs.writeFileSync(path.join(out, "THIRD-PARTY-NOTICES.txt"), parts.join("\n"));
  console.log(`Wrote notices for ${names.length} packages`);
}

// Last check: no secret assignments anywhere in the copied server.
const bad = [];
function scan(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (isDir(p)) scan(p);
    else if (/\.(js|json|txt|env|local|mjs|cjs|html)$/i.test(e.name) || !e.name.includes(".")) {
      const s = fs.readFileSync(p, "utf8");
      if (/(ADMIN_PASSWORD|APP_SECRET|COMPAT_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY)\s*=\s*\S{8,}/.test(s)) bad.push(path.relative(out, p));
    }
  }
}
scan(out);
if (bad.length) throw new Error("Possible secrets found, not packaging: " + bad.join(", "));

const size = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (isDir(path.join(d, e.name)) ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
console.log(`Server ready in ${out} (${(size(out) / 1e6).toFixed(1)} MB)`);
