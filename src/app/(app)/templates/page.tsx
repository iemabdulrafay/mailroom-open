import Link from "next/link";
import { Plus } from "lucide-react";
import { all } from "@/lib/db";
import { seedTemplates } from "@/lib/seed";
import { createTemplate } from "@/lib/actions/templates";
import { Badge, btn, Card, PageHeader, when } from "@/components/ui";
import { Flash } from "@/components/flash";

export const metadata = { title: "Templates" };

export default async function TemplatesPage({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  const sp = await searchParams;
  seedTemplates();
  const templates = all<{ id: number; name: string; subject: string; format: string; body: string; updated_at: string }>(
    "SELECT * FROM templates ORDER BY updated_at DESC",
  );
  return (
    <>
      <PageHeader
        title="Templates"
        sub="Reusable emails. Load one into a campaign or sequence step and adjust it there."
        actions={
          <form action={createTemplate}>
            <button className={btn.primary}><Plus size={16} /> New template</button>
          </form>
        }
      />
      <Flash ok={sp.ok} />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {templates.map((t) => (
          <Link key={t.id} href={`/templates/${t.id}`} className="block">
            <Card className="h-full transition hover:border-indigo-300 hover:shadow">
              <div className="mb-2 flex items-start justify-between gap-2">
                <h3 className="font-semibold text-zinc-900">{t.name}</h3>
                <Badge tone="draft">{t.format === "simple" ? "simple" : t.format === "html" ? "HTML" : "plain text"}</Badge>
              </div>
              <p className="truncate text-sm text-zinc-600">{t.subject || <em className="text-zinc-400">No subject</em>}</p>
              <p className="mt-2 line-clamp-3 text-xs text-zinc-500">{t.body.replace(/<[^>]+>/g, " ").slice(0, 220)}</p>
              <p className="mt-3 text-xs text-zinc-400">Edited {when(t.updated_at)}</p>
            </Card>
          </Link>
        ))}
      </div>
    </>
  );
}
