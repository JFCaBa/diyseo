// Runs against a real Postgres only when QUOTA_TEST_DATABASE_URL is set; skipped otherwise.
// Only creates and removes rows whose ids start with "rp_".
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

const url = process.env.QUOTA_TEST_DATABASE_URL;
const skip = !url;
if (url) process.env.DATABASE_URL = url;

type Replies = typeof import("../lib/prospects/replies-db");
let r: Replies;
let prisma: typeof import("../lib/prisma").prisma;

const DAY = 24 * 60 * 60 * 1000;
const WS = "rp_wa";
const SITE = "rp_sa";
const OTHER_SITE = "rp_sb";
const SENT = new Date("2026-12-01T10:00:00Z");

async function cleanup() {
  await prisma.workspace.deleteMany({ where: { id: WS } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "rp_" } } });
}

async function prospect(siteProjectId: string, domain: string, extra: Record<string, unknown> = {}) {
  return prisma.prospect.create({
    data: {
      workspaceId: WS,
      siteProjectId,
      domain,
      websiteUrl: `https://${domain}`,
      name: domain,
      email: `info@${domain}`,
      source: "SEARCH",
      status: "SENT",
      sentAt: SENT,
      unsubscribeToken: randomUUID(),
      ...extra
    }
  });
}

function header(over: Partial<import("../lib/prospects/incoming").HeaderSummary> = {}) {
  return { uid: 1, arrivedAt: new Date(SENT.getTime() + DAY), fromAddress: null, references: [], autoReply: false, maybeBounce: false, ...over };
}

function sentMsg(prospectId: string, sentAt = SENT) {
  const messageId = `<${randomUUID()}@rp-test.example>`;
  return prisma.prospectSentMessage.create({ data: { prospectId, messageId, sentAt } }).then(() => messageId);
}

before(async () => {
  if (skip) return;
  r = await import("../lib/prospects/replies-db");
  prisma = (await import("../lib/prisma")).prisma;
  await cleanup();
  await prisma.user.create({ data: { id: "rp_u", email: "rp_u@rp-test.example" } });
  await prisma.workspace.create({ data: { id: WS, ownerId: "rp_u", plan: "PRO" } });
  for (const id of [SITE, OTHER_SITE]) await prisma.siteProject.create({ data: { id, workspaceId: WS, name: id, domain: `https://${id}.example` } });
});

after(async () => {
  if (skip || !prisma) return;
  await cleanup();
  await prisma.$disconnect();
});

test("rule 1 is STRONG and beats rule 2", { skip }, async () => {
  const a = await prospect(SITE, "r1a.rp-test.example");
  const b = await prospect(SITE, "r1b.rp-test.example");
  const mid = await sentMsg(a.id);
  const m = await r.findReplyMatch(SITE, header({ references: [mid.toUpperCase().toLowerCase()], fromAddress: b.email }));
  assert.deepEqual(m, { prospectId: a.id, strength: "STRONG" });
});

test("rule 1 compares ids case-insensitively", { skip }, async () => {
  const a = await prospect(SITE, "r1c.rp-test.example");
  const mid = await sentMsg(a.id);
  await prisma.$executeRaw`UPDATE "ProspectSentMessage" SET "messageId" = upper("messageId") WHERE "messageId" = ${mid}`;
  const m = await r.findReplyMatch(SITE, header({ references: [mid] }));
  assert.deepEqual(m, { prospectId: a.id, strength: "STRONG" });
});

test("rule 1 ignores a prospect that is not SENT or REPLIED, another site, or an expired window", { skip }, async () => {
  const bounced = await prospect(SITE, "r1d.rp-test.example", { status: "BOUNCED" });
  const other = await prospect(OTHER_SITE, "r1e.rp-test.example");
  const old = await prospect(SITE, "r1f.rp-test.example");
  const m1 = await sentMsg(bounced.id);
  const m2 = await sentMsg(other.id);
  const m3 = await sentMsg(old.id, new Date(SENT.getTime() - 70 * DAY));
  assert.equal(await r.findReplyMatch(SITE, header({ references: [m1, m2, m3] })), null);
});

test("rule 2 gives WEAK by sender address", { skip }, async () => {
  const a = await prospect(SITE, "r2.rp-test.example");
  assert.deepEqual(await r.findReplyMatch(SITE, header({ fromAddress: a.email })), { prospectId: a.id, strength: "WEAK" });
});

test("rule 3 gives WEAK by registrable domain, never for a free provider", { skip }, async () => {
  const a = await prospect(SITE, "r3-rp-test.example");
  assert.deepEqual(await r.findReplyMatch(SITE, header({ fromAddress: "boss@mail.r3-rp-test.example" })), { prospectId: a.id, strength: "WEAK" });
  const g = await prospect(SITE, "gmail.com", { email: "x@gmail.com" });
  await prisma.prospect.update({ where: { id: g.id }, data: { email: null } });
  assert.equal(await r.findReplyMatch(SITE, header({ fromAddress: "someone@gmail.com" })), null);
});

test("no match 61 days after sentAt or from another site", { skip }, async () => {
  const a = await prospect(SITE, "late.rp-test.example");
  assert.equal(await r.findReplyMatch(SITE, header({ fromAddress: a.email, arrivedAt: new Date(SENT.getTime() + 61 * DAY) })), null);
  const o = await prospect(OTHER_SITE, "othersite.rp-test.example");
  assert.equal(await r.findReplyMatch(SITE, header({ fromAddress: o.email })), null);
});

test("applyReply records once, then ignores", { skip }, async () => {
  const a = await prospect(SITE, "ap1.rp-test.example");
  const base = { siteId: SITE, workspaceId: WS, prospectId: a.id, strength: "STRONG" as const, subject: "Re: hi", text: "Thanks, tell me more" };
  const first = new Date(SENT.getTime() + DAY);
  assert.equal(await r.applyReply({ ...base, arrivedAt: first }, new Date()), "recorded");
  assert.equal(await r.applyReply({ ...base, arrivedAt: new Date(first.getTime() + DAY) }, new Date()), "ignored");
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: a.id } });
  assert.equal(row.status, "REPLIED");
  assert.equal(row.repliedAt?.getTime(), first.getTime());
  assert.equal(row.repliedVia, "IMAP");
  assert.equal(row.replyMatch, "STRONG");
  assert.equal(row.replySubject, "Re: hi");
  assert.ok(row.replySnippet);
});

test("applyReply enriches a manual reply and keeps repliedAt", { skip }, async () => {
  const manual = new Date(SENT.getTime() + 2 * DAY);
  const a = await prospect(SITE, "ap2.rp-test.example", { status: "REPLIED", repliedAt: manual, repliedVia: "MANUAL" });
  const res = await r.applyReply({ siteId: SITE, workspaceId: WS, prospectId: a.id, strength: "WEAK", arrivedAt: new Date(), subject: "S", text: "Body text" }, new Date());
  assert.equal(res, "enriched");
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: a.id } });
  assert.equal(row.repliedAt?.getTime(), manual.getTime());
  assert.equal(row.repliedVia, "MANUAL");
  assert.equal(row.replyMatch, "WEAK");
  assert.ok(row.replySnippet);
  assert.equal(await r.applyReply({ siteId: SITE, workspaceId: WS, prospectId: a.id, strength: "WEAK", arrivedAt: new Date(), subject: "S", text: "Body text" }, new Date()), "ignored");
});

test("applyBounce on SENT bounces and adds one workspace suppression", { skip }, async () => {
  const a = await prospect(SITE, "bn1.rp-test.example");
  const now = new Date();
  assert.equal(await r.applyBounce({ siteId: SITE, workspaceId: WS, prospectId: a.id }, now), true);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: a.id } });
  assert.equal(row.status, "BOUNCED");
  assert.equal(row.bouncedAt?.getTime(), now.getTime());
  const rows = await prisma.prospectSuppression.findMany({ where: { value: a.email!, workspaceId: WS } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reason, "BOUNCE");
  assert.equal(rows[0].kind, "EMAIL");
  assert.equal(await r.applyBounce({ siteId: SITE, workspaceId: WS, prospectId: a.id }, now), false);
});

test("applyBounce on REPLIED changes nothing", { skip }, async () => {
  const a = await prospect(SITE, "bn2.rp-test.example", { status: "REPLIED", repliedAt: SENT });
  assert.equal(await r.applyBounce({ siteId: SITE, workspaceId: WS, prospectId: a.id }, new Date()), false);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: a.id } })).status, "REPLIED");
  assert.equal(await prisma.prospectSuppression.count({ where: { value: a.email!, workspaceId: WS } }), 0);
});

test("findBounceProspect needs id, recipient and permanence", { skip }, async () => {
  const a = await prospect(SITE, "fb.rp-test.example");
  const mid = await sentMsg(a.id);
  const b = { permanent: true, originalMessageIds: [mid], finalRecipient: a.email, recipients: [a.email!] };
  assert.equal(await r.findBounceProspect(SITE, b), a.id);
  assert.equal(await r.findBounceProspect(SITE, { ...b, originalMessageIds: ["<unknown@rp-test.example>"] }), null);
  assert.equal(await r.findBounceProspect(SITE, { ...b, recipients: ["other@elsewhere.example"] }), null);
  assert.equal(await r.findBounceProspect(SITE, { ...b, permanent: false }), null);
  assert.equal(await r.findBounceProspect(OTHER_SITE, b), null);
});

test("suppressReplyStop inserts email, domain and email-domain rows, skipping free providers", { skip }, async () => {
  await prisma.$transaction((tx) => r.suppressReplyStop(tx, { workspaceId: WS, email: "a@stop.rp-test.example", domain: "stop.rp-test.example" }, "REPLY_STOP"));
  await prisma.$transaction((tx) => r.suppressReplyStop(tx, { workspaceId: WS, email: "a@stop.rp-test.example", domain: "stop.rp-test.example" }, "REPLY_STOP"));
  await prisma.$transaction((tx) => r.suppressReplyStop(tx, { workspaceId: WS, email: "b@gmail.com", domain: "stopg.rp-test.example" }, "MANUAL"));
  const rows = await prisma.prospectSuppression.findMany({ where: { workspaceId: WS, reason: { in: ["REPLY_STOP", "MANUAL"] } } });
  const vals = rows.map((x) => x.value).sort();
  assert.deepEqual(vals, ["a@stop.rp-test.example", "b@gmail.com", "stop.rp-test.example", "stopg.rp-test.example"].sort());
});
