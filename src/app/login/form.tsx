"use client";
import { useActionState } from "react";
import { login } from "./actions";
import { btn, inputCls } from "@/components/ui";

export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(login, {});
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={next} />
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-zinc-700">Password</span>
        <input name="password" type="password" autoFocus required className={inputCls} />
      </label>
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      <button className={btn.primary + " w-full"} disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
