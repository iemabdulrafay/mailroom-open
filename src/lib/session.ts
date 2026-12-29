/**
 * Single-user session: a signed cookie holding an expiry time.
 * Uses Web Crypto so it runs in the proxy as well as in server code.
 */
export const SESSION_COOKIE = "mailroom_session";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

async function hmac(data: string): Promise<string> {
  const secret = process.env.APP_SECRET ?? "";
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return Buffer.from(sig).toString("base64url");
}

export async function createSessionValue(): Promise<{ value: string; maxAge: number }> {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE_SECONDS;
  return { value: `${exp}.${await hmac("session|" + exp)}`, maxAge: MAX_AGE_SECONDS };
}

export async function verifySessionValue(value: string | undefined): Promise<boolean> {
  if (!value || !process.env.APP_SECRET) return false;
  const [expStr, sig] = value.split(".");
  const exp = Number(expStr);
  if (!exp || exp < Date.now() / 1000 || !sig) return false;
  const expected = await hmac("session|" + exp);
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
