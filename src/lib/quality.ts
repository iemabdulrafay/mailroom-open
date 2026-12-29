/**
 * A quick pre-send check of one email: length, links, spam-trigger words, shouting, subject line and repeats.
 * It is advice, not a rule: nothing is blocked by the score.
 */

export type QualityIssue = { level: "bad" | "warn"; text: string };
export type Quality = { score: number; grade: "good" | "ok" | "poor"; words: number; issues: QualityIssue[] };

const SPAM_PHRASES = [
  "act now",
  "limited time",
  "click here",
  "risk-free",
  "risk free",
  "100%",
  "guarantee",
  "guaranteed",
  "no obligation",
  "no cost",
  "free money",
  "winner",
  "urgent",
  "buy now",
  "order now",
  "special promotion",
  "best price",
  "cheap",
  "double your",
  "earn $",
  "$$$",
  "cash bonus",
  "once in a lifetime",
  "don't miss out",
  "exclusive deal",
  "increase sales",
  "dear friend",
];

/** Shortened words that are normal in capitals. */
const ACRONYMS = new Set(["SEO", "HVAC", "LLC", "USA", "CEO", "FAQ", "HTML", "PDF", "ROI", "CRM", "API", "SMS", "DFW", "TX", "AI", "UK", "US", "PS", "PPC", "GMB", "INC"]);

export function plainBody(body: string, format: string): string {
  let t = body;
  if (format === "html") t = t.replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ");
  // Markdown links count as their text; the URL is counted separately as a link.
  t = t.replace(/\[([^\]]*)\]\((https?:[^)]+)\)/g, "$1 $2");
  return t.replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

export function scoreEmail(input: {
  subject: string;
  body: string;
  format: string;
  firstEmail: boolean;
  threaded: boolean;
  /** How many other emails in the same batch share this subject. */
  sameSubject: number;
  firstName?: string;
  company?: string;
}): Quality {
  const issues: QualityIssue[] = [];
  let score = 100;
  const hit = (level: QualityIssue["level"], points: number, text: string) => {
    score -= points;
    issues.push({ level, text });
  };

  const text = plainBody(input.body, input.format);
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  if (words < 30) hit("bad", 15, `Very short (${words} words): it may read like spam or leave out why you are writing.`);
  else if (words < 50) hit("warn", 5, `A little short (${words} words). 50 to 125 words usually works best.`);
  else if (words > 180) hit("bad", 15, `Long (${words} words). Cold emails over about 125 words get fewer replies.`);
  else if (words > 125) hit("warn", 8, `A bit long (${words} words). 50 to 125 words usually works best.`);

  const links = (input.body.match(/https?:\/\/[^\s)"'<>]+/gi) ?? []).length + (input.body.match(/(^|\s)www\.[^\s]+/gi) ?? []).length;
  if (links > 2) hit("bad", 15, `${links} links: more than two often sends cold email to spam.`);
  else if (links > 0 && input.firstEmail) hit("warn", 8, `${links === 1 ? "A link" : "Two links"} in a first email to a stranger: delivery is usually better with none until they reply.`);

  const lower = `${input.subject} ${text}`.toLowerCase();
  const spam = SPAM_PHRASES.filter((p) => lower.includes(p));
  if (spam.length) hit(spam.length > 2 ? "bad" : "warn", Math.min(20, spam.length * 6), `Spam-filter words: ${spam.map((s) => `“${s}”`).join(", ")}.`);

  const caps = (text.match(/\b[A-Z]{4,}\b/g) ?? []).filter((w) => !ACRONYMS.has(w));
  if (caps.length > 1) hit("warn", 5, `Words in capitals (${caps.slice(0, 3).join(", ")}) read as shouting.`);
  const bangs = (text.match(/!/g) ?? []).length;
  if (bangs > 1) hit("warn", 5, `${bangs} exclamation marks. One at most reads calmer.`);

  if (!input.threaded) {
    const s = input.subject.trim();
    if (!s) hit("bad", 20, "No subject line.");
    else {
      if (s.length > 60) hit("warn", 5, `Subject is ${s.length} characters; under 60 shows in full on phones.`);
      if (s.includes("!")) hit("warn", 5, "Exclamation mark in the subject.");
      if (s.length > 5 && s === s.toUpperCase() && /[A-Z]/.test(s)) hit("bad", 10, "Subject is all capitals.");
      if (input.firstEmail && /^(re|fwd?):/i.test(s)) hit("bad", 15, "“Re:” or “Fwd:” on a first email pretends there was an earlier conversation.");
    }
    if (input.sameSubject >= 2) hit("warn", 5, `Same subject as ${input.sameSubject} other emails waiting here. Varying them helps delivery.`);
  }

  if (input.firstEmail) {
    const name = input.firstName?.trim().toLowerCase();
    const company = input.company?.trim().toLowerCase();
    // A merge tag counts too: {{company}} becomes their company name when the email is sent.
    const mergeTag = /\{\{\s*(first_name|last_name|company|name)\s*\}\}/i.test(lower);
    const personal = mergeTag || (name && lower.includes(name)) || (company && lower.includes(company.split(/\s+/)[0]));
    if (!personal) hit("warn", 5, "Doesn't mention their name or company, so it may read like a mass email.");
  }

  score = Math.max(0, Math.min(100, score));
  return { score, grade: score >= 85 ? "good" : score >= 65 ? "ok" : "poor", words, issues };
}
