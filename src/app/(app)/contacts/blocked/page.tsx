import Link from "next/link";
import { addBlockEntries, removeBlockEntry } from "@/lib/actions/leads";
import { blockedContactCount, listBlocks } from "@/lib/blocklist";
import { btn, Card, Field, Input, PageHeader, Table, td, Textarea, when } from "@/components/ui";
import { Flash } from "@/components/flash";

export const metadata = { title: "Do not contact" };

export default async function BlockedPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const rows = listBlocks();
  return (
    <>
      <PageHeader
        title="Do not contact"
        sub="Addresses and whole domains Mailroom never emails: your clients, competitors, friends, people who asked by phone. Checked when someone joins a sequence and again right before each email goes out."
        actions={<Link href="/contacts" className={btn.secondary}>Back to contacts</Link>}
      />
      <Flash ok={sp.ok} err={sp.err} />
      <div className="space-y-6">
        <Card title="Add">
          <form action={addBlockEntries} className="space-y-3">
            <Field label="Addresses or domains" hint="One per line or separated by commas. A domain (acme.com) covers everyone at it.">
              <Textarea name="values" rows={3} placeholder={"bob@acme.com\ncompetitor.com"} />
            </Field>
            <Field label="Why (optional)">
              <Input name="reason" placeholder="Existing client" />
            </Field>
            <button className={btn.primary}>Add to the list</button>
          </form>
        </Card>
        <Card title={`On the list (${rows.length})`}>
          {rows.length === 0 ? (
            <p className="text-sm text-zinc-500">Nobody yet.</p>
          ) : (
            <Table head={["Address or domain", "Why", "Contacts it covers", "Added", ""]}>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className={td + " font-medium"}>{r.value}</td>
                  <td className={td}>
                    {r.reason}
                    {r.source !== "manual" && <span className="text-xs text-zinc-400"> ({r.source})</span>}
                  </td>
                  <td className={td}>{blockedContactCount(r.value)}</td>
                  <td className={td}>{when(r.created_at)}</td>
                  <td className={td}>
                    <form action={removeBlockEntry.bind(null, r.id)}>
                      <button className={btn.ghost}>Remove</button>
                    </form>
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
