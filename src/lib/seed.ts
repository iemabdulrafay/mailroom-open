import { get, run } from "./db";

/** A few starter templates so the editor isn't empty on day one. */
export function seedTemplates() {
  if (get("SELECT 1 FROM settings WHERE key = 'seeded_templates'")) return;
  const t = [
    {
      name: "Newsletter",
      subject: "What's new this month",
      format: "simple",
      body: `# Hi {{first_name|there}},

Here's a quick round-up of what we've been working on this month.

## The big news

Write two or three sentences about your main update. Keep it short and say why it matters to the reader.

[button: Read more](https://example.com)

---

## Also worth a look

**Tip of the month:** one practical tip your readers can use today.

Thanks for reading,
Your name`,
    },
    {
      name: "Cold outreach – first touch",
      subject: "Quick question, {{first_name}}",
      format: "text",
      body: `Hi {{first_name|there}},

I came across {{company}} and noticed [something specific about their business].

We help [type of business] get [specific result] without [common pain]. For example, we recently [short proof].

Would it be worth a 15-minute call next week to see if this could work for {{company}}?

Best,
Your name`,
    },
    {
      name: "Cold outreach – follow-up",
      subject: "",
      format: "text",
      body: `Hi {{first_name|there}},

Just bumping this up in case it got buried. Happy to send a short example of what this could look like for {{company}} if that's easier.

Best,
Your name`,
    },
    {
      name: "Welcome email",
      subject: "Welcome, {{first_name|friend}}!",
      format: "simple",
      body: `# Welcome aboard, {{first_name|friend}}

Thanks for signing up. Here's what to expect: one useful email every couple of weeks, never spam.

To get started, here's our most popular resource:

[button: Get the guide](https://example.com)

If you ever have a question, just hit reply. A real person reads every email.`,
    },
  ];
  for (const x of t) run("INSERT INTO templates (name, subject, format, body) VALUES (?, ?, ?, ?)", x.name, x.subject, x.format, x.body);
  run("INSERT INTO settings (key, value) VALUES ('seeded_templates', '1')");
}
