/**
 * Finds a fill-in blank left in an email, such as "[one specific, true detail about the site]" or "[First name]".
 * Templates use these as instructions for the AI; if the AI didn't write the email, the blank would go out as it is.
 * Returns the first blank found, or null.
 */
const FIELD_WORDS =
  /^(name|first ?name|last ?name|full ?name|your ?name|company|company ?name|business|business ?name|city|town|state|website|site|url|link|date|time|day|phone|email|detail|details|service|industry|x|xx|xxx|todo|tbd|insert|placeholder)$/i;

export function findBlank(...parts: (string | null | undefined)[]): string | null {
  for (const part of parts) {
    if (!part) continue;
    const text = part.replace(/<[^>]+>/g, " ");
    // [anything in brackets] that isn't a markdown link "[text](url)"
    for (const m of text.matchAll(/\[([^[\]\n]{1,200})\](?!\()/g)) {
      const inner = m[1].trim();
      const words = inner.split(/\s+/).filter(Boolean);
      if (words.length >= 2 || FIELD_WORDS.test(inner) || /\.\.\.|…/.test(inner)) return m[0].length > 80 ? m[0].slice(0, 77) + "…]" : m[0];
    }
    // A merge field that was never filled in
    const merge = text.match(/\{\{\s*[\w.]+\s*\}\}/);
    if (merge) return merge[0];
  }
  return null;
}
