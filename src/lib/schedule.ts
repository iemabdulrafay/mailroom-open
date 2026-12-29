/**
 * Sending windows ("Mon–Fri, 8 to 13") in a chosen time zone. An empty time zone means this computer's own clock,
 * which is how sequences worked before time zones existed.
 */

export type WindowSpec = { send_days: string; window_start: number; window_end: number; timezone?: string | null };

const partsCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", hourCycle: "h23" });
    partsCache.set(tz, f);
  }
  return f;
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function isValidTimezone(tz: string): boolean {
  if (!tz) return true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Weekday (0 = Sunday) and hour (0–23) of `d` in the time zone, or on this computer when the zone is empty. */
export function zoneParts(d: Date, tz?: string | null): { day: number; hour: number } {
  if (!tz || !isValidTimezone(tz)) return { day: d.getDay(), hour: d.getHours() };
  const parts = formatter(tz).formatToParts(d);
  const day = WEEKDAY[parts.find((p) => p.type === "weekday")?.value ?? ""] ?? d.getDay();
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? d.getHours()) % 24;
  return { day, hour };
}

// ---- Holidays: days when no sequence email goes out (people are away, and email sent then mostly gets deleted). ----

export type HolidayRules = { us: boolean; yearEnd: boolean; extra: string[] };
const holidayState = globalThis as unknown as { __mailroomHolidays?: () => HolidayRules };

/** Where the rules come from (the settings; see engine.ts). Without a source: US holidays and the year-end break. */
export function setHolidaySource(fn: () => HolidayRules) {
  holidayState.__mailroomHolidays = fn;
}

let rulesCache: { at: number; rules: HolidayRules } | null = null;
function rules(): HolidayRules {
  if (rulesCache && Date.now() - rulesCache.at < 30_000) return rulesCache.rules;
  const r = holidayState.__mailroomHolidays?.() ?? { us: true, yearEnd: true, extra: [] };
  rulesCache = { at: Date.now(), rules: r };
  return r;
}

const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** The n-th (1-based; -1 = last) given weekday (0 = Sunday) of a month. */
function nthWeekday(y: number, m: number, weekday: number, n: number): number {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return lastDay - ((last - weekday + 7) % 7);
}

/** A fixed-date holiday plus its weekday "observed" day when it falls on a weekend. */
function withObserved(y: number, m: number, d: number, name: string, out: Map<string, string>) {
  out.set(ymd(y, m, d), name);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (wd === 6 || wd === 0) {
    const t = new Date(Date.UTC(y, m - 1, d + (wd === 6 ? -1 : 1)));
    out.set(ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()), `${name} (observed)`);
  }
}

const yearCache = new Map<string, Map<string, string>>();

/** Holidays of one year under the given rules, as "YYYY-MM-DD" → name. */
export function holidaysOf(y: number, r: HolidayRules = rules()): Map<string, string> {
  const key = `${y}|${r.us}|${r.yearEnd}|${r.extra.join(",")}`;
  const hit = yearCache.get(key);
  if (hit) return hit;
  const out = new Map<string, string>();
  if (r.us) {
    withObserved(y, 1, 1, "New Year's Day", out);
    out.set(ymd(y, 5, nthWeekday(y, 5, 1, -1)), "Memorial Day");
    withObserved(y, 7, 4, "Independence Day", out);
    out.set(ymd(y, 9, nthWeekday(y, 9, 1, 1)), "Labor Day");
    const tg = nthWeekday(y, 11, 4, 4);
    out.set(ymd(y, 11, tg), "Thanksgiving");
    out.set(ymd(y, 11, tg + 1), "Day after Thanksgiving");
    out.set(ymd(y, 12, 24), "Christmas Eve");
    withObserved(y, 12, 25, "Christmas Day", out);
    out.set(ymd(y, 12, 31), "New Year's Eve");
    withObserved(y + 1, 1, 1, "New Year's Day", out); // its observed day can be Dec 31
  }
  if (r.yearEnd) {
    for (let d = 24; d <= 31; d++) if (!out.has(ymd(y, 12, d))) out.set(ymd(y, 12, d), "Year-end break");
    if (!out.has(ymd(y, 1, 1))) out.set(ymd(y, 1, 1), "Year-end break");
  }
  for (const e of r.extra) {
    const t = e.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) out.set(t, "Your day off");
    else if (/^\d{2}-\d{2}$/.test(t)) out.set(`${y}-${t}`, "Your day off");
  }
  // Only keep this year's dates (the next year's New Year is only there for its observed day).
  for (const k of [...out.keys()]) if (!k.startsWith(`${y}-`)) out.delete(k);
  yearCache.set(key, out);
  if (yearCache.size > 50) yearCache.delete(yearCache.keys().next().value!);
  return out;
}

const dateFmt = new Map<string, Intl.DateTimeFormat>();

/** "YYYY-MM-DD" of `d` in the time zone (this computer's when empty). */
export function zoneDate(d: Date, tz?: string | null): string {
  if (!tz || !isValidTimezone(tz)) return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());
  let f = dateFmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    dateFmt.set(tz, f);
  }
  return f.format(d);
}

/** The holiday's name when `d` (in the time zone) is a day off, else null. */
export function holidayOn(d: Date, tz?: string | null): string | null {
  const day = zoneDate(d, tz);
  return holidaysOf(Number(day.slice(0, 4))).get(day) ?? null;
}

/** The next days off from today, for Settings. */
export function upcomingHolidays(count = 6, tz?: string | null, from = new Date()): { date: string; name: string }[] {
  const today = zoneDate(from, tz);
  const y = Number(today.slice(0, 4));
  return [...holidaysOf(y), ...holidaysOf(y + 1)]
    .filter(([d]) => d >= today)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, count)
    .map(([date, name]) => ({ date, name }));
}

export function inSendWindow(w: WindowSpec, now = new Date()): boolean {
  const days = w.send_days.split(",").filter((x) => x.trim() !== "").map((x) => Number(x.trim()));
  const { day, hour } = zoneParts(now, w.timezone);
  return days.includes(day) && hour >= w.window_start && hour < w.window_end && !holidayOn(now, w.timezone);
}

/** The next moment the window is open: `from` itself when it is open now, null when the window never opens. */
export function nextSendWindow(w: WindowSpec, from = new Date()): Date | null {
  if (inSendWindow(w, from)) return from;
  // Quarter-hour steps also find windows in zones with :30 and :45 offsets (India, Nepal).
  const t = new Date(from);
  t.setUTCMinutes(Math.ceil((t.getUTCMinutes() + 1) / 15) * 15, 0, 0);
  // Up to 3 weeks ahead, which covers the year-end break.
  for (let i = 0; i < 4 * 24 * 21; i++) {
    if (inSendWindow(w, t)) return t;
    t.setTime(t.getTime() + 15 * 60_000);
  }
  return null;
}

/** All IANA time zones the runtime knows, for the picker. */
export function timezoneOptions(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf("timeZone");
  } catch {
    return ["UTC", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Asia/Karachi"];
  }
}

/** "Monday, January 4, 2027 at 7:00 PM" in this computer's time. A weekday alone can be mistaken for today. */
export function fullWhen(d: Date): string {
  const day = d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `${day} at ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

/** "America/Chicago (now 08:15)" style label, so people can check they picked the right zone. */
export function timezoneNow(tz: string, now = new Date()): string {
  try {
    return now.toLocaleTimeString("en-GB", { timeZone: tz || undefined, hour: "2-digit", minute: "2-digit", weekday: "short" });
  } catch {
    return "";
  }
}

export function computerTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}
