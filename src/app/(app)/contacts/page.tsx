import Link from "next/link";
import { Upload, Download } from "lucide-react";
import { all, get } from "@/lib/db";
import { allTags, type Contact } from "@/lib/contacts";
import { bulkContacts, checkUncheckedAddresses, createContact } from "@/lib/actions/contacts";
import { CHECK_LABEL, type CheckResult } from "@/lib/verify";
import { Badge, btn, Card, Empty, Input, PageHeader, Select, Table, td, when } from "@/components/ui";
import { Flash } from "@/components/flash";

export const metadata = { title: "Contacts" };

type SP = { q?: string; list?: string; tag?: string; status?: string; check?: string; page?: string; ok?: string; err?: string };
const PER_PAGE = 50;

export default async function ContactsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (sp.q) {
    where.push("(c.email LIKE ? OR c.first_name LIKE ? OR c.last_name LIKE ? OR c.company LIKE ?)");
    params.push(...Array(4).fill(`%${sp.q}%`));
  }
  if (sp.list) {
    where.push("c.id IN (SELECT contact_id FROM list_members WHERE list_id = ?)");
    params.push(Number(sp.list));
  }
  if (sp.tag) {
    where.push("c.id IN (SELECT contact_id FROM contact_tags WHERE tag = ?)");
    params.push(sp.tag);
  }
  if (sp.status) {
    where.push("c.status = ?");
    params.push(sp.status);
  }
  if (sp.check === "problem") where.push("c.email_check IN ('bad_syntax', 'typo', 'no_mail_server')");
  else if (sp.check === "warning") where.push("c.email_check IN ('role', 'disposable')");
  else if (sp.check === "unchecked") where.push("c.email_check = ''");
  const w = where.length ? "WHERE " + where.join(" AND ") : "";
  const total = get<{ n: number }>(`SELECT COUNT(*) AS n FROM contacts c ${w}`, ...params)!.n;
  const rows = all<Contact & { tags: string | null }>(
    `SELECT c.*, (SELECT GROUP_CONCAT(tag, ', ') FROM contact_tags t WHERE t.contact_id = c.id) AS tags
     FROM contacts c ${w} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`,
    ...params,
    PER_PAGE,
    (page - 1) * PER_PAGE,
  );
  const lists = all<{ id: number; name: string }>("SELECT id, name FROM lists ORDER BY name");
  const tags = allTags();
  const sequences = all<{ id: number; name: string }>("SELECT id, name FROM sequences ORDER BY name");
  const qs = (p: Partial<SP>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ q: sp.q, list: sp.list, tag: sp.tag, status: sp.status, check: sp.check, ...p }))
      if (v && k !== "ok" && k !== "err") u.set(k, String(v));
    return `/contacts?${u}`;
  };
  const back = qs({});
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));

  return (
    <>
      <PageHeader
        title="Contacts"
        sub={`${total.toLocaleString()} contact${total === 1 ? "" : "s"}${where.length ? " match these filters" : ""}`}
        actions={
          <>
            <form action={checkUncheckedAddresses}>
              <input type="hidden" name="back" value={qs({})} />
              <button className={btn.secondary} title="Checks each address's domain for a mail server. Free; no outside service.">Check addresses</button>
            </form>
            <Link href="/contacts/blocked" className={btn.secondary}>Do not contact</Link>
            <Link href="/contacts/import" className={btn.secondary}>
              <Upload size={16} /> Import CSV
            </Link>
            <a href={`/contacts/export?${new URLSearchParams({ list: sp.list ?? "", tag: sp.tag ?? "", status: sp.status ?? "" })}`} className={btn.secondary}>
              <Download size={16} /> Export
            </a>
          </>
        }
      />
      <Flash ok={sp.ok} err={sp.err} />

      <details className="mb-6 rounded-xl border border-zinc-200 bg-white shadow-sm" open={total === 0 && !where.length}>
        <summary className="cursor-pointer px-5 py-3 text-sm font-semibold text-zinc-800">+ Add a contact</summary>
        <form action={createContact} className="grid gap-3 border-t border-zinc-100 p-5 sm:grid-cols-3">
          <Input name="email" type="email" placeholder="Email *" required />
          <Input name="first_name" placeholder="First name" />
          <Input name="last_name" placeholder="Last name" />
          <Input name="company" placeholder="Company" />
          <Select name="list_id" defaultValue="">
            <option value="">No list</option>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>{l.name}</option>
            ))}
          </Select>
          <Input name="tags" placeholder="Tags, comma separated" />
          <div className="sm:col-span-3">
            <button className={btn.primary}>Add contact</button>
          </div>
        </form>
      </details>

      <form className="mb-4 grid gap-2 sm:grid-cols-[1fr_auto_auto_auto_auto_auto]">
        <Input name="q" defaultValue={sp.q} placeholder="Search name, email or company" />
        <Select name="list" defaultValue={sp.list ?? ""}>
          <option value="">All lists</option>
          {lists.map((l) => (
            <option key={l.id} value={l.id}>{l.name}</option>
          ))}
        </Select>
        <Select name="tag" defaultValue={sp.tag ?? ""}>
          <option value="">All tags</option>
          {tags.map((t) => (
            <option key={t.tag} value={t.tag}>{t.tag} ({t.n})</option>
          ))}
        </Select>
        <Select name="status" defaultValue={sp.status ?? ""}>
          <option value="">Any status</option>
          <option value="subscribed">Subscribed</option>
          <option value="unsubscribed">Unsubscribed</option>
          <option value="bounced">Bounced</option>
        </Select>
        <Select name="check" defaultValue={sp.check ?? ""}>
          <option value="">Any address check</option>
          <option value="problem">Can&apos;t receive email</option>
          <option value="warning">Shared or throwaway</option>
          <option value="unchecked">Not checked yet</option>
        </Select>
        <button className={btn.secondary}>Filter</button>
      </form>

      {rows.length === 0 ? (
        <Empty title={where.length ? "No contacts match" : "No contacts yet"}>
          {where.length ? "Try a different search or filter." : "Add one above or import a CSV file."}
        </Empty>
      ) : (
        <form action={bulkContacts}>
          <input type="hidden" name="back" value={back} />
          <Card className="mb-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-zinc-500">With selected:</span>
              <Select name="bulk_action" className="w-auto" defaultValue="add_list">
                <option value="add_list">Add to list</option>
                <option value="remove_list">Remove from list</option>
                <option value="add_tag">Add tag</option>
                <option value="remove_tag">Remove tag</option>
                <option value="enroll">Enroll in sequence</option>
                <option value="check">Check addresses</option>
                <option value="unsubscribe">Mark unsubscribed</option>
                <option value="delete">Delete</option>
              </Select>
              <Select name="list_id" className="w-auto">
                <option value="">List…</option>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </Select>
              <Input name="tag" placeholder="Tag…" className="w-36" />
              <Select name="sequence_id" className="w-auto">
                <option value="">Sequence…</option>
                {sequences.map((q) => (
                  <option key={q.id} value={q.id}>{q.name}</option>
                ))}
              </Select>
              <button className={btn.secondary}>Apply</button>
            </div>
          </Card>
          <Table head={["", "Email", "Name", "Company", "Tags", "Status", "Added"]}>
            {rows.map((c) => (
              <tr key={c.id} className="hover:bg-zinc-50">
                <td className="px-4 py-2.5">
                  <input type="checkbox" name="ids" value={c.id} className="h-4 w-4 rounded border-zinc-300" />
                </td>
                <td className={td}>
                  <Link href={`/contacts/${c.id}`} className="font-medium text-indigo-700 hover:underline">{c.email}</Link>
                  {c.email_check && c.email_check !== "ok" && (
                    <span className={"ml-2 text-xs " + (c.email_check === "role" || c.email_check === "disposable" ? "text-amber-700" : "text-red-700")}>
                      {CHECK_LABEL[c.email_check as CheckResult] ?? c.email_check}
                    </span>
                  )}
                </td>
                <td className={td}>{[c.first_name, c.last_name].filter(Boolean).join(" ") || "–"}</td>
                <td className={td}>{c.company || "–"}</td>
                <td className={td + " max-w-48 truncate"}>{c.tags || "–"}</td>
                <td className={td}><Badge>{c.status}</Badge></td>
                <td className={td}>{when(c.created_at)}</td>
              </tr>
            ))}
          </Table>
        </form>
      )}

      {pages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm">
          <span className="text-zinc-500">Page {page} of {pages}</span>
          <div className="flex gap-2">
            {page > 1 && <Link className={btn.secondary} href={qs({ page: String(page - 1) })}>Previous</Link>}
            {page < pages && <Link className={btn.secondary} href={qs({ page: String(page + 1) })}>Next</Link>}
          </div>
        </div>
      )}
    </>
  );
}
