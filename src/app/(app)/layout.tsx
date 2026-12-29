import { Mail, LogOut } from "lucide-react";
import { Nav } from "@/components/nav";
import { logout } from "../login/actions";
import { get, getSetting } from "@/lib/db";
import { seedTemplates } from "@/lib/seed";
import { isDesktop } from "@/lib/runtime";
import { resumeSender } from "@/lib/actions/senders";
import { bouncePausedSenders } from "@/lib/status";

export const dynamic = "force-dynamic";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  seedTemplates();
  const paused = getSetting("paused") === "1";
  const counts = {
    review: get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE status IN ('review', 'ai_pending')")!.n,
    inbox: get<{ n: number }>("SELECT COUNT(*) AS n FROM replies WHERE status = 'new'")!.n,
  };
  const bouncePaused = bouncePausedSenders();
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-zinc-200 bg-white p-4 md:flex">
        <div className="mb-6 flex items-center gap-2 px-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Mail size={16} />
          </span>
          <span className="font-semibold">Mailroom</span>
        </div>
        <Nav counts={counts} />
        <div className="mt-auto space-y-2">
          {paused && (
            <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
              Sending is paused (Settings)
            </div>
          )}
          {!isDesktop() && (
            <form action={logout}>
              <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-zinc-500 hover:bg-zinc-100">
                <LogOut size={16} /> Sign out
              </button>
            </form>
          )}
          <a href="https://hextara.com/" target="_blank" rel="noreferrer" className="block px-3 text-xs text-zinc-400 hover:text-zinc-600">
            Made by Hextara
          </a>
          <a href="https://github.com/iemabdulrafay/mailroom-open" target="_blank" rel="noreferrer" className="block px-3 text-xs text-zinc-400 hover:text-zinc-600">
            Source code (AGPL-3.0)
          </a>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-zinc-200 bg-white p-3 md:hidden">
          <details className="relative">
            <summary className="cursor-pointer list-none rounded-lg border border-zinc-300 px-3 py-1.5 text-sm">Menu</summary>
            <div className="absolute left-0 z-20 mt-2 w-64 rounded-xl border border-zinc-200 bg-white p-2 shadow-lg">
              <Nav counts={counts} />
            </div>
          </details>
          <span className="font-semibold">Mailroom</span>
        </header>
        {bouncePaused.map((s) => (
          <div key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-900">
            <span>
              <strong>Not sending from {s.from_email}:</strong> paused because too many emails bounced. Queued emails wait until you resume.
            </span>
            <form action={resumeSender.bind(null, s.id)}>
              <input type="hidden" name="back" value="/" />
              <button className="rounded-md bg-red-600 px-3 py-1 text-xs font-semibold text-white hover:bg-red-700">Resume sending</button>
            </form>
            <a href="/senders#bounced" className="text-xs underline">Which addresses bounced?</a>
          </div>
        ))}
        {/* The agent dashboard (/agents) runs full width and edge to edge on its own dark background. */}
        <main className="mx-auto w-full max-w-6xl flex-1 p-4 md:p-8 has-[.command-center]:max-w-none has-[.command-center]:p-0 md:has-[.command-center]:p-0">{children}</main>
      </div>
    </div>
  );
}
