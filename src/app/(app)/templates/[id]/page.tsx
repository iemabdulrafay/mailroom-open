import Link from "next/link";
import { notFound } from "next/navigation";
import { get } from "@/lib/db";
import type { Format } from "@/lib/render";
import { deleteTemplate, duplicateTemplate, saveTemplate } from "@/lib/actions/templates";
import { btn, Card, Field, Input, PageHeader } from "@/components/ui";
import { Flash } from "@/components/flash";
import { ConfirmButton } from "@/components/confirm-button";
import { EmailEditor } from "@/components/email-editor";

export default async function TemplatePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string }> }) {
  const id = Number((await params).id);
  const sp = await searchParams;
  const t = get<{ id: number; name: string; subject: string; format: Format; body: string }>("SELECT * FROM templates WHERE id = ?", id);
  if (!t) notFound();
  return (
    <>
      <PageHeader
        title={t.name}
        actions={
          <>
            <Link href="/templates" className={btn.secondary}>All templates</Link>
            <form action={duplicateTemplate.bind(null, id)}><button className={btn.secondary}>Duplicate</button></form>
            <form action={deleteTemplate.bind(null, id)}>
              <ConfirmButton message="Delete this template? Campaigns that used it keep their own copy." className={btn.danger}>Delete</ConfirmButton>
            </form>
          </>
        }
      />
      <Flash ok={sp.ok} />
      <form action={saveTemplate.bind(null, id)}>
        <Card>
          <div className="mb-4 max-w-md">
            <Field label="Template name"><Input name="name" defaultValue={t.name} /></Field>
          </div>
          <EmailEditor subject={t.subject} body={t.body} format={t.format} />
          <button className={btn.primary + " mt-6"}>Save template</button>
        </Card>
      </form>
    </>
  );
}
