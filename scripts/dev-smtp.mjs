// Local test mail server: accepts any login on port 2525 and saves each email to data/dev-inbox/.
// Use it as a sending account (host localhost, port 2525, SSL off) to try Mailroom without emailing anyone.
import { SMTPServer } from "smtp-server";
import fs from "node:fs";
import path from "node:path";

const dir = path.join(process.cwd(), "data", "dev-inbox");
fs.mkdirSync(dir, { recursive: true });
const reject = new Set((process.env.REJECT || "bounce@example.com").split(","));

const server = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS"],
  allowInsecureAuth: true,
  onAuth(auth, _s, cb) { cb(null, { user: auth.username }); },
  onRcptTo(addr, _s, cb) {
    if (reject.has(addr.address.toLowerCase())) {
      const err = new Error("5.1.1 The email account that you tried to reach does not exist (user unknown)");
      err.responseCode = 550;
      return cb(err);
    }
    cb();
  },
  onData(stream, session, cb) {
    const chunks = [];
    stream.on("data", (c) => chunks.push(c));
    stream.on("end", () => {
      const file = path.join(dir, `${Date.now()}-${session.envelope.rcptTo[0]?.address ?? "x"}.eml`);
      fs.writeFileSync(file, Buffer.concat(chunks));
      console.log("received ->", session.envelope.rcptTo.map((r) => r.address).join(","), path.basename(file));
      cb();
    });
  },
});
server.listen(2525, () => console.log("dev SMTP listening on 2525"));
