// Minimal SMTP sink for the local GoTrue (tests/db/e2e-up.sh points GOTRUE_SMTP_HOST at 127.0.0.1:2500).
// Accepts every message and keeps it in memory; nothing is relayed. Test infra only.
import net from "node:net";

export function startSmtpSink(port = 2500) {
  const mails = [];
  const server = net.createServer((sock) => {
    let buf = "", data = false, msg = { to: [], body: "" };
    const say = (s) => sock.write(s + "\r\n");
    say("220 sink.test.invalid ESMTP");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let i;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) {
          if (line === ".") { data = false; mails.push(msg); msg = { to: [], body: "" }; say("250 OK queued"); }
          else msg.body += (line.startsWith("..") ? line.slice(1) : line) + "\n";
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO" || cmd === "HELO") { sock.write("250-sink.test.invalid\r\n250 8BITMIME\r\n"); }
        else if (cmd === "MAIL") say("250 OK");
        else if (cmd === "RCPT") { msg.to.push(line.replace(/^RCPT TO:\s*/i, "").replace(/[<>]/g, "")); say("250 OK"); }
        else if (cmd === "DATA") { data = true; say("354 End data with <CR><LF>.<CR><LF>"); }
        else if (cmd === "QUIT") { say("221 Bye"); sock.end(); }
        else say("250 OK");
      }
    });
    sock.on("error", () => {});
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({
    mails,
    // The first link in the newest mail to `to` (quoted-printable soft breaks and =3D decoded).
    async linkFor(to, { timeoutMs = 10000 } = {}) {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        const m = [...mails].reverse().find((x) => x.to.some((t) => t.toLowerCase() === to.toLowerCase()));
        if (m) {
          const text = m.body.replace(/=\r?\n/g, "").replace(/=3D/gi, "=").replace(/&amp;/g, "&");
          const link = (text.match(/https?:\/\/[^\s"'<>]+/) || [])[0];
          if (link) return link;
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(`no mail with a link for ${to}`);
    },
    close: () => new Promise((r) => server.close(r)),
  })));
}
