"use client";
import { useRef } from "react";
import { btn, Field, Input } from "@/components/ui";

const PRESETS: Record<string, { smtp_host: string; smtp_port: number; smtp_secure: boolean; imap_host: string; imap_port: number; daily_limit: number; per_minute: number }> = {
  gmail: { smtp_host: "smtp.gmail.com", smtp_port: 465, smtp_secure: true, imap_host: "imap.gmail.com", imap_port: 993, daily_limit: 400, per_minute: 5 },
  workspace: { smtp_host: "smtp.gmail.com", smtp_port: 465, smtp_secure: true, imap_host: "imap.gmail.com", imap_port: 993, daily_limit: 1500, per_minute: 10 },
  zoho: { smtp_host: "smtp.zoho.com", smtp_port: 465, smtp_secure: true, imap_host: "imap.zoho.com", imap_port: 993, daily_limit: 400, per_minute: 5 },
  hostinger: { smtp_host: "smtp.hostinger.com", smtp_port: 465, smtp_secure: true, imap_host: "imap.hostinger.com", imap_port: 993, daily_limit: 300, per_minute: 5 },
  outlook: { smtp_host: "smtp.office365.com", smtp_port: 587, smtp_secure: false, imap_host: "outlook.office365.com", imap_port: 993, daily_limit: 300, per_minute: 5 },
};

export type SenderValues = {
  name: string; from_name: string; from_email: string; reply_to: string; smtp_host: string; smtp_port: number;
  smtp_secure: number; smtp_user: string; imap_host: string; imap_port: number; imap_secure: number;
  daily_limit: number; per_minute: number; active: number;
  warmup?: number; warmup_start?: number; warmup_step?: number; save_sent?: number;
};

export function SenderForm({ action, initial, isNew }: { action: (f: FormData) => void; initial?: SenderValues; isNew: boolean }) {
  const ref = useRef<HTMLFormElement>(null);
  const v = initial;
  function apply(key: string) {
    const p = PRESETS[key];
    const f = ref.current;
    if (!p || !f) return;
    for (const [k, val] of Object.entries(p)) {
      const el = f.elements.namedItem(k) as HTMLInputElement | null;
      if (!el) continue;
      if (el.type === "checkbox") el.checked = Boolean(val);
      else el.value = String(val);
    }
    const imapSecure = f.elements.namedItem("imap_secure") as HTMLInputElement | null;
    if (imapSecure) imapSecure.checked = true;
    const from = (f.elements.namedItem("from_email") as HTMLInputElement).value;
    const user = f.elements.namedItem("smtp_user") as HTMLInputElement;
    if (!user.value && from) user.value = from;
  }
  return (
    <form ref={ref} action={action} className="space-y-4">
      {isNew && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-zinc-500">Fill in settings for:</span>
          {[["gmail", "Gmail"], ["workspace", "Google Workspace"], ["zoho", "Zoho"], ["hostinger", "Hostinger"], ["outlook", "Microsoft 365"]].map(([k, l]) => (
            <button type="button" key={k} onClick={() => apply(k)} className="rounded-full border border-zinc-300 px-3 py-1 hover:bg-zinc-50">
              {l}
            </button>
          ))}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="From name"><Input name="from_name" defaultValue={v?.from_name} required placeholder="Your name" /></Field>
        <Field label="From email"><Input name="from_email" type="email" defaultValue={v?.from_email} required /></Field>
        <Field label="Reply-to (optional)"><Input name="reply_to" type="email" defaultValue={v?.reply_to} /></Field>
        <Field label="Label" hint="Only shown inside Mailroom"><Input name="name" defaultValue={v?.name} placeholder="Main Gmail" /></Field>
        <Field label="SMTP server"><Input name="smtp_host" defaultValue={v?.smtp_host} required placeholder="smtp.gmail.com" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Port"><Input name="smtp_port" type="number" defaultValue={v?.smtp_port ?? 465} /></Field>
          <label className="mt-7 flex items-center gap-2 text-sm">
            <input type="checkbox" name="smtp_secure" defaultChecked={v ? !!v.smtp_secure : true} /> SSL/TLS
          </label>
        </div>
        <Field label="Username"><Input name="smtp_user" defaultValue={v?.smtp_user} required autoComplete="off" /></Field>
        <Field
          label={isNew ? "Password" : "Password (leave empty to keep)"}
          hint={<>For Gmail use an <a className="underline" href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">App Password</a> (needs 2-step verification), not your normal password. Stored encrypted.</>}
        >
          <Input name="smtp_pass" type="password" autoComplete="new-password" required={isNew} />
        </Field>
        <Field label="IMAP server" hint="Used to detect replies and bounces. Same login as SMTP. Leave empty to skip.">
          <Input name="imap_host" defaultValue={v?.imap_host} placeholder="imap.gmail.com" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="IMAP port"><Input name="imap_port" type="number" defaultValue={v?.imap_port ?? 993} /></Field>
          <label className="mt-7 flex items-center gap-2 text-sm">
            <input type="checkbox" name="imap_secure" defaultChecked={v ? !!v.imap_secure : true} /> SSL/TLS
          </label>
        </div>
        <label className="flex items-start gap-2 text-sm sm:col-span-2">
          <input type="checkbox" name="save_sent" className="mt-1" defaultChecked={v ? v.save_sent !== 0 : true} />
          <span>
            Save a copy of each email in this mailbox&apos;s Sent folder (needs the IMAP server above)
            <span className="block text-xs text-zinc-500">So you can see what Mailroom sent in your webmail too. Gmail saves its own copy, so Mailroom skips it there.</span>
          </span>
        </label>
        <Field label="Max emails per 24 hours" hint="Gmail: about 500 (free) or 2,000 (Workspace). Stay below to protect the account.">
          <Input name="daily_limit" type="number" defaultValue={v?.daily_limit ?? 400} />
        </Field>
        <Field label="Max emails per minute" hint="Slower looks more human and lands in the inbox more often.">
          <Input name="per_minute" type="number" defaultValue={v?.per_minute ?? 5} />
        </Field>
      </div>
      <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm">
        <label className="flex items-center gap-2 font-medium text-amber-900">
          <input type="checkbox" name="warmup" defaultChecked={!!v?.warmup} /> Warm up this mailbox (recommended for new mailboxes)
        </label>
        <p className="mt-1 text-xs text-zinc-600">
          Starts with a few emails a day and adds a few more each day until it reaches the limit above, so the mailbox builds a good
          sending record. Mailroom does this with your real emails; it doesn&apos;t send fake warm-up mail.
        </p>
        <div className="mt-2 grid grid-cols-2 gap-3">
          <Field label="Day 1: emails"><Input name="warmup_start" type="number" min={1} defaultValue={v?.warmup_start ?? 10} /></Field>
          <Field label="Add per day"><Input name="warmup_step" type="number" min={0} defaultValue={v?.warmup_step ?? 5} /></Field>
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="active" defaultChecked={v ? !!v.active : true} /> Active (allowed to send)
      </label>
      <button className={btn.primary}>{isNew ? "Add sending account" : "Save changes"}</button>
    </form>
  );
}
