import "server-only";
import { get, run, sqlNow } from "./db";
import { apiKey } from "./runtime";

/**
 * A quick, honest check of a lead's website: things that can be measured, never guessed. The AI may mention one
 * real problem found here ("your site isn't set up for phones") instead of a vague compliment. Speed comes from
 * Google PageSpeed, which tests from Google's servers, so it is fair to US sites (not this laptop's connection).
 */

export type SiteCheck = {
  url: string;
  ok: boolean;
  error?: string;
  https: boolean;
  mobileTag: boolean;
  copyrightYear: number | null;
  contactForm: boolean;
  clickToCall: boolean;
  /** A phone number is written on the home page (only then is a missing tap-to-call link worth mentioning). */
  phoneShown?: boolean;
  title: string;
  hasDescription: boolean;
  speed?: { score: number; lcpSeconds: number | null } | null;
  speedError?: string;
  checkedAt: string;
};

const FRESH_DAYS = 14;
/** A site that didn't load is tried again after a day (it may only have been slow). */
const RETRY_FAILED_HOURS = 20;

function domainOf(site: string): string {
  try {
    return new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

async function fetchPage(url: string): Promise<{ html: string; url: string } | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (compatible; MailroomSiteCheck/1.0)" } });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) return null;
    return { html: (await res.text()).slice(0, 600_000), url: res.url || url };
  } catch {
    return null;
  }
}

async function pageSpeed(url: string): Promise<{ score: number; lcpSeconds: number | null } | string> {
  const key = apiKey("PAGESPEED_API_KEY");
  const api = new URL("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
  api.searchParams.set("url", url);
  api.searchParams.set("strategy", "mobile");
  api.searchParams.set("category", "performance");
  if (key) api.searchParams.set("key", key);
  try {
    const res = await fetch(api, { signal: AbortSignal.timeout(60_000) });
    if (res.status === 429) return "Google's free speed test is busy (daily limit); a free PageSpeed key in Settings raises it";
    if (!res.ok) return `Google PageSpeed answered ${res.status}`;
    const j = (await res.json()) as {
      lighthouseResult?: { categories?: { performance?: { score?: number } }; audits?: Record<string, { numericValue?: number }> };
    };
    const score = j.lighthouseResult?.categories?.performance?.score;
    if (typeof score !== "number") return "Google PageSpeed gave no score";
    const lcp = j.lighthouseResult?.audits?.["largest-contentful-paint"]?.numericValue;
    return { score: Math.round(score * 100), lcpSeconds: typeof lcp === "number" ? Math.round(lcp / 100) / 10 : null };
  } catch (e) {
    return `Google PageSpeed didn't answer (${(e as Error).name === "TimeoutError" ? "timed out" : (e as Error).message})`;
  }
}

export async function checkSite(site: string): Promise<SiteCheck> {
  const domain = domainOf(site);
  const base: SiteCheck = { url: site, ok: false, https: false, mobileTag: false, copyrightYear: null, contactForm: false, clickToCall: false, title: "", hasDescription: false, checkedAt: sqlNow() };
  if (!domain || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(domain)) return { ...base, error: "Not a public website" };
  const page = (await fetchPage(`https://${domain}`)) ?? (await fetchPage(`https://www.${domain}`)) ?? (await fetchPage(`http://${domain}`));
  if (!page) return { ...base, url: `https://${domain}`, error: "The website didn't load" };
  const h = page.html;
  const years = [...h.matchAll(/(?:©|&copy;|&#169;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)].map((m) => Number(m[1])).filter((y) => y > 1995 && y <= new Date().getFullYear() + 1);
  const forms = [...h.matchAll(/<form[\s\S]*?<\/form>/gi)].map((m) => m[0]);
  // A link to a contact / quote page counts too: only say "no way to get in touch" when there is truly none.
  const contactLink = [...h.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)].some(
    (m) => /contact|quote|estimate|inquir|enquir|consult|appointment|booking|book-|request|get-started|schedule/i.test(m[1]) || /contact|quote|estimate|inquir|enquir|consultation|book|request|get started|schedule/i.test(m[2].replace(/<[^>]+>/g, " ")),
  );
  const result: SiteCheck = {
    ...base,
    url: page.url,
    ok: true,
    https: page.url.startsWith("https:"),
    mobileTag: /<meta[^>]+name=["']viewport["']/i.test(h),
    copyrightYear: years.length ? Math.max(...years) : null,
    contactForm: forms.some((f) => /type=["']?(email|tel)|<textarea/i.test(f)) || /wpcf7|gform_|wpforms|hsForm|jotform|typeform|formspree|calendly/i.test(h) || contactLink,
    clickToCall: /href=["']tel:/i.test(h),
    phoneShown: /(?:\+?1[\s.-]?)?\(?\b[2-9]\d{2}\)?[\s.-]\d{3}[\s.-]\d{4}\b/.test(h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")),
    title: (h.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "").trim().slice(0, 200),
    hasDescription: /<meta[^>]+name=["']description["'][^>]+content=["'][^"']{20,}/i.test(h),
  };
  const sp = await pageSpeed(result.url);
  if (typeof sp === "string") result.speedError = sp;
  else result.speed = sp;
  return result;
}

/** Problems worth mentioning, in plain words. Only real findings; an empty list means nothing obvious is wrong. */
export function siteProblems(c: SiteCheck): string[] {
  if (!c.ok) return [];
  const out: string[] = [];
  if (c.speed && c.speed.score < 50)
    out.push(`Google PageSpeed gives the site ${c.speed.score}/100 on mobile${c.speed.lcpSeconds ? `; the main content takes about ${c.speed.lcpSeconds} seconds to show on a phone` : ""}`);
  if (!c.https) out.push("The site doesn't use https, so browsers mark it \"Not secure\"");
  if (!c.mobileTag) out.push("The home page has no mobile viewport tag, so it isn't set up for phones");
  const year = new Date().getFullYear();
  if (c.copyrightYear && c.copyrightYear < year - 1) out.push(`The copyright notice still says ${c.copyrightYear}, which makes the site look unmaintained`);
  if (!c.contactForm) out.push("The home page has no contact or quote form, and no link to one");
  if (!c.clickToCall && c.phoneShown) out.push("The phone number on the home page isn't a tap-to-call link");
  if (!c.title) out.push("The home page has no page title (hurts Google search)");
  else if (!c.hasDescription) out.push("The home page has no meta description (Google shows a random snippet instead)");
  return out;
}

/** Cached check (fresh for two weeks). `force` runs it again. */
export async function siteCheckFor(site: string, force = false): Promise<SiteCheck | null> {
  const domain = domainOf(site);
  if (!domain) return null;
  if (!force) {
    const row = get<{ data: string; checked_at: string }>("SELECT data, checked_at FROM site_checks WHERE domain = ?", domain);
    if (row && row.checked_at >= sqlNow(new Date(Date.now() - FRESH_DAYS * 86400_000))) {
      try {
        const c = JSON.parse(row.data) as SiteCheck;
        if (c.ok || row.checked_at >= sqlNow(new Date(Date.now() - RETRY_FAILED_HOURS * 3600_000))) return c;
      } catch {
        /* run again */
      }
    }
  }
  const c = await checkSite(domain);
  run(
    "INSERT INTO site_checks (domain, checked_at, data) VALUES (?, ?, ?) ON CONFLICT(domain) DO UPDATE SET checked_at = excluded.checked_at, data = excluded.data",
    domain,
    c.checkedAt,
    JSON.stringify(c),
  );
  return c;
}

export function cachedSiteCheck(site: string): SiteCheck | null {
  const domain = domainOf(site);
  if (!domain) return null;
  const row = get<{ data: string }>("SELECT data FROM site_checks WHERE domain = ?", domain);
  try {
    return row ? (JSON.parse(row.data) as SiteCheck) : null;
  } catch {
    return null;
  }
}

/** A contact's website: its website field, or the domain of a non-free-mail address. */
export function contactSite(email: string, fields: Record<string, string>): string {
  const key = Object.keys(fields).find((k) => ["website", "url", "site", "domain", "web"].includes(k.toLowerCase()));
  if (key && fields[key]) return fields[key];
  const domain = email.split("@")[1] ?? "";
  const freeMail = /^(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|aol|proton|protonmail|gmx|mail|msn|me|ymail)\./i.test(domain);
  return !freeMail && domain ? domain : "";
}
