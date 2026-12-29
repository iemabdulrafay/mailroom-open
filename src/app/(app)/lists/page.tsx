import Link from "next/link";
import { all } from "@/lib/db";
import { createList, deleteList, updateList } from "@/lib/actions/contacts";
import { btn, Card, Empty, Input, PageHeader } from "@/components/ui";
import { Flash } from "@/components/flash";
import { ConfirmButton } from "@/components/confirm-button";

export const metadata = { title: "Lists" };

export default async function ListsPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const lists = all<{ id: number; name: string; description: string; total: number; subscribed: number }>(
    `SELECT l.*, COUNT(m.contact_id) AS total, SUM(CASE WHEN c.status = 'subscribed' THEN 1 ELSE 0 END) AS subscribed
     FROM lists l LEFT JOIN list_members m ON m.list_id = l.id LEFT JOIN contacts c ON c.id = m.contact_id
     GROUP BY l.id ORDER BY l.name`,
  );
  return (
    <>
      <PageHeader title="Lists" sub="Group contacts for campaigns. A contact can be on any number of lists." />
      <Flash ok={sp.ok} err={sp.err} />
      <Card title="New list" className="mb-6">
        <form action={createList} className="grid gap-3 sm:grid-cols-[1fr_2fr_auto]">
          <Input name="name" placeholder="List name" required />
          <Input name="description" placeholder="Description (optional)" />
          <button className={btn.primary}>Create list</button>
        </form>
      </Card>
      {lists.length === 0 ? (
        <Empty title="No lists yet">Create one above, for example &quot;Newsletter&quot; or &quot;Leads – dentists&quot;.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {lists.map((l) => (
            <Card key={l.id}>
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  <Link href={`/contacts?list=${l.id}`} className="font-semibold text-indigo-700 hover:underline">{l.name}</Link>
                  <p className="text-sm text-zinc-500">
                    {(l.subscribed ?? 0).toLocaleString()} subscribed · {l.total.toLocaleString()} total
                  </p>
                </div>
                <form action={deleteList.bind(null, l.id)}>
                  <ConfirmButton message={`Delete the list "${l.name}"? Contacts are kept.`} className={btn.ghost}>Delete</ConfirmButton>
                </form>
              </div>
              <details>
                <summary className="cursor-pointer text-sm text-zinc-500">Edit</summary>
                <form action={updateList.bind(null, l.id)} className="mt-3 space-y-2">
                  <Input name="name" defaultValue={l.name} required />
                  <Input name="description" defaultValue={l.description} placeholder="Description" />
                  <button className={btn.secondary}>Save</button>
                </form>
              </details>
              {l.description && <p className="mt-2 text-sm text-zinc-600">{l.description}</p>}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
