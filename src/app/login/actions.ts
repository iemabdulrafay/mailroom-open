"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createSessionValue, SESSION_COOKIE } from "@/lib/session";
import { safeEqual } from "@/lib/crypto";

export async function login(_: unknown, form: FormData): Promise<{ error?: string }> {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected || !process.env.APP_SECRET) return { error: "ADMIN_PASSWORD and APP_SECRET must be set in .env.local." };
  const given = String(form.get("password") ?? "");
  if (!safeEqual(given, expected)) {
    await new Promise((r) => setTimeout(r, 600));
    return { error: "Wrong password." };
  }
  const s = await createSessionValue();
  (await cookies()).set(SESSION_COOKIE, s.value, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && (process.env.APP_URL ?? "").startsWith("https"),
    maxAge: s.maxAge,
    path: "/",
  });
  const next = String(form.get("next") ?? "/");
  redirect(next.startsWith("/") && !next.startsWith("//") ? next : "/");
}

export async function logout() {
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}
