// Runs against a real Postgres only when QUOTA_TEST_DATABASE_URL is set; skipped otherwise.
// Only creates and removes rows whose ids start with "rc_".
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

const url = process.env.QUOTA_TEST_DATABASE_URL;
const skip = !url;
if (url) process.env.DATABASE_URL = url;

type Cls = typeof import("../lib/prospects/reply-classify");
let c: Cls;
let prisma: typeof import("../lib/prisma").prisma;

const WS = "rc_wa";
const SITE = "rc_sa";
const NOW = new Date("2026-12-10T10:00:00Z");

async function cleanup() {
  await prisma.workspace.deleteMany({ where: { id: { startsWith: "rc_" } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "rc_" } } });
}

async function prospect(domain: string, extra: Record<string, unknown> = {}) {
  return prisma.prospect.create({
    data: {
      workspaceId: WS,
      siteProjectId: SITE,
      domain,
      websiteUrl: `https://${domain}`,
      name: domain,
      email: `info@${domain}`,
      source: "SEARCH",
      status: "REPLIED",
      sentAt: new Date("2026-12-01T10:00:00Z"),
      repliedAt: new Date("2026-12-02T10:00:00Z"),
      repliedVia: "IMAP",
      replyMatch: "STRONG",
      unsubscribeToken: randomUUID(),
      ...extra
    }
  });
}

const input = (prospectId: string) => ({ workspaceId: WS, prospectId, subject: "Re: hi", text: "please stop" });
const ok = (replyClass: "STOP" | "INTERESTED" | "OTHER" = "STOP") => ({ classify: async () => replyClass });

before(async () => {
  if (skip) return;
  c = await import("../lib/prospects/reply-classify");
  prisma = (await import("../lib/prisma")).prisma;
  await cleanup();
  await prisma.user.create({ data: { id: "rc_u", email: "rc_u@rc-test.example" } });
  await prisma.workspace.create({ data: { id: WS, ownerId: "rc_u", plan: "PRO" } });
  await prisma.siteProject.create({ data: { id: SITE, workspaceId: WS, name: "s", domain: "https://rc-site.example" } });
});

after(async () => {
  if (skip || !prisma) return;
  await cleanup();
  await prisma.$disconnect();
});

test("the 101st reservation of a UTC day is refused; the next day works", { skip }, async () => {
  const ws = "rc_wb";
  await prisma.user.create({ data: { id: "rc_u2", email: "rc_u2@rc-test.example" } });
  await prisma.workspace.create({ data: { id: ws, ownerId: "rc_u2", plan: "PRO" } });
  assert.equal(await c.reserveReplyClassification(ws, NOW), true);
  await prisma.prospectReplyUsage.updateMany({ where: { workspaceId: ws }, data: { count: 99 } });
  assert.equal(await c.reserveReplyClassification(ws, NOW), true); // the 100th
  assert.equal(await c.reserveReplyClassification(ws, NOW), false);
  assert.equal(await c.reserveReplyClassification(ws, new Date("2026-12-11T00:00:01Z")), true);
});

test("a strong STOP stores the class and suppresses email and domain in the workspace", { skip }, async () => {
  const p = await prospect("stop1.rc-test.example");
  assert.equal(await c.classifyReply(input(p.id), ok("STOP"), NOW), "classified");
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.replyClass, "STOP");
  assert.ok(row.replyClassifiedAt);
  assert.equal(row.replyClassifyAttempts, 1);
  const rows = await prisma.prospectSuppression.findMany({ where: { workspaceId: WS, value: { in: ["info@stop1.rc-test.example", "stop1.rc-test.example"] } } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.reason === "REPLY_STOP"));
});

test("a weak STOP creates no rows", { skip }, async () => {
  const p = await prospect("stop2.rc-test.example", { replyMatch: "WEAK" });
  assert.equal(await c.classifyReply(input(p.id), ok("STOP"), NOW), "classified");
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).replyClass, "STOP");
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { contains: "stop2.rc-test.example" } } }), 0);
});

test("a STOP with a gmail.com email suppresses the email and the prospect domain, not gmail.com", { skip }, async () => {
  const p = await prospect("stop3.rc-test.example", { email: "owner.rc3@gmail.com" });
  await c.classifyReply(input(p.id), ok("STOP"), NOW);
  const rows = await prisma.prospectSuppression.findMany({ where: { workspaceId: WS, value: { in: ["owner.rc3@gmail.com", "stop3.rc-test.example", "gmail.com"] } } });
  assert.deepEqual(rows.map((r) => r.value).sort(), ["owner.rc3@gmail.com", "stop3.rc-test.example"]);
});

test("a prospect whose domain is gmail.com never suppresses gmail.com", { skip }, async () => {
  const { suppressReplyStop } = await import("../lib/prospects/replies-db");
  await prisma.$transaction((tx) => suppressReplyStop(tx, { workspaceId: WS, email: "someone.rc4@gmail.com", domain: "gmail.com" }, "REPLY_STOP"));
  const rows = await prisma.prospectSuppression.findMany({ where: { workspaceId: WS, value: { in: ["someone.rc4@gmail.com", "gmail.com"] } } });
  assert.deepEqual(rows.map((r) => r.value), ["someone.rc4@gmail.com"]);
});

test("applyReply stores the subject cut to 300 chars", { skip }, async () => {
  const { applyReply } = await import("../lib/prospects/replies-db");
  const p = await prospect("subj.rc-test.example", { status: "SENT", repliedAt: null, repliedVia: null, replyMatch: null });
  await applyReply({ siteId: SITE, workspaceId: WS, prospectId: p.id, strength: "WEAK", arrivedAt: new Date("2026-12-02T10:00:00Z"), subject: "x".repeat(900), text: "hello" }, NOW);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).replySubject?.length, 300);
});

test("3 failures leave the class null at 3 attempts, and classifyPending skips it", { skip }, async () => {
  const p = await prospect("fail.rc-test.example", { replySnippet: "snippet", replySubject: "s" });
  const bad = { classify: async () => { throw new Error("boom"); } };
  for (let i = 0; i < 3; i++) assert.equal(await c.classifyReply(input(p.id), bad, NOW), "failed");
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.replyClass, null);
  assert.equal(row.replyClassifyAttempts, 3);
  assert.equal(await c.classifyReply(input(p.id), ok(), NOW), "skipped");
  let called = 0;
  await c.classifyPending(SITE, WS, { classify: async () => { called++; return "OTHER"; } }, NOW);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).replyClass, null);
});

test("classifyPending classifies from the subject and snippet", { skip }, async () => {
  const p = await prospect("pend.rc-test.example", { replySnippet: "SNIP_TEXT", replySubject: "SUBJ_TEXT" });
  const seen: Array<{ subject: string; text: string }> = [];
  await c.classifyPending(SITE, WS, { classify: async (ctx) => { seen.push(ctx); return "INTERESTED"; } }, NOW);
  assert.ok(seen.some((s) => s.text === "SNIP_TEXT" && s.subject === "SUBJ_TEXT"));
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).replyClass, "INTERESTED");
});

test("a classified prospect is skipped", { skip }, async () => {
  const p = await prospect("done.rc-test.example", { replyClass: "OTHER" });
  assert.equal(await c.classifyReply(input(p.id), ok(), NOW), "skipped");
});

test("setReplyClass applies to SENT/REPLIED only, scoped, and never suppresses", { skip }, async () => {
  const p = await prospect("man.rc-test.example");
  assert.equal(await c.setReplyClass({ siteId: SITE, workspaceId: WS, prospectId: p.id, replyClass: "STOP" }), true);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).replyClass, "STOP");
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { contains: "man.rc-test.example" } } }), 0);
  assert.equal(await c.setReplyClass({ siteId: SITE, workspaceId: "other", prospectId: p.id, replyClass: "OTHER" }), false);
  const n = await prospect("new.rc-test.example", { status: "NEW" });
  assert.equal(await c.setReplyClass({ siteId: SITE, workspaceId: WS, prospectId: n.id, replyClass: "OTHER" }), false);
});
