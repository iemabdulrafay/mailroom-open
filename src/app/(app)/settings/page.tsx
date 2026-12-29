import { all, getSetting } from "@/lib/db";
import { baseUrl, workerStatus } from "@/lib/engine";
import {
  rotateSignupKey, saveDefaultTimezone, savePublicUrl, saveSettings, saveTunnelSettings, setPaused,
  startTunnelAction, stopTunnelAction, runBackupNow, saveBackupSettings, saveDesktopPrefs, saveSendingRules, saveTelegram, connectTelegram, disconnectTelegram,
  saveClaudeAccess, newClaudeKey, connectClaudeDesktop } from "@/lib/actions/system";
import { computerTimezone, timezoneNow, timezoneOptions, upcomingHolidays } from "@/lib/schedule";
import { outreachGap } from "@/lib/engine";
import { APP_VERSION } from "@/lib/version";
import { DEFAULT_GATE_PORT, findCloudflared, tunnelStatus } from "@/lib/tunnel";
import { saveAiSettings, saveBackupAi, testAi, testBackupAi } from "@/lib/actions/ai";
import { aiConfig, aiReady, backupConfig, backupInUse, DEFAULT_CLAUDE_MODEL, DEFAULT_OPENAI_MODEL, providerName } from "@/lib/ai/provider";
import { compatModels } from "@/lib/ai/compat";
import { CompatFields } from "@/components/compat-fields";
import { btn, Card, Field, Input, inputCls, Notice, PageHeader, when } from "@/components/ui";
import { Flash } from "@/components/flash";
import { backupKeep, backupsOn, defaultBackupDir, listBackups } from "@/lib/backup";
import { telegramState } from "@/lib/telegram";
import { claudeCodeCommand, claudeDesktopAccounts, connectorCommand, mcpEnabled, mcpFile } from "@/lib/mcp/connect";
import { mcpRights, TOOLS } from "@/lib/mcp/tools";
import { apiKey as apiKeyValue, isDesktop, isLocalAddress, keySource, publicUrlSetting } from "@/lib/runtime";

export const metadata = { title: "Settings" };

const PROFILE_EXAMPLE = [
  "Who we are: [agency name], a small web agency in [city].",
  "What we offer: [service], from [price].",
  "Free offer: [e.g. 15-minute website audit].",
  "Sign off as: [your name], [agency name]",
].join("\n");

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const paused = getSetting("paused") === "1";
  const key = getSetting("signup_key");
  const lists = all<{ id: number; name: string }>("SELECT id, name FROM lists ORDER BY name");
  const url = baseUrl();
  const isLocal = isLocalAddress(url);
  const desktop = isDesktop();
  const w = workerStatus();
  const ai = aiConfig();
  const aiOk = aiReady();
  const keys = { claude: keySource("ANTHROPIC_API_KEY") || (process.env.ANTHROPIC_AUTH_TOKEN ? "env" : ""), openai: keySource("OPENAI_API_KEY"), compat: keySource("COMPAT_API_KEY") };
  // Asks the chosen free / open-source service which models it has (3 s timeout; empty if it's not running).
  const models = ai.provider === "compat" && ai.compatBaseUrl ? await compatModels(ai.compatBaseUrl) : [];
  const backup = { preset: getSetting("ai_backup_preset", "groq"), baseUrl: getSetting("ai_backup_base_url"), model: getSetting("ai_backup_model"), on: getSetting("ai_backup_enabled", "1") === "1" };
  const backupKey = keySource("BACKUP_API_KEY");
  const backupModels = backup.baseUrl ? await compatModels(backup.baseUrl, apiKeyValue("BACKUP_API_KEY")) : [];
  const backupReady = backupConfig();
  const exampleList = lists[0]?.id ?? 1;
  const zones = timezoneOptions();
  const here = computerTimezone();
  const defaultTz = getSetting("default_timezone");
  const tunnel = tunnelStatus();
  const cloudflared = findCloudflared();
  const tunnelMode = getSetting("tunnel_mode") === "token" ? "token" : "quick";
  const tokenSaved = !!getSetting("tunnel_token");
  const backups = listBackups();
  const tgs = telegramState();
  const mcpOn = mcpEnabled();
  const mcpCan = mcpRights();
  const claudeAccounts = claudeDesktopAccounts();
  const mcpInDesktop = claudeAccounts.some((a) => a.exists) && claudeAccounts.filter((a) => a.exists).every((a) => a.hasMailroom);
  const mcpManual = JSON.stringify({ mcpServers: { "mailroom-open": connectorCommand() } }, null, 2);
  const mcpFileError = getSetting("mcp_file_error");
  const codeFresh = tgs.codeFresh;
  const gap = outreachGap();
  const holidays = upcomingHolidays(5, getSetting("default_timezone"));
  const backupError = getSetting("last_backup_error");
  const reminder = getSetting("review_reminder", "auto");
  const embed = `<form action="${url}/api/subscribe" method="post">
  <input type="hidden" name="list" value="${exampleList}">
  <input type="hidden" name="redirect" value="https://yoursite.com/thanks">${key ? `\n  <input type="hidden" name="key" value="${key}">` : ""}
  <input type="text" name="website" style="display:none" tabindex="-1" autocomplete="off">
  <input type="text" name="first_name" placeholder="First name">
  <input type="email" name="email" placeholder="Email" required>
  <button type="submit">Subscribe</button>
</form>`;

  return (
    <>
      <PageHeader title="Settings" />
      <Flash ok={sp.ok} err={sp.err} />
      <div className="space-y-6">
        <Card title="Sending">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="text-sm text-zinc-600">
              {paused ? "All sending is paused. Emails wait in the queue until you resume." : "Sending is on. The worker checks the queue every 15 seconds and inboxes every 5 minutes."}
              <br />
              <span className="text-xs text-zinc-500">Worker {w.running ? "running" : "not running"}{w.lastError ? ` · last error: ${w.lastError}` : ""}</span>
            </p>
            <form action={setPaused.bind(null, !paused)}>
              <button className={paused ? btn.primary : btn.danger}>{paused ? "Resume sending" : "Pause all sending"}</button>
            </form>
          </div>
          <form id="sending" action={saveSendingRules} className="mt-4 space-y-3 border-t border-zinc-100 pt-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span>Gap between sequence emails from one mailbox:</span>
              <Input name="gap_min" type="number" min={0} max={180} defaultValue={gap.min} className={inputCls + " w-20"} aria-label="Shortest gap in minutes" />
              <span>to</span>
              <Input name="gap_max" type="number" min={0} max={180} defaultValue={gap.max} className={inputCls + " w-20"} aria-label="Longest gap in minutes" />
              <span>minutes (a random gap each time; 0 to 0 = no gap)</span>
            </div>
            <p className="text-xs text-zinc-500">
              Approved emails then go out one by one inside the sending window instead of all at once, which looks like a person writing and
              lands in the inbox more often. 30 emails at 3 to 8 minutes apart take about 3 hours.
            </p>
            <div className="space-y-1.5">
              <p>No sequence emails on these days (in each sequence&apos;s own time zone):</p>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="holiday_us" defaultChecked={getSetting("holiday_us", "1") === "1"} /> US holidays (New Year, Memorial Day, July 4,
                Labor Day, Thanksgiving and the day after, Christmas Eve, Christmas, New Year&apos;s Eve)
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="holiday_year_end" defaultChecked={getSetting("holiday_year_end", "1") === "1"} /> The whole year-end break,
                December 24 to January 1
              </label>
              <Field label="Your own days off" hint="Dates separated by commas: 2026-12-26 for one day, or 07-03 for every year.">
                <Input name="holiday_extra" defaultValue={getSetting("holiday_extra")} placeholder="2027-02-15, 07-03" />
              </Field>
              {holidays.length > 0 && (
                <p className="text-xs text-zinc-500">
                  Next days off: {holidays.map((h) => `${h.date} ${h.name}`).join(" · ")}
                </p>
              )}
            </div>
            <button className={btn.primary}>Save sending rules</button>
          </form>
        </Card>

        <div id="ai" />
        <Card title="AI">
          <form action={saveAiSettings} className="space-y-4">
            <div className={"rounded-lg px-3 py-2 text-sm " + (aiOk.ok ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900")}>
              {aiOk.ok
                ? `Ready: using ${ai.provider === "openai" ? `OpenAI (${ai.openaiModel})` : ai.provider === "compat" ? `${providerName()} (${ai.compatModel})` : `Claude (${ai.claudeModel})`}.`
                : aiOk.reason}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="ai_enabled" defaultChecked={ai.enabled} /> Use AI (writing, personalising, reading replies, agents)
            </label>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Provider">
                <select name="ai_provider" defaultValue={ai.provider} className={inputCls}>
                  <option value="claude">Claude (Anthropic){keys.claude ? "" : " – no key yet"}</option>
                  <option value="openai">OpenAI{keys.openai ? "" : " – no key yet"}</option>
                  <option value="compat">Free / open source (Ollama, LM Studio, Groq…)</option>
                </select>
              </Field>
              <Field label="Claude model" hint={`Empty = ${DEFAULT_CLAUDE_MODEL}`}>
                <Input name="ai_claude_model" defaultValue={getSetting("ai_claude_model")} placeholder={DEFAULT_CLAUDE_MODEL} />
              </Field>
              <Field label="OpenAI model" hint={`Empty = ${DEFAULT_OPENAI_MODEL}`}>
                <Input name="ai_openai_model" defaultValue={getSetting("ai_openai_model")} placeholder={DEFAULT_OPENAI_MODEL} />
              </Field>
            </div>
            <CompatFields
              preset={ai.compatPreset}
              baseUrl={ai.compatBaseUrl}
              model={ai.compatModel}
              models={models}
              modelsFrom={ai.compatBaseUrl}
              keySource={keys.compat}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <KeyField name="ANTHROPIC_API_KEY" label="Claude (Anthropic) API key" source={keys.claude} help="From console.anthropic.com → API keys." />
              <KeyField name="OPENAI_API_KEY" label="OpenAI API key" source={keys.openai} help="From platform.openai.com → API keys." />
            </div>
            <p className="text-xs text-zinc-500">
              Keys are saved encrypted on this computer and never shown again. Only the chosen provider is used. Empty boxes keep the saved key.
            </p>
            {!desktop && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="ai_claude_profile" defaultChecked={getSetting("ai_claude_profile") === "1"} /> I signed in with <code>ant auth login</code> on this computer instead of using a Claude key
              </label>
            )}
            <Field label="About your business" hint="The only facts the AI may use about you: who you are, what you offer, prices, proof, how you sign off. Without this it writes [placeholders] instead of making things up.">
              <textarea name="ai_profile" rows={6} defaultValue={getSetting("ai_profile")} className={inputCls} placeholder={PROFILE_EXAMPLE} />
            </Field>
            <div className="flex gap-2">
              <button className={btn.primary}>Save</button>
              <button formAction={testAi} className={btn.secondary}>Test AI connection</button>
            </div>
          </form>
        </Card>

        <div id="ai-backup" />
        <Card title="Backup AI (when the main one runs out)">
          <form action={saveBackupAi} className="space-y-4">
            <p className="text-sm text-zinc-600">
              Free AI plans allow only a few requests a day. With a backup, Mailroom switches to it by itself when the main AI says its limit is
              reached, and goes back to the main one later. A free Groq or OpenRouter key works well next to Gemini.
            </p>
            <div className={"rounded-lg px-3 py-2 text-sm " + (backupReady ? "bg-emerald-50 text-emerald-800" : "bg-zinc-50 text-zinc-600")}>
              {backupReady
                ? `Ready: ${backupReady.model}.${backupInUse() ? " In use right now, because the main AI reached its limit." : " Used only when the main AI reaches its limit."}`
                : backup.baseUrl
                  ? "Not ready: choose a model and paste the key for this service."
                  : "No backup AI yet."}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="ai_backup_enabled" defaultChecked={backup.on} /> Use the backup when the main AI reaches its limit
            </label>
            <CompatFields
              preset={backup.preset}
              baseUrl={backup.baseUrl}
              model={backup.model}
              models={backupModels}
              modelsFrom={backup.baseUrl}
              keySource={backupKey}
              prefix="ai_backup"
              keyName="BACKUP_API_KEY"
              title="Backup service"
              switchProvider={false}
            />
            {backupKey === "app" && (
              <label className="flex items-center gap-2 text-xs text-zinc-600">
                <input type="checkbox" name="clear_key_BACKUP_API_KEY" /> Remove the saved backup key
              </label>
            )}
            <div className="flex gap-2">
              <button className={btn.primary}>Save</button>
              <button formAction={testBackupAi} className={btn.secondary}>Test backup AI</button>
            </div>
          </form>
        </Card>

        <div id="footer" />
        <Card title="Email footer & opt-out">
          <form action={saveSettings} className="space-y-4">
            <Field label="Business name and postal address" hint="Shown at the bottom of campaigns and automations. Anti-spam laws (CAN-SPAM, UK PECR) expect a real address.">
              <Input name="footer_address" defaultValue={getSetting("footer_address")} placeholder="Your Business LLC · 123 Main St · Austin, TX 78701 · USA" />
            </Field>
            <Field label="Opt-out line for outreach emails" hint="Added to the bottom of plain-text outreach emails. Leave empty for none (not recommended).">
              <Input
                name="outreach_optout"
                defaultValue={getSetting("outreach_optout", 'P.S. Not the right fit? Just reply "no" and I won\'t email you again.')}
              />
            </Field>
            <button className={btn.primary}>Save</button>
          </form>
        </Card>

        <Card title="Time zone">
          <form id="timezone" action={saveDefaultTimezone} className="space-y-3">
            <Field
              label="Default time zone for new sequences"
              hint={`Agents and new sequences use this for their sending hours. Each sequence can have its own in its settings. ${defaultTz ? `It's ${timezoneNow(defaultTz)} there now.` : ""}`}
            >
              <select name="default_timezone" defaultValue={defaultTz} className={inputCls}>
                <option value="">This computer{here ? ` (${here})` : ""}</option>
                {zones.map((z) => <option key={z} value={z}>{z}</option>)}
              </select>
            </Field>
            <p className="text-xs text-zinc-500">Tip: emailing businesses in Dallas? Choose America/Chicago and set sending hours 8 to 13 on the sequence.</p>
            <button className={btn.primary}>Save time zone</button>
          </form>
        </Card>

        <Card title="Public link (optional)">
          <div id="public-link" className="space-y-4 text-sm">
            <p className="text-zinc-600">
              Makes open and click tracking and one-click unsubscribe work without a server, through a free Cloudflare Tunnel.
              Only those links are reachable from the internet: the rest of Mailroom stays private to this computer.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span>
                Status:{" "}
                <strong>
                  {tunnel.status === "on" ? `On: ${tunnel.url}` : tunnel.status === "starting" ? "Connecting…" : tunnel.status === "error" ? `Problem: ${tunnel.error}` : "Off"}
                </strong>
              </span>
              {tunnel.status === "on" || tunnel.status === "starting" ? (
                <form action={stopTunnelAction}><button className={btn.secondary}>Stop</button></form>
              ) : (
                <form action={startTunnelAction}><button className={btn.primary} disabled={!cloudflared}>Start public link</button></form>
              )}
            </div>
            {!cloudflared && (
              <Notice tone="warn">
                Cloudflare&apos;s free <strong>cloudflared</strong> program is needed. Install it once: open PowerShell and run{" "}
                <code className="rounded bg-white px-1">winget install --id Cloudflare.cloudflared</code>, then restart Mailroom.
                Or download it from Cloudflare&apos;s website and enter where you saved it below.
              </Notice>
            )}
            <form action={saveTunnelSettings} className="space-y-3 rounded-lg border border-zinc-200 p-3">
              <div className="space-y-2">
                <label className="flex items-start gap-2">
                  <input type="radio" name="tunnel_mode" value="quick" defaultChecked={tunnelMode === "quick"} className="mt-1" />
                  <span><strong>Quick link</strong> (no account): a free trycloudflare.com address. It changes every time it starts, so tracking and unsubscribe links in emails sent before a restart stop working. Good for trying it out.</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="radio" name="tunnel_mode" value="token" defaultChecked={tunnelMode === "token"} className="mt-1" />
                  <span><strong>Your own domain</strong> (recommended): a Cloudflare Tunnel on your domain, e.g. mail.yourdomain.com. The address never changes.</span>
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Hostname (own domain)" hint="e.g. mail.yourdomain.com">
                  <Input name="tunnel_hostname" defaultValue={getSetting("tunnel_hostname")} placeholder="mail.yourdomain.com" />
                </Field>
                <Field label="Tunnel token (own domain)" hint={tokenSaved ? "A token is saved (encrypted). Paste a new one to replace it." : "From Cloudflare: Zero Trust → Networks → Tunnels → your tunnel."}>
                  <input name="tunnel_token" type="password" autoComplete="off" className={inputCls} placeholder={tokenSaved ? "•••••••• (saved)" : "Paste token here"} />
                </Field>
                <Field label="Gate port (own domain)" hint={`In Cloudflare, set the hostname's service to http://localhost:${getSetting("tunnel_gate_port") || DEFAULT_GATE_PORT}`}>
                  <Input name="tunnel_gate_port" type="number" defaultValue={getSetting("tunnel_gate_port") || String(DEFAULT_GATE_PORT)} />
                </Field>
                <Field label="cloudflared location (optional)" hint={cloudflared ? `Found: ${cloudflared}` : "Leave empty to look in the usual places."}>
                  <Input name="cloudflared_path" defaultValue={getSetting("cloudflared_path")} placeholder="C:\\Program Files (x86)\\cloudflared\\cloudflared.exe" />
                </Field>
              </div>
              {tokenSaved && <label className="flex items-center gap-2 text-xs text-zinc-600"><input type="checkbox" name="clear_tunnel_token" /> Remove the saved token</label>}
              <label className="flex items-center gap-2"><input type="checkbox" name="tunnel_auto" defaultChecked={getSetting("tunnel_auto") === "1"} /> Start the public link whenever Mailroom starts</label>
              <button className={btn.secondary}>Save public link settings</button>
            </form>
            {tunnel.log.length > 0 && (
              <details>
                <summary className="cursor-pointer text-xs text-zinc-500">Connection log</summary>
                <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-zinc-900 p-3 text-xs text-zinc-100">{tunnel.log.join("\n")}</pre>
              </details>
            )}
          </div>
        </Card>

        <Card title="About">
          <p className="text-sm">This is Mailroom {APP_VERSION}. It is free software under the AGPL-3.0 licence. <a href="https://github.com/iemabdulrafay/mailroom-open" target="_blank" rel="noreferrer" className="font-semibold text-indigo-700 hover:underline">Get the source code</a>.</p>
        </Card>

        <div id="desktop" />
        <Card title="Desktop app">
          <form action={saveDesktopPrefs} className="space-y-3 text-sm">
            {!desktop && <p className="text-xs text-amber-700">These work in the Mailroom Windows app. In a browser they are saved but do nothing.</p>}
            <label className="flex items-start gap-2">
              <input type="checkbox" name="desktop_notify" defaultChecked={getSetting("desktop_notify") !== "0"} className="mt-1" />
              <span>
                Windows notifications when someone replies or emails are waiting in Review. The tray icon shows the count too.
              </span>
            </label>
            <div className="space-y-1">
              <p>Morning reminder to check Review</p>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5">
                  <input type="radio" name="review_reminder" value="auto" defaultChecked={reminder === "auto"} /> 1 hour before the first sending window opens
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="radio" name="review_reminder" value="time" defaultChecked={/^\d/.test(reminder)} /> at
                </label>
                <input type="time" name="reminder_time" defaultValue={/^\d/.test(reminder) ? reminder : "08:00"} className={inputCls + " w-32"} aria-label="Reminder time" />
                <label className="flex items-center gap-1.5">
                  <input type="radio" name="review_reminder" value="off" defaultChecked={reminder === "off"} /> off
                </label>
              </div>
              <p className="text-xs text-zinc-500">Only when something is waiting in Review. A set time uses this computer&apos;s clock.</p>
            </div>
            <label className="flex items-start gap-2">
              <input type="checkbox" name="desktop_keep_awake" defaultChecked={getSetting("desktop_keep_awake") !== "0"} className="mt-1" />
              <span>
                Keep this computer from going to sleep while emails are being sent (only during sending windows; the screen can still turn off).
                Closing the lid may still put a laptop to sleep, depending on Windows&apos; power settings.
              </span>
            </label>
            <button className={btn.primary}>Save</button>
          </form>
        </Card>

        <div id="claude" />
        <Card title="Use Mailroom from Claude">
          <div className="space-y-3 text-sm">
            <p className="text-zinc-600">
              Ask Claude things like &quot;What&apos;s waiting for me?&quot;, &quot;Make email 18 shorter&quot;, &quot;Who replied this week?&quot; or
              &quot;Never email acme.com&quot;. Claude uses Mailroom through a small connector on this computer ({TOOLS.length} tools), so
              Mailroom has to be running. Claude reads your leads&apos; data to do this; passwords and API keys are never shared.
            </p>
            {mcpFileError && <p className="text-red-700">Couldn&apos;t write the connection file: {mcpFileError}</p>}
            <form action={saveClaudeAccess} className="space-y-2">
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" name="mcp_on" defaultChecked={mcpOn} /> Let Claude on this computer use Mailroom
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="mcp_can_approve" defaultChecked={mcpCan.approve} /> Claude may approve emails in Review (only after
                you say yes in the chat)
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="mcp_can_send_replies" defaultChecked={mcpCan.sendReplies} /> Claude may send answers to replies
                (only after you say yes in the chat)
              </label>
              <button className={btn.primary}>Save</button>
            </form>
            {mcpOn && (
              <div className="space-y-3 rounded-lg border border-zinc-200 p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-medium">Claude desktop app:</span>
                  {mcpInDesktop ? (
                    <span className="text-emerald-700">connected ✓ (restart Claude if it doesn&apos;t show the Mailroom tools)</span>
                  ) : (
                    <form action={connectClaudeDesktop}>
                      <button className={btn.secondary}>Add Mailroom to the Claude desktop app</button>
                    </form>
                  )}
                </div>
                {claudeAccounts.filter((a) => a.exists).length > 1 && (
                  <ul className="space-y-0.5 text-xs">
                    {claudeAccounts
                      .filter((a) => a.exists)
                      .map((a) => (
                        <li key={a.file}>
                          {a.name}: {a.hasMailroom ? <span className="text-emerald-700">connected ✓</span> : <span className="text-amber-700">not yet</span>}
                        </li>
                      ))}
                  </ul>
                )}
                <p className="text-xs text-zinc-500">
                  This adds a &quot;mailroom&quot; entry to the config file of every Claude account on this computer (if you use more than one) and
                  keeps a copy of each old file. Then quit Claude fully (tray icon → Quit) and open it again.
                </p>
                <details>
                  <summary className="cursor-pointer font-medium">Claude Code (terminal) or doing it by hand</summary>
                  <div className="mt-2 space-y-2">
                    <p>Claude Code: run this once in a terminal.</p>
                    <textarea readOnly rows={3} className={`${inputCls} font-mono text-xs`} defaultValue={claudeCodeCommand()} />
                    <p>Claude desktop by hand: add this to %APPDATA%\Claude\claude_desktop_config.json (merge it with what is there).</p>
                    <textarea readOnly rows={12} className={`${inputCls} font-mono text-xs`} defaultValue={mcpManual} />
                    <p className="text-xs text-zinc-500">Connection file (keep it private): {mcpFile()}</p>
                  </div>
                </details>
                <form action={newClaudeKey}>
                  <button className="text-xs text-red-700 underline">Make a new key (if the connection file was shared by mistake)</button>
                </form>
              </div>
            )}
          </div>
        </Card>

        <div id="telegram" />
        <Card title="Approve from your phone (Telegram)">
          <div className="space-y-3 text-sm">
            <p className="text-zinc-600">
              Emails waiting in Review are sent to your Telegram with Approve and Reject buttons, and new replies show up there too. This
              computer has to be on with Mailroom running. The email text passes through Telegram to reach your phone.
            </p>
            {tgs.error && <p className="text-red-700">Last problem: {tgs.error}</p>}
            {tgs.chatId ? (
              <div className="flex flex-wrap items-center gap-3 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">
                <span>
                  Connected to {tgs.chatName || "your Telegram"} through @{tgs.bot}.
                </span>
                <form action={disconnectTelegram} className="ml-auto">
                  <button className={btn.secondary}>Disconnect</button>
                </form>
              </div>
            ) : tgs.hasToken ? (
              <div className="space-y-2 rounded-lg border border-zinc-200 p-3">
                <p>
                  Bot <b>@{tgs.bot}</b> is saved. Now connect your phone:
                </p>
                {codeFresh ? (
                  <>
                    <p>
                      On your phone, open{" "}
                      <a href={`https://t.me/${tgs.bot}?start=${tgs.code}`} target="_blank" rel="noreferrer" className="font-medium text-indigo-700 underline">
                        t.me/{tgs.bot}
                      </a>{" "}
                      and press Start, or send it this code: <b className="font-mono text-base">{tgs.code}</b>
                    </p>
                    <p className="text-xs text-zinc-500">The code works for 30 minutes. This page shows &quot;Connected&quot; within a few seconds after (reload it).</p>
                  </>
                ) : (
                  <form action={connectTelegram}>
                    <button className={btn.primary}>Connect my phone</button>
                  </form>
                )}
              </div>
            ) : (
              <ol className="list-decimal space-y-1 pl-5 text-zinc-700">
                <li>In Telegram, open <b>@BotFather</b>, send <code>/newbot</code> and pick a name. It gives you a token.</li>
                <li>Paste the token below and save. Only you should have it.</li>
                <li>Click &quot;Connect my phone&quot; and send the bot the code it shows.</li>
              </ol>
            )}
            <form action={saveTelegram} className="space-y-2">
              <Field label={tgs.hasToken ? "Bot token (saved; paste a new one to replace it)" : "Bot token from @BotFather"}>
                <Input name="telegram_token" type="password" autoComplete="off" placeholder={tgs.hasToken ? "••••••••" : "123456789:AA…"} />
              </Field>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="telegram_review" defaultChecked={tgs.sendReview} /> Send emails waiting in Review
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="telegram_replies" defaultChecked={tgs.sendReplies} /> Tell me about new replies
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="telegram_alerts" defaultChecked={tgs.sendAlerts} /> Tell me when sending stops (account paused, sign-in problem), with a Resume button
              </label>
              <div className="flex flex-wrap gap-2">
                <button className={btn.primary}>Save</button>
              </div>
            </form>
            {tgs.hasToken && (
              <form action={disconnectTelegram}>
                <input type="hidden" name="forget" value="1" />
                <button className="text-xs text-red-700 underline">Remove the bot token</button>
              </form>
            )}
          </div>
        </Card>

        <div id="backups" />
        <Card title="Backups">
          <div className="space-y-3 text-sm">
            <p className="text-zinc-600">
              {backupsOn() ? "A copy of the database is made once a day while Mailroom runs." : "Daily backups are off."}{" "}
              {backups[0] ? `Last: ${when(backups[0].at.toISOString())}.` : "No backup yet."}
              {backupError && <span className="text-red-700"> Last attempt failed: {backupError}</span>}
            </p>
            <form action={saveBackupSettings} className="space-y-3">
              <label className="flex items-center gap-2">
                <input type="checkbox" name="backup_on" defaultChecked={backupsOn()} /> Back up every day
              </label>
              <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
                <Field label="Folder" hint={`Empty = ${defaultBackupDir()}. A USB drive or a synced folder (OneDrive, Google Drive) protects against a broken laptop.`}>
                  <Input name="backup_dir" defaultValue={getSetting("backup_dir")} placeholder={defaultBackupDir()} />
                </Field>
                <Field label="Keep">
                  <Input name="backup_keep" type="number" min={1} max={365} defaultValue={backupKeep()} />
                </Field>
              </div>
              <button className={btn.primary}>Save</button>
            </form>
            <form action={runBackupNow}>
              <button className={btn.secondary}>Back up now</button>
            </form>
            {backups.length > 0 && (
              <ul className="space-y-0.5 text-xs text-zinc-600">
                {backups.slice(0, 5).map((b) => (
                  <li key={b.name}>
                    {b.name} · {(b.size / 1024 / 1024).toFixed(1)} MB
                  </li>
                ))}
                {backups.length > 5 && <li className="text-zinc-400">and {backups.length - 5} older</li>}
              </ul>
            )}
            <p className="text-xs text-zinc-500">
              To restore: quit Mailroom, then copy a backup over mailroom.db in the app&apos;s data folder. Saved email passwords inside a backup only
              work together with this computer&apos;s config.json from the same folder, so keep a copy of that file somewhere safe as well.
            </p>
          </div>
        </Card>

        <Card title="Public address (optional)">
          <form action={savePublicUrl} className="space-y-3">
            <p className="text-sm">Links in emails use: <code className="rounded bg-zinc-100 px-1.5 py-0.5">{url}</code></p>
            {isLocal ? (
              <Notice tone="info">
                Mailroom is only reachable on this computer, so it works in <strong>reply mode</strong>: emails say &ldquo;reply
                &lsquo;unsubscribe&rsquo; to stop these emails&rdquo; and Mailroom removes people who do (it checks the inbox of each
                sending account). Open and click tracking are switched off, so no broken links go out. To turn tracking and one-click
                unsubscribe links on, make Mailroom reachable online (for example with Cloudflare Tunnel) and enter that https address here.
              </Notice>
            ) : (
              <Notice tone="ok">Links in emails point to this address. Tracking and one-click unsubscribe links are on.</Notice>
            )}
            <Field label="Public https address" hint="Leave empty to use reply mode.">
              <Input name="public_url" defaultValue={publicUrlSetting()} placeholder="https://mail.yourdomain.com" />
            </Field>
            <button className={btn.primary}>Save address</button>
          </form>
        </Card>

        <Card title="Signup form for your website">
          <div id="forms" className="space-y-3 text-sm">
            <p className="text-zinc-600">
              Paste this into any website. New signups go to the chosen list (change the <code>list</code> value: {lists.map((l) => `${l.id} = ${l.name}`).join(", ") || "create a list first"})
              and start any automation set to &quot;Someone signs up on a form&quot;.
            </p>
            <pre className="overflow-auto rounded-lg bg-zinc-900 p-4 text-xs text-zinc-100">{embed}</pre>
            <p className="text-zinc-600">
              JavaScript sites can POST JSON to <code>{url}/api/subscribe</code> with <code>email</code>, <code>first_name</code>, <code>list</code>, <code>tags</code>.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-zinc-600">Form key {key ? "is on (forms must send it)" : "is off (any site can post to the form)"}.</span>
              <form action={rotateSignupKey.bind(null, true)}><button className={btn.secondary}>{key ? "Make a new key" : "Require a key"}</button></form>
              {key && <form action={rotateSignupKey.bind(null, false)}><button className={btn.ghost}>Turn off</button></form>}
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}

function KeyField({ name, label, source, help }: { name: string; label: string; source: string; help: string }) {
  const hint =
    source === "env"
      ? "Set in .env.local (that one is used)."
      : source === "app"
        ? "A key is saved. Paste a new one to replace it."
        : help;
  return (
    <Field label={label} hint={hint}>
      <input name={`key_${name}`} type="password" autoComplete="off" className={inputCls} placeholder={source ? "•••••••• (saved)" : "Paste key here"} />
      {source === "app" && (
        <label className="mt-1 flex items-center gap-2 text-xs text-zinc-600">
          <input type="checkbox" name={`clear_key_${name}`} /> Remove the saved key
        </label>
      )}
    </Field>
  );
}
