// electron-builder leaves top-level node_modules out of extraResources, so the server is copied here,
// after packing and before the installer is made.
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const from = path.join(__dirname, "..", "server-build");
  const to = path.join(context.appOutDir, "resources", "server");
  if (!fs.existsSync(path.join(from, "server.js"))) throw new Error("server-build is missing: run `npm run build:server` first");
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
  if (!fs.existsSync(path.join(to, "node_modules", "next"))) throw new Error("server node_modules were not copied");
  console.log("  • copied Mailroom server into", path.relative(process.cwd(), to));
  // The Claude connector, started by Claude with Mailroom.exe in plain-Node mode (see src/lib/mcp/connect.ts).
  const mcpFrom = path.join(__dirname, "..", "..", "mcp", "mailroom-mcp.mjs");
  const mcpTo = path.join(context.appOutDir, "resources", "mcp");
  fs.rmSync(mcpTo, { recursive: true, force: true });
  fs.mkdirSync(mcpTo, { recursive: true });
  fs.copyFileSync(mcpFrom, path.join(mcpTo, "mailroom-mcp.mjs"));
  console.log("  • copied the Claude connector into", path.relative(process.cwd(), mcpTo));
};
