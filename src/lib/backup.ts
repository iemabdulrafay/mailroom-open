import "server-only";
import fs from "node:fs";
import path from "node:path";
import { db, dbFile, getSetting, parseSqlDate, setSetting, sqlNow } from "./db";

/**
 * Daily copies of the database. VACUUM INTO writes a clean, consistent copy while Mailroom keeps running.
 * Saved passwords inside are encrypted with this computer's key (config.json in the app folder), so a copy
 * restores contacts, emails and history anywhere, but passwords only together with that file.
 */

export const BACKUP_KEEP_DEFAULT = 14;
const NAME = /^mailroom-\d{4}-\d{2}-\d{2}-\d{6}\.db$/;

export function defaultBackupDir(): string {
  return path.join(/* turbopackIgnore: true */ path.dirname(dbFile()), "backups");
}

export function backupDir(): string {
  return getSetting("backup_dir").trim() || defaultBackupDir();
}

export function backupsOn(): boolean {
  return getSetting("backup_off") !== "1";
}

export function backupKeep(): number {
  const n = Number(getSetting("backup_keep"));
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : BACKUP_KEEP_DEFAULT;
}

export function listBackups(): { name: string; file: string; size: number; at: Date }[] {
  const dir = backupDir();
  let names: string[] = [];
  try {
    names = fs.readdirSync(/* turbopackIgnore: true */ dir).filter((n) => NAME.test(n));
  } catch {
    return [];
  }
  return names
    .map((name) => {
      const file = path.join(/* turbopackIgnore: true */ dir, name);
      const st = fs.statSync(/* turbopackIgnore: true */ file);
      return { name, file, size: st.size, at: st.mtime };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Makes a backup now and removes the oldest beyond the "keep" count. Returns the new file's path. */
export function backupNow(): string {
  const dir = backupDir();
  fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15); // YYYYMMDD-HHMMSS
  const name = `mailroom-${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}-${stamp.slice(9, 15)}.db`;
  const file = path.join(/* turbopackIgnore: true */ dir, name);
  if (path.resolve(/* turbopackIgnore: true */ file) === path.resolve(/* turbopackIgnore: true */ dbFile())) throw new Error("The backup folder can't be the database itself");
  try {
    fs.rmSync(/* turbopackIgnore: true */ file, { force: true });
    db().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    setSetting("last_backup_at", sqlNow());
    setSetting("last_backup_error", "");
  } catch (e) {
    setSetting("last_backup_error", String((e as Error).message ?? e).slice(0, 300));
    throw e;
  }
  for (const old of listBackups().slice(backupKeep())) fs.rmSync(/* turbopackIgnore: true */ old.file, { force: true });
  return file;
}

/** Called from the worker: one backup a day while it is switched on. */
export function dailyBackup() {
  if (!backupsOn()) return;
  const last = parseSqlDate(getSetting("last_backup_at"));
  if (last && Date.now() - last.getTime() < 23 * 3600_000) return;
  try {
    backupNow();
  } catch (e) {
    console.error("[mailroom] backup failed", e);
  }
}
