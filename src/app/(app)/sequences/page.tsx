import Link from "next/link";
import { all } from "@/lib/db";
import { createSequence } from "@/lib/actions/sequences";
import { Badge, btn, Card, Empty, Input, PageHeader, pct, Table, td } from "@/components/ui";
import { Flash } from "@/components/flash";

export const metadata = { title: "Sequences & automations" };

const TRIGGER: Record<string, string> = {
  manual: "Enroll by hand",
  list_join: "Joins a list",
  tag_added: "Gets a tag",
  signup: "Signs up on a form",
};

export default async function SequencesPage({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  const sp = await searchParams;
  const rows = all<{
    id: number; name: string; kind: string; active: number; trigger_type: string; steps: number;
    enrolled: number; running: number; replied: number; sent: number;
  }>(
    `SELECT s.*,
       (SELECT COUNT(*) FROM sequence_steps x WHERE x.sequence_id = s.id) AS steps,
       (SELECT COUNT(*) FROM enrollments e WHERE e.sequence_id = s.id) AS enrolled,
       (SELECT COUNT(*) FROM enrollments e WHERE e.sequence_id = s.id AND e.status = 'active') AS running,
       (SELECT COUNT(*) FROM enrollments e WHERE e.sequence_id = s.id AND e.status = 'replied') AS replied,
       (SELECT COUNT(*) FROM messages m JOIN enrollments e ON e.id = m.enrollment_id WHERE e.sequence_id = s.id AND m.status = 'sent') AS sent
     FROM sequences s ORDER BY s.id DESC`,
  );
  return (
    <>
      <PageHeader
        title="Sequences & automations"
        sub="A series of emails sent over days. Outreach sequences stop when someone replies. Automations start on their own when someone joins a list, gets a tag or signs up."
      />
      <Flash ok={sp.ok} />
      <div className="mb-6 grid gap-4 md:grid-cols-2">
        <Card title="New outreach sequence">
          <p className="mb-3 text-sm text-zinc-500">Personal plain-text emails with follow-ups in the same thread. Sends on weekdays in working hours and stops when they reply.</p>
          <form action={createSequence} className="flex gap-2">
            <input type="hidden" name="kind" value="outreach" />
            <Input name="name" placeholder="e.g. Dentists – website redesign" />
            <button className={btn.primary}>Create</button>
          </form>
        </Card>
        <Card title="New automation">
          <p className="mb-3 text-sm text-zinc-500">Designed emails such as a welcome series or onboarding. Starts by itself when a contact joins a list, gets a tag or signs up.</p>
          <form action={createSequence} className="flex gap-2">
            <input type="hidden" name="kind" value="marketing" />
            <Input name="name" placeholder="e.g. Newsletter welcome series" />
            <button className={btn.primary}>Create</button>
          </form>
        </Card>
      </div>
      {rows.length === 0 ? (
        <Empty title="No sequences yet">Create one above.</Empty>
      ) : (
        <Table head={["Name", "Type", "Starts when", "Steps", "In progress", "Emails sent", "Replied"]}>
          {rows.map((r) => (
            <tr key={r.id} className="hover:bg-zinc-50">
              <td className={td}>
                <Link href={`/sequences/${r.id}`} className="font-medium text-indigo-700 hover:underline">{r.name}</Link>{" "}
                <Badge>{r.active ? "active" : "off"}</Badge>
              </td>
              <td className={td}>{r.kind === "outreach" ? "Outreach" : "Automation"}</td>
              <td className={td}>{TRIGGER[r.trigger_type] ?? r.trigger_type}</td>
              <td className={td}>{r.steps}</td>
              <td className={td}>{r.running} / {r.enrolled}</td>
              <td className={td}>{r.sent}</td>
              <td className={td}>{r.replied} ({pct(r.replied, r.enrolled)})</td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
