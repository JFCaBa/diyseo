// Runs against a real Postgres only when QUOTA_TEST_DATABASE_URL is set; skipped otherwise.
// Only creates and removes rows whose ids start with "rf_".
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

const url = process.env.QUOTA_TEST_DATABASE_URL;
const skip = !url;
if (url) process.env.DATABASE_URL = url;

let cls: typeof import("../lib/prospects/reply-classify");
let db: typeof import("../lib/prospects/replies-db");
let claim: typeof import("../lib/prospects/claim");
let prisma: typeof import("../lib/prisma").prisma;

const WS = "rf_wa";
const SITE = "rf_sa";
const NOW = new Date("2026-12-10T10:00:00Z");
const SENT = new Date("2026-12-01T10:00:00Z");
const REPLIED = new Date("2026-12-02T10:00:00Z");

async function cleanup() {
  await prisma.workspace.deleteMany({ where: { id: { startsWith: "rf_" } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "rf_" } } });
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
      sentAt: SENT,
      repliedAt: REPLIED,
      repliedVia: "IMAP",
      replyMatch: "STRONG",
      replySubject: "Re: hi",
      replySnippet: "old reply text",
      unsubscribeToken: randomUUID(),
      ...extra
    }
  });
}

const scope = (id: string) => ({ prospectId: id, siteProjectId: SITE, workspaceId: WS });

before(async () => {
  if (skip) return;
  cls = await import("../lib/prospects/reply-classify");
  db = await import("../lib/prospects/replies-db");
  claim = await import("../lib/prospects/claim");
  prisma = (await import("../lib/prisma")).prisma;
  await cleanup();
  await prisma.user.create({ data: { id: "rf_u", email: "rf_u@rf-test.example" } });
  await prisma.workspace.create({ data: { id: WS, ownerId: "rf_u", plan: "PRO" } });
  await prisma.siteProject.create({ data: { id: SITE, workspaceId: WS, name: "s", domain: "https://rf-site.example" } });
});

after(async () => {
  if (skip || !prisma) return;
  await cleanup();
  await prisma.$disconnect();
});

test("write again clears every reply field, and a new reply is classified again", { skip }, async () => {
  const p = await prospect("again.rf-test.example", { replyClass: "OTHER", replyClassifiedAt: REPLIED, replyClassifyAttempts: 3 });
  assert.equal(await claim.reopenProspect(scope(p.id), NOW), "ok");
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "NEW");
  assert.equal(row.repliedAt, null);
  assert.equal(row.repliedVia, null);
  assert.equal(row.replyMatch, null);
  assert.equal(row.replySubject, null);
  assert.equal(row.replySnippet, null);
  assert.equal(row.replyClass, null);
  assert.equal(row.replyClassifiedAt, null);
  assert.equal(row.replyClassifyAttempts, 0);

  // Sent again, then a new strong STOP reply arrives.
  await prisma.prospect.update({ where: { id: p.id }, data: { status: "SENT", sentAt: NOW } });
  const arrivedAt = new Date(NOW.getTime() + 60_000);
  const applied = await db.applyReply({ siteId: SITE, workspaceId: WS, prospectId: p.id, strength: "STRONG", arrivedAt, subject: "Re: again", text: "please stop" }, NOW);
  assert.equal(applied, "recorded");
  const out = await cls.classifyReply({ workspaceId: WS, prospectId: p.id, subject: "Re: again", text: "please stop" }, { classify: async () => "STOP" }, NOW);
  assert.equal(out, "classified");
  const after = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(after.replyClass, "STOP");
  assert.equal(after.replySnippet, "please stop");
  assert.equal(await prisma.prospectSuppression.count({ where: { workspaceId: WS, value: "info@again.rf-test.example" } }), 1);
});

test("classifyReply does not write a class once the reply was unmarked during the AI call", { skip }, async () => {
  const p = await prospect("unmarked.rf-test.example");
  const out = await cls.classifyReply(
    { workspaceId: WS, prospectId: p.id, subject: "Re: hi", text: "stop" },
    {
      classify: async () => {
        await prisma.prospect.update({ where: { id: p.id }, data: { status: "SENT", repliedAt: null } });
        return "STOP";
      }
    },
    NOW
  );
  assert.equal(out, "skipped");
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).replyClass, null);
  assert.equal(await prisma.prospectSuppression.count({ where: { workspaceId: WS, value: "info@unmarked.rf-test.example" } }), 0);
});

test("setReplyClass refuses a prospect without repliedAt", { skip }, async () => {
  const p = await prospect("noreply.rf-test.example", { status: "SENT", repliedAt: null, repliedVia: null, replyMatch: null, replySnippet: null, replySubject: null });
  assert.equal(await cls.setReplyClass({ siteId: SITE, workspaceId: WS, prospectId: p.id, replyClass: "INTERESTED" }), false);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).replyClass, null);
  const q = await prospect("replied.rf-test.example");
  assert.equal(await cls.setReplyClass({ siteId: SITE, workspaceId: WS, prospectId: q.id, replyClass: "INTERESTED" }), true);
});

test("classifyPending retries an IMAP-enriched manual reply, not one with no snippet", { skip }, async () => {
  const enriched = await prospect("manual.rf-test.example", { repliedVia: "MANUAL", replyClassifyAttempts: 1 });
  const bare = await prospect("bare.rf-test.example", { repliedVia: "MANUAL", replyMatch: null, replySnippet: null, replySubject: null });
  const seen: string[] = [];
  await cls.classifyPending(SITE, WS, { classify: async (ctx) => (seen.push(ctx.text), "INTERESTED") }, NOW);
  assert.ok(seen.includes("old reply text"));
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: enriched.id } })).replyClass, "INTERESTED");
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: bare.id } })).replyClass, null);
});
