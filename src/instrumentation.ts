export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Tell the Claude connector where this Mailroom is (new port each launch), if Claude access is on.
    const { writeMcpFile } = await import("./lib/mcp/connect");
    writeMcpFile();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.MAILROOM_WORKER !== "off") {
    const { startWorker } = await import("./lib/engine");
    startWorker();
    const { autoStartTunnel } = await import("./lib/tunnel");
    autoStartTunnel();
  }
}
