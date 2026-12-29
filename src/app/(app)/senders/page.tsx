import { all, get, getSetting, hoursAgo } from "@/lib/db";
import { effectiveDailyLimit, savesOwnCopy, type Sender } from "@/lib/mailer";
import { deleteSender, recheckHealth, refreshSpamScore, resumeSender, runSpamTest, saveSender, sendTestFromSender, testSender } from "@/lib/actions/senders";
import { lastSpamTest, mailTesterId } from "@/lib/spamtest";
import { domainHealth, type DomainHealth } from "@/lib/health";
import { BOUNCE_PAUSE, bounceRate } from "@/lib/engine";
import { Badge, btn, Card, Input, Notice, PageHeader, when } from "@/components/ui";
import { Flash } from "@/components/flash";
import { ConfirmButton } from "@/components/confirm-button";
import { SenderForm } from "./sender-form";

export const metadata = { title: "Sending accounts" };

/** Everything the edit form needs, without the encrypted password. */
function publicFields(s: Sender) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { smtp_pass_enc, last_error, last_imap_check, id, ...rest } = s;
  return rest;
}

export default async function SendersPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const senders = all<Sender>("SELECT * FROM senders ORDER BY id");
  const since = hoursAgo(24);
  const sentToday = (id: number) =>
    get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND sent_at >= ?", id, since)!.n;
  // One DNS check per sending domain (cached for an hour).
  const health = new Map<number, DomainHealth>();
  await Promise.all(
    senders.map(async (s) => {
      const domain = s.from_email.split("@")[1];
      if (domain) health.set(s.id, await domainHealth(domain, s.smtp_host));
    }),
  );

  return (
    <>
      <PageHeader title="Sending accounts" sub="The mailboxes Mailroom sends from. Add several to spread the daily limit." />
      <Flash ok={sp.ok} err={sp.err} />

      <div id="bounced" />
      <div className="space-y-6">
        {senders.map((s) => {
          const bounces = all<{ to_email: string; bounced_at: string; company: string | null; alt_email: string | null; status: string | null }>(
            `SELECT m.to_email, m.bounced_at, c.company, c.alt_email, c.status FROM messages m LEFT JOIN contacts c ON c.id = m.contact_id
             WHERE m.sender_id = ? AND m.bounced_at IS NOT NULL AND m.bounced_at >= ? ORDER BY m.bounced_at DESC LIMIT 50`,
            s.id,
            hoursAgo(24 * BOUNCE_PAUSE.days),
          );
          const rate = bounceRate(s.id);
          const used = sentToday(s.id);
          const limit = effectiveDailyLimit(s);
          const warming = !!s.warmup && limit < s.daily_limit;
          const daysLeft = warming && s.warmup_step > 0 ? Math.ceil((s.daily_limit - limit) / s.warmup_step) : 0;
          return (
            <Card
              key={s.id}
              title={`${s.name} · ${s.from_email}`}
              actions={<Badge>{s.active ? "active" : "off"}</Badge>}
            >
              <div id={`sender-${s.id}`} className="mb-4 grid gap-4 sm:grid-cols-3">
                <div>
                  <div className="text-xs uppercase tracking-wide text-zinc-500">Sent, last 24h</div>
                  <div className="text-lg font-semibold">{used} / {limit}</div>
                  <div className="mt-1 h-1.5 rounded-full bg-zinc-100">
                    <div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${Math.min(100, (used / Math.max(1, limit)) * 100)}%` }} />
                  </div>
                  {warming && (
                    <div className="mt-1 text-xs text-amber-700">
                      Warming up: {limit} a day today{s.warmup_step > 0 ? `, full ${s.daily_limit} in about ${daysLeft} day${daysLeft === 1 ? "" : "s"}` : ""}
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-xs uppercase tracking-wide text-zinc-500">Reply & bounce check</div>
                  <div className="text-sm">{s.imap_host ? `Last checked ${when(s.last_imap_check)}` : "Off (no IMAP server)"}</div>
                  <div className="mt-1 text-xs text-zinc-500">
                    Copies in Sent folder: {!s.imap_host ? "off (no IMAP server)" : !s.save_sent ? "off" : savesOwnCopy(s) ? "Gmail saves them itself" : "on"}
                  </div>
                  {s.imap_host && !!s.save_sent && getSetting(`sent_copy_error_${s.id}`) && (
                    <div className="mt-1 text-xs text-red-700">Couldn&apos;t save the last copy: {getSetting(`sent_copy_error_${s.id}`)}</div>
                  )}
                </div>
                <div className="flex flex-wrap items-start gap-2">
                  <form action={testSender.bind(null, s.id)}><button className={btn.secondary}>Test connection</button></form>
                  <form action={deleteSender.bind(null, s.id)}>
                    <ConfirmButton message={`Remove ${s.from_email}? Campaigns and sequences using it will need another sender.`} className={btn.danger}>Remove</ConfirmButton>
                  </form>
                </div>
              </div>
              {s.paused_reason && (
                <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">
                  <p className="font-semibold">Sending paused by Mailroom</p>
                  <p className="mt-1">{s.paused_reason} Replies are still checked.</p>
                  <p className="mt-1 text-xs">Before resuming: look at the bounced contacts (Contacts → status Bounced), run “Check addresses”, and remove lists with old or guessed addresses.</p>
                  <form action={resumeSender.bind(null, s.id)} className="mt-2"><button className={btn.primary}>Resume sending</button></form>
                </div>
              )}
              {!s.paused_reason && rate.bounced > 0 && rate.pct >= BOUNCE_PAUSE.pct * 0.6 && (
                <div className="mb-4"><Notice tone="warn">
                  Close to the bounce pause: {rate.bounced} of {rate.sent} emails bounced ({rate.pct.toFixed(1)}%). Mailroom pauses at {BOUNCE_PAUSE.pct}%{rate.sent < BOUNCE_PAUSE.minSent ? ` once ${BOUNCE_PAUSE.minSent} are sent` : ""}. Run “Check addresses” on your lists now.
                </Notice></div>
              )}
              {bounces.length > 0 && (
                <details className="mb-4 rounded-lg border border-zinc-200 p-3 text-sm" open={!!s.paused_reason}>
                  <summary className="cursor-pointer font-medium text-zinc-800">
                    Bounced in the last {BOUNCE_PAUSE.days} days: {bounces.length}
                  </summary>
                  <p className="mt-2 text-xs text-zinc-500">These contacts are already stopped: Mailroom never emails a bounced address again. Where it found another address on their website, it is shown.</p>
                  <ul className="mt-2 divide-y divide-zinc-100">
                    {bounces.map((b, i) => (
                      <li key={i} className="flex flex-wrap justify-between gap-2 py-1.5">
                        <span>
                          <span className="font-medium">{b.to_email}</span>
                          {b.company && <span className="text-zinc-500"> · {b.company}</span>}
                          {b.alt_email && <span className="text-emerald-700"> · other address found: {b.alt_email}</span>}
                        </span>
                        <span className="text-xs text-zinc-500">{when(b.bounced_at)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {s.last_error && <div className="mb-4"><Notice tone="error">Last problem: {s.last_error}</Notice></div>}
              {(() => {
                const h = health.get(s.id);
                const br = bounceRate(s.id);
                const dot = { good: "bg-emerald-500", warn: "bg-amber-500", bad: "bg-red-500" } as const;
                return (
                  <div className="mb-4 rounded-lg border border-zinc-200 p-3 text-sm">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <span className="font-medium text-zinc-800">Sender health{h ? ` · ${h.domain}` : ""}</span>
                      <form action={recheckHealth} className="ml-auto"><button className="text-xs text-indigo-700 underline">Check again</button></form>
                    </div>
                    <ul className="space-y-1.5">
                      {h?.items.map((it) => (
                        <li key={it.key} className="flex gap-2">
                          <span className={"mt-1.5 h-2 w-2 shrink-0 rounded-full " + dot[it.level]} />
                          <span><span className="font-medium">{it.title}</span> <span className="break-all text-xs text-zinc-500">{it.detail}</span></span>
                        </li>
                      ))}
                      <li className="flex gap-2">
                        <span className={"mt-1.5 h-2 w-2 shrink-0 rounded-full " + (br.pct >= BOUNCE_PAUSE.pct && br.sent >= 10 ? "bg-red-500" : br.pct >= 2 ? "bg-amber-500" : "bg-emerald-500")} />
                        <span>
                          <span className="font-medium">Bounces: {br.bounced} of {br.sent} ({br.sent ? br.pct.toFixed(1) : "0"}%)</span>{" "}
                          <span className="text-xs text-zinc-500">
                            {br.sinceResume ? "since you resumed sending" : `last ${BOUNCE_PAUSE.days} days`}. Keep it under 2%. Mailroom pauses this account at {BOUNCE_PAUSE.pct}% once it has sent {BOUNCE_PAUSE.minSent}.
                          </span>
                        </span>
                      </li>
                    </ul>
                  </div>
                );
              })()}
              <form action={sendTestFromSender.bind(null, s.id)} className="mb-4 flex max-w-md gap-2">
                <Input name="to" type="email" placeholder="Send a test email to…" required />
                <button className={btn.secondary}>Send test</button>
              </form>
              {(() => {
                const t = lastSpamTest(s.id);
                const mt = t ? mailTesterId(t.to) : null;
                return (
                  <div id={`spamtest-${s.id}`} className="mb-4 rounded-lg border border-zinc-200 p-3 text-sm">
                    <p className="font-medium text-zinc-800">Spam test</p>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      Open{" "}
                      <a href="https://www.mail-tester.com/" target="_blank" rel="noreferrer" className="text-indigo-700 underline">
                        mail-tester.com
                      </a>{" "}
                      (free, 3 tests a day), copy the address it shows, paste it here and send. Mailroom sends a real email you sent
                      (or one waiting in Review), so the score reflects what leads actually get. It counts as one email from this account.
                    </p>
                    <form action={runSpamTest.bind(null, s.id)} className="mt-2 flex flex-wrap gap-2">
                      <Input name="to" type="email" placeholder="test-xxxx@srv1.mail-tester.com" required className="min-w-64 flex-1" />
                      <select name="source" className="rounded-lg border border-zinc-300 bg-white px-2 py-2 text-sm" aria-label="Which email to send">
                        <option value="sent">The last email it sent</option>
                        <option value="review">The first email in Review</option>
                      </select>
                      <button className={btn.secondary}>Send to spam test</button>
                    </form>
                    {t && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-zinc-600">
                        <span>
                          Last test: “{t.subject}” to {t.to}, {when(t.at)}.
                          {t.score && <b className="ml-1 text-zinc-900">Score {t.score}</b>}
                          {t.error && <span className="ml-1 text-amber-700">{t.error}</span>}
                        </span>
                        {mt && (
                          <>
                            <form action={refreshSpamScore.bind(null, s.id)}>
                              <button className="text-indigo-700 underline">Get the score</button>
                            </form>
                            <a href={`https://www.mail-tester.com/${mt}`} target="_blank" rel="noreferrer" className="text-indigo-700 underline">
                              Open the full report
                            </a>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
              <details>
                <summary className="cursor-pointer text-sm font-medium text-zinc-600">Edit settings</summary>
                <div className="mt-4">
                  <SenderForm action={saveSender.bind(null, s.id)} initial={publicFields(s)} isNew={false} />
                </div>
              </details>
            </Card>
          );
        })}

        <Card title="Add a sending account">
          {senders.length === 0 && (
            <div className="mb-4">
              <Notice>
                Nothing can be sent until you add at least one account. For Gmail: turn on 2-step verification, create an
                App Password, then click &quot;Gmail&quot; below and paste it in.
              </Notice>
            </div>
          )}
          <SenderForm action={saveSender.bind(null, null)} isNew />
        </Card>
      </div>
    </>
  );
}
