// Mailroom desktop: starts the Mailroom server on this computer and shows it in its own window.
// Data lives in %APPDATA%\Mailroom Open (database, settings). Nothing is sent anywhere except the email
// and AI services the user sets up inside Mailroom.
const { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, powerSaveBlocker, shell, utilityProcess } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const http = require("node:http");

const APP_NAME = "Mailroom Open";
app.setName(APP_NAME);
app.setAppUserModelId("org.mailroom.open");

// MAILROOM_DATA_DIR lets tests use a separate data folder. Set before the single-instance lock, which is per data
// folder, so a test copy can run beside the real app.
if (process.env.MAILROOM_DATA_DIR) app.setPath("userData", process.env.MAILROOM_DATA_DIR);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const isPackaged = app.isPackaged;
// The Next.js server: packaged into resources/server, or built locally in ../.next/standalone.
const serverDir = isPackaged
  ? path.join(process.resourcesPath, "server")
  : path.join(__dirname, "server-build");
const iconPath = path.join(__dirname, "build", "icon.png");

const dataDir = app.getPath("userData");
const configFile = path.join(dataDir, "config.json");
const logFile = path.join(dataDir, "mailroom.log");

let win = null;
let tray = null;
let server = null;
let port = 0;
let launchKey = "";
let quitting = false;

function log(line) {
  try {
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${line}\n`);
  } catch {}
}

/** One secret per computer, made on first launch. It encrypts saved passwords and API keys. */
function loadConfig() {
  fs.mkdirSync(dataDir, { recursive: true });
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(configFile, "utf8"));
  } catch {}
  if (!cfg.appSecret || cfg.appSecret.length < 32) {
    cfg.appSecret = crypto.randomBytes(48).toString("base64url");
    cfg.createdAt = new Date().toISOString();
    fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  }
  return cfg;
}

function saveConfig(cfg) {
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

function freePort(start) {
  return new Promise((resolve, reject) => {
    const tryPort = (p) => {
      if (p > start + 50) return reject(new Error("No free port found"));
      const s = net.createServer();
      s.once("error", () => tryPort(p + 1));
      s.once("listening", () => s.close(() => resolve(p)));
      s.listen(p, "127.0.0.1");
    };
    tryPort(start);
  });
}

function waitForServer(p, ms) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get({ host: "127.0.0.1", port: p, path: "/login", timeout: 2000 }, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", retry);
      req.on("timeout", () => req.destroy());
    };
    const retry = () => (Date.now() > until ? reject(new Error("Mailroom did not start in time")) : setTimeout(check, 400));
    check();
  });
}

async function startServer(cfg) {
  port = await freePort(cfg.port || 47160);
  launchKey = crypto.randomBytes(32).toString("base64url");
  const env = {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    APP_SECRET: cfg.appSecret,
    DATABASE_PATH: path.join(dataDir, "mailroom.db"),
    MAILROOM_DESKTOP: "1",
    MAILROOM_VERSION: app.getVersion(),
    MAILROOM_DESKTOP_KEY: launchKey,
    NEXT_TELEMETRY_DISABLED: "1",
    // For the Claude connector: Claude starts mcp/mailroom-mcp.mjs with this exe in plain-Node mode.
    MAILROOM_EXE: process.execPath,
    MAILROOM_MCP_SCRIPT: path.join(process.resourcesPath, "mcp", "mailroom-mcp.mjs"),
  };
  // Keys from the user's own shell must not leak in: the desktop app uses keys saved in Settings.
  for (const k of ["APP_URL", "ADMIN_PASSWORD", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "COMPAT_API_KEY", "PAGESPEED_API_KEY", "TELEGRAM_BOT_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE"]) delete env[k];

  log(`starting server on 127.0.0.1:${port} from ${serverDir}`);
  server = utilityProcess.fork(path.join(serverDir, "server.js"), [], {
    cwd: serverDir,
    env,
    stdio: "pipe",
    serviceName: "Mailroom server",
  });
  server.stdout?.on("data", (d) => log(String(d).trimEnd()));
  server.stderr?.on("data", (d) => log("ERR " + String(d).trimEnd()));
  server.on("exit", (code) => {
    log(`server exited with code ${code}`);
    server = null;
    if (!quitting) {
      dialog.showErrorBox(APP_NAME, `Mailroom stopped unexpectedly (code ${code}).\n\nDetails are in:\n${logFile}`);
      app.quit();
    }
  });
  await waitForServer(port, 180_000); // a first start on a slow PC can take well over a minute
  log("server ready");
}

function loadingPage() {
  const html = `<!doctype html><html><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:Segoe UI,system-ui,sans-serif;background:#fafafa;color:#3f3f46">
  <div style="text-align:center"><div style="width:56px;height:56px;margin:0 auto 16px;border-radius:14px;background:#4f46e5"></div>
  <div style="font-size:18px;font-weight:600">Starting Mailroom…</div><div style="font-size:13px;color:#71717a;margin-top:6px">This takes a few seconds.</div></div></body></html>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: APP_NAME,
    icon: iconPath,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#fafafa",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  win.once("ready-to-show", () => win.show());
  win.on("focus", markSeen);
  win.loadURL(loadingPage());

  // Links to other sites open in the normal browser, never inside Mailroom.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !isOwn(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (isOwn(url) || url.startsWith("data:")) return;
    e.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  // Closing the window keeps Mailroom running in the tray, so scheduled emails still go out.
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    const cfg = loadConfig();
    if (!cfg.trayTipShown && tray) {
      tray.displayBalloon?.({
        title: "Mailroom is still running",
        content: "It keeps sending scheduled emails and checking replies. Right-click the tray icon to quit.",
      });
      cfg.trayTipShown = true;
      saveConfig(cfg);
    }
  });
}

/** True for addresses served by Mailroom itself (the server may name itself localhost or 127.0.0.1). */
function isOwn(url) {
  return url.startsWith(`http://127.0.0.1:${port}`) || url.startsWith(`http://localhost:${port}`);
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Opening the window counts as having seen the new replies. */
function markSeen() {
  if (!poll.unseenReplies) return;
  poll.unseenReplies = 0;
  updateTray({ review: poll.lastReview || 0 });
}

function startsWithWindows() {
  return app.getLoginItemSettings().openAtLogin;
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: "Open the app", click: showWindow },
    { type: "separator" },
    {
      label: "Start with Windows",
      type: "checkbox",
      checked: startsWithWindows(),
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked, args: ["--hidden"] });
        tray.setContextMenu(buildTrayMenu());
      },
    },
    { label: "Open data folder", click: () => shell.openPath(dataDir) },
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]);
}

let trayIcon = null;
let trayIconDot = null;
let overlayDot = null;

/** Returns a copy of a small icon with a red dot (white rim) in the bottom-right corner. Bitmaps are BGRA on Windows. */
function withDot(img) {
  const { width, height } = img.getSize();
  const buf = Buffer.from(img.toBitmap());
  if (buf.length !== width * height * 4) return img;
  const bgra = process.platform === "win32";
  const r = width * 0.24;
  const cx = width - r - 0.5;
  const cy = height - r - 0.5;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d > r + 1) continue;
      const i = (y * width + x) * 4;
      const [R, G, B] = d <= r ? [0xdc, 0x26, 0x26] : [0xff, 0xff, 0xff];
      buf[i + (bgra ? 2 : 0)] = R;
      buf[i + 1] = G;
      buf[i + (bgra ? 0 : 2)] = B;
      buf[i + 3] = 255;
    }
  return nativeImage.createFromBitmap(buf, { width, height });
}

function createTray() {
  trayIcon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  try {
    trayIconDot = withDot(trayIcon);
    const empty = nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4), { width: 16, height: 16 });
    overlayDot = withDot(empty);
  } catch (e) {
    log("tray dot unavailable: " + e.message);
  }
  tray = new Tray(trayIcon);
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(buildTrayMenu());
  tray.on("click", showWindow);
}

// ---- Status from the server: tray count, notifications, morning reminder, keep awake while sending ----

let poll = { timer: null, lastReview: null, lastReviewNote: 0, unseenReplies: 0, blocker: null, busy: false };

function fetchStatus(afterReplyId) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ afterReplyId });
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/desktop/status",
        method: "POST",
        timeout: 10_000,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "x-mailroom-key": launchKey },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          if (res.statusCode !== 200) return reject(new Error(`status ${res.statusCode}`));
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(body);
  });
}

function openPage(pathname) {
  showWindow();
  if (win && port) win.loadURL(`http://127.0.0.1:${port}${pathname}`);
}

function notify(title, body, pathname) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: iconPath, silent: false });
  n.on("click", () => openPage(pathname));
  n.show();
}

const LABEL = { interested: "interested", question: "has a question", not_now: "not now", not_interested: "not interested", unsubscribe: "unsubscribe", wrong_person: "wrong person" };

function updateTray(st) {
  if (!tray) return;
  const parts = [];
  if (st.review) parts.push(`${st.review} waiting in Review`);
  if (st.followUps) parts.push(`${st.followUps} follow-up${st.followUps === 1 ? "" : "s"} due`);
  if (poll.unseenReplies) parts.push(`${poll.unseenReplies} new repl${poll.unseenReplies === 1 ? "y" : "ies"}`);
  if (poll.blocker !== null) parts.push("sending: keeping the computer awake");
  tray.setToolTip(parts.length ? `${APP_NAME}: ${parts.join(", ")}` : APP_NAME);
  const attention = st.review > 0 || poll.unseenReplies > 0;
  if (trayIconDot) tray.setImage(attention ? trayIconDot : trayIcon);
  if (win && overlayDot) win.setOverlayIcon(attention ? overlayDot : null, attention ? parts.join(", ") : "");
}

function keepAwake(on) {
  if (on && poll.blocker === null) {
    poll.blocker = powerSaveBlocker.start("prevent-app-suspension");
    log("keeping the computer awake while sending");
  } else if (!on && poll.blocker !== null) {
    powerSaveBlocker.stop(poll.blocker);
    poll.blocker = null;
    log("sending window over: the computer may sleep again");
  }
}

async function checkStatus() {
  if (poll.busy || !port) return;
  poll.busy = true;
  try {
    const cfg = loadConfig();
    const after = typeof cfg.lastReplyId === "number" ? cfg.lastReplyId : null;
    const st = await fetchStatus(after);
    if (cfg.lastReplyId !== st.maxReplyId) {
      cfg.lastReplyId = st.maxReplyId;
      saveConfig(cfg);
    }
    const focused = win && win.isVisible() && win.isFocused();
    if (st.newReplies > 0 && !focused) poll.unseenReplies += st.newReplies;
    if (st.notify) {
      if (st.newReplies === 1 && st.replies[0]) {
        const r = st.replies[0];
        const who = r.company || r.from;
        notify(`Reply from ${who}${LABEL[r.label] ? ` (${LABEL[r.label]})` : ""}`, r.summary || r.subject || r.from, "/inbox");
      } else if (st.newReplies > 1) {
        notify(`${st.newReplies} new replies`, st.replies.map((r) => r.company || r.from).join(", "), "/inbox");
      }
      if (st.remind) {
        const at = st.nextWindowAt ? new Date(st.nextWindowAt) : null;
        const when = at && at > new Date() ? ` before sending starts ${at.toDateString() === new Date().toDateString() ? "" : `on ${at.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })} `}at ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "";
        const parts = [];
        if (st.review) parts.push(`${st.review} email${st.review === 1 ? " is" : "s are"} waiting for your OK${when}`);
        if (st.followUps) parts.push(`${st.followUps} follow-up${st.followUps === 1 ? " is" : "s are"} due`);
        notify("Morning check", parts.join(". ") + ".", st.review ? "/review" : "/deals");
      } else if (poll.lastReview !== null && st.review > poll.lastReview && Date.now() - poll.lastReviewNote > 20 * 60_000) {
        poll.lastReviewNote = Date.now();
        notify("Emails waiting in Review", `${st.review} email${st.review === 1 ? " needs" : "s need"} your OK before ${st.review === 1 ? "it goes" : "they go"} out.`, "/review");
      }
    }
    poll.lastReview = st.review;
    keepAwake(st.keepAwake && st.sendingSoon);
    updateTray(st);
  } catch (e) {
    log("status check failed: " + e.message);
  } finally {
    poll.busy = false;
  }
}

function startStatusPolling() {
  setTimeout(checkStatus, 10_000);
  poll.timer = setInterval(checkStatus, 60_000);
}

app.on("second-instance", showWindow);

app.on("before-quit", () => {
  quitting = true;
  if (poll.timer) clearInterval(poll.timer);
  keepAwake(false);
  if (server) {
    try {
      server.kill();
    } catch {}
  }
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const cfg = loadConfig();
  const hidden = process.argv.includes("--hidden");
  createTray();
  createWindow();
  if (hidden) win.hide();
  try {
    await startServer(cfg);
    if (cfg.port !== port) {
      cfg.port = port;
      saveConfig(cfg);
    }
    await win.loadURL(`http://127.0.0.1:${port}/desktop-login?k=${encodeURIComponent(launchKey)}`);
    startStatusPolling();
  } catch (e) {
    log("start failed: " + (e && e.stack ? e.stack : e));
    dialog.showErrorBox(APP_NAME, `Mailroom could not start.\n\n${e.message}\n\nDetails are in:\n${logFile}`);
    quitting = true;
    app.quit();
  }
});

app.on("window-all-closed", (e) => {
  // Stay in the tray.
  e.preventDefault?.();
});
