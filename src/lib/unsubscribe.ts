import "server-only";
import { get, run } from "./db";
import { suppress } from "./contacts";

/** Returns the email that was unsubscribed, or null if the token is unknown. */
export function unsubscribeByToken(contactToken: string, messageToken?: string | null): string | null {
  const c = get<{ id: number; email: string; status: string }>("SELECT id, email, status FROM contacts WHERE unsub_token = ?", contactToken);
  if (!c) return null;
  if (c.status === "subscribed") {
    const m = messageToken ? get<{ id: number; subject: string }>("SELECT id, subject FROM messages WHERE token = ?", messageToken) : undefined;
    suppress(c.id, "unsubscribed", m ? `From: ${m.subject}` : "Unsubscribe link");
    // Attach the event to the email it came from, for campaign stats.
    if (m) run("UPDATE events SET message_id = ? WHERE id = (SELECT MAX(id) FROM events WHERE contact_id = ? AND type = 'unsubscribe')", m.id, c.id);
  }
  return c.email;
}
