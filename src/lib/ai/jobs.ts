import "server-only";
import { all, get, getSetting, run, setSetting, sqlNow } from "../db";
import { type Contact, logEvent, parseFields, suppress } from "../contacts";
import { messageMeta, rerenderMessage } from "../engine";
import { aiErrorText, aiReady, isAiLimit } from "./provider";
import { classifyReply, personalizeEmail, researchWebsite } from "./writer";
import { findBlank } from "../blanks";
import { confirmName, findQuote } from "../evidence";
import { siteCheckFor, siteProblems } from "../sitecheck";

/** Tries per email before falling back to the template version, and the wait before each retry. */
const AI_TRIES = 4;
const RETRY_MINUTES = [2, 10, 30];

/**
 * When the AI service says its limit is reached (free plans have per-minute and per-day limits), the emails are kept
 * and all AI work waits: 5 minutes, then longer, then every 3 hours, until it works again. Only after 2 days of
 * limits does an email fall back to the template version. These tries don't count towards AI_TRIES.
 */
const LIMIT_WAITS = [5, 15, 30, 60, 120, 180];
const LIMIT_GIVE_UP_HOURS = 48;
const LIMIT_UNTIL = "ai_limited_until";
const LIMIT_TRIES = "ai_limit_tries";

/** When the AI may be tried again after a limit (UTC, "YYYY-MM-DD HH:MM:SS"), or null if there is no wait. */
export function aiLimitedUntil(): string | null {
  const v = getSetting(LIMIT_UNTIL);
  return v && v > sqlNow() ? v : null;
}

/** Ends the wait, e.g. when the user asks for a rewrite now. */
export function clearAiLimit() {
  setSetting(LIMIT_UNTIL, "");
}

function aiWorked() {
  if (getSetting(LIMIT_TRIES) !== "0") setSetting(LIMIT_TRIES, "0");
  if (getSetting(LIMIT_UNTIL)) setSetting(LIMIT_UNTIL, "");
}

function startLimitWait(): string {
  const n = Number(getSetting(LIMIT_TRIES, "0")) || 0;
  const until = sqlNow(new Date(Date.now() + LIMIT_WAITS[Math.min(n, LIMIT_WAITS.length - 1)] * 60_000));
  setSetting(LIMIT_TRIES, String(n + 1));
  setSetting(LIMIT_UNTIL, until);
  return until;
}

const WEBSITE_KEYS = ["website", "url", "site", "domain", "web"];

/** Writes personalised versions of sequence emails, then puts them in the review queue. */
export async function processAiPending(limit = 3) {
  if (aiLimitedUntil()) return; // the AI service said its limit is reached: wait, as a burst of tries only extends it
  const now = sqlNow();
  // Emails waiting for a retry (after a failed try) are left alone until their time comes.
  const rows = all<{ id: number; contact_id: number; step_id: number | null; enrollment_id: number | null; meta: string }>(
    "SELECT id, contact_id, step_id, enrollment_id, meta FROM messages WHERE status = 'ai_pending' ORDER BY id LIMIT ?",
    limit * 20,
  )
    .filter((r) => {
      const at = messageMeta(r.meta)?.aiRetryAt;
      return !at || at <= now;
    })
    .slice(0, limit);
  if (!rows.length) return;
  const ready = aiReady();
  for (const m of rows) {
    const meta = messageMeta(m.meta);
    if (!ready.ok || !meta) {
      run("UPDATE messages SET status = 'review', review_note = ? WHERE id = ?", `Template version (AI not used: ${ready.reason ?? "no source"})`, m.id);
      continue;
    }
    const contact = get<Contact>("SELECT * FROM contacts WHERE id = ?", m.contact_id);
    const step = m.step_id
      ? get<{ position: number; ai_instructions: string; sequence_id: number }>("SELECT position, ai_instructions, sequence_id FROM sequence_steps WHERE id = ?", m.step_id)
      : undefined;
    if (!contact || !step) {
      run("UPDATE messages SET status = 'review', review_note = 'Template version (step or contact missing)' WHERE id = ?", m.id);
      continue;
    }
    const seq = get<{ kind: string; agent_id: number | null }>("SELECT kind, agent_id FROM sequences WHERE id = ?", step.sequence_id);
    const goal = seq?.agent_id ? get<{ goal: string }>("SELECT goal FROM agents WHERE id = ?", seq.agent_id)?.goal : undefined;
    const stepNumber =
      get<{ n: number }>("SELECT COUNT(*) AS n FROM sequence_steps WHERE sequence_id = ? AND position < ?", step.sequence_id, step.position)!.n + 1;
    const fields = parseFields(contact);
    const siteKey = Object.keys(fields).find((k) => WEBSITE_KEYS.includes(k.toLowerCase()));
    const domain = contact.email.split("@")[1] ?? "";
    const freeMail = /^(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|aol|proton|protonmail|gmx|mail)\./i.test(domain);
    const site = siteKey ? fields[siteKey] : !freeMail && domain ? domain : "";
    try {
      const [research, check] = await Promise.all([
        stepNumber === 1 && site ? researchWebsite(site) : Promise.resolve(""),
        site && seq?.kind === "outreach" ? siteCheckFor(site).catch(() => null) : Promise.resolve(null),
      ]);
      const findings = check ? siteProblems(check) : [];
      const out = await personalizeEmail({
        contact: { ...contact, fields },
        stepNumber,
        threaded: meta.rawSubject,
        template: { subject: meta.srcSubject, body: meta.srcBody, format: meta.format },
        instructions: step.ai_instructions,
        goal,
        research,
        siteProblems: findings,
        kind: seq?.kind === "outreach" ? "outreach" : "marketing",
      });
      // The model sometimes copies the template's "[one specific detail…]" instead of filling it in: that is a failed try.
      const blank = findBlank(out.subject, out.body);
      if (blank) throw new Error(`the AI left the blank ${blank} unfilled`);
      // The owner's first name, only when the website text really contains it and the contact has none yet.
      const name = (out.contact_name ?? "").trim().split(/\s+/)[0] ?? "";
      const nameOk = !!research && !!name && confirmName(research, name, contact.company, site.replace(/^https?:\/\/(www\.)?/i, ""));
      // The AI greeted them by a name Mailroom couldn't confirm on the site: flag it rather than trust it.
      const greetedAs = !nameOk && name && !contact.first_name.trim() && new RegExp(`^\\W*(hi|hello|hey|dear)\\s+${name.replace(/[^\p{L}'-]/gu, "")}(?![\\p{L}])`, "iu").test(out.body) ? name : "";
      let nameSaved = false;
      if (nameOk && !contact.first_name.trim()) {
        const fixed = name.charAt(0).toUpperCase() + name.slice(1);
        run("UPDATE contacts SET first_name = ?, updated_at = ? WHERE id = ? AND first_name = ''", fixed, sqlNow(), contact.id);
        logEvent("name_found", contact.id, m.id, `First name "${fixed}" found on ${site}`);
        nameSaved = true;
      }
      const evidence = (out.evidence ?? "").trim().slice(0, 400);
      const evidenceFound = !!evidence && !!findQuote(`${research}\n${findings.join("\n")}`, evidence);
      rerenderMessage(m.id, out.subject || meta.srcSubject, out.body, {
        aiWritten: true,
        aiAttempts: 0,
        aiRetryAt: undefined,
        aiLimitSince: undefined,
        research:
          research || findings.length
            ? { site, text: research.slice(0, 8000), evidence, evidenceFound, contactName: nameOk ? name : undefined, nameSaved, unconfirmedName: greetedAs || undefined, findings }
            : undefined,
      });
      const notes = [research ? `AI-personalised (read ${site})` : "AI-personalised"];
      if (nameSaved) notes.push(`first name ${name} found on the website and saved`);
      if ((research || findings.length) && evidence && !evidenceFound) notes.push("check the personal line: its quote isn't on the website text");
      if (greetedAs) notes.push(`check the greeting: "${greetedAs}" couldn't be confirmed as a person's name on the website`);
      run("UPDATE messages SET status = 'review', review_note = ? WHERE id = ? AND status = 'ai_pending'", notes.join("; "), m.id);
      aiWorked();
    } catch (e) {
      const why = aiErrorText(e).slice(0, 200);
      if (isAiLimit(e)) {
        const since = meta.aiLimitSince ?? sqlNow();
        if (since > sqlNow(new Date(Date.now() - LIMIT_GIVE_UP_HOURS * 3600_000))) {
          // Keep the email and wait for the limit to reset; all AI work pauses until then.
          const until = startLimitWait();
          run(
            "UPDATE messages SET meta = ?, review_note = ? WHERE id = ? AND status = 'ai_pending'",
            JSON.stringify({ ...meta, aiLimitSince: since, aiRetryAt: until }),
            `Waiting for the AI (${why}). Mailroom tries again by itself at ${until} UTC.`,
            m.id,
          );
          break;
        }
        run(
          "UPDATE messages SET status = 'review', review_note = ?, meta = ? WHERE id = ?",
          `Template version: the AI stayed over its limit for ${LIMIT_GIVE_UP_HOURS / 24} days (${why})`,
          JSON.stringify({ ...meta, aiRetryAt: undefined, aiLimitSince: undefined }),
          m.id,
        );
        continue;
      }
      const tries = (meta.aiAttempts ?? 0) + 1;
      if (tries < AI_TRIES) {
        // Free AI plans often refuse a burst of requests: wait and try again rather than giving up on this email.
        const next = { ...meta, aiAttempts: tries, aiRetryAt: sqlNow(new Date(Date.now() + RETRY_MINUTES[tries - 1] * 60_000)) };
        run("UPDATE messages SET meta = ?, review_note = ? WHERE id = ? AND status = 'ai_pending'", JSON.stringify(next), `AI try ${tries} failed (${why}); trying again soon`, m.id);
        break; // most likely a provider limit: give the rest a rest too
      }
      run(
        "UPDATE messages SET status = 'review', review_note = ?, meta = ? WHERE id = ?",
        `Template version: the AI failed ${tries} times (${why})`,
        JSON.stringify({ ...meta, aiAttempts: tries, aiRetryAt: undefined }),
        m.id,
      );
    }
  }
}

/** Labels new replies, writes a summary and a draft answer, and acts on unsubscribe / out-of-office replies. */
export async function triageReplies(limit = 5) {
  const rows = all<{ id: number; contact_id: number | null; message_id: number | null; from_email: string; subject: string; body: string }>(
    "SELECT id, contact_id, message_id, from_email, subject, body FROM replies WHERE ai_status = 'pending' ORDER BY id LIMIT ?",
    limit,
  );
  if (!rows.length) return;
  const ready = aiReady();
  if (!ready.ok) return; // stays pending until AI is set up
  if (aiLimitedUntil()) return; // stays pending until the AI service's limit resets
  for (const r of rows) {
    const original = r.message_id ? get<{ text: string }>("SELECT text FROM messages WHERE id = ?", r.message_id)?.text ?? "" : "";
    try {
      const out = await classifyReply({ from: r.from_email, subject: r.subject, body: r.body, original });
      run("UPDATE replies SET label = ?, summary = ?, draft = ?, ai_status = 'done', ai_error = NULL WHERE id = ?", out.label, out.summary, out.draft, r.id);
      aiWorked();
      if (!r.contact_id) continue;
      if (out.label === "unsubscribe") {
        suppress(r.contact_id, "unsubscribed", "Asked by reply (AI read the reply)");
        run("UPDATE replies SET status = 'handled' WHERE id = ?", r.id);
      } else if (out.label === "out_of_office") {
        // An away message isn't a real reply: let the sequence carry on.
        run(
          "UPDATE enrollments SET status = 'active', finished_at = NULL, next_run_at = COALESCE(next_run_at, ?) WHERE contact_id = ? AND status = 'replied' AND next_step < (SELECT COUNT(*) FROM sequence_steps s WHERE s.sequence_id = enrollments.sequence_id)",
          sqlNow(new Date(Date.now() + 3 * 86400_000)),
          r.contact_id,
        );
        run("UPDATE replies SET status = 'handled' WHERE id = ?", r.id);
        logEvent("out_of_office", r.contact_id, r.message_id, "Sequence resumed in 3 days");
      } else if (out.label === "not_interested") {
        logEvent("not_interested", r.contact_id, r.message_id, out.summary);
      }
    } catch (e) {
      if (isAiLimit(e)) {
        // The AI service's limit, not this reply: keep its tries and wait for the limit to reset.
        run("UPDATE replies SET ai_error = ? WHERE id = ?", `${aiErrorText(e).slice(0, 200)} Mailroom tries again by itself at ${startLimitWait()} UTC.`, r.id);
        break;
      }
      // Up to 3 tries per reply, so a model that can't handle one reply doesn't keep burning free-tier limits.
      run(
        "UPDATE replies SET ai_error = ?, ai_attempts = ai_attempts + 1, ai_status = CASE WHEN ai_attempts + 1 >= 3 THEN 'failed' ELSE ai_status END WHERE id = ?",
        aiErrorText(e).slice(0, 300),
        r.id,
      );
      break; // likely a provider problem; try again next tick
    }
  }
}
