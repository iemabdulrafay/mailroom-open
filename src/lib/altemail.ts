import "server-only";
import { get, run, sqlNow } from "./db";
import { logEvent, parseFields, type Contact } from "./contacts";
import { contactSite } from "./sitecheck";
import { checkAddress, UNDELIVERABLE } from "./verify";
import { blockedBy } from "./blocklist";

/**
 * After a bounce: looks on the company's own website (home, contact and about pages) for another address to
 * reach them, such as office@ or the owner's own. Only suggests it; the user decides whether to switch.
 */

const JUNK = /(example\.|sentry|wixpress|domain\.com|email\.com|yourdomain|yoursite|godaddy|squarespace|wordpress|schema\.org|\.(png|jpe?g|gif|webp|svg)$)/i;
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/** Cloudflare hides addresses on many small-business sites as data-cfemail="hex"; this reads them back. */
function cfDecode(hex: string): string {
  try {
    const key = parseInt(hex.slice(0, 2), 16);
    let out = "";
    for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
    return out;
  } catch {
    return "";
  }
}

async function page(url: string): Promise<string> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (compatible; MailroomResearch/1.0)" } });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) return "";
    return (await res.text()).slice(0, 500_000);
  } catch {
    return "";
  }
}

export function emailsIn(html: string): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(/mailto:([^"'?>\s]+)/gi)) found.add(decodeURIComponent(m[1]).toLowerCase());
  for (const m of html.matchAll(/data-cfemail=["']([0-9a-f]+)["']/gi)) {
    const e = cfDecode(m[1]).toLowerCase();
    if (e.includes("@")) found.add(e);
  }
  const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&#64;|&commat;/g, "@");
  for (const m of text.matchAll(EMAIL)) found.add(m[0].toLowerCase());
  return [...found].map((e) => e.replace(/[.,;:]+$/, "")).filter((e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) && !JUNK.test(e));
}

export async function findAltEmail(contactId: number): Promise<string> {
  const c = get<Contact>("SELECT * FROM contacts WHERE id = ?", contactId);
  if (!c) return "";
  run("UPDATE contacts SET alt_checked_at = ? WHERE id = ?", sqlNow(), contactId);
  const site = contactSite(c.email, parseFields(c));
  if (!site) return "";
  const domain = site.replace(/^https?:\/\//i, "").replace(/^www\./, "").replace(/\/.*$/, "").toLowerCase();
  const home = (await page(`https://${domain}`)) || (await page(`https://www.${domain}`)) || (await page(`http://${domain}`));
  if (!home) return "";
  const pages = [home];
  const links = new Set<string>();
  for (const m of home.matchAll(/<a[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]{0,80}?)<\/a>/gi)) {
    if (!/contact|about|team|quote|estimate/i.test(`${m[1]} ${m[2]}`)) continue;
    try {
      const u = new URL(m[1], `https://${domain}`);
      if (u.hostname.replace(/^www\./, "") === domain) links.add(u.href);
    } catch {
      /* skip */
    }
    if (links.size >= 3) break;
  }
  if (!links.size) links.add(`https://${domain}/contact`);
  for (const u of links) pages.push(await page(u));

  const bounced = c.email.toLowerCase();
  const candidates = [...new Set(pages.flatMap(emailsIn))].filter((e) => e !== bounced && !blockedBy(e));
  // Addresses at the company's own domain first, then others listed on its site (many small firms use Gmail).
  candidates.sort((a, b) => Number(b.endsWith(`@${domain}`)) - Number(a.endsWith(`@${domain}`)));
  for (const e of candidates.slice(0, 5)) {
    if (get("SELECT 1 FROM contacts WHERE email = ? AND id <> ?", e, contactId)) continue;
    const chk = await checkAddress(e);
    if (UNDELIVERABLE.includes(chk.result)) continue;
    run("UPDATE contacts SET alt_email = ? WHERE id = ?", e, contactId);
    logEvent("alt_email", contactId, null, `Found ${e} on ${domain} after the bounce`);
    return e;
  }
  return "";
}

/** Worker: one bounced contact at a time that hasn't been looked at yet. */
export async function findAltForBounced() {
  const c = get<{ id: number }>("SELECT id FROM contacts WHERE status = 'bounced' AND alt_checked_at IS NULL ORDER BY updated_at DESC LIMIT 1");
  if (c) await findAltEmail(c.id);
}
