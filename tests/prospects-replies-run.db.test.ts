// Runs against a real Postgres only when QUOTA_TEST_DATABASE_URL is set; skipped otherwise.
// Only creates and removes rows whose ids start with "rr_".
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import type { MailboxReader, RawHeaderItem } from "../lib/prospects/imap";

const url = process.env.QUOTA_TEST_DATABASE_URL;
const skip = !url;
if (url) process.env.DATABASE_URL = url;

type Run = typeof import("../lib/prospects/replies");
let r: Run;
let prisma: typeof import("../lib/prisma").prisma;
let ImapConnectError: typeof import("../lib/prospects/imap").ImapConnectError;

const DAY = 24 * 60 * 60 * 1000;
const WS = "rr_wa";
const WS_STARTER = "rr_wb";
const NOW = new Date("2026-12-10T10:00:00Z");
const SENT = new Date("2026-12-01T10:00:00Z");
const ARRIVED = new Date("2026-12-02T10:00:00Z");
const LEASE = new Date(NOW.getTime() + 5 * 60_000);

async function cleanup() {
  await prisma.workspace.deleteMany({ where: { id: { startsWith: "rr_" } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "rr_" } } });
}

async function site(id: string, conn: Record<string, unknown> = {}, workspaceId = WS) {
  await prisma.siteProject.create({ data: { id, workspaceId, name: id, domain: `https://${id}.rr-test.example` } });
  await prisma.siteMailConnection.create({
    data: {
      siteProjectId: id,
      host: "smtp.rr-test.example",
      port: 465,
      username: "sales@rr-test.example",
      passwordEncrypted: "pw",
      fromName: "Sales",
      fromAddress: "sales@rr-test.example",
      connectedByUserId: "rr_u",
      imapEnabled: true,
      imapVerifiedAt: SENT,
      imapLeaseUntil: LEASE,
      ...conn
    }
  });
}

/** A SENT prospect with one SMTP send; returns it with the Message-ID of that send. */
async function prospect(siteProjectId: string, email: string, sentAt = SENT) {
  const domain = email.slice(email.indexOf("@") + 1);
  const p = await prisma.prospect.create({
    data: {
      workspaceId: WS,
      siteProjectId,
      domain,
      websiteUrl: `https://${domain}`,
      name: domain,
      email,
      source: "SEARCH",
      status: "SENT",
      sentAt,
      unsubscribeToken: randomUUID()
    }
  });
  const messageId = `<${randomUUID()}@rr-test.example>`;
  await prisma.prospectSentMessage.create({ data: { prospectId: p.id, messageId, sentAt } });
  return { ...p, messageId };
}

function fixture(name: string, replace: Record<string, string> = {}): string {
  let text = readFileSync(path.join(__dirname, "fixtures", "mail", name), "utf8");
  for (const [from, to] of Object.entries(replace)) text = text.split(from).join(to);
  return text;
}

type Msg = { uid: number; eml: string; at?: Date; failSource?: boolean; onSource?: () => void };

function fakeReader(uidValidity: string, msgs: Msg[], uidNext = Math.max(0, ...msgs.map((m) => m.uid)) + 1) {
  const calls: string[] = [];
  const item = (m: Msg): RawHeaderItem => {
    const block = m.eml.replace(/\r\n?/g, "\n").split("\n\n")[0];
    const fromLine = block.split("\n").find((l) => /^from:/i.test(l)) ?? "";
    const from = fromLine.match(/[^\s<>:]+@[^\s<>]+/)?.[0] ?? null;
    return { uid: m.uid, internalDate: m.at ?? ARRIVED, from, rawHeaders: Buffer.from(block + "\n\n") };
  };
  const sorted = [...msgs].sort((a, b) => a.uid - b.uid);
  const reader: MailboxReader = {
    uidValidity,
    uidNext,
    headersAfterUid: async (uid, limit) => {
      calls.push(`after:${uid}`);
      return sorted.filter((m) => m.uid > uid).slice(0, limit).map(item);
    },
    headersSince: async (since, limit) => {
      calls.push(`since:${since.toISOString()}`);
      return sorted.filter((m) => (m.at ?? ARRIVED).getTime() >= since.getTime()).slice(0, limit).map(item);
    },
    source: async (uid) => {
      const m = sorted.find((x) => x.uid === uid);
      if (!m) return Buffer.alloc(0);
      if (m.failSource) throw new Error("boom");
      m.onSource?.();
      return Buffer.from(m.eml);
    },
    close: async () => {
      calls.push("close");
    }
  };
  return { reader, calls };
}

function deps(reader: MailboxReader, replyClass: "INTERESTED" | "STOP" = "INTERESTED") {
  const classified: string[] = [];
  return {
    classified,
    deps: {
      open: async () => reader,
      classify: async (ctx: { subject: string; text: string }) => {
        classified.push(ctx.subject);
        return replyClass;
      },
      decrypt: (s: string) => s,
      now: () => NOW
    }
  };
}

const claimOf = (siteId: string) => ({ siteId, workspaceId: WS, leaseUntil: LEASE });
const conn = (siteId: string) => prisma.siteMailConnection.findUniqueOrThrow({ where: { siteProjectId: siteId } });
const lease = (siteId: string) => prisma.siteMailConnection.update({ where: { siteProjectId: siteId }, data: { imapLeaseUntil: LEASE } });

before(async () => {
  if (skip) return;
  r = await import("../lib/prospects/replies");
  prisma = (await import("../lib/prisma")).prisma;
  ImapConnectError = (await import("../lib/prospects/imap")).ImapConnectError;
  await cleanup();
  await prisma.user.create({ data: { id: "rr_u", email: "rr_u@rr-test.example" } });
  await prisma.user.create({ data: { id: "rr_u2", email: "rr_u2@rr-test.example" } });
  await prisma.workspace.create({ data: { id: WS, ownerId: "rr_u", plan: "PRO" } });
  await prisma.workspace.create({ data: { id: WS_STARTER, ownerId: "rr_u2", plan: "STARTER" } });
});

after(async () => {
  if (skip || !prisma) return;
  await cleanup();
  await prisma.$disconnect();
});

test("first read starts from headersSince, records a reply and stores the cursor; later reads continue after it", { skip }, async () => {
  await site("rr_s1");
  const p = await prospect("rr_s1", "ana@example.org");
  const reply = fixture("reply-plain.eml", { "<orig@example.com>": p.messageId });
  const auto = fixture("out-of-office.eml", { "<orig@example.com>": p.messageId });
  const first = fakeReader("100", [{ uid: 5, eml: reply }, { uid: 7, eml: auto }]);
  const d1 = deps(first.reader);

  const res = await r.readRepliesForSite(claimOf("rr_s1"), d1.deps);
  assert.deepEqual(res, { read: 2, replies: 1, bounces: 0, classified: 1, error: null });
  assert.deepEqual(first.calls, [`since:${SENT.toISOString()}`, "close"]);
  assert.deepEqual(d1.classified, ["Re: Quick question"]);

  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "REPLIED");
  assert.equal(row.replyMatch, "STRONG");
  assert.ok(row.replySnippet?.includes("sounds interesting"));
  assert.ok(!row.replySnippet?.includes("We help with SEO"));
  assert.equal(row.replyClass, "INTERESTED");

  let c = await conn("rr_s1");
  assert.equal(c.imapUidValidity, "100");
  assert.equal(c.imapLastUid, 7);
  assert.equal(c.imapCheckedAt?.getTime(), NOW.getTime());
  assert.equal(c.imapError, null);
  assert.equal(c.imapLeaseUntil, null);

  // Second read: continues after the stored UID.
  await lease("rr_s1");
  const second = fakeReader("100", [{ uid: 5, eml: reply }, { uid: 7, eml: auto }, { uid: 9, eml: auto }]);
  await r.readRepliesForSite(claimOf("rr_s1"), deps(second.reader).deps);
  assert.equal(second.calls[0], "after:7");
  c = await conn("rr_s1");
  assert.equal(c.imapLastUid, 9);

  // Nothing new: the cursor stays where it was.
  await lease("rr_s1");
  const idle = fakeReader("100", [{ uid: 9, eml: auto }]);
  await r.readRepliesForSite(claimOf("rr_s1"), deps(idle.reader).deps);
  assert.equal(idle.calls[0], "after:9");
  assert.equal((await conn("rr_s1")).imapLastUid, 9);

  // A changed UIDVALIDITY starts again from headersSince.
  await lease("rr_s1");
  const reset = fakeReader("200", [{ uid: 1, eml: auto }]);
  await r.readRepliesForSite(claimOf("rr_s1"), deps(reset.reader).deps);
  assert.equal(reset.calls[0], `since:${SENT.toISOString()}`);
  c = await conn("rr_s1");
  assert.equal(c.imapUidValidity, "200");
  assert.equal(c.imapLastUid, 1);
});

test("the lookback is capped at 60 days before now", { skip }, async () => {
  await site("rr_s9");
  await prospect("rr_s9", "old@rr-old.example", new Date(NOW.getTime() - 90 * DAY));
  const { reader, calls } = fakeReader("1", []);
  await r.readRepliesForSite(claimOf("rr_s9"), deps(reader).deps);
  assert.equal(calls[0], `since:${new Date(NOW.getTime() - 60 * DAY).toISOString()}`);
  assert.equal((await conn("rr_s9")).imapLastUid, null);
});

test("with no SMTP send ever, the cursor is set to uidNext - 1 and nothing is read", { skip }, async () => {
  await site("rr_s8");
  const { reader, calls } = fakeReader("300", [], 42);
  const res = await r.readRepliesForSite(claimOf("rr_s8"), deps(reader).deps);
  assert.equal(res.read, 0);
  assert.deepEqual(calls, ["close"]);
  const c = await conn("rr_s8");
  assert.equal(c.imapUidValidity, "300");
  assert.equal(c.imapLastUid, 41);
  assert.equal(c.imapLeaseUntil, null);
});

test("a changed uidValidity whose first item throws stores the new validity with no cursor", { skip }, async () => {
  await site("rr_s2", { imapUidValidity: "100", imapLastUid: 50 });
  const p = await prospect("rr_s2", "ana@example.org");
  const reply = fixture("reply-plain.eml", { "<orig@example.com>": p.messageId });
  const bad = fakeReader("200", [{ uid: 1, eml: reply, failSource: true }]);
  const res = await r.readRepliesForSite(claimOf("rr_s2"), deps(bad.reader).deps);
  assert.equal(res.error, "failed");
  assert.equal(res.read, 0);
  let c = await conn("rr_s2");
  assert.equal(c.imapUidValidity, "200");
  assert.equal(c.imapLastUid, null);
  assert.equal(c.imapError, "failed");
  assert.equal(c.imapLeaseUntil, null);

  await lease("rr_s2");
  const good = fakeReader("200", [{ uid: 1, eml: reply }]);
  const res2 = await r.readRepliesForSite(claimOf("rr_s2"), deps(good.reader).deps);
  assert.equal(good.calls[0], `since:${SENT.toISOString()}`);
  assert.equal(res2.replies, 1);
  c = await conn("rr_s2");
  assert.equal(c.imapLastUid, 1);
  assert.equal(c.imapError, null);
});

test("a throw on UID 3 of 5 keeps the cursor at 2; the next run resumes at 3 without re-recording 1 and 2", { skip }, async () => {
  await site("rr_s3", { imapUidValidity: "100", imapLastUid: 0 });
  const msgs: Msg[] = [];
  for (let i = 1; i <= 5; i++) {
    const p = await prospect("rr_s3", `ana@mid${i}.rr-test.example`);
    msgs.push({ uid: i, eml: fixture("reply-plain.eml", { "<orig@example.com>": p.messageId, "Quick question": `Q${i}` }) });
  }
  const first = fakeReader("100", msgs.map((m) => (m.uid === 3 ? { ...m, failSource: true } : m)));
  const d1 = deps(first.reader);
  const res = await r.readRepliesForSite(claimOf("rr_s3"), d1.deps);
  assert.deepEqual(res, { read: 2, replies: 2, bounces: 0, classified: 2, error: "failed" });
  assert.equal(first.calls[0], "after:0");
  assert.deepEqual(d1.classified, ["Re: Q1", "Re: Q2"]);
  assert.equal((await conn("rr_s3")).imapLastUid, 2);

  await lease("rr_s3");
  const second = fakeReader("100", msgs);
  const d2 = deps(second.reader);
  const res2 = await r.readRepliesForSite(claimOf("rr_s3"), d2.deps);
  assert.equal(second.calls[0], "after:2");
  assert.deepEqual(d2.classified, ["Re: Q3", "Re: Q4", "Re: Q5"]);
  assert.deepEqual(res2, { read: 3, replies: 3, bounces: 0, classified: 3, error: null });
  assert.equal((await conn("rr_s3")).imapLastUid, 5);
});

test("an auth error stores the code, frees the lease and leaves the cursor unchanged", { skip }, async () => {
  await site("rr_s4", { imapUidValidity: "100", imapLastUid: 7 });
  const res = await r.readRepliesForSite(claimOf("rr_s4"), {
    ...deps(fakeReader("100", []).reader).deps,
    open: async () => {
      throw new ImapConnectError("auth");
    }
  });
  assert.deepEqual(res, { read: 0, replies: 0, bounces: 0, classified: 0, error: "auth" });
  const c = await conn("rr_s4");
  assert.equal(c.imapError, "auth");
  assert.equal(c.imapLeaseUntil, null);
  assert.equal(c.imapUidValidity, "100");
  assert.equal(c.imapLastUid, 7);
  assert.equal(c.imapCheckedAt?.getTime(), NOW.getTime());
});

test("the final write is skipped when the lease is no longer held", { skip }, async () => {
  await site("rr_s7", { imapUidValidity: "100", imapLastUid: 3 });
  const other = new Date(LEASE.getTime() + 60_000);
  await prisma.siteMailConnection.update({ where: { siteProjectId: "rr_s7" }, data: { imapLeaseUntil: other } });
  const { reader } = fakeReader("100", [{ uid: 4, eml: fixture("out-of-office.eml") }]);
  await r.readRepliesForSite(claimOf("rr_s7"), deps(reader).deps);
  const c = await conn("rr_s7");
  assert.equal(c.imapLastUid, 3);
  assert.equal(c.imapLeaseUntil?.getTime(), other.getTime());
  assert.equal(c.imapCheckedAt, null);
});

test("settings saved during a run are not overwritten with the old mailbox's cursor", { skip }, async () => {
  await site("rr_s10", { imapUidValidity: "1", imapLastUid: 3 });
  const { reader } = fakeReader("1", [{ uid: 4, eml: fixture("out-of-office.eml") }]);
  await r.readRepliesForSite(claimOf("rr_s10"), {
    ...deps(reader).deps,
    open: async () => {
      // The owner saves another mailbox meanwhile (the save action resets verification and cursor).
      await prisma.siteMailConnection.update({
        where: { siteProjectId: "rr_s10" },
        data: { imapHost: "imap2.rr-test.example", imapVerifiedAt: null, imapUidValidity: null, imapLastUid: null }
      });
      return reader;
    }
  });
  const c = await conn("rr_s10");
  assert.equal(c.imapUidValidity, null);
  assert.equal(c.imapLastUid, null);
  assert.equal(c.imapLeaseUntil, null);
});

test("a weak STOP is recorded and classified but never suppressed", { skip }, async () => {
  await site("rr_s5", { imapUidValidity: "100", imapLastUid: 0 });
  const p = await prospect("rr_s5", "ana@rr-weak.example");
  const eml = fixture("reply-html.eml", { "In-Reply-To: <orig@example.com>\n": "", "ana@example.org": "ana@rr-weak.example" });
  const d = deps(fakeReader("100", [{ uid: 1, eml }]).reader, "STOP");
  const res = await r.readRepliesForSite(claimOf("rr_s5"), d.deps);
  assert.equal(res.replies, 1);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "REPLIED");
  assert.equal(row.replyMatch, "WEAK");
  assert.equal(row.replyClass, "STOP");
  assert.equal(await prisma.prospectSuppression.count({ where: { workspaceId: WS } }), 0);
});

test("a permanent bounce marks the prospect BOUNCED; a delayed one and an epoch-0 message are skipped", { skip }, async () => {
  await site("rr_s6", { imapUidValidity: "100", imapLastUid: 0 });
  const hard = await prospect("rr_s6", "nobody@example.test");
  const soft = await prospect("rr_s6", "full@rr-soft.example");
  const msgs: Msg[] = [
    { uid: 1, eml: fixture("dsn-5.1.1.eml", { "<orig@example.com>": hard.messageId }) },
    { uid: 2, eml: fixture("dsn-4.2.2.eml", { "<orig2@example.com>": soft.messageId, "full@example.test": "full@rr-soft.example" }) },
    { uid: 3, eml: fixture("reply-plain.eml", { "<orig@example.com>": soft.messageId }), at: new Date(0) }
  ];
  const res = await r.readRepliesForSite(claimOf("rr_s6"), deps(fakeReader("100", msgs).reader).deps);
  assert.deepEqual(res, { read: 3, replies: 0, bounces: 1, classified: 0, error: null });
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: hard.id } })).status, "BOUNCED");
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: soft.id } })).status, "SENT");
  assert.equal((await conn("rr_s6")).imapLastUid, 3);
});

test("purge clears a 181-day-old snippet and keeps a 179-day-old one", { skip }, async () => {
  await prisma.siteProject.create({ data: { id: "rr_sp", workspaceId: WS, name: "rr_sp", domain: "https://rr-sp.rr-test.example" } });
  const old = await prospect("rr_sp", "a@rr-purge-old.example");
  const fresh = await prospect("rr_sp", "a@rr-purge-new.example");
  const replied = (days: number) => ({ status: "REPLIED" as const, repliedAt: new Date(NOW.getTime() - days * DAY), replySnippet: "hi", replySubject: "Re" });
  await prisma.prospect.update({ where: { id: old.id }, data: replied(181) });
  await prisma.prospect.update({ where: { id: fresh.id }, data: replied(179) });
  assert.ok((await r.purgeOldReplySnippets(NOW)) >= 1);
  const o = await prisma.prospect.findUniqueOrThrow({ where: { id: old.id } });
  const f = await prisma.prospect.findUniqueOrThrow({ where: { id: fresh.id } });
  assert.equal(o.replySnippet, null);
  assert.equal(o.replySubject, null);
  assert.equal(o.status, "REPLIED");
  assert.equal(f.replySnippet, "hi");
  assert.equal(f.replySubject, "Re");
});

test("claim takes a due mailbox and skips unverified, recently checked, leased and no-plan ones", { skip }, async () => {
  const base = { imapLeaseUntil: null };
  await site("rr_c_ok", base);
  await site("rr_c_unverified", { ...base, imapVerifiedAt: null });
  await site("rr_c_recent", { ...base, imapCheckedAt: new Date(NOW.getTime() - 5 * 60_000) });
  await site("rr_c_disabled", { ...base, imapEnabled: false });
  await site("rr_c_leased", { imapLeaseUntil: new Date(NOW.getTime() + 60_000) });
  await site("rr_c_starter", base, WS_STARTER);

  assert.equal(await r.hasDueMailbox(NOW), true);
  const claimed: string[] = [];
  for (let i = 0; i < 200; i++) {
    const claim = await r.claimDueMailbox(NOW);
    if (!claim) break;
    claimed.push(claim.siteId);
    if (claim.siteId === "rr_c_ok") {
      assert.equal(claim.workspaceId, WS);
      assert.equal(claim.leaseUntil.getTime(), NOW.getTime() + 5 * 60_000);
    }
  }
  assert.ok(claimed.includes("rr_c_ok"));
  for (const id of ["rr_c_unverified", "rr_c_recent", "rr_c_disabled", "rr_c_leased", "rr_c_starter"]) assert.ok(!claimed.includes(id), id);
  assert.equal((await conn("rr_c_ok")).imapLeaseUntil?.getTime(), NOW.getTime() + 5 * 60_000);
  assert.equal(await r.claimDueMailbox(NOW).then((c) => c?.siteId === "rr_c_ok"), false);
});

test("a classify call slower than the timeout counts as failed and the run still finishes", { skip }, async () => {
  await site("rr_f1", { imapUidValidity: "100", imapLastUid: 0 });
  const p = await prospect("rr_f1", "ana@rr-slow.example");
  const eml = fixture("reply-plain.eml", { "<orig@example.com>": p.messageId });
  const { reader } = fakeReader("100", [{ uid: 1, eml }]);
  let calls = 0;
  const res = await r.readRepliesForSite(claimOf("rr_f1"), {
    ...deps(reader).deps,
    classify: async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 400));
      return "INTERESTED" as const;
    },
    classifyTimeoutMs: 20
  });
  assert.deepEqual(res, { read: 1, replies: 1, bounces: 0, classified: 0, error: null });
  assert.ok(calls >= 1);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "REPLIED");
  assert.equal(row.replyClass, null);
  assert.ok(row.replyClassifyAttempts >= 1);
  const c = await conn("rr_f1");
  assert.equal(c.imapLastUid, 1);
  assert.equal(c.imapLeaseUntil, null);
});

test("past the deadline a reply in progress is recorded without classifying, and the retry step makes no calls", { skip }, async () => {
  await site("rr_f2", { imapUidValidity: "100", imapLastUid: 0 });
  const pending = await prospect("rr_f2", "a@rr-pending.example");
  await prisma.prospect.update({
    where: { id: pending.id },
    data: { status: "REPLIED", repliedAt: ARRIVED, repliedVia: "IMAP", replyMatch: "STRONG", replySubject: "Re", replySnippet: "hi" }
  });
  const p = await prospect("rr_f2", "ana@rr-late.example");
  let clock = NOW;
  const eml = fixture("reply-plain.eml", { "<orig@example.com>": p.messageId });
  // The clock passes the deadline while the message body is being fetched.
  const { reader } = fakeReader("100", [{ uid: 1, eml, onSource: () => void (clock = new Date(NOW.getTime() + 1000)) }]);
  const d = deps(reader);
  const res = await r.readRepliesForSite(claimOf("rr_f2"), { ...d.deps, now: () => clock, deadlineMs: 500 });
  assert.deepEqual(res, { read: 1, replies: 1, bounces: 0, classified: 0, error: null });
  assert.deepEqual(d.classified, []);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).replyClassifyAttempts, 0);
  assert.equal((await conn("rr_f2")).imapLastUid, 1);

  // The next run retries both.
  await lease("rr_f2");
  const next = deps(fakeReader("100", []).reader);
  await r.readRepliesForSite(claimOf("rr_f2"), next.deps);
  assert.equal(next.classified.length, 2);
});

test("an exception escaping the run stores imapError failed, frees the lease and closes the reader", { skip }, async () => {
  await site("rr_f3", { imapUidValidity: "100", imapLastUid: 4 });
  let closed = false;
  const reader = {
    get uidValidity(): string {
      throw new Error("broken");
    },
    uidNext: 5,
    headersAfterUid: async () => [],
    headersSince: async () => [],
    source: async () => Buffer.alloc(0),
    close: async () => void (closed = true)
  } as MailboxReader;
  await assert.rejects(r.readRepliesForSite(claimOf("rr_f3"), deps(reader).deps));
  const c = await conn("rr_f3");
  assert.equal(c.imapError, "failed");
  assert.equal(c.imapLeaseUntil, null);
  assert.equal(c.imapLastUid, 4);
  assert.equal(closed, true);
});

test("with no SMTP send and a non-numeric uidNext, the cursor is stored as null", { skip }, async () => {
  await site("rr_f4");
  const { reader } = fakeReader("7", [], Number.NaN);
  await r.readRepliesForSite(claimOf("rr_f4"), deps(reader).deps);
  const c = await conn("rr_f4");
  assert.equal(c.imapUidValidity, "7");
  assert.equal(c.imapLastUid, null);
});

test("the first read starts from an SMTP send made before ProspectSentMessage existed, the earlier of the two", { skip }, async () => {
  await site("rr_s20");
  const legacy = new Date("2026-11-20T10:00:00Z");
  await prisma.prospect.create({
    data: {
      workspaceId: WS,
      siteProjectId: "rr_s20",
      domain: "legacy.rr-test.example",
      websiteUrl: "https://legacy.rr-test.example",
      name: "legacy",
      email: "info@legacy.rr-test.example",
      source: "SEARCH",
      status: "SENT",
      sentAt: legacy,
      sentVia: "SMTP",
      unsubscribeToken: randomUUID()
    }
  });
  // A MANUAL send earlier still does not count.
  await prisma.prospect.create({
    data: {
      workspaceId: WS,
      siteProjectId: "rr_s20",
      domain: "manual.rr-test.example",
      websiteUrl: "https://manual.rr-test.example",
      name: "manual",
      email: "info@manual.rr-test.example",
      source: "SEARCH",
      status: "SENT",
      sentAt: new Date("2026-11-10T10:00:00Z"),
      sentVia: "MANUAL",
      unsubscribeToken: randomUUID()
    }
  });
  const only = fakeReader("1", []);
  await r.readRepliesForSite(claimOf("rr_s20"), deps(only.reader).deps);
  assert.equal(only.calls[0], `since:${legacy.toISOString()}`);

  // With a later ProspectSentMessage too, the earlier legacy send still wins.
  await prospect("rr_s20", "new@rr-new.example");
  await prisma.siteMailConnection.update({ where: { siteProjectId: "rr_s20" }, data: { imapUidValidity: null, imapLastUid: null, imapLeaseUntil: LEASE } });
  const both = fakeReader("1", []);
  await r.readRepliesForSite(claimOf("rr_s20"), deps(both.reader).deps);
  assert.equal(both.calls[0], `since:${legacy.toISOString()}`);
});

test("a message from the connection's own address is skipped as processed, never recorded as a reply", { skip }, async () => {
  await site("rr_s21", { imapUidValidity: "100", imapLastUid: 0 });
  const p = await prospect("rr_s21", "ana@rr-own.example");
  const own = fixture("reply-plain.eml", { "<orig@example.com>": p.messageId, "ana@example.org": "Sales@RR-Test.example" });
  const d = deps(fakeReader("100", [{ uid: 1, eml: own }]).reader);
  const res = await r.readRepliesForSite(claimOf("rr_s21"), d.deps);
  assert.equal(res.read, 1);
  assert.equal(res.replies, 0);
  assert.deepEqual(d.classified, []);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).status, "SENT");
  assert.equal((await conn("rr_s21")).imapLastUid, 1);
});
