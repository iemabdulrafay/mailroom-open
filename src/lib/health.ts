import "server-only";
import { promises as dns } from "node:dns";

/**
 * Checks the DNS records that decide whether mail from a domain is trusted: SPF (who may send), DKIM (signature)
 * and DMARC (what to do with mail that fails). DNS lookups only; nothing is sent.
 */
export type Level = "good" | "warn" | "bad";
export type HealthItem = { key: "spf" | "dkim" | "dmarc"; level: Level; title: string; detail: string };
export type DomainHealth = { domain: string; items: HealthItem[]; checkedAt: number };

// The DKIM selector names mail providers use, so we can find the record without knowing it in advance.
const SELECTORS = [
  "hostingermail-a", "hostingermail-b", "hostingermail-c", "google", "selector1", "selector2", "zmail", "zoho",
  "default", "dkim", "mail", "k1", "k2", "s1", "s2", "smtp", "mxvault", "protonmail", "fm1", "everlytickey1",
];

/** What each provider's SPF record must include. */
const PROVIDER_SPF: { host: RegExp; include: string; name: string }[] = [
  { host: /hostinger/i, include: "_spf.mail.hostinger.com", name: "Hostinger" },
  { host: /gmail|google/i, include: "_spf.google.com", name: "Google" },
  { host: /zoho/i, include: "zoho", name: "Zoho" },
  { host: /office365|outlook/i, include: "spf.protection.outlook.com", name: "Microsoft 365" },
];

const cache = new Map<string, DomainHealth>();

async function txt(name: string): Promise<string[]> {
  try {
    const r = await Promise.race([
      dns.resolveTxt(name),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
    ]);
    return r.map((parts) => parts.join(""));
  } catch {
    return [];
  }
}

export function clearHealthCache() {
  cache.clear();
}

export async function domainHealth(domain: string, smtpHost: string): Promise<DomainHealth> {
  const key = `${domain.toLowerCase()}|${smtpHost.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.checkedAt < 3600_000) return hit;
  const items: HealthItem[] = [];

  // SPF
  const spf = (await txt(domain)).filter((t) => /^v=spf1\b/i.test(t.trim()));
  const provider = PROVIDER_SPF.find((p) => p.host.test(smtpHost));
  if (!spf.length) {
    items.push({ key: "spf", level: "bad", title: "SPF missing", detail: `No SPF record on ${domain}. Add the one your email provider gives you in your domain's DNS settings.` });
  } else if (spf.length > 1) {
    items.push({ key: "spf", level: "bad", title: "Two SPF records", detail: "A domain must have exactly one SPF record; with two, receivers treat SPF as broken. Merge them into one." });
  } else if (provider && !spf[0].toLowerCase().includes(provider.include)) {
    items.push({ key: "spf", level: "warn", title: "SPF doesn't list your provider", detail: `The SPF record doesn't include ${provider.include} (${provider.name}), so mail you send through ${provider.name} may fail SPF.` });
  } else {
    items.push({ key: "spf", level: "good", title: "SPF set up", detail: spf[0] });
  }

  // DKIM
  let dkim: { selector: string; record: string } | null = null;
  for (const sel of SELECTORS) {
    const recs = await txt(`${sel}._domainkey.${domain}`);
    const rec = recs.find((r) => /p=[A-Za-z0-9+/]{40,}/.test(r.replace(/\s+/g, "")));
    if (rec) {
      dkim = { selector: sel, record: rec };
      break;
    }
  }
  items.push(
    dkim
      ? { key: "dkim", level: "good", title: "DKIM signing found", detail: `Key published under the "${dkim.selector}" selector.` }
      : {
          key: "dkim",
          level: "warn",
          title: "DKIM not found",
          detail: "No DKIM key under the usual names. Turn on DKIM in your email provider's settings (for Hostinger: Emails → DNS / DKIM). If you already did, it may use a name Mailroom doesn't know.",
        },
  );

  // DMARC
  const dmarc = (await txt(`_dmarc.${domain}`)).find((t) => /^v=DMARC1/i.test(t.trim()));
  const policy = dmarc?.match(/\bp=([a-z]+)/i)?.[1]?.toLowerCase();
  if (!dmarc) {
    items.push({ key: "dmarc", level: "warn", title: "DMARC missing", detail: `No DMARC record. Add a TXT record named _dmarc.${domain} with: v=DMARC1; p=none; Gmail and Yahoo expect one from bulk senders.` });
  } else if (policy === "none") {
    items.push({ key: "dmarc", level: "good", title: "DMARC set up (monitoring only)", detail: `${dmarc} — fine for now. Once SPF and DKIM have passed for a few weeks you can tighten it to p=quarantine.` });
  } else {
    items.push({ key: "dmarc", level: "good", title: `DMARC set up (p=${policy})`, detail: dmarc });
  }

  const res = { domain, items, checkedAt: Date.now() };
  cache.set(key, res);
  return res;
}
