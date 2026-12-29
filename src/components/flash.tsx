import { Notice } from "./ui";

export function Flash({ ok, err }: { ok?: string; err?: string }) {
  if (!ok && !err) return null;
  return <div className="mb-4">{err ? <Notice tone="error">{err}</Notice> : <Notice tone="ok">{ok}</Notice>}</div>;
}
