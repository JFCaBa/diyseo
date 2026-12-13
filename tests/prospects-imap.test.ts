import assert from "node:assert/strict";
import { test } from "node:test";

import { en } from "@/lib/i18n/messages/en";
import {
  ImapConnectError,
  openInbox,
  type ImapConnectOptions,
  type ImapDeps,
  type ImapErrorCode,
  type ImapSettings,
  type MailboxReader
} from "@/lib/prospects/imap";

const settings: ImapSettings = { host: "imap.ejemplo.es", port: 993, username: "bob", password: "secret123" };

function fakeReader(overrides: Partial<MailboxReader> = {}): MailboxReader & { closed: number } {
  const reader = {
    closed: 0,
    uidValidity: "42",
    uidNext: 7,
    headersAfterUid: async () => [],
    headersSince: async () => [],
    source: async () => Buffer.from(""),
    close: async () => {
      reader.closed++;
    },
    ...overrides
  };
  return reader;
}

function deps(opts: { addresses?: string[] | Error; connectError?: unknown; reader?: MailboxReader } = {}) {
  const calls: ImapConnectOptions[] = [];
  const resolved: string[] = [];
  const d: ImapDeps = {
    resolve: async (host) => {
      resolved.push(host);
      if (opts.addresses instanceof Error) throw opts.addresses;
      return opts.addresses ?? ["8.8.8.8", "8.8.4.4"];
    },
    connect: async (o) => {
      calls.push(o);
      if (opts.connectError !== undefined) throw opts.connectError;
      return opts.reader ?? fakeReader();
    }
  };
  return { calls, resolved, deps: d };
}

async function expectCode(promise: Promise<unknown>, code: ImapErrorCode) {
  const err = await promise.then(
    () => assert.fail("expected openInbox to reject"),
    (e: unknown) => e
  );
  assert.ok(err instanceof ImapConnectError, `expected ImapConnectError, got ${String(err)}`);
  assert.equal(err.code, code);
  assert.equal(err.cause, undefined);
  assert.ok(!err.message.includes("secret123"));
  assert.ok(!err.message.includes("bob"));
  return err;
}

test("port 143 is refused before resolving or connecting", async () => {
  const d = deps();
  await expectCode(openInbox({ ...settings, port: 143 as unknown as 993 }, d.deps), "invalid_host");
  assert.equal(d.resolved.length, 0);
  assert.equal(d.calls.length, 0);
});

test("an IP literal host is invalid", async () => {
  const d = deps();
  await expectCode(openInbox({ ...settings, host: "10.0.0.1" }, d.deps), "invalid_host");
  assert.equal(d.resolved.length, 0);
  assert.equal(d.calls.length, 0);
});

test("localhost is invalid", async () => {
  const d = deps();
  await expectCode(openInbox({ ...settings, host: "localhost" }, d.deps), "invalid_host");
  assert.equal(d.calls.length, 0);
});

test("a loopback address is blocked and nothing connects", async () => {
  const d = deps({ addresses: ["127.0.0.1"] });
  await expectCode(openInbox(settings, d.deps), "blocked_address");
  assert.equal(d.calls.length, 0);
});

test("one private address among public ones is blocked", async () => {
  const d = deps({ addresses: ["8.8.8.8", "192.168.1.10"] });
  await expectCode(openInbox(settings, d.deps), "blocked_address");
  assert.equal(d.calls.length, 0);
});

test("a DNS failure or no addresses is failed without connecting", async () => {
  const d1 = deps({ addresses: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
  await expectCode(openInbox(settings, d1.deps), "failed");
  const d2 = deps({ addresses: [] });
  await expectCode(openInbox(settings, d2.deps), "failed");
  assert.equal(d1.calls.length + d2.calls.length, 0);
});

test("an authentication failure maps to auth and carries no server text", async () => {
  const serverError = Object.assign(new Error("Command failed: [AUTHENTICATIONFAILED] Invalid credentials (Failure)"), {
    authenticationFailed: true,
    responseText: "Invalid credentials (Failure)"
  });
  const err = await expectCode(openInbox(settings, deps({ connectError: serverError }).deps), "auth");
  assert.equal(err.message, en.errors.imapAuth);
  assert.ok(!err.message.includes("Invalid credentials"));
});

test("any other connect error is failed with the fixed text", async () => {
  const err = await expectCode(
    openInbox(settings, deps({ connectError: Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }) }).deps),
    "failed"
  );
  assert.equal(err.message, en.errors.imapFailed);
  await expectCode(openInbox(settings, deps({ connectError: "boom" }).deps), "failed");
});

test("success connects to the first vetted address with the host as TLS servername", async () => {
  const d = deps({ addresses: ["8.8.8.8", "8.8.4.4"] });
  const reader = await openInbox({ ...settings, host: " IMAP.Ejemplo.es " }, d.deps);
  assert.deepEqual(d.resolved, ["imap.ejemplo.es"]);
  assert.equal(d.calls.length, 1);
  assert.deepEqual(d.calls[0], {
    ip: "8.8.8.8",
    servername: "imap.ejemplo.es",
    port: 993,
    auth: { user: "bob", pass: "secret123" }
  });
  assert.equal(reader.uidValidity, "42");
  assert.equal(reader.uidNext, 7);
  await reader.close();
});

test("reader errors after connecting become the fixed failed error", async () => {
  const inner = fakeReader({
    headersAfterUid: async () => {
      throw new Error("NO server said something private");
    }
  });
  const reader = await openInbox(settings, deps({ reader: inner }).deps);
  await expectCode(reader.headersAfterUid(0, 10), "failed");
  await reader.close();
  assert.equal(inner.closed, 1);
});

test("the error texts are the en.errors ones", () => {
  assert.equal(new ImapConnectError("invalid_host").message, en.errors.imapInvalidHost);
  assert.equal(new ImapConnectError("blocked_address").message, en.errors.imapBlockedAddress);
  assert.equal(new ImapConnectError("auth").message, en.errors.imapAuth);
  assert.equal(new ImapConnectError("failed").message, en.errors.imapFailed);
  assert.equal(en.errors.imapInvalidHost, "The mailbox server address is not valid.");
  assert.equal(en.errors.imapBlockedAddress, "That mailbox server address is not allowed.");
  assert.equal(en.errors.imapAuth, "The mailbox rejected the username or password.");
  assert.equal(en.errors.imapFailed, "We could not read the mailbox. Check the server and try again.");
});
