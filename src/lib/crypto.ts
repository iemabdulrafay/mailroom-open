import "server-only";
import crypto from "node:crypto";

function secret(): string {
  const s = process.env.APP_SECRET;
  if (!s || s.length < 32) {
    throw new Error("APP_SECRET is missing or shorter than 32 characters. Set it in .env.local.");
  }
  return s;
}

function key(): Buffer {
  return crypto.createHash("sha256").update("mailroom-enc:" + secret()).digest();
}

/** AES-256-GCM. Used for SMTP/IMAP passwords at rest. */
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64url")).join(".");
}

export function decrypt(packed: string): string {
  const [iv, tag, enc] = packed.split(".").map((p) => Buffer.from(p, "base64url"));
  const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

export function randomToken(bytes = 16): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

/** Short HMAC so tracked click links can't be turned into an open redirect. */
export function signUrl(token: string, url: string): string {
  return crypto
    .createHmac("sha256", secret())
    .update(token + "|" + url)
    .digest("base64url")
    .slice(0, 16);
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
