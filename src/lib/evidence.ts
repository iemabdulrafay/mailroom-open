/**
 * Finds a quote in a longer text while ignoring differences in spaces, punctuation and case, so a quote the AI
 * copied from a website can be checked against (and highlighted in) the text Mailroom actually read.
 */
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findQuote(text: string, quote: string): { start: number; end: number } | null {
  const words = quote.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length || !text) return null;
  const m = new RegExp(words.map(escapeRe).join("[^\\p{L}\\p{N}]+"), "iu").exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

/** True when a first name the AI suggested appears as a whole word in the text it read. */
export function nameInText(text: string, name: string): boolean {
  const n = name.trim();
  if (!/^\p{L}[\p{L}'-]{1,24}$/u.test(n)) return false;
  return new RegExp(`(^|[^\\p{L}])${escapeRe(n)}([^\\p{L}]|$)`, "iu").test(text);
}

const NOT_NAMES = new Set(
  "home about contact services service team our the welcome hello menu call email free get learn more read news blog shop store book quote request inc llc ltd company group construction roofing remodeling renovation homes home builders design build texas dallas".split(" "),
);
const CUE = /\b(owner|owned|founder|founded|co-founder|president|ceo|principal|proprietor|my name|i'm|i am|meet|run by|manager|director)\b/i;

/**
 * Checks a first name the AI says it found on a website before it is saved to a contact: it must appear on the
 * page near words like "owner", "founder" or "I'm", and must not just be a word from the company or domain name.
 */
export function confirmName(text: string, name: string, company: string, domain: string): boolean {
  const n = name.trim();
  if (!nameInText(text, n) || NOT_NAMES.has(n.toLowerCase())) return false;
  const own = `${company} ${domain.split(".")[0]}`.toLowerCase().split(/[^\p{L}]+/u);
  if (own.includes(n.toLowerCase())) return false;
  const re = new RegExp(`(^|[^\\p{L}])${escapeRe(n)}([^\\p{L}]|$)`, "giu");
  for (const m of text.matchAll(re)) {
    const around = text.slice(Math.max(0, m.index - 80), m.index + n.length + 80);
    if (CUE.test(around)) return true;
  }
  return false;
}
