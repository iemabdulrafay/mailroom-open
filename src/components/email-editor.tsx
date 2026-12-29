"use client";
import { useMemo, useRef, useState, useTransition } from "react";
import { Sparkles } from "lucide-react";
import { aiWrite } from "@/lib/actions/ai";
import type { WriteMode } from "@/lib/ai/writer";
import { MERGE_TAGS, renderEmail, type Format } from "@/lib/render";
import { Field, inputCls } from "./ui";

const AI_ACTIONS: [WriteMode, string][] = [
  ["draft", "Write it"],
  ["improve", "Improve"],
  ["shorten", "Shorten"],
  ["friendlier", "Friendlier"],
  ["formal", "More formal"],
  ["subjects", "Subject ideas"],
];

export type TemplateOption = { id: number; name: string; subject: string; format: Format; body: string };

const SAMPLE = {
  email: "jane@example.com",
  first_name: "Jane",
  last_name: "Doe",
  company: "Acme Dental",
  fields: { city: "Leeds" },
};

const HELP: Record<Format, string> = {
  simple:
    "Write normally. Blank line = new paragraph. **bold**, *italic*, [link text](https://…), # Heading, [button: Book a call](https://…), --- for a divider.",
  html: "Paste or write full HTML. An unsubscribe link is added at the bottom unless you place {{unsubscribe_url}} yourself.",
  text: "Plain text only, like a normal email typed in Gmail. Best for 1-to-1 outreach.",
};

export function EmailEditor({
  subject: initialSubject = "",
  body: initialBody = "",
  format: initialFormat = "simple",
  preheader: initialPreheader,
  templates = [],
  showPreheader = false,
  formats = ["simple", "html", "text"],
  marketing = true,
  subjectHint,
  namePrefix = "",
}: {
  subject?: string;
  body?: string;
  format?: Format;
  preheader?: string;
  templates?: TemplateOption[];
  showPreheader?: boolean;
  formats?: Format[];
  marketing?: boolean;
  subjectHint?: string;
  namePrefix?: string;
}) {
  const [subject, setSubject] = useState(initialSubject);
  const [body, setBody] = useState(initialBody);
  const [format, setFormat] = useState<Format>(initialFormat);
  const [preheader, setPreheader] = useState(initialPreheader ?? "");
  const [view, setView] = useState<"html" | "text">("html");
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [brief, setBrief] = useState("");
  const [aiError, setAiError] = useState("");
  const [subjectIdeas, setSubjectIdeas] = useState<string[]>([]);
  const [undo, setUndo] = useState<{ subject: string; body: string } | null>(null);
  const [aiBusy, startAi] = useTransition();

  function runAi(mode: WriteMode) {
    setAiError("");
    startAi(async () => {
      const r = await aiWrite({ mode, brief, subject, body, format, marketing });
      if (!r.ok) return setAiError(r.error);
      if (r.subjects) return setSubjectIdeas(r.subjects);
      setUndo({ subject, body });
      if (r.subject) setSubject(r.subject);
      if (r.body) setBody(r.body);
    });
  }

  const preview = useMemo(
    () =>
      renderEmail({
        subject,
        body,
        format,
        preheader,
        contact: SAMPLE,
        unsubscribeUrl: "#unsubscribe",
        footerAddress: "Your business address",
        textOptOut: 'P.S. Not the right fit? Just reply "no" and I won\'t email you again.',
        marketing,
      }),
    [subject, body, format, preheader, marketing],
  );

  function insert(tag: string) {
    const el = bodyRef.current;
    if (!el) return setBody((b) => b + tag);
    const { selectionStart: a, selectionEnd: b } = el;
    const next = body.slice(0, a) + tag + body.slice(b);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.selectionStart = el.selectionEnd = a + tag.length;
    });
  }

  const n = (k: string) => namePrefix + k;

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <div className="space-y-4">
        {templates.length > 0 && (
          <Field label="Start from a template">
            <select
              className={inputCls}
              defaultValue=""
              onChange={(e) => {
                const t = templates.find((x) => x.id === Number(e.target.value));
                if (!t) return;
                if (body.trim() && !window.confirm("Replace the current content with this template?")) {
                  e.target.value = "";
                  return;
                }
                setSubject(t.subject || subject);
                setBody(t.body);
                if (formats.includes(t.format)) setFormat(t.format);
                e.target.value = "";
              }}
            >
              <option value="">Choose…</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </Field>
        )}
        <div className="rounded-xl border border-violet-200 bg-violet-50/60 p-3">
          <div className="mb-2 flex items-center gap-1.5 text-sm font-medium text-violet-900">
            <Sparkles size={15} /> Write with AI
          </div>
          <textarea
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            rows={2}
            placeholder="Brief, e.g. “Announce our new website care plan, £49/month, ask them to reply if interested”"
            className={inputCls + " font-sans"}
          />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {AI_ACTIONS.map(([mode, label]) => (
              <button
                type="button"
                key={mode}
                disabled={aiBusy}
                onClick={() => runAi(mode)}
                className="rounded-md border border-violet-300 bg-white px-2.5 py-1 text-xs font-medium text-violet-800 hover:bg-violet-100 disabled:opacity-50"
              >
                {label}
              </button>
            ))}
            {undo && (
              <button
                type="button"
                onClick={() => { setSubject(undo.subject); setBody(undo.body); setUndo(null); }}
                className="rounded-md px-2.5 py-1 text-xs text-zinc-600 underline"
              >
                Undo AI change
              </button>
            )}
          </div>
          {aiBusy && <p className="mt-2 text-xs text-violet-700">Writing…</p>}
          {aiError && <p className="mt-2 text-xs text-red-600">{aiError}</p>}
          {subjectIdeas.length > 0 && (
            <div className="mt-2 space-y-1">
              <p className="text-xs text-zinc-500">Click one to use it:</p>
              {subjectIdeas.map((s) => (
                <button type="button" key={s} onClick={() => setSubject(s)} className="block w-full rounded-md bg-white px-2 py-1 text-left text-sm hover:bg-violet-100">
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>
        <Field label="Subject" hint={subjectHint}>
          <input name={n("subject")} className={inputCls} value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
        {showPreheader && format !== "text" && (
          <Field label="Preview text" hint="The grey line shown after the subject in most inboxes.">
            <input name={n("preheader")} className={inputCls} value={preheader} onChange={(e) => setPreheader(e.target.value)} />
          </Field>
        )}
        {showPreheader && format === "text" && <input type="hidden" name={n("preheader")} value={preheader} />}
        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium text-zinc-700">Content</span>
            <div className="flex rounded-lg border border-zinc-300 p-0.5 text-xs">
              {formats.map((f) => (
                <button
                  type="button"
                  key={f}
                  onClick={() => setFormat(f)}
                  className={"rounded-md px-2.5 py-1 " + (format === f ? "bg-indigo-600 text-white" : "text-zinc-600 hover:bg-zinc-100")}
                >
                  {f === "simple" ? "Simple" : f === "html" ? "HTML" : "Plain text"}
                </button>
              ))}
            </div>
          </div>
          <input type="hidden" name={n("format")} value={format} />
          <textarea
            ref={bodyRef}
            name={n("body")}
            rows={18}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className={inputCls + (format === "html" ? " font-mono text-xs" : " font-sans")}
          />
          <p className="mt-1 text-xs text-zinc-500">{HELP[format]}</p>
          <div className="mt-2 flex flex-wrap gap-1">
            {MERGE_TAGS.map((t) => (
              <button
                type="button"
                key={t}
                onClick={() => insert(t)}
                className="rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-xs text-zinc-700 hover:bg-indigo-50 hover:text-indigo-700"
              >
                {t}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-sm font-medium text-zinc-700">Preview (sample contact: Jane, Acme Dental)</span>
          {preview.html && (
            <div className="flex rounded-lg border border-zinc-300 p-0.5 text-xs">
              {(["html", "text"] as const).map((v) => (
                <button
                  type="button"
                  key={v}
                  onClick={() => setView(v)}
                  className={"rounded-md px-2.5 py-1 " + (view === v ? "bg-zinc-800 text-white" : "text-zinc-600")}
                >
                  {v === "html" ? "Designed" : "Text version"}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm">
          <div className="border-b border-zinc-100 px-4 py-2.5 text-sm">
            <span className="text-zinc-500">Subject: </span>
            <span className="font-medium">{preview.subject || <em className="text-zinc-400">no subject</em>}</span>
          </div>
          {preview.html && view === "html" ? (
            <iframe title="Email preview" sandbox="" className="h-[560px] w-full" srcDoc={preview.html} />
          ) : (
            <pre className="h-[560px] overflow-auto whitespace-pre-wrap p-4 font-sans text-sm text-zinc-800">{preview.text}</pre>
          )}
        </div>
      </div>
    </div>
  );
}
