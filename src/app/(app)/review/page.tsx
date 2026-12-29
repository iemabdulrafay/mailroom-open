import Link from "next/link";
import { Sparkles } from "lucide-react";
import { all } from "@/lib/db";
import { messageMeta } from "@/lib/engine";
import { findBlank } from "@/lib/blanks";
import { findQuote } from "@/lib/evidence";
import { scoreEmail, type Quality } from "@/lib/quality";
import { aiReady } from "@/lib/ai/provider";
import { aiLimitedUntil } from "@/lib/ai/jobs";
import { approveAll, approveMessage, regenerateBlanks, regenerateMessage, rejectMessage, saveReviewEdit } from "@/lib/actions/review";
import { Badge, btn, Empty, inputCls, Notice, PageHeader, when } from "@/components/ui";
import { Flash } from "@/components/flash";
import { ConfirmButton } from "@/components/confirm-button";

export const metadata = { title: "Review" };

type Row = {
  id: number;
  to_email: string;
  subject: string;
  text: string;
  status: string;
  meta: string;
  review_note: string | null;
  created_at: string;
  step_id: number | null;
  first_name: string;
  company: string;
  seq_id: number | null;
  seq_name: string | null;
  agent_id: number | null;
  agent_name: string | null;
  sender: string | null;
  steps_before: number | null;
};

const GRADE = { good: { tone: "done", label: "Good" }, ok: { tone: "queued", label: "OK" }, poor: { tone: "error", label: "Needs work" } } as const;

function QualityBox({ q }: { q: Quality }) {
  const g = GRADE[q.grade];
  return (
    <details className="mb-2 text-xs text-zinc-600" open={q.grade === "poor"}>
      <summary className="cursor-pointer select-none">
        <Badge tone={g.tone}>
          Quality {q.score}/100 · {g.label}
        </Badge>{" "}
        <span className="text-zinc-500">
          {q.words} words{q.issues.length ? ` · ${q.issues.length} thing${q.issues.length === 1 ? "" : "s"} to look at` : " · nothing to fix"}
        </span>
      </summary>
      {q.issues.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 pl-1">
          {q.issues.map((i, n) => (
            <li key={n} className={i.level === "bad" ? "text-red-700" : "text-amber-700"}>
              {i.level === "bad" ? "●" : "○"} {i.text}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function ResearchBox({ r }: { r: NonNullable<NonNullable<ReturnType<typeof messageMeta>>["research"]> }) {
  const at = r.evidence ? findQuote(r.text, r.evidence) : null;
  const findings = r.findings ?? [];
  const usedFinding = !at && r.evidence ? findings.findIndex((f) => findQuote(f, r.evidence)) : -1;
  const based = !!at || usedFinding >= 0;
  return (
    <details className="mb-2 rounded-lg border border-violet-200 bg-violet-50/50 px-3 py-2 text-xs text-zinc-700">
      <summary className="cursor-pointer select-none">
        <span className="font-medium text-violet-800">What the AI read on {r.site}</span>
        {r.evidence ? (
          based ? (
            <span className="ml-2 text-emerald-700">
              ✓ its personal line is based on {at ? "words found on the site" : "a problem the website check measured"}
            </span>
          ) : (
            <span className="ml-2 font-medium text-red-700">✗ the quote it gave isn&apos;t on the site: check the personal line before sending</span>
          )
        ) : (
          <span className="ml-2 text-zinc-500">(it gave no quote, so the email should make no claim about their website)</span>
        )}
        {r.contactName && (
          <span className="ml-2 text-zinc-600">
            · name on site: <b>{r.contactName}</b>
            {r.nameSaved ? " (saved to the contact)" : ""}
          </span>
        )}
      </summary>
      {r.unconfirmedName && (
        <p className="mt-2 font-medium text-red-700">
          The email greets them as “{r.unconfirmedName}”, but that couldn&apos;t be confirmed as a person&apos;s name on the website. Check
          the greeting before sending.
        </p>
      )}
      {r.evidence && (
        <p className="mt-2">
          Quote the AI relied on: <q className="italic">{r.evidence}</q>
        </p>
      )}
      {findings.length > 0 && (
        <div className="mt-2">
          <p className="font-medium text-zinc-700">Website check (measured by Mailroom):</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {findings.map((f, n) => (
              <li key={n} className={n === usedFinding ? "rounded bg-yellow-200 px-1 text-zinc-900" : ""}>
                {f}
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.text && <div className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-white p-2 font-sans leading-relaxed text-zinc-600">
        {at ? (
          <>
            {r.text.slice(0, at.start)}
            <mark id="evidence" className="rounded bg-yellow-200 px-0.5 text-zinc-900">
              {r.text.slice(at.start, at.end)}
            </mark>
            {r.text.slice(at.end)}
          </>
        ) : (
          r.text
        )}
      </div>}
    </details>
  );
}

export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const rows = all<Row>(
    `SELECT m.id, m.to_email, m.subject, m.text, m.status, m.meta, m.review_note, m.created_at, m.step_id,
       c.first_name, c.company, q.id AS seq_id,
       (SELECT COUNT(*) FROM sequence_steps ss WHERE ss.sequence_id = st.sequence_id AND ss.position < st.position) AS steps_before, q.name AS seq_name, a.id AS agent_id, a.name AS agent_name, s.from_email AS sender
     FROM messages m
     LEFT JOIN contacts c ON c.id = m.contact_id
     LEFT JOIN enrollments e ON e.id = m.enrollment_id
     LEFT JOIN sequences q ON q.id = e.sequence_id
     LEFT JOIN agents a ON a.id = q.agent_id
     LEFT JOIN senders s ON s.id = m.sender_id
     LEFT JOIN sequence_steps st ON st.id = m.step_id
     WHERE m.status IN ('review', 'ai_pending')
     ORDER BY m.status = 'ai_pending', m.id LIMIT 100`,
  );
  const ready = rows.filter((r) => r.status === "review");
  const writing = rows.filter((r) => r.status === "ai_pending");
  const limitedUntil = aiLimitedUntil();
  const ai = aiReady();
  const blanks = new Map(ready.map((r) => [r.id, findBlank(r.subject, r.text)]));
  const withBlank = [...blanks.values()].filter(Boolean).length;
  // Held sequence emails with a [ … ] blank: the AI can write these again from the step template.
  const fixable = ready.filter((r) => r.step_id && blanks.get(r.id)).length;
  const subjects = new Map<string, number>();
  for (const r of ready) {
    const key = r.subject.trim().toLowerCase();
    subjects.set(key, (subjects.get(key) ?? 0) + 1);
  }
  const quality = new Map(
    ready.map((r) => {
      const meta = messageMeta(r.meta);
      return [
        r.id,
        scoreEmail({
          subject: r.subject,
          body: meta?.srcBody ?? r.text,
          format: meta?.format ?? "text",
          firstEmail: r.step_id ? r.steps_before === 0 : !meta?.rawSubject,
          threaded: !!meta?.rawSubject,
          sameSubject: (subjects.get(r.subject.trim().toLowerCase()) ?? 1) - 1,
          firstName: r.first_name,
          company: r.company,
        }),
      ];
    }),
  );

  return (
    <>
      <PageHeader
        title="Review"
        sub="Emails waiting for your OK. Nothing here is sent until you approve it. Edit anything you like first."
        actions={
          (fixable > 0 || ready.length > 1) && (
            <div className="flex flex-wrap items-center gap-2">
              {fixable > 0 && ai.ok && (
                <form action={regenerateBlanks}>
                  <ConfirmButton
                    message={`Send the ${fixable} email${fixable === 1 ? "" : "s"} with a [ … ] blank back to the AI to be written again? Emails without a blank stay as they are.`}
                    className={btn.secondary}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Sparkles size={14} /> Rewrite {fixable === 1 ? "the 1 email" : `all ${fixable}`} with a blank
                    </span>
                  </ConfirmButton>
                </form>
              )}
              {ready.length > 1 && (
                <form action={approveAll}>
                  <ConfirmButton
                    message={
                      withBlank
                        ? `Approve and send ${ready.length - withBlank} emails? ${withBlank} with a [ … ] blank stay here until you fill it in.`
                        : `Approve and send all ${ready.length} emails?`
                    }
                    className={btn.primary}
                  >
                    Approve all ({ready.length})
                  </ConfirmButton>
                </form>
              )}
            </div>
          )
        }
      />
      <Flash ok={sp.ok} err={sp.err} />
      {writing.length > 0 && (
        <div className="mb-4">
          <Notice>
            <span className="inline-flex items-center gap-1.5">
              <Sparkles size={14} /> AI is writing {writing.length} personalised email{writing.length === 1 ? "" : "s"}. They show up here when done.
              {!ai.ok && ` (AI is not set up: ${ai.reason} They will appear as the plain template version.)`}
              {ai.ok && limitedUntil && ` The AI service has reached its usage limit, so Mailroom is waiting and tries again by itself at ${when(limitedUntil)}. Nothing is lost.`}
            </span>
          </Notice>
        </div>
      )}
      {!rows.length && (
        <Empty title="Nothing to review">
          Sequences set to “hold for my approval” and emails written by AI or agents land here.
        </Empty>
      )}
      <div className="space-y-4">
        {ready.map((m) => {
          const meta = messageMeta(m.meta);
          const blank = blanks.get(m.id);
          return (
            <form key={m.id} action={approveMessage.bind(null, m.id)} className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
              <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium text-zinc-900">To {m.first_name ? `${m.first_name} ` : ""}&lt;{m.to_email}&gt;</span>
                {m.company && <span className="text-zinc-500">· {m.company}</span>}
                {m.seq_id && (
                  <Link href={`/sequences/${m.seq_id}`} className="text-indigo-700 hover:underline">
                    · {m.seq_name}
                  </Link>
                )}
                {m.agent_id && (
                  <Link href={`/agents/${m.agent_id}`}>
                    <Badge tone="ai">agent: {m.agent_name}</Badge>
                  </Link>
                )}
                {meta?.aiWritten && <Badge tone="ai">AI-written</Badge>}
                <span className="ml-auto text-xs text-zinc-400">from {m.sender ?? "rotating sender"} · {when(m.created_at)}</span>
              </div>
              {m.review_note && <p className="mb-2 text-xs text-zinc-500">{m.review_note}</p>}
              <QualityBox q={quality.get(m.id)!} />
              {meta?.research && <ResearchBox r={meta.research} />}
              {blank && (
                <p className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                  This email still has a blank to fill in: <b>{blank}</b>. Replace it with real text below, or use “Rewrite with AI”.
                  It can&apos;t be sent until then.
                </p>
              )}
              {meta ? (
                <div className="space-y-2">
                  {meta.rawSubject ? (
                    <>
                      <p className="text-sm text-zinc-600">
                        Subject: <span className="font-medium">{m.subject}</span> <span className="text-xs text-zinc-400">(follow-up in the same thread)</span>
                      </p>
                      <input type="hidden" name="subject" value={meta.srcSubject} />
                    </>
                  ) : (
                    <input name="subject" defaultValue={meta.srcSubject} className={inputCls} aria-label="Subject" />
                  )}
                  <textarea
                    name="body"
                    defaultValue={meta.srcBody}
                    rows={Math.min(18, Math.max(6, meta.srcBody.split("\n").length + 1))}
                    className={inputCls + (meta.format === "html" ? " font-mono text-xs" : " font-sans")}
                    aria-label="Email body"
                  />
                  <details className="text-xs text-zinc-500">
                    <summary className="cursor-pointer">Exactly what they will receive (text version)</summary>
                    <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 font-sans text-sm text-zinc-800">{m.text}</pre>
                  </details>
                </div>
              ) : (
                <pre className="whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 font-sans text-sm">{m.text}</pre>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button className={btn.primary}>Approve &amp; send</button>
                {meta && <button formAction={saveReviewEdit.bind(null, m.id)} className={btn.secondary}>Save edits</button>}
                {m.step_id && meta && (
                  <button formAction={regenerateMessage.bind(null, m.id)} className={btn.secondary}>
                    <Sparkles size={14} /> Rewrite with AI
                  </button>
                )}
                <ConfirmButton
                  formAction={rejectMessage.bind(null, m.id)}
                  message="Reject this email? The contact will also be taken out of this sequence."
                  className={btn.danger + " ml-auto"}
                >
                  Reject
                </ConfirmButton>
              </div>
            </form>
          );
        })}
      </div>
    </>
  );
}
