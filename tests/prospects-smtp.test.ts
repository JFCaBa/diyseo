import assert from "node:assert/strict";
import { test } from "node:test";

import { en } from "@/lib/i18n/messages/en";
import { SmtpSendError, sendMail, type SmtpErrorCode, type SmtpSettings } from "@/lib/prospects/smtp";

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

function smtpError(fields: Record<string, unknown>) {
  return Object.assign(new Error(String(fields.response ?? "smtp failure for bob secret123")), fields);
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
  const d = deps({ transportError: smtpError({ code: "EAUTH", response: "535 bad password for user bob secret123", command: "AUTH PLAIN" }) });
  const err = await expectCode(sendMail(settings, mail, d.deps), "auth");
  assert.ok(!err.message.includes("535"));
  assert.equal(err.message, en.errors.smtpAuth);
});

test("a timeout during DATA is unknown", async () => {
  const d = deps({ transportError: smtpError({ code: "ETIMEDOUT", command: "DATA" }) });
  await expectCode(sendMail(settings, mail, d.deps), "unknown");
});

test("ECONNREFUSED on CONN is rejected", async () => {
  const d = deps({ transportError: smtpError({ code: "ECONNREFUSED", command: "CONN" }) });
  await expectCode(sendMail(settings, mail, d.deps), "rejected");
});

test("any failure on CONN is rejected", async () => {
  const d = deps({ transportError: smtpError({ code: "ETIMEDOUT", command: "CONN" }) });
  await expectCode(sendMail(settings, mail, d.deps), "rejected");
});

test("EENVELOPE 550 on RCPT TO is rejected", async () => {
  const d = deps({ transportError: smtpError({ code: "EENVELOPE", responseCode: 550, command: "RCPT TO" }) });
  await expectCode(sendMail(settings, mail, d.deps), "rejected");
});

test("a 5xx reply to MAIL FROM is rejected", async () => {
  const d = deps({ transportError: smtpError({ code: "EMESSAGE", responseCode: 553, command: "MAIL FROM" }) });
  await expectCode(sendMail(settings, mail, d.deps), "rejected");
});

test("a 4xx reply to RCPT TO is unknown", async () => {
  const d = deps({ transportError: smtpError({ code: "EMESSAGE", responseCode: 451, command: "RCPT TO" }) });
  await expectCode(sendMail(settings, mail, d.deps), "unknown");
});

test("a 5xx reply to DATA is unknown", async () => {
  const d = deps({ transportError: smtpError({ code: "EMESSAGE", responseCode: 554, command: "DATA" }) });
  await expectCode(sendMail(settings, mail, d.deps), "unknown");
});

test("ESOCKET with no command after the greeting is unknown", async () => {
  const d = deps({ transportError: smtpError({ code: "ESOCKET" }) });
  await expectCode(sendMail(settings, mail, d.deps), "unknown");
});

test("a non-object throw is unknown", async () => {
  const d = deps({ transportError: "boom" });
  await expectCode(sendMail(settings, mail, d.deps), "unknown");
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
