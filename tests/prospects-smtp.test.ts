import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";

import SMTPConnection from "nodemailer/lib/smtp-connection";

import { en } from "@/lib/i18n/messages/en";
import {
  SmtpSendError,
  SmtpTransportFailure,
  runSmtpSession,
  sendMail,
  smtpConnectionOptions,
  type SmtpConnectionLike,
  type SmtpDeps,
  type SmtpErrorCode,
  type SmtpSettings
} from "@/lib/prospects/smtp";

const settings: SmtpSettings = {
  host: "smtp.ejemplo.es",
  port: 587,
  username: "bob",
  password: "secret123",
  fromName: "Academia Ejemplo",
  fromAddress: "info@ejemplo.es",
  replyTo: "hola@ejemplo.es"
};

const mail = { to: "info@destino.es", subject: "Una idea para vuestro blog", text: "Hola" };

type TransportCall = { opts: Parameters<Parameters<typeof sendMail>[2]["transport"]>[0]; message: Record<string, unknown> };

function deps(opts: { addresses?: string[] | Error; transportError?: unknown } = {}) {
  const calls: TransportCall[] = [];
  const resolved: string[] = [];
  return {
    calls,
    resolved,
    deps: {
      resolve: async (host: string) => {
        resolved.push(host);
        if (opts.addresses instanceof Error) throw opts.addresses;
        return opts.addresses ?? ["8.8.8.8"];
      },
      transport: async (o: TransportCall["opts"], message: object) => {
        calls.push({ opts: o, message: message as Record<string, unknown> });
        if (opts.transportError !== undefined) throw opts.transportError;
        return { accepted: [mail.to] };
      }
    }
  };
}

async function expectCode(promise: Promise<unknown>, code: SmtpErrorCode) {
  const err = await promise.then(
    () => assert.fail("expected sendMail to reject"),
    (e: unknown) => e
  );
  assert.ok(err instanceof SmtpSendError, `expected SmtpSendError, got ${String(err)}`);
  assert.equal(err.code, code);
  assert.ok(!err.message.includes("secret123"));
  assert.ok(!err.message.includes("bob"));
  return err;
}

test("port 25 is refused before resolving or connecting", async () => {
  const d = deps();
  await expectCode(sendMail({ ...settings, port: 25 as unknown as 587 }, mail, d.deps), "invalid_host");
  assert.equal(d.resolved.length, 0);
  assert.equal(d.calls.length, 0);
});

test("localhost is an invalid host", async () => {
  const d = deps();
  await expectCode(sendMail({ ...settings, host: "localhost" }, mail, d.deps), "invalid_host");
  assert.equal(d.resolved.length, 0);
  assert.equal(d.calls.length, 0);
});

test("an IP literal host is an invalid host", async () => {
  const d = deps();
  await expectCode(sendMail({ ...settings, host: "127.0.0.1" }, mail, d.deps), "invalid_host");
  assert.equal(d.calls.length, 0);
});

test("a private address is blocked and the transport never runs", async () => {
  const d = deps({ addresses: ["10.0.0.5"] });
  await expectCode(sendMail(settings, mail, d.deps), "blocked_address");
  assert.equal(d.calls.length, 0);
});

test("one private address among public ones is blocked", async () => {
  const d = deps({ addresses: ["8.8.8.8", "192.168.1.10"] });
  await expectCode(sendMail(settings, mail, d.deps), "blocked_address");
  assert.equal(d.calls.length, 0);
});

test("no addresses from DNS is rejected without connecting", async () => {
  const d = deps({ addresses: [] });
  await expectCode(sendMail(settings, mail, d.deps), "rejected");
  assert.equal(d.calls.length, 0);
});

test("a DNS failure is rejected without connecting", async () => {
  const d = deps({ addresses: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
  await expectCode(sendMail(settings, mail, d.deps), "rejected");
  assert.equal(d.calls.length, 0);
});

test("EAUTH maps to auth and never echoes the server reply, username or password", async () => {
  const d = deps({ transportError: new SmtpTransportFailure("pre-body", "EAUTH", 535) });
  const err = await expectCode(sendMail(settings, mail, d.deps), "auth");
  assert.ok(!err.message.includes("535"));
  assert.equal(err.message, en.errors.smtpAuth);
});

test("a failure the transport tagged pre-body is rejected", async () => {
  const d = deps({ transportError: new SmtpTransportFailure("pre-body", "ETIMEDOUT") });
  await expectCode(sendMail(settings, mail, d.deps), "rejected");
});

test("a failure the transport tagged body is unknown, whatever the code", async () => {
  for (const code of ["ETIMEDOUT", "ECONNECTION", "EMESSAGE", "EENVELOPE"]) {
    const d = deps({ transportError: new SmtpTransportFailure("body", code, 554) });
    await expectCode(sendMail(settings, mail, d.deps), "unknown");
  }
});

test("a raw nodemailer error without a phase is unknown, even when tagged CONN", async () => {
  const d = deps({ transportError: Object.assign(new Error("Connection closed"), { code: "ECONNREFUSED", command: "CONN" }) });
  await expectCode(sendMail(settings, mail, d.deps), "unknown");
});

test("a non-object throw is unknown", async () => {
  const d = deps({ transportError: "boom" });
  await expectCode(sendMail(settings, mail, d.deps), "unknown");
});

test("an empty accepted list is rejected", async () => {
  const d = deps();
  d.deps.transport = async () => ({ accepted: [] });
  await expectCode(sendMail(settings, mail, d.deps), "rejected");
});

test("fromName with quotes and angle brackets reaches the transport unchanged as from.name", async () => {
  const d = deps();
  await sendMail({ ...settings, fromName: 'Academia "Ñ" <x>' }, mail, d.deps);
  assert.deepEqual(d.calls[0].message.from, { name: 'Academia "Ñ" <x>', address: "info@ejemplo.es" });
});

test("success on 587 connects to the resolved public IP with the host as TLS servername", async () => {
  const d = deps();
  const headers = { "List-Unsubscribe": "<https://diyseo.online/u/abc>" };
  await sendMail(settings, { ...mail, headers }, d.deps);

  assert.deepEqual(d.resolved, ["smtp.ejemplo.es"]);
  assert.equal(d.calls.length, 1);
  assert.deepEqual(d.calls[0].opts, {
    ip: "8.8.8.8",
    servername: "smtp.ejemplo.es",
    port: 587,
    secure: false,
    auth: { user: "bob", pass: "secret123" }
  });
  const message = d.calls[0].message;
  assert.equal(message.to, mail.to);
  assert.equal(message.subject, mail.subject);
  assert.equal(message.text, mail.text);
  assert.equal(message.replyTo, "hola@ejemplo.es");
  assert.deepEqual(message.headers, headers);
});

test("port 465 connects with implicit TLS and no replyTo when unset", async () => {
  const d = deps({ addresses: ["2606:4700:4700::1111", "8.8.8.8"] });
  await sendMail({ ...settings, port: 465, replyTo: null }, mail, d.deps);
  assert.equal(d.calls[0].opts.secure, true);
  assert.equal(d.calls[0].opts.port, 465);
  assert.equal(d.calls[0].opts.ip, "2606:4700:4700::1111");
  assert.equal("replyTo" in d.calls[0].message, false);
});

test("every SmtpSendError message is a static string in en.errors", () => {
  const codes: SmtpErrorCode[] = ["invalid_host", "blocked_address", "auth", "rejected", "unknown"];
  const catalog = new Set<string>(Object.values(en.errors));
  for (const code of codes) {
    assert.ok(catalog.has(new SmtpSendError(code).message), code);
  }
});

test("connection options: vetted IP, fixed EHLO name, TLS servername, STARTTLS required on 587", () => {
  const auth = { user: "bob", pass: "secret123" };
  const o587 = smtpConnectionOptions({ ip: "8.8.8.8", servername: "smtp.ejemplo.es", port: 587, secure: false, auth });
  assert.equal(o587.host, "8.8.8.8");
  assert.equal(o587.name, "diyseo.online");
  assert.equal(o587.servername, "smtp.ejemplo.es");
  assert.deepEqual(o587.tls, { servername: "smtp.ejemplo.es" });
  assert.equal(o587.requireTLS, true);
  assert.equal(o587.secure, false);
  assert.equal("auth" in o587, false);
  const o465 = smtpConnectionOptions({ ip: "8.8.8.8", servername: "smtp.ejemplo.es", port: 465, secure: true, auth });
  assert.equal(o465.secure, true);
  assert.equal(o465.requireTLS, false);
});

// ---- Real nodemailer SMTPConnection against a scripted local server ----

type Script = {
  greet?: boolean;
  ehlo?: string;
  auth?: string;
  mail?: string;
  rcpt?: string;
  data?: string;
  afterBody?: "reply" | "silent" | "close" | "reject";
};

async function fakeSmtp(script: Script = {}) {
  const transcript: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    let buffer = "";
    let inBody = false;
    const reply = (line: string) => socket.write(line + "\r\n");
    if (script.greet !== false) reply("220 fake ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (inBody) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          buffer = buffer.slice(end + 5);
          inBody = false;
          transcript.push("<body>");
          const after = script.afterBody ?? "reply";
          if (after === "reply") reply("250 queued");
          else if (after === "reject") reply("554 spam");
          else if (after === "close") socket.destroy();
          continue;
        }
        const eol = buffer.indexOf("\r\n");
        if (eol === -1) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        transcript.push(line);
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "EHLO") reply(script.ehlo ?? "250-fake\r\n250 AUTH PLAIN");
        else if (verb === "STARTTLS") reply("502 not supported");
        else if (verb === "AUTH") reply(script.auth ?? "235 ok");
        else if (verb === "MAIL") reply(script.mail ?? "250 ok");
        else if (verb === "RCPT") reply(script.rcpt ?? "250 ok");
        else if (verb === "DATA") {
          const answer = script.data ?? "354 go";
          reply(answer);
          if (answer.startsWith("354")) inBody = true;
        } else if (verb === "QUIT") {
          reply("221 bye");
          socket.end();
        } else reply("250 ok");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    transcript,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

const sessionAuth = { user: "bob", pass: "secret123" };
const sessionEnvelope = { from: "info@ejemplo.es", to: ["info@destino.es"] };
const sessionRaw = Buffer.from("Subject: Hola\r\n\r\nHola\r\n");

function connection(port: number, extra: Record<string, unknown> = {}): SmtpConnectionLike {
  const options = {
    ...smtpConnectionOptions({ ip: "127.0.0.1", servername: "smtp.ejemplo.es", port, secure: false, auth: sessionAuth }),
    connectionTimeout: 1_000,
    greetingTimeout: 300,
    socketTimeout: 300,
    ...extra
  };
  return new SMTPConnection(options) as unknown as SmtpConnectionLike;
}

async function sessionFailure(port: number, extra: Record<string, unknown> = {}) {
  const err = await runSmtpSession(connection(port, extra), sessionAuth, sessionEnvelope, sessionRaw).then(
    () => assert.fail("expected the session to fail"),
    (e: unknown) => e
  );
  assert.ok(err instanceof SmtpTransportFailure, `expected SmtpTransportFailure, got ${String(err)}`);
  assert.ok(!err.message.includes("secret123") && !err.message.includes("bob"));
  return err;
}

/** A transport that runs a real session against the local server, ignoring the vetted IP. */
function localTransport(port: number, extra: Record<string, unknown> = {}): SmtpDeps["transport"] {
  return (opts) => runSmtpSession(connection(port, extra), opts.auth, sessionEnvelope, sessionRaw);
}

async function sendThroughLocal(script: Script, extra: Record<string, unknown> = {}) {
  const server = await fakeSmtp(script);
  try {
    const d = deps();
    d.deps.transport = localTransport(server.port, extra);
    const outcome = await sendMail(settings, mail, d.deps).then(
      () => "sent" as const,
      (e: unknown) => {
        assert.ok(e instanceof SmtpSendError, `expected SmtpSendError, got ${String(e)}`);
        assert.ok(!e.message.includes("secret123") && !e.message.includes("bob"));
        return e.code;
      }
    );
    return { outcome, transcript: server.transcript };
  } finally {
    await server.close();
  }
}

test("session: a full exchange succeeds and greets with the fixed EHLO name", async () => {
  const { outcome, transcript } = await sendThroughLocal({});
  assert.equal(outcome, "sent");
  assert.equal(transcript[0], "EHLO diyseo.online");
  assert.ok(transcript.includes("<body>"));
});

test("session: a timeout tagged CONN after the body started is unknown", async () => {
  const server = await fakeSmtp({ afterBody: "silent" });
  try {
    const err = await sessionFailure(server.port);
    assert.equal(err.phase, "body");
    assert.equal(err.code, "ETIMEDOUT");
  } finally {
    await server.close();
  }
  assert.equal((await sendThroughLocal({ afterBody: "silent" })).outcome, "unknown");
});

test("session: the server closing after the body, before the final reply, is unknown", async () => {
  assert.equal((await sendThroughLocal({ afterBody: "close" })).outcome, "unknown");
});

test("session: a 5xx final reply after the body is unknown", async () => {
  assert.equal((await sendThroughLocal({ afterBody: "reject" })).outcome, "unknown");
});

test("session: the same timeout before the greeting is rejected", async () => {
  const server = await fakeSmtp({ greet: false });
  try {
    const err = await sessionFailure(server.port);
    assert.equal(err.phase, "pre-body");
    assert.equal(err.code, "ETIMEDOUT");
  } finally {
    await server.close();
  }
  assert.equal((await sendThroughLocal({ greet: false })).outcome, "rejected");
});

test("session: a refused connection is rejected", async () => {
  const server = await fakeSmtp();
  const port = server.port;
  await server.close();
  // nodemailer reports the refusal as ESOCKET (tagged CONN, like a post-DATA reset): only the phase tells them apart.
  const err = await sessionFailure(port);
  assert.equal(err.phase, "pre-body");
  assert.equal(err.code, "ESOCKET");
  const d = deps();
  d.deps.transport = localTransport(port);
  await expectCode(sendMail(settings, mail, d.deps), "rejected");
});

test("session: STARTTLS missing when required (port 587) is rejected", async () => {
  const { outcome, transcript } = await sendThroughLocal({}, { requireTLS: true });
  assert.equal(outcome, "rejected");
  assert.ok(transcript.includes("STARTTLS"));
  assert.ok(!transcript.some((line) => line.startsWith("AUTH")));
});

test("session: a 535 to AUTH is auth", async () => {
  const { outcome, transcript } = await sendThroughLocal({ auth: "535 bad password for user bob secret123" });
  assert.equal(outcome, "auth");
  assert.ok(!transcript.some((line) => line.startsWith("MAIL")));
});

test("session: a 550 to RCPT TO is rejected and no body is sent", async () => {
  const { outcome, transcript } = await sendThroughLocal({ rcpt: "550 no such user" });
  assert.equal(outcome, "rejected");
  assert.ok(!transcript.includes("<body>"));
});

test("session: a 5xx to MAIL FROM is rejected", async () => {
  assert.equal((await sendThroughLocal({ mail: "553 sender not allowed" })).outcome, "rejected");
});

test("session: a refused DATA command is rejected and no body is sent", async () => {
  const { outcome, transcript } = await sendThroughLocal({ data: "554 no thanks" });
  assert.equal(outcome, "rejected");
  assert.ok(!transcript.includes("<body>"));
});

test("the Message-ID is handed to the transport message", async () => {
  const d = deps();
  await sendMail(settings, { ...mail, messageId: "<m1@example.com>" }, d.deps);
  assert.equal(d.calls[0].message.messageId, "<m1@example.com>");
});

test("without a Message-ID the transport message has none of its own", async () => {
  const d = deps();
  await sendMail(settings, mail, d.deps);
  assert.equal("messageId" in d.calls[0].message, false);
});
