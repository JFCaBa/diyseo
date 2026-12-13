import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { summarizeHeaders, parseReply, parseBounce } from "../lib/prospects/incoming";

const fx = (name: string) => readFileSync(path.join(__dirname, "fixtures", "mail", name));

test("parseReply drops the quote and signature", async () => {
  const r = await parseReply(fx("reply-plain.eml"));
  assert.equal(r.subject, "Re: Quick question");
  assert.match(r.text, /call me on Monday/);
  assert.doesNotMatch(r.text, /We help with SEO|wrote:/);
});

test("parseReply turns an HTML-only reply into plain text", async () => {
  const r = await parseReply(fx("reply-html.eml"));
  assert.match(r.text, /remove/);
  assert.doesNotMatch(r.text, /<p>|<b>/);
});

test("parseReply never throws and returns empty on empty or truncated input", async () => {
  assert.deepEqual(await parseReply(Buffer.alloc(0)), { subject: "", text: "" });
  const full = fx("dsn-5.1.1.eml");
  const cut = full.subarray(0, full.indexOf("Final-Recipient") + 10);
  await assert.doesNotReject(parseReply(cut));
  await assert.doesNotReject(parseBounce(cut));
});

test("parseReply cuts to the classify limit", async () => {
  const body = "word ".repeat(1000);
  const r = await parseReply(Buffer.from(`Subject: x\nContent-Type: text/plain\n\n${body}`));
  assert.equal(r.text.length, 2000);
});

const item = (raw: string, extra: Partial<{ from: string | null; internalDate: Date }> = {}) => ({
  uid: 7,
  internalDate: new Date("2026-12-01T10:00:00Z"),
  from: "Ana@Example.org" as string | null,
  rawHeaders: Buffer.from(raw),
  ...extra,
});

test("summarizeHeaders merges In-Reply-To and References, folded lines too", () => {
  const s = summarizeHeaders(
    item("In-Reply-To: <A@example.com>\r\nReferences: <b@example.com>\r\n <c@example.com>\r\nMessage-ID: <m@example.org>\r\n\r\n"),
  );
  assert.equal(s.uid, 7);
  assert.equal(s.fromAddress, "ana@example.org");
  assert.deepEqual(s.references, ["<a@example.com>", "<b@example.com>", "<c@example.com>"]);
  assert.equal(s.autoReply, false);
  assert.equal(s.maybeBounce, false);
  assert.equal(s.arrivedAt.toISOString(), "2026-12-01T10:00:00.000Z");
});

test("summarizeHeaders flags out-of-office, case-insensitive names", () => {
  const s = summarizeHeaders(item("auto-SUBMITTED: auto-replied\n\n"));
  assert.equal(s.autoReply, true);
});

test("summarizeHeaders flags bounces by report type or sender", () => {
  const a = summarizeHeaders(
    item('Content-Type: multipart/report;\r\n report-type=delivery-status; boundary="x"\r\n\r\n', { from: "x@example.org" }),
  );
  assert.equal(a.maybeBounce, true);
  const b = summarizeHeaders(item("Content-Type: text/plain\r\n\r\n", { from: "MAILER-DAEMON@example.org" }));
  assert.equal(b.maybeBounce, true);
  assert.equal(summarizeHeaders(item("", { from: null })).fromAddress, null);
});

test("parseBounce reads a permanent DSN with the original id", async () => {
  const b = await parseBounce(fx("dsn-5.1.1.eml"));
  assert.ok(b);
  assert.equal(b.permanent, true);
  assert.deepEqual(b.originalMessageIds, ["<orig@example.com>"]);
  assert.equal(b.finalRecipient, "nobody@example.test");
  assert.deepEqual(b.recipients, ["nobody@example.test"]);
});

test("parseBounce reads a temporary DSN with rfc822-headers", async () => {
  const b = await parseBounce(fx("dsn-4.2.2.eml"));
  assert.ok(b);
  assert.equal(b.permanent, false);
  assert.deepEqual(b.originalMessageIds, ["<orig2@example.com>"]);
});

test("parseBounce falls back to text for a MAILER-DAEMON without a report", async () => {
  const b = await parseBounce(fx("daemon-plain.eml"));
  assert.ok(b);
  assert.equal(b.permanent, true);
  assert.ok(b.originalMessageIds.includes("<orig3@example.com>"));
  assert.ok(b.recipients.includes("nobody@example.test"));
});

test("parseBounce returns null when no status is found", async () => {
  assert.equal(await parseBounce(fx("reply-plain.eml")), null);
  assert.equal(await parseBounce(Buffer.alloc(0)), null);
});

const report = (dsn: string, orig: string) =>
  Buffer.from(
    `From: MAILER-DAEMON@example.org\nSubject: x\nMIME-Version: 1.0\nContent-Type: multipart/report; report-type=delivery-status; boundary="B"\n\n--B\nContent-Type: text/plain\n\nStatus: 4.4.4 fake text\n\n--B\nContent-Type: message/delivery-status\n\n${dsn}\n\n--B\nContent-Type: message/rfc822\n\n${orig}\n\nbody\n--B--\n`,
  );

test("parseBounce ignores References of the embedded original", async () => {
  const b = await parseBounce(report("Final-Recipient: rfc822; a@example.test\nStatus: 5.1.1", "References: <x@example.com>\nFrom: s@example.com"));
  assert.ok(b);
  assert.deepEqual(b.originalMessageIds, []);
});

test("parseBounce on a report ignores Status in the human text", async () => {
  const b = await parseBounce(report("Final-Recipient: rfc822; a@example.test\nStatus: 5.1.1", "Message-ID: <o@example.com>"));
  assert.equal(b?.permanent, true);
  assert.equal(await parseBounce(report("Final-Recipient: rfc822; a@example.test", "Message-ID: <o@example.com>")), null);
});

test("parseBounce returns null for a normal sender with a Status line", async () => {
  const m = Buffer.from("From: Ana <ana@example.org>\nSubject: hi\nContent-Type: text/plain\n\nStatus: 5.1.1\nContact bob@example.test <o@example.com>\n");
  assert.equal(await parseBounce(m), null);
});

test("parseBounce returns null for a 2.x.x delivered notice", async () => {
  assert.equal(await parseBounce(report("Final-Recipient: rfc822; a@example.test\nStatus: 2.0.0", "Message-ID: <o@example.com>")), null);
});

test("parseBounce collects every recipient of a multi-block DSN", async () => {
  const b = await parseBounce(
    report(
      "Final-Recipient: rfc822; A@example.test\nOriginal-Recipient: rfc822;a@example.test\nStatus: 5.1.1\n\nFinal-Recipient: rfc822; b@example.test\nStatus: 5.1.1",
      "Message-ID: <o@example.com>",
    ),
  );
  assert.ok(b);
  assert.deepEqual(b.recipients, ["a@example.test", "b@example.test"]);
  assert.equal(b.finalRecipient, "a@example.test");
});

test("an SMTPUTF8 DSN (global-delivery-status) is read like a delivery-status report", async () => {
  const eml = fx("dsn-5.1.1.eml")
    .toString("utf8")
    .replace("From: Mail Delivery System <MAILER-DAEMON@example.org>", "From: Relay <relay@example.org>")
    .replace("report-type=delivery-status", "report-type=global-delivery-status")
    .replace("Content-Type: message/delivery-status", "Content-Type: message/global-delivery-status");
  const headerBlock = eml.split("\n\n")[0] + "\n\n";
  assert.equal(summarizeHeaders(item(headerBlock, { from: "relay@example.org" })).maybeBounce, true);
  const b = await parseBounce(Buffer.from(eml));
  assert.ok(b);
  assert.equal(b.permanent, true);
  assert.deepEqual(b.originalMessageIds, ["<orig@example.com>"]);
  assert.deepEqual(b.recipients, ["nobody@example.test"]);
});
