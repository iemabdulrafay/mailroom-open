import { Mail } from "lucide-react";
import { LoginForm } from "./form";
import { isDesktop } from "@/lib/runtime";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm">
        <div className="mb-6 flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <Mail size={18} />
          </span>
          <span className="text-lg font-semibold">Mailroom</span>
        </div>
        {isDesktop() ? (
          <p className="text-sm text-zinc-600">Close this window and open Mailroom again from the Start menu or the tray icon.</p>
        ) : (
          <LoginForm next={next ?? "/"} />
        )}
      </div>
    </main>
  );
}
