import "server-only";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

/**
 * One SQLite file holds everything. node:sqlite ships with Node 22.5+,
 * so there is no native module to compile on Windows.
 */

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  fields TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'subscribed',
  source TEXT NOT NULL DEFAULT 'manual',
  unsub_token TEXT NOT NULL UNIQUE,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS list_members (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (list_id, contact_id)
);

CREATE TABLE IF NOT EXISTS contact_tags (
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  tag TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (contact_id, tag)
);

CREATE TABLE IF NOT EXISTS senders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  from_name TEXT NOT NULL,
  from_email TEXT NOT NULL,
  reply_to TEXT NOT NULL DEFAULT '',
  smtp_host TEXT NOT NULL,
  smtp_port INTEGER NOT NULL DEFAULT 465,
  smtp_secure INTEGER NOT NULL DEFAULT 1,
  smtp_user TEXT NOT NULL,
  smtp_pass_enc TEXT NOT NULL,
  imap_host TEXT NOT NULL DEFAULT '',
  imap_port INTEGER NOT NULL DEFAULT 993,
  imap_secure INTEGER NOT NULL DEFAULT 1,
  daily_limit INTEGER NOT NULL DEFAULT 400,
  per_minute INTEGER NOT NULL DEFAULT 5,
  active INTEGER NOT NULL DEFAULT 1,
  last_imap_check TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT 'simple',
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  preheader TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT 'simple',
  body TEXT NOT NULL DEFAULT '',
  sender_id INTEGER REFERENCES senders(id) ON DELETE SET NULL,
  audience TEXT NOT NULL DEFAULT '{"lists":[],"tags":[],"excludeTags":[]}',
  status TEXT NOT NULL DEFAULT 'draft',
  scheduled_at TEXT,
  track_opens INTEGER NOT NULL DEFAULT 1,
  track_clicks INTEGER NOT NULL DEFAULT 1,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sequences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'outreach',
  sender_id INTEGER REFERENCES senders(id) ON DELETE SET NULL,
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  trigger_value TEXT NOT NULL DEFAULT '',
  stop_on_reply INTEGER NOT NULL DEFAULT 1,
  track_opens INTEGER NOT NULL DEFAULT 0,
  track_clicks INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL DEFAULT 9,
  window_end INTEGER NOT NULL DEFAULT 17,
  send_days TEXT NOT NULL DEFAULT '1,2,3,4,5',
  active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sequence_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sequence_id INTEGER NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  delay_days INTEGER NOT NULL DEFAULT 0,
  delay_hours INTEGER NOT NULL DEFAULT 0,
  subject TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT 'text',
  body TEXT NOT NULL DEFAULT '',
  same_thread INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS enrollments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sequence_id INTEGER NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active',
  next_step INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT,
  thread_message_id TEXT,
  thread_subject TEXT,
  enrolled_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  UNIQUE (sequence_id, contact_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
  enrollment_id INTEGER REFERENCES enrollments(id) ON DELETE CASCADE,
  step_id INTEGER REFERENCES sequence_steps(id) ON DELETE SET NULL,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  sender_id INTEGER REFERENCES senders(id) ON DELETE SET NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT,
  text TEXT NOT NULL DEFAULT '',
  in_reply_to TEXT,
  message_id TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  scheduled_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  opened_at TEXT,
  open_count INTEGER NOT NULL DEFAULT 0,
  clicked_at TEXT,
  click_count INTEGER NOT NULL DEFAULT 0,
  replied_at TEXT,
  bounced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  sender_id INTEGER REFERENCES senders(id) ON DELETE SET NULL,
  from_email TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  rfc_message_id TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  label TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  draft TEXT NOT NULL DEFAULT '',
  ai_status TEXT NOT NULL DEFAULT 'pending',
  ai_error TEXT,
  status TEXT NOT NULL DEFAULT 'new'
);

CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  sender_id INTEGER REFERENCES senders(id) ON DELETE SET NULL,
  audience TEXT NOT NULL DEFAULT '{"lists":[],"tags":[],"excludeTags":[]}',
  daily_new_contacts INTEGER NOT NULL DEFAULT 20,
  run_every_hours INTEGER NOT NULL DEFAULT 24,
  status TEXT NOT NULL DEFAULT 'paused',
  last_run_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'running',
  summary TEXT NOT NULL DEFAULT '',
  log TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS agent_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'note',
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS domain_checks (
  domain TEXT PRIMARY KEY COLLATE NOCASE,
  result TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Mail in a sending account's inbox that isn't a reply to us: bounce notices, auto-replies and everything else.
CREATE TABLE IF NOT EXISTS other_mail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER REFERENCES senders(id) ON DELETE CASCADE,
  uid_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'other',
  from_email TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  detail TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  seen INTEGER NOT NULL DEFAULT 0
);

-- Addresses and domains Mailroom must never email (competitors, clients, people who asked by phone...).
CREATE TABLE IF NOT EXISTS blocklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  value TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Measured facts about a lead's website (speed, mobile, SSL...), so the AI can mention real problems.
CREATE TABLE IF NOT EXISTS site_checks (
  domain TEXT PRIMARY KEY,
  checked_at TEXT NOT NULL DEFAULT (datetime('now')),
  data TEXT NOT NULL DEFAULT '{}'
);

-- Review emails already posted to Telegram, and the chat message that shows them.
CREATE TABLE IF NOT EXISTS telegram_posts (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  chat_message_id INTEGER,
  posted_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_replies_status ON replies(status, received_at);
CREATE INDEX IF NOT EXISTS idx_messages_queue ON messages(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_messages_sender_sent ON messages(sender_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_messages_campaign ON messages(campaign_id);
CREATE INDEX IF NOT EXISTS idx_messages_contact ON messages(contact_id);
CREATE INDEX IF NOT EXISTS idx_messages_enrollment ON messages(enrollment_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_due ON enrollments(status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_events_contact ON events(contact_id);
CREATE INDEX IF NOT EXISTS idx_tags_tag ON contact_tags(tag);
`;

/** Columns added after the first release. Adds whatever an older database file is missing. */
const COLUMNS: [string, string, string][] = [
  ["messages", "meta", "TEXT NOT NULL DEFAULT '{}'"],
  ["messages", "review_note", "TEXT"],
  ["replies", "ai_attempts", "INTEGER NOT NULL DEFAULT 0"],
  ["sequences", "require_review", "INTEGER NOT NULL DEFAULT 0"],
  ["sequences", "agent_id", "INTEGER REFERENCES agents(id) ON DELETE SET NULL"],
  ["sequence_steps", "ai_personalize", "INTEGER NOT NULL DEFAULT 0"],
  ["sequence_steps", "ai_instructions", "TEXT NOT NULL DEFAULT ''"],
  ["campaigns", "agent_id", "INTEGER REFERENCES agents(id) ON DELETE SET NULL"],
  // 1.2.0
  ["sequences", "timezone", "TEXT NOT NULL DEFAULT ''"],
  ["sequence_steps", "subject_b", "TEXT NOT NULL DEFAULT ''"],
  ["sequence_steps", "ab_winner", "TEXT NOT NULL DEFAULT ''"],
  ["messages", "variant", "TEXT NOT NULL DEFAULT ''"],
  ["senders", "warmup", "INTEGER NOT NULL DEFAULT 0"],
  ["senders", "warmup_start", "INTEGER NOT NULL DEFAULT 10"],
  ["senders", "warmup_step", "INTEGER NOT NULL DEFAULT 5"],
  ["senders", "warmup_since", "TEXT"],
  ["senders", "save_sent", "INTEGER NOT NULL DEFAULT 1"],
  ["contacts", "email_check", "TEXT NOT NULL DEFAULT ''"],
  ["contacts", "email_checked_at", "TEXT"],
  // 1.3.0
  ["contacts", "stage", "TEXT NOT NULL DEFAULT ''"],
  ["contacts", "stage_at", "TEXT"],
  ["contacts", "deal_value", "REAL"],
  ["senders", "paused_reason", "TEXT NOT NULL DEFAULT ''"],
  // 1.4.0
  ["contacts", "alt_email", "TEXT NOT NULL DEFAULT ''"],
  ["contacts", "alt_checked_at", "TEXT"],
  ["contacts", "follow_up_at", "TEXT"],
];

function migrate(db: DatabaseSync) {
  const added = new Set<string>();
  for (const [table, col, def] of COLUMNS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
      added.add(`${table}.${col}`);
    }
  }
  // Deals board: place existing contacts by what already happened (replied, or emailed by a sequence).
  if (added.has("contacts.stage")) {
    db.exec(`UPDATE contacts SET stage = 'replied', stage_at = datetime('now') WHERE id IN (SELECT contact_id FROM replies WHERE contact_id IS NOT NULL)`);
    db.exec(`UPDATE contacts SET stage = 'contacted', stage_at = datetime('now') WHERE stage = '' AND id IN (
      SELECT contact_id FROM messages WHERE kind = 'sequence' AND status = 'sent' AND contact_id IS NOT NULL)`);
  }
}

const globalForDb = globalThis as unknown as { __mailroomDb?: DatabaseSync };

/** Where the database file lives. */
export function dbFile(): string {
  return process.env.DATABASE_PATH || path.join(/* turbopackIgnore: true */ process.cwd(), "data", "mailroom.db");
}

function open(): DatabaseSync {
  const file = dbFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function db(): DatabaseSync {
  if (!globalForDb.__mailroomDb) globalForDb.__mailroomDb = open();
  return globalForDb.__mailroomDb;
}

type Param = string | number | bigint | null | Uint8Array;

// node:sqlite returns null-prototype rows; copy them to plain objects so they can be passed to client components.
export function all<T = Record<string, unknown>>(sql: string, ...params: Param[]): T[] {
  return db().prepare(sql).all(...params).map((r) => ({ ...r })) as T[];
}

export function get<T = Record<string, unknown>>(sql: string, ...params: Param[]): T | undefined {
  const r = db().prepare(sql).get(...params);
  return r ? ({ ...r } as T) : undefined;
}

export function run(sql: string, ...params: Param[]) {
  const r = db().prepare(sql).run(...params);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
}

export function tx<T>(fn: () => T): T {
  const d = db();
  d.exec("BEGIN");
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}

export function getSetting(key: string, fallback = ""): string {
  const row = get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key);
  return row?.value ?? fallback;
}

export function setSetting(key: string, value: string) {
  run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}

/** SQLite datetime('now') format, UTC: "YYYY-MM-DD HH:MM:SS". */
export function sqlNow(d = new Date()): string {
  return d.toISOString().replace("T", " ").slice(0, 19);
}

export function sqlDate(d: Date): string {
  return sqlNow(d);
}

/** SQL timestamp for `hours` ago. */
export function hoursAgo(hours: number): string {
  return sqlNow(new Date(Date.now() - hours * 3600_000));
}

export function parseSqlDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  return new Date(s.replace(" ", "T") + "Z");
}
