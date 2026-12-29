# Mailroom

Email campaigns and outreach on your own computer: contacts and lists, newsletters, follow-up sequences and
automations. It sends through your own Gmail or any SMTP mailbox. AI is optional, and what it writes waits for your approval.

Free software under the [AGPL-3.0](LICENSE). Offered as it is: support is not promised.

## Screenshots

All contacts and messages shown are made up.

![Dashboard: what is waiting and whether email is sending](docs/screenshots/dashboard.jpg)

![Review: every email waits for your approval](docs/screenshots/review.jpg)

![Inbox: replies with a label, summary and draft answer](docs/screenshots/inbox.jpg)

## What it does

| Area | What you get |
| --- | --- |
| Contacts | Add, search, filter by list/tag/status, bulk actions, CSV import with column matching, CSV export, custom fields |
| Campaigns | Pick lists/tags (and tags to leave out), write in Simple/HTML/plain text with live preview, send a test, send now or schedule, pause/resume/cancel, results (sent, opens, clicks per link, unsubscribes, bounces) |
| Sequences | Multi-step emails with waits in days/hours, follow-ups in the same Gmail thread ("Re: …"), sending only on chosen days and hours, stop automatically when the person replies |
| Automations | Same engine, started by: joining a list, getting a tag, or signing up through a website form |
| Sending | Several accounts, per-account daily and per-minute caps, rotation across accounts, retries, hard-bounce detection, global pause |
| Inbox checks | Every 5 min each account's inbox is read over IMAP to detect replies (stops sequences) and bounce notices (suppresses the contact) |
| Compliance | Unsubscribe link and footer address on every marketing email, one-click `List-Unsubscribe` headers (needed by Gmail/Yahoo bulk-sender rules), unsubscribed/bounced contacts are never emailed again |
| Signup forms | Copy-paste HTML form or JSON endpoint (`/api/subscribe`) with a spam trap and optional form key |
| AI writer | "Write with AI" in every email editor: write from a brief, improve, shorten, friendlier, more formal, subject ideas, undo |
| AI personalisation | Tick "AI personalises this email" on a sequence step: each contact gets their own version (from their details and, for the first email, their website) |
| Review queue | Everything AI writes, and every email of a sequence set to "hold for my approval", waits in **Review**. Edit, approve, approve all, reject or ask the AI to rewrite. A follow-up's waiting days start when the email before it has really been sent |
| Inbox | Replies are saved from IMAP; AI labels them (interested, question, not now, not interested, asked to stop, out of office, wrong person), writes a one-line summary and a draft answer. You edit and click Send. "Asked to stop" replies are unsubscribed automatically; out-of-office replies let the sequence carry on |
| Agents | Give an agent a goal, an audience and a daily limit. Each run it checks results, writes or adjusts its own sequences, picks contacts to enrol, drafts reply answers and leaves you notes and questions. It cannot send: its emails go through Review, its campaigns stay drafts |

## Run it

You need Node.js 24 or newer.

```powershell
npm install
```

```powershell
Copy-Item .env.example .env.local
```

Set `ADMIN_PASSWORD` and `APP_SECRET` in `.env.local`, then:

```powershell
npm run dev
```

Open http://localhost:3160 and sign in with `ADMIN_PASSWORD` from `.env.local` (change it to anything you like).

`.env.local` settings:

- `ADMIN_PASSWORD`: login password.
- `APP_SECRET`: signs the login cookie and encrypts saved mailbox passwords. Keep it secret. If you change it, re-enter every mailbox password.
- `APP_URL`: the public address of Mailroom (see below).
- `DATABASE_PATH` (optional): defaults to `data/mailroom.db`. Back this one file up.

## Turn on AI

AI is optional; everything else works without it. Choose Claude or OpenAI in **Settings → AI** and give Mailroom a key:

- **Claude:** run `ant auth login` in a terminal on this computer (browser sign-in, no key to copy), then tick
  "I signed in with ant auth login" in Settings → AI. Or put `ANTHROPIC_API_KEY=...` in `.env.local`
  (an API key from the Claude Console).
  ```
  ant auth login   # or set ANTHROPIC_API_KEY
  ```
  If Claude Code tells you its own `/login` is expiring or has ended, run `/login` there first, before `ant auth login`.
- **OpenAI:** paste an API key in Settings → AI.

Keys can be pasted in **Settings → AI** (stored encrypted with `APP_SECRET`, never shown again) or put in `.env.local`
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `COMPAT_API_KEY`); a key in `.env.local` wins. Never paste keys into a chat.
Then click **Test AI connection** and fill in **About your business**: it is the only source of facts the AI may use about you.
Without it the AI writes `[placeholders]` instead of inventing anything.

### Free and open-source AI

Pick **Free / open source** as the provider, then choose a service:

| Service | Cost | Where | What you need |
| --- | --- | --- | --- |
| Ollama | Free | Your computer | Install from ollama.com, then `ollama pull qwen2.5:7b` (or `qwen2.5:3b` on a slower PC) |
| LM Studio | Free | Your computer | Install from lmstudio.ai, download a model, start its local server |
| Groq / OpenRouter / Google Gemini | Free tier with limits | Online | A free key in `.env.local` as `COMPAT_API_KEY` |
| Other | Depends | Anywhere | Any server with an OpenAI-style `/v1/chat/completions` endpoint |

After choosing a service, click **Save**: Mailroom lists the models it finds there, so you can pick one. Then **Test AI connection**.

Free and small models are less reliable, so Mailroom adds a safety net for this provider: it removes hidden
"thinking" text, digs JSON out of chatty answers, checks it, asks again up to 3 times, falls back to simpler JSON modes
a service doesn't support, accepts tool calls written as plain text, and stops retrying a reply after 3 failures.
If a personalised email still fails, the plain template goes to Review instead.

What to expect:
- Reading replies and quick rewrites work with small models. Better emails and reliable agents need bigger ones.
- Agents need a model that supports tools (Ollama: qwen2.5, qwen3 or llama3.1).
- Local models are slow on a laptop without a graphics card (often 10–60 seconds per email) and need free memory
  (about 4 GB for a 3B model, 8 GB for a 7–8B model). Close other programs if it times out.
- Ollama's default context window can be small for agent runs. If agents lose track, set the Windows environment
  variable `OLLAMA_CONTEXT_LENGTH=8192` and restart Ollama.
- Local models keep everything on your computer. With free online services, read their terms: some free tiers may
  use what you send to improve their models.

Default models: `claude-opus-5-5` and `gpt-5.1` (change them in Settings). Claude requests have Anthropic's server-side
refusal fallback switched on, so a request the main model declines is retried on a fallback model.

Costs are paid to the AI provider per use (see their pricing page). Each personalised email, reply read and "Write with AI"
click is one request; an agent run makes several, so it costs the most. Start agents at one run a day with a modest daily
contact limit, and watch your provider's usage page for the first week. Turning AI off in Settings stops all AI calls.

How agents are built: they run inside Mailroom as a tool loop (the agent can only use Mailroom's own tools: read stats, list
contacts in its audience, write its sequences, enrol up to its daily limit, draft reply answers, add notes). That keeps them
working with either provider and keeps your data on your machine apart from what is sent to the AI.

## Connect Gmail

1. In your Google account turn on 2-Step Verification.
2. Create an App Password at https://myaccount.google.com/apppasswords.
3. In Mailroom → Sending accounts → click **Gmail**, enter your name, address and the App Password, save, then **Test connection**.

Gmail allows about 500 emails per 24 hours on a free account and 2,000 on Google Workspace. Mailroom's default limits stay below that
(400 / 1,500). Add more accounts to send more. Campaigns set to "Rotate" spread across all of them.

## Before sending to real people

- **Public address (optional).** While Mailroom is only reachable on this computer it works in **reply mode**: emails say
  "reply with the word unsubscribe" instead of showing a link, a mailto `List-Unsubscribe` header is added, replies such as
  "unsubscribe", "stop", "remove me" or "no" opt the contact out (no AI needed), and open/click tracking is skipped so no
  broken links go out. To turn on one-click unsubscribe links, tracking and signup forms, make Mailroom reachable online
  (a small server with `npm run build && npm start` behind HTTPS, or a tunnel such as Cloudflare Tunnel) and enter the
  `https://…` address in Settings → Public address (or `APP_URL` in `.env.local`). The PC or server must be on for
  scheduled emails to go out.
- **Your domain's DNS.** For a custom domain on Google Workspace, set up SPF, DKIM (Admin console → Gmail → Authenticate email)
  and a DMARC record. Without them, mail lands in spam.
- **Footer address.** Settings → enter your business name and postal address (required by CAN-SPAM, expected under UK PECR / GDPR).
- **Consent.** Only email people who agreed to hear from you, or business contacts you have a legitimate reason to contact,
  and honour opt-outs. Mailroom handles the opt-out side automatically.
- Warm up new accounts: start with 20–50 emails a day and raise the limit over a few weeks.

## Try it without emailing anyone

```powershell
npm run dev:smtp
```

This starts a fake mail server on port 2525 that saves every email to `data/dev-inbox/` (and rejects `bounce@example.com` as a test
bounce). Add a sending account with server `localhost`, port `2525`, SSL off, any username and password.

## How sending works

A worker inside the app runs every 15 seconds: it starts scheduled campaigns, queues due sequence steps (only inside each
sequence's sending days and hours), and sends queued emails while each account stays under its limits. The **Outbox** shows
everything queued, sent, failed or skipped, with retry and "don't send" buttons. Set `MAILROOM_WORKER=off` to disable the worker.

Open tracking is approximate: Apple Mail preloads images (inflating opens) and some apps block them. Plain-text emails are
never open-tracked, which suits outreach.

## Windows desktop app

`desktop/` wraps Mailroom in an Electron app with a Windows installer, for people who just want to double-click it.

- **What it does:** starts the Mailroom server on `127.0.0.1` (first free port from 47160), opens it in its own window and
  signs that window in with a key that changes every launch (no password). Closing the window keeps Mailroom running in
  the tray so scheduled emails still go out; the tray menu has *Start with Windows*, *Open data folder* and *Quit*.
- **Data:** `%APPDATA%\Mailroom Open` (database, `config.json` with the per-computer `APP_SECRET`, `mailroom.log`).
  The uninstaller keeps this folder. `.env.local` is not used by the desktop app; keys go in Settings → AI.
- **Build the installer** (in `desktop/`):
  ```
  npm install
  npm run dist      # builds the standalone server into server-build/, then dist/Mailroom-Open-Setup-<version>.exe
  ```
  `scripts/prepare-server.mjs` builds Next.js with `MAILROOM_STANDALONE=1` (output `standalone`, folder `next-desktop/`,
  so it never clashes with `npm run dev`), copies it to `server-build/`, replaces Turbopack's absolute links with real
  copies, writes `THIRD-PARTY-NOTICES.txt`, and refuses to package if it finds `.env` files, databases or secret
  assignments. `scripts/after-pack.js` copies `server-build/` into the app (electron-builder drops top-level
  `node_modules` from extraResources). If downloads from GitHub are slow, set
  `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`.
- **Version:** bump `version` in `desktop/package.json`; the installer name follows it.
- **Not code-signed:** Windows SmartScreen shows "Windows protected your PC" until the installer is signed with a
  code-signing certificate (set `CSC_LINK` / `CSC_KEY_PASSWORD` for electron-builder).
- **Test without touching real data:** set the environment variable `MAILROOM_DATA_DIR` to a test folder before starting `Mailroom Open.exe`.

## Licence

Copyright (c) 2026 Hextara. [AGPL-3.0](LICENSE). If you share a changed version, or run one as a service for other
people, you must publish your source under the same licence.

You are responsible for the emails you send. Do not use Mailroom for spam.
