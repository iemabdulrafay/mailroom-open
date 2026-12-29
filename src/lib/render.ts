/**
 * Turns stored content into the final email for one contact:
 * merge tags, the "simple" writing format, tracking and the unsubscribe footer.
 * No server-only import: the template editor uses the same code for its live preview.
 */

export type Format = "simple" | "html" | "text";

export type MergeContact = {
  email: string;
  first_name?: string;
  last_name?: string;
  company?: string;
  fields?: Record<string, string>;
};

export const MERGE_TAGS = [
  "{{first_name}}",
  "{{last_name}}",
  "{{full_name}}",
  "{{email}}",
  "{{company}}",
  "{{first_name|there}}",
  "{{unsubscribe_url}}",
];

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** {{first_name}} or {{first_name|fallback}}. Unknown tags become the fallback or "". */
export function merge(
  input: string,
  contact: MergeContact,
  extra: Record<string, string> = {},
  escape = false,
): string {
  const values: Record<string, string> = {
    email: contact.email,
    first_name: contact.first_name ?? "",
    last_name: contact.last_name ?? "",
    full_name: [contact.first_name, contact.last_name].filter(Boolean).join(" "),
    company: contact.company ?? "",
    ...(contact.fields ?? {}),
    ...extra,
  };
  return input.replace(/\{\{\s*([\w.-]+)\s*(?:\|([^}]*))?\}\}/g, (_m, name: string, fb?: string) => {
    const v = values[name.toLowerCase()] ?? values[name] ?? "";
    const out = v.trim() ? v : (fb ?? "").trim();
    // URLs are inserted raw; everything else is escaped in HTML context.
    return escape && !name.endsWith("_url") ? escapeHtml(out) : out;
  });
}

/**
 * "Simple" format: plain writing with a few helpers.
 *  - blank line = new paragraph
 *  - **bold**, *italic*, [text](https://link)
 *  - # Heading on its own line
 *  - [button: Book a call](https://link) on its own line
 *  - --- on its own line = divider
 */
export function simpleToHtml(src: string): string {
  const inline = (s: string) =>
    escapeHtml(s)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*(.+?)\*/g, "<em>$1</em>")
      .replace(
        /\[([^\]]+)\]\(((?:https?:\/\/|mailto:|\{\{)[^)\s]+)\)/g,
        '<a href="$2" style="color:#4f46e5;text-decoration:underline">$1</a>',
      )
      .replace(/\n/g, "<br>");

  return src
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((block) => {
      const b = block.trim();
      if (!b) return "";
      if (b === "---") return '<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0">';
      const btn = b.match(/^\[button:\s*([^\]]+)\]\(([^)\s]+)\)$/i);
      if (btn)
        return `<p style="margin:24px 0"><a href="${btn[2]}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600">${escapeHtml(btn[1])}</a></p>`;
      const h = b.match(/^(#{1,2})\s+(.+)$/);
      if (h)
        return h[1] === "#"
          ? `<h1 style="font-size:24px;line-height:1.3;margin:0 0 16px;color:#111827">${inline(h[2])}</h1>`
          : `<h2 style="font-size:19px;line-height:1.35;margin:24px 0 12px;color:#111827">${inline(h[2])}</h2>`;
      return `<p style="margin:0 0 16px">${inline(b)}</p>`;
    })
    .join("\n");
}

export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
      const l = label.replace(/<[^>]+>/g, "").trim();
      return l && l !== href ? `${l} (${href})` : href;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h1|h2|h3|div|tr|li)>/gi, "\n\n")
    .replace(/<hr[^>]*>/gi, "\n---\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Strip simple markup for the plain-text part of a "simple" email. */
export function simpleToText(src: string): string {
  return src
    .replace(/\[button:\s*([^\]]+)\]\(([^)\s]+)\)/gi, "$1: $2")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/^#{1,2}\s+/gm, "")
    .trim();
}

export function wrapLayout(inner: string, opts: { preheader?: string; footer: string }): string {
  const pre = opts.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(opts.preheader)}</div>`
    : "";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5">${pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px">
<tr><td style="padding:32px 32px 16px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#374151">
${inner}
</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px"><tr><td style="padding:16px 32px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#9ca3af;text-align:center">
${opts.footer}
</td></tr></table>
</td></tr></table></body></html>`;
}

export type RenderInput = {
  subject: string;
  body: string;
  format: Format;
  preheader?: string;
  contact: MergeContact;
  unsubscribeUrl: string;
  footerAddress?: string;
  /** Plain-text footer line for 1-to-1 outreach. */
  textOptOut?: string;
  /** Marketing (campaign / newsletter automation) vs. personal outreach. */
  marketing: boolean;
  /** Mailroom isn't reachable online: opt-out is "reply unsubscribe" instead of a link. */
  replyOptOut?: boolean;
};

export const REPLY_OPT_OUT = 'To stop these emails, reply with the word "unsubscribe".';

export type Rendered = { subject: string; html: string | null; text: string };

export function renderEmail(i: RenderInput): Rendered {
  const extra = { unsubscribe_url: i.unsubscribeUrl };
  const subject = merge(i.subject, i.contact, extra);
  // In reply mode there is no link, so the footer line is always added.
  const hasUnsub = !i.replyOptOut && /\{\{\s*unsubscribe_url\s*\}\}/.test(i.body);
  const optOutText = i.replyOptOut ? REPLY_OPT_OUT : `Unsubscribe: ${i.unsubscribeUrl}`;

  if (i.format === "text") {
    let text = merge(i.body, i.contact, extra).trim();
    if (!hasUnsub) {
      const line = i.marketing
        ? optOutText
        : merge(i.textOptOut || "", i.contact, extra).trim();
      if (line) text += `\n\n${line}`;
    }
    return { subject, html: null, text };
  }

  const innerSrc = merge(i.body, i.contact, extra, i.format === "simple");
  const inner = i.format === "simple" ? simpleToHtml(innerSrc) : innerSrc;
  const address = i.footerAddress ? `${escapeHtml(i.footerAddress)}<br>` : "";
  const footer = hasUnsub
    ? address
    : i.replyOptOut
      ? `${address}${escapeHtml(REPLY_OPT_OUT)}`
      : `${address}<a href="${i.unsubscribeUrl}" style="color:#9ca3af">Unsubscribe</a>`;

  const isFullDoc = /<html[\s>]/i.test(inner);
  const html = isFullDoc
    ? hasUnsub
      ? inner
      : inner.replace(/<\/body>/i, `<div style="font-size:12px;color:#9ca3af;text-align:center;padding:16px">${footer}</div></body>`)
    : wrapLayout(inner, { preheader: i.preheader, footer });

  let text =
    i.format === "simple" ? simpleToText(merge(i.body, i.contact, extra)) : htmlToText(inner);
  if (!hasUnsub) text += `\n\n${i.footerAddress ? i.footerAddress + "\n" : ""}${optOutText}`;
  return { subject, html, text };
}

/** Adds the open pixel and wraps links for click tracking. */
export function addTracking(
  html: string,
  opts: { baseUrl: string; token: string; opens: boolean; clicks: boolean; sign: (url: string) => string },
): string {
  let out = html;
  if (opts.clicks) {
    out = out.replace(/(<a\b[^>]*?\bhref=")([^"]+)(")/gi, (m, a, href: string, c) => {
      if (!/^https?:\/\//i.test(href) || href.includes("/u/")) return m;
      const decoded = href.replace(/&amp;/g, "&");
      const u = Buffer.from(decoded).toString("base64url");
      return `${a}${opts.baseUrl}/t/c/${opts.token}?u=${u}&amp;s=${opts.sign(decoded)}${c}`;
    });
  }
  if (opts.opens) {
    const px = `<img src="${opts.baseUrl}/t/o/${opts.token}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">`;
    out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, px + "</body>") : out + px;
  }
  return out;
}
