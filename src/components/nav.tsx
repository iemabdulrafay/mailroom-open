"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard, Users, ListChecks, FileText, Megaphone, Workflow, Inbox, Server, Settings, Send, CheckSquare, Bot, KanbanSquare, BarChart3,
} from "lucide-react";

const items = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/review", label: "Review", icon: CheckSquare, count: "review" },
  { href: "/inbox", label: "Inbox", icon: Inbox, count: "inbox" },
  { href: "/deals", label: "Deals", icon: KanbanSquare },
  { href: "/reports", label: "What's working", icon: BarChart3 },
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "/contacts", label: "Contacts", icon: Users },
  { href: "/lists", label: "Lists", icon: ListChecks },
  { href: "/campaigns", label: "Campaigns", icon: Megaphone },
  { href: "/sequences", label: "Sequences & automations", icon: Workflow },
  { href: "/templates", label: "Templates", icon: FileText },
  { href: "/outbox", label: "Outbox", icon: Send },
  { href: "/senders", label: "Sending accounts", icon: Server },
  { href: "/settings", label: "Settings", icon: Settings },
] as { href: string; label: string; icon: typeof Inbox; count?: "review" | "inbox" }[];

export function Nav({ counts = {} }: { counts?: Partial<Record<"review" | "inbox", number>> }) {
  const path = usePathname();
  return (
    <nav className="space-y-0.5">
      {items.map(({ href, label, icon: Icon, count }) => {
        const n = count ? (counts[count] ?? 0) : 0;
        const active = href === "/" ? path === "/" : path.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            className={
              "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors " +
              (active ? "bg-indigo-50 text-indigo-700" : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900")
            }
          >
            <Icon size={17} strokeWidth={2} />
            {label}
            {n > 0 && (
              <span className="ml-auto rounded-full bg-violet-600 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-white">{n}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
