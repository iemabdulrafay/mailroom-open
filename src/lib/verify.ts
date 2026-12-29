import "server-only";
import { promises as dns } from "node:dns";
import { get, run, sqlNow, hoursAgo } from "./db";

/**
 * Free address checks, without any outside service:
 *  - the address is well formed
 *  - its domain has a mail server (MX record, or an A record as the fallback mail servers use)
 *  - it is a shared role address (info@, sales@) or a throwaway-mail domain: shown as a warning only
 *
 * It cannot tell whether one particular mailbox exists: only sending (and a bounce) shows that.
 */

export type CheckResult = "ok" | "role" | "disposable" | "bad_syntax" | "typo" | "no_mail_server" | "unknown";

export const CHECK_LABEL: Record<CheckResult, string> = {
  ok: "Looks deliverable",
  role: "Shared address (info@, sales@…)",
  disposable: "Throwaway email service",
  bad_syntax: "Not a valid address",
  typo: "Looks like a typo",
  no_mail_server: "Domain can't receive email",
  unknown: "Couldn't check (try again later)",
};

/** Results that mean an email can't arrive; these addresses are skipped when sending. */
export const UNDELIVERABLE: CheckResult[] = ["bad_syntax", "typo", "no_mail_server"];

const ROLE = new Set([
  "admin", "administrator", "billing", "contact", "enquiries", "enquiry", "hello", "help", "hi", "info", "inquiries", "inquiry",
  "jobs", "careers", "mail", "marketing", "noreply", "no-reply", "donotreply", "do-not-reply", "office", "orders", "postmaster",
  "press", "reception", "sales", "service", "support", "team", "webmaster", "abuse", "hostmaster", "accounts", "booking", "bookings",
]);

const DISPOSABLE = new Set([
  "mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com", "trashmail.com",
  "getnada.com", "sharklasers.com", "dispostable.com", "maildrop.cc", "throwawaymail.com", "fakeinbox.com", "mintemail.com",
  "mohmal.com", "emailondeck.com", "tempinbox.com", "spamgourmet.com", "mailnesia.com", "burnermail.io",
]);

/** Big free-mail domains, and misspellings of them that people type (and directories copy). */
const COMMON = ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "aol.com", "live.com", "msn.com", "comcast.net", "att.net", "sbcglobal.net", "verizon.net", "me.com", "ymail.com", "protonmail.com", "proton.me", "mail.com", "email.com", "gmx.com", "zoho.com", "yandex.com", "mac.com", "rocketmail.com"];
const TYPO_TLD: Record<string, string> = { con: "com", cmo: "com", ocm: "com", vom: "com", xom: "com", comm: "com", co: "com", nte: "net", ner: "net" };

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** "gmial.com" → "gmail.com", "yahoo.con" → "yahoo.com". Null when the domain looks fine. */
export function typoFix(domain: string): string | null {
  const d = domain.toLowerCase();
  if (COMMON.includes(d)) return null;
  const dot = d.lastIndexOf(".");
  const name = d.slice(0, dot);
  const tld = d.slice(dot + 1);
  for (const c of COMMON) {
    const cName = c.slice(0, c.lastIndexOf("."));
    const cTld = c.slice(c.lastIndexOf(".") + 1);
    if (name === cName && TYPO_TLD[tld] === cTld && !(tld === "co" && cName !== "gmail" && cName !== "yahoo" && cName !== "hotmail")) return c;
    if (tld === cTld && name !== cName && cName.length >= 5 && editDistance(name, cName) === 1) return c;
  }
  return null;
}

const SYNTAX = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), ms))]);
}

let dnsOk: { ok: boolean; at: number } | null = null;
/** Whether DNS works at all right now (looks up well-known mail domains; remembered for a minute). */
export async function dnsWorks(): Promise<boolean> {
  if (dnsOk && Date.now() - dnsOk.at < 60_000) return dnsOk.ok;
  let ok = false;
  for (const d of ["gmail.com", "outlook.com"]) {
    try {
      if ((await withTimeout(dns.resolveMx(d), 5000)).length) {
        ok = true;
        break;
      }
    } catch {}
  }
  dnsOk = { ok, at: Date.now() };
  return ok;
}

/** Does the domain accept mail? Cached for 7 days (failures for 1 day, "couldn't check" not cached). */
export async function domainAcceptsMail(domain: string): Promise<{ result: "ok" | "no_mail_server" | "unknown"; detail: string }> {
  const d = domain.toLowerCase();
  const cached = get<{ result: string; detail: string; checked_at: string }>("SELECT result, detail, checked_at FROM domain_checks WHERE domain = ?", d);
  if (cached && cached.checked_at >= hoursAgo(cached.result === "ok" ? 24 * 7 : 24)) return { result: cached.result as "ok" | "no_mail_server", detail: cached.detail };
  let result: "ok" | "no_mail_server" | "unknown";
  let detail = "";
  try {
    const mx = (await withTimeout(dns.resolveMx(d), 6000)).filter((r) => r.exchange && r.exchange !== ".");
    if (mx.length) {
      result = "ok";
      detail = mx.sort((a, b) => a.priority - b.priority)[0].exchange;
    } else {
      result = "no_mail_server";
      detail = "Null MX: the domain says it takes no email";
    }
  } catch (e) {
    const code = (e as { code?: string }).code ?? "";
    if (code === "ENOTFOUND" || code === "ENODATA") {
      // No MX: mail servers then try the domain's own address (A/AAAA record).
      try {
        const a = await withTimeout(dns.resolve4(d), 6000).catch(() => withTimeout(dns.resolve6(d), 6000));
        result = a.length ? "ok" : "no_mail_server";
        detail = a.length ? "No MX record; mail goes to the domain's own address" : "No mail server";
      } catch (e2) {
        const c2 = (e2 as { code?: string }).code ?? "";
        result = c2 === "ENOTFOUND" || c2 === "ENODATA" ? "no_mail_server" : "unknown";
        detail = result === "no_mail_server" ? (code === "ENOTFOUND" ? "Domain does not exist" : "No mail server") : `DNS: ${c2 || "error"}`;
      }
    } else {
      result = "unknown";
      detail = `DNS: ${code || "error"}`;
    }
  }
  // "No such domain" can also mean this computer's internet or DNS is down. Only trust it when a well-known
  // domain still resolves; otherwise call it "couldn't check", so the email waits instead of being skipped.
  if (result === "no_mail_server" && !(await dnsWorks())) {
    result = "unknown";
    detail = "DNS isn't answering (no internet?)";
  }
  if (result !== "unknown") {
    run(
      "INSERT INTO domain_checks (domain, result, detail, checked_at) VALUES (?, ?, ?, ?) ON CONFLICT(domain) DO UPDATE SET result = excluded.result, detail = excluded.detail, checked_at = excluded.checked_at",
      d, result, detail, sqlNow(),
    );
  }
  return { result, detail };
}

export async function checkAddress(email: string): Promise<{ result: CheckResult; detail: string }> {
  const e = email.trim();
  if (!SYNTAX.test(e) || e.length > 254 || e.split("@")[0].length > 64) return { result: "bad_syntax", detail: "" };
  const [local, domain] = e.toLowerCase().split("@");
  const fix = typoFix(domain);
  if (fix) return { result: "typo", detail: `did you mean ${local}@${fix}?` };
  const dom = await domainAcceptsMail(domain);
  if (dom.result !== "ok") return { result: dom.result, detail: dom.detail };
  if (DISPOSABLE.has(domain)) return { result: "disposable", detail: domain };
  if (ROLE.has(local.replace(/[._-]?\d+$/, ""))) return { result: "role", detail: local + "@" };
  return { result: "ok", detail: dom.detail };
}

/** Checks a contact and stores the result on it. */
export async function checkContact(id: number): Promise<CheckResult | null> {
  const c = get<{ email: string }>("SELECT email FROM contacts WHERE id = ?", id);
  if (!c) return null;
  const r = await checkAddress(c.email);
  if (r.result !== "unknown") run("UPDATE contacts SET email_check = ?, email_checked_at = ? WHERE id = ?", r.result, sqlNow(), id);
  return r.result;
}
