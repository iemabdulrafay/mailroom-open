import { all } from "@/lib/db";

const esc = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function GET(req: Request) {
  const u = new URL(req.url);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (u.searchParams.get("list")) {
    where.push("c.id IN (SELECT contact_id FROM list_members WHERE list_id = ?)");
    params.push(Number(u.searchParams.get("list")));
  }
  if (u.searchParams.get("tag")) {
    where.push("c.id IN (SELECT contact_id FROM contact_tags WHERE tag = ?)");
    params.push(u.searchParams.get("tag")!);
  }
  if (u.searchParams.get("status")) {
    where.push("c.status = ?");
    params.push(u.searchParams.get("status")!);
  }
  const rows = all<Record<string, string>>(
    `SELECT c.email, c.first_name, c.last_name, c.company, c.status, c.source, c.created_at, c.fields,
       (SELECT GROUP_CONCAT(tag, ';') FROM contact_tags t WHERE t.contact_id = c.id) AS tags
     FROM contacts c ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY c.id`,
    ...params,
  );
  const fieldKeys = new Set<string>();
  const parsed = rows.map((r) => {
    let f: Record<string, string> = {};
    try { f = JSON.parse(r.fields || "{}"); } catch {}
    Object.keys(f).forEach((k) => fieldKeys.add(k));
    return { ...r, f };
  });
  const head = ["email", "first_name", "last_name", "company", "tags", "status", "source", "created_at", ...fieldKeys];
  const lines = [head.join(",")];
  for (const r of parsed) {
    lines.push(
      head.map((h) => esc(h in r && h !== "f" ? (r as Record<string, unknown>)[h] : r.f[h])).join(","),
    );
  }
  return new Response(lines.join("\r\n"), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
}
