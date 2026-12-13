// Runs against a real Postgres only when QUOTA_TEST_DATABASE_URL is set (a
// disposable database with all migrations applied); skipped otherwise.
// Other DB test files share the database: this file only creates and removes
// rows whose ids start with "pc_" and global suppressions with its own values.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

const url = process.env.QUOTA_TEST_DATABASE_URL;
const skip = !url;
if (url) process.env.DATABASE_URL = url;

type Claim = typeof import("../lib/prospects/claim");
type Suppression = typeof import("../lib/prospects/suppression");
type Quota = typeof import("../lib/prospects/quota");

let claim: Claim;
let suppression: Suppression;
let quota: Quota;
let prisma: typeof import("../lib/prisma").prisma;

const DAY = 24 * 60 * 60 * 1000;
const WORKSPACES = ["pc_wa", "pc_wb", "pc_wc", "pc_wd", "pc_wq_race", "pc_wq_pro", "pc_wq_trial", "pc_wq_starter", "pc_wq_comp"];
const FREE_EMAIL = "academiax@gmail.com";

async function cleanup() {
  await prisma.prospectSuppression.deleteMany({
    where: { workspaceId: null, OR: [{ value: { endsWith: "pc-test.io" } }, { value: FREE_EMAIL }] }
  });
  await prisma.workspace.deleteMany({ where: { id: { in: WORKSPACES } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "pc_" } } });
}

async function workspace(id: string, plan: string, trialEndsAt: Date | null = null) {
  await prisma.user.create({ data: { id: `pc_u_${id}`, email: `${id}@pc-test.io` } });
  await prisma.workspace.create({ data: { id, ownerId: `pc_u_${id}`, plan: plan as never, trialEndsAt } });
}

async function site(id: string, workspaceId: string, connection: "verified" | "unverified" | "none" = "verified") {
  await prisma.siteProject.create({ data: { id, workspaceId, name: id, domain: `https://${id}.example` } });
  if (connection === "none") return;
  await prisma.siteMailConnection.create({
    data: {
      siteProjectId: id,
      host: "smtp.example.com",
      port: 587,
      username: "u",
      passwordEncrypted: "v1:a:b:c",
      fromName: "From",
      fromAddress: "from@example.com",
      verifiedAt: connection === "verified" ? new Date() : null,
      connectedByUserId: "pc_u_pc_wa"
    }
  });
}

async function prospect(siteProjectId: string, workspaceId: string, domain: string, extra: Record<string, unknown> = {}) {
  return prisma.prospect.create({
    data: {
      workspaceId,
      siteProjectId,
      domain,
      websiteUrl: `https://${domain}`,
      name: domain,
      email: `info@${domain}`,
      source: "SEARCH",
      status: "NEW",
      unsubscribeToken: randomUUID(),
      ...extra
    }
  });
}

/** Claims and records an SMTP send at `at`. */
async function send(p: { id: string; siteProjectId: string; workspaceId: string }, body: string, at: Date) {
  const attemptId = randomUUID();
  const result = await claim.claimProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, workspaceId: p.workspaceId, attemptId, subject: "Hi", body }, at);
  assert.deepEqual(result, { ok: true });
  assert.equal(await claim.finishProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId }, { sent: true, via: "SMTP", at }), true);
}

function claimInput(p: { id: string; siteProjectId: string; workspaceId: string }, body = "Hello there", attemptId: string = randomUUID()) {
  return { prospectId: p.id, siteProjectId: p.siteProjectId, workspaceId: p.workspaceId, attemptId, subject: "Hi", body };
}

before(async () => {
  if (skip) return;
  claim = await import("../lib/prospects/claim");
  suppression = await import("../lib/prospects/suppression");
  quota = await import("../lib/prospects/quota");
  prisma = (await import("../lib/prisma")).prisma;
  await cleanup();
  await workspace("pc_wa", "PRO");
  await workspace("pc_wb", "PRO");
  await workspace("pc_wc", "PRO");
  await workspace("pc_wd", "PRO");
  await site("pc_sa1", "pc_wa");
  await site("pc_sa2", "pc_wa");
  await site("pc_sa3", "pc_wa", "unverified");
  await site("pc_sb", "pc_wb");
  await site("pc_sc", "pc_wc", "none");
  await site("pc_sd", "pc_wd", "none");
});

after(async () => {
  if (skip || !prisma) return;
  await cleanup();
  await prisma.$disconnect();
});

test("two concurrent claims with different attempts: exactly one wins", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "race.pc-test.io");
  const results = await Promise.all([claim.claimProspectSend(claimInput(p, "x", "a1")), claim.claimProspectSend(claimInput(p, "x", "a2"))]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.deepEqual(results.find((r) => !r.ok), { ok: false, reason: "not_claimable" });
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "SENDING");
  assert.ok(row.attemptId === "a1" || row.attemptId === "a2");
});

test("concurrent claims on the same domain in two sites of a workspace: exactly one wins", { skip }, async () => {
  const p1 = await prospect("pc_sa1", "pc_wa", "twosites.pc-test.io");
  const p2 = await prospect("pc_sa2", "pc_wa", "twosites.pc-test.io");
  const results = await Promise.all([claim.claimProspectSend(claimInput(p1)), claim.claimProspectSend(claimInput(p2))]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.deepEqual(results.find((r) => !r.ok), { ok: false, reason: "recently_contacted" });
});

test("a claim refuses a prospect of another site, and a non-claimable status", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "wrongsite.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend({ ...claimInput(p), siteProjectId: "pc_sa2" }), { ok: false, reason: "not_claimable" });
  assert.deepEqual(await claim.claimProspectSend({ ...claimInput(p), workspaceId: "pc_wb" }), { ok: false, reason: "not_claimable" });
  const sent = await prospect("pc_sa1", "pc_wa", "alreadysent.pc-test.io", { status: "SENT" });
  assert.deepEqual(await claim.claimProspectSend(claimInput(sent)), { ok: false, reason: "not_claimable" });
});

test("without a verified connection only a manual claim passes", { skip }, async () => {
  const p = await prospect("pc_sa3", "pc_wa", "noconn.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(p)), { ok: false, reason: "no_connection" });
  assert.deepEqual(await claim.claimProspectSend({ ...claimInput(p), manual: true }), { ok: true });
});

test("domain history across sites: 30-day window, same text never, reopen after 30 days", { skip }, async () => {
  const now = new Date();
  const pA = await prospect("pc_sa1", "pc_wa", "cross.pc-test.io");
  await send(pA, "First email body.", new Date(now.getTime() - 10 * DAY));

  const pB = await prospect("pc_sa2", "pc_wa", "cross.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(pB, "Another body"), now), { ok: false, reason: "recently_contacted" });

  const later = new Date(now.getTime() + 21 * DAY); // the hash is 31 days old
  // bodyHash ignores case and punctuation.
  assert.deepEqual(await claim.claimProspectSend(claimInput(pB, "first EMAIL body"), later), { ok: false, reason: "same_text" });
  assert.deepEqual(await claim.claimProspectSend(claimInput(pB, "Another body"), later), { ok: true });

  const reopen = { prospectId: pA.id, siteProjectId: pA.siteProjectId, workspaceId: pA.workspaceId };
  assert.equal(await claim.reopenProspect(reopen, now), "too_soon");
  assert.equal(await claim.reopenProspect(reopen, later), "ok");
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: pA.id } });
  assert.equal(row.status, "NEW");
  assert.equal(row.attemptId, null);
  // The channel of the email already delivered is kept, so its token still suppresses by it.
  assert.equal(row.sentVia, "SMTP");
  assert.equal(await claim.reopenProspect(reopen, later), "not_sent");
  assert.equal(await prisma.prospectSentHash.count({ where: { workspaceId: "pc_wa", domain: "cross.pc-test.io" } }), 1);
});

test("finishing with the wrong attempt writes nothing; a failure goes back to FAILED", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "finish.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "body", "att")), { ok: true });
  assert.equal(await claim.finishProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "other" }, { sent: true, via: "SMTP", at: new Date() }), false);
  assert.equal(await claim.finishProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "att" }, { sent: false, error: "rejected" }), true);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "FAILED");
  assert.equal(row.error, "rejected");
  assert.equal(row.sentVia, null);
  assert.equal(await prisma.prospectSentHash.count({ where: { workspaceId: "pc_wa", domain: "finish.pc-test.io" } }), 0);
  // FAILED can be claimed again.
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "body", "att2")), { ok: true });
});

test("unsubscribe of an SMTP-sent prospect is global; repeated calls are idempotent", { skip }, async () => {
  const pA = await prospect("pc_sa1", "pc_wa", "unsub.pc-test.io");
  await send(pA, "Unsub body", new Date());

  const [first, second] = await Promise.all([suppression.addUnsubscribe(pA.unsubscribeToken), suppression.addUnsubscribe(pA.unsubscribeToken)]);
  assert.equal(first, "done");
  assert.equal(second, "done");
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: pA.id } });
  assert.equal(row.status, "SUPPRESSED");
  assert.ok(row.unsubscribedAt);

  assert.equal(await suppression.addUnsubscribe(pA.unsubscribeToken, new Date(Date.now() + DAY)), "done");
  const again = await prisma.prospect.findUniqueOrThrow({ where: { id: pA.id } });
  assert.equal(again.unsubscribedAt?.getTime(), row.unsubscribedAt?.getTime());

  const rows = await prisma.prospectSuppression.findMany({ where: { value: { in: ["info@unsub.pc-test.io", "unsub.pc-test.io"] } } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.workspaceId === null && r.reason === "UNSUBSCRIBE"));
  assert.deepEqual(rows.map((r) => r.kind).sort(), ["DOMAIN", "EMAIL"]);

  const pB = await prospect("pc_sb", "pc_wb", "unsub.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(pB)), { ok: false, reason: "suppressed" });
});

test("unsubscribe with the token of a never-sent prospect is scoped to its workspace", { skip }, async () => {
  const pA = await prospect("pc_sa1", "pc_wa", "scoped.pc-test.io");
  assert.equal(await suppression.addUnsubscribe(pA.unsubscribeToken), "done");
  const rows = await prisma.prospectSuppression.findMany({ where: { value: { in: ["info@scoped.pc-test.io", "scoped.pc-test.io"] } } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.workspaceId === "pc_wa"));

  const pA2 = await prospect("pc_sa2", "pc_wa", "scoped.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(pA2)), { ok: false, reason: "suppressed" });
  const pB = await prospect("pc_sb", "pc_wb", "scoped.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(pB)), { ok: true });
});

test("an unknown token is not_found", { skip }, async () => {
  assert.equal(await suppression.addUnsubscribe("no-such-token"), "not_found");
});

test("free-provider unsubscribe never suppresses the provider domain", { skip }, async () => {
  const gmailBefore = await prisma.prospectSuppression.count({ where: { value: "gmail.com" } });
  const p = await prospect("pc_sa1", "pc_wa", "academiax.pc-test.io", { email: FREE_EMAIL });
  await send(p, "Academia body", new Date());
  assert.equal(await suppression.addUnsubscribe(p.unsubscribeToken), "done");
  assert.equal(await prisma.prospectSuppression.count({ where: { value: "gmail.com" } }), gmailBefore);
  assert.equal(await prisma.prospectSuppression.count({ where: { workspaceId: null, value: { in: [FREE_EMAIL, "academiax.pc-test.io"] } } }), 2);
});

test("suppressionValuesFor and isSuppressed", { skip }, async () => {
  assert.deepEqual(suppression.suppressionValuesFor({ email: " Info@Shop.pc-test.io ", domain: "shop.pc-test.io" }), ["info@shop.pc-test.io", "shop.pc-test.io"]);
  assert.deepEqual(suppression.suppressionValuesFor({ email: "info@other.pc-test.io", domain: "shop.pc-test.io" }), [
    "info@other.pc-test.io",
    "shop.pc-test.io",
    "other.pc-test.io"
  ]);
  assert.deepEqual(suppression.suppressionValuesFor({ email: "Shop@Gmail.com", domain: "shop.pc-test.io" }), ["shop@gmail.com", "shop.pc-test.io"]);
  assert.equal(await suppression.isSuppressed(prisma, "pc_wb", ["SCOPED.pc-test.io"]), false);
  assert.equal(await suppression.isSuppressed(prisma, "pc_wa", ["SCOPED.pc-test.io"]), true);
  assert.equal(await suppression.isSuppressed(prisma, "pc_wb", ["unsub.pc-test.io"]), true);
  assert.equal(await suppression.isSuppressed(prisma, "pc_wb", []), false);
});

test("resolving an UNKNOWN send as sent records the hash", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "unknown.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "Unknown body", "u1")), { ok: true });
  const input = { prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "u1" };
  // Still fresh: not resolvable yet.
  assert.equal(await claim.resolveUnknownProspect(input, "sent", new Date()), false);
  assert.equal(await claim.resolveUnknownProspect(input, "sent", new Date(Date.now() + 6 * 60_000)), true);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "SENT");
  assert.equal(row.sentVia, "SMTP");
  assert.ok(row.sentAt);

  const p2 = await prospect("pc_sa2", "pc_wa", "unknown.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(p2)), { ok: false, reason: "recently_contacted" });
});

test("resolving an UNKNOWN send as retry moves it to FAILED without a hash", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "retry.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "Retry body", "r1")), { ok: true });
  assert.equal(await claim.resolveUnknownProspect({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "r1" }, "retry", new Date(Date.now() + 6 * 60_000)), true);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).status, "FAILED");
  assert.equal(await prisma.prospectSentHash.count({ where: { workspaceId: "pc_wa", domain: "retry.pc-test.io" } }), 0);
});

test("two concurrent scoring reservations at the workspace ceiling - 1: exactly one wins", { skip }, async () => {
  const { WORKSPACE_DAILY_SCORING } = await import("../lib/prospects/rules");
  const now = new Date();
  await prisma.prospect.createMany({
    data: Array.from({ length: WORKSPACE_DAILY_SCORING - 1 }, (_, i) => ({
      workspaceId: "pc_wc",
      siteProjectId: "pc_sc",
      domain: `scored${i}.pc-test.io`,
      websiteUrl: "https://x",
      name: "x",
      source: "SEARCH" as const,
      status: "NEW" as const,
      unsubscribeToken: randomUUID(),
      scoredAt: now
    }))
  });
  const a = await prospect("pc_sc", "pc_wc", "free-a.pc-test.io");
  const b = await prospect("pc_sc", "pc_wc", "free-b.pc-test.io");
  const input = (id: string) => ({ workspaceId: "pc_wc", siteProjectId: "pc_sc", prospectId: id, siteDailyCeiling: 1000 });
  const results = await Promise.all([quota.reserveScoring(input(a.id), now), quota.reserveScoring(input(b.id), now)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await prisma.prospect.count({ where: { workspaceId: "pc_wc", scoredAt: { not: null } } }), WORKSPACE_DAILY_SCORING);
});

test("scoring stops at the site ceiling and ignores yesterday's scoring", { skip }, async () => {
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  await prospect("pc_sd", "pc_wd", "d1.pc-test.io", { scoredAt: now });
  await prospect("pc_sd", "pc_wd", "d2.pc-test.io", { scoredAt: dayStart });
  await prospect("pc_sd", "pc_wd", "d3.pc-test.io", { scoredAt: new Date(dayStart.getTime() - 1) });
  const p = await prospect("pc_sd", "pc_wd", "d4.pc-test.io");
  const input = (siteDailyCeiling: number) => ({ workspaceId: "pc_wd", siteProjectId: "pc_sd", prospectId: p.id, siteDailyCeiling });
  assert.equal(await quota.reserveScoring(input(2), now), false);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).scoredAt, null);
  assert.ok(await quota.reserveScoring(input(3), now));
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).scoredAt?.getTime(), now.getTime());
});

async function countedProspects(workspaceId: string, siteId: string, n: number, countedAt: Date) {
  await prisma.prospect.createMany({
    data: Array.from({ length: n }, () => ({
      workspaceId,
      siteProjectId: siteId,
      domain: `${randomUUID()}.pc-test.io`,
      websiteUrl: "https://x",
      name: "x",
      source: "SEARCH" as const,
      status: "NEW" as const,
      unsubscribeToken: randomUUID(),
      countedAt
    }))
  });
}

async function quotaError(workspaceId: string, now: Date): Promise<{ code: string; vars: unknown } | null> {
  const { isQuotaError } = await import("../lib/quota-error");
  try {
    await prisma.$transaction((tx) => quota.assertProspectQuota(tx, workspaceId, now));
    return null;
  } catch (error) {
    if (isQuotaError(error)) return { code: error.code, vars: error.vars };
    throw error;
  }
}

test("a rewrite reservation: once per prospect per day, sets rewrittenAt not scoredAt, and counts toward the ceilings", { skip }, async () => {
  const now = new Date();
  const discoveredAt = new Date(now.getTime() - 60_000);
  // Discovered (scored) today: it can still be rewritten once today.
  const p = await prospect("pc_sb", "pc_wb", "once.pc-test.io", { scoredAt: discoveredAt });
  const input = { workspaceId: "pc_wb", siteProjectId: "pc_sb", prospectId: p.id, siteDailyCeiling: 100, rewrite: true };
  assert.ok(await quota.reserveScoring(input, now));
  let row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.scoredAt?.getTime(), discoveredAt.getTime());
  assert.equal(row.rewrittenAt?.getTime(), now.getTime());
  assert.equal(await quota.reserveScoring(input, now), false);
  // Tomorrow it can be rewritten again.
  const tomorrow = new Date(now.getTime() + DAY);
  assert.ok(await quota.reserveScoring(input, tomorrow));
  row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.rewrittenAt?.getTime(), tomorrow.getTime());

  await prisma.prospect.delete({ where: { id: p.id } });

  // The ceiling counts scorings plus rewrites: one prospect scored and rewritten today is 2 AI calls.
  const q = await prospect("pc_sb", "pc_wb", "ceiling.pc-test.io", { scoredAt: now, rewrittenAt: now });
  const other = await prospect("pc_sb", "pc_wb", "other.pc-test.io");
  const site = { workspaceId: "pc_wb", siteProjectId: "pc_sb" };
  assert.equal(await quota.scoringCeilingReached({ ...site, siteDailyCeiling: 2 }, now), true);
  assert.equal(await quota.scoringCeilingReached({ ...site, siteDailyCeiling: 3 }, now), false);
  assert.equal(await quota.reserveScoring({ ...site, prospectId: other.id, siteDailyCeiling: 2 }, now), false);
  assert.ok(await quota.reserveScoring({ ...site, prospectId: other.id, siteDailyCeiling: 3 }, now));
  await prisma.prospect.deleteMany({ where: { id: { in: [q.id, other.id] } } });
});

test("monthly prospect quota per plan", { skip }, async () => {
  const now = new Date();
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - DAY);
  await workspace("pc_wq_pro", "PRO");
  await workspace("pc_wq_trial", "TRIAL", new Date(now.getTime() + 3 * DAY));
  await workspace("pc_wq_starter", "STARTER");
  await workspace("pc_wq_comp", "COMP");
  for (const id of ["pc_wq_pro", "pc_wq_trial", "pc_wq_starter", "pc_wq_comp"]) await site(`${id}_s`, id, "none");

  await countedProspects("pc_wq_pro", "pc_wq_pro_s", 99, now);
  await countedProspects("pc_wq_pro", "pc_wq_pro_s", 5, lastMonth);
  assert.equal(await quotaError("pc_wq_pro", now), null);
  await countedProspects("pc_wq_pro", "pc_wq_pro_s", 1, now);
  assert.deepEqual(await quotaError("pc_wq_pro", now), { code: "prospectsExhausted", vars: { limit: 100, plan: "pro" } });
  assert.deepEqual(await quota.prospectAllowance("pc_wq_pro", now), { limit: 100, used: 100 });

  await countedProspects("pc_wq_trial", "pc_wq_trial_s", 10, now);
  assert.deepEqual(await quotaError("pc_wq_trial", now), { code: "prospectsExhausted", vars: { limit: 10, plan: "trial" } });

  assert.equal((await quotaError("pc_wq_starter", now))?.code, "prospectsNotIncluded");
  assert.deepEqual(await quota.prospectAllowance("pc_wq_starter", now), { limit: 0, used: 0 });

  await countedProspects("pc_wq_comp", "pc_wq_comp_s", 600, now);
  assert.equal(await quotaError("pc_wq_comp", now), null);
  assert.deepEqual(await quota.prospectAllowance("pc_wq_comp", now), { limit: null, used: 600 });
});

test("the channel is stored at claim time; finish keeps it whatever outcome.via says", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "channel.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend({ ...claimInput(p, "Channel body", "ch1"), manual: true }), { ok: true });
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).sentVia, "MANUAL");
  assert.equal(await claim.finishProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "ch1" }, { sent: true, via: "SMTP", at: new Date() }), true);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "SENT");
  assert.equal(row.sentVia, "MANUAL");
});

test("unsubscribe during an SMTP send: the send is recorded, the prospect ends SUPPRESSED, rows are global", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "inflight.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "Inflight body", "if1")), { ok: true });
  assert.equal(await suppression.addUnsubscribe(p.unsubscribeToken), "done");
  const during = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(during.status, "SENDING");
  assert.ok(during.unsubscribedAt);
  // While the send is in flight the email may never go out: workspace rows only, nothing global yet.
  const inflightValues = ["info@inflight.pc-test.io", "inflight.pc-test.io"];
  const early = await prisma.prospectSuppression.findMany({ where: { value: { in: inflightValues } } });
  assert.equal(early.length, 2);
  assert.ok(early.every((r) => r.workspaceId === "pc_wa"));

  const at = new Date();
  assert.equal(await claim.finishProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "if1" }, { sent: true, via: "SMTP", at }), true);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "SUPPRESSED");
  assert.equal(row.sentAt?.getTime(), at.getTime());
  assert.equal(row.unsubscribedAt?.getTime(), during.unsubscribedAt?.getTime());
  assert.equal(await prisma.prospectSentHash.count({ where: { workspaceId: "pc_wa", domain: "inflight.pc-test.io" } }), 1);
  const rows = await prisma.prospectSuppression.findMany({ where: { value: { in: inflightValues }, workspaceId: null } });
  assert.equal(rows.length, 2);
});

test("unsubscribe during an SMTP send that is then rejected leaves no global rows", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "rejected-inflight.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "Rejected inflight body", "ri1")), { ok: true });
  assert.equal(await suppression.addUnsubscribe(p.unsubscribeToken), "done");
  await claim.finishProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "ri1" }, { sent: false, error: "x" });
  const values = ["info@rejected-inflight.pc-test.io", "rejected-inflight.pc-test.io"];
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { in: values }, workspaceId: null } }), 0);
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { in: values }, workspaceId: "pc_wa" } }), 2);
});

test("a rejected send of a prospect that unsubscribed in flight ends SUPPRESSED, not FAILED", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "rejected-unsub.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "Rejected unsub body", "ru1")), { ok: true });
  assert.equal(await suppression.addUnsubscribe(p.unsubscribeToken), "done");
  // Drop the workspace rows addUnsubscribe wrote, to see that the finish step writes them itself.
  const values = ["info@rejected-unsub.pc-test.io", "rejected-unsub.pc-test.io"];
  await prisma.prospectSuppression.deleteMany({ where: { value: { in: values } } });
  assert.equal(await claim.finishProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "ru1" }, { sent: false, error: "rejected" }), true);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "SUPPRESSED");
  assert.equal(row.attemptId, null);
  assert.equal(row.error, null);
  assert.equal(row.sentVia, null);
  assert.equal(await prisma.prospectSentHash.count({ where: { workspaceId: "pc_wa", domain: "rejected-unsub.pc-test.io" } }), 0);
  // Nothing was delivered: workspace rows only.
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { in: values }, workspaceId: null } }), 0);
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { in: values }, workspaceId: "pc_wa" } }), 2);
});

test("an UNKNOWN SMTP send retried after an unsubscribe ends SUPPRESSED with global rows", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "retry-unsub.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "Retry unsub body", "rt1")), { ok: true });
  assert.equal(await suppression.addUnsubscribe(p.unsubscribeToken), "done");
  assert.equal(await claim.resolveUnknownProspect({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "rt1" }, "retry", new Date(Date.now() + 6 * 60_000)), true);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "SUPPRESSED");
  assert.equal(row.attemptId, null);
  assert.equal(row.error, null);
  assert.equal(row.sentVia, null);
  // The email may have gone out over SMTP, so the rows are global.
  const values = ["info@retry-unsub.pc-test.io", "retry-unsub.pc-test.io"];
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { in: values }, workspaceId: null } }), 2);
});

test("an UNKNOWN manual send retried after an unsubscribe gets workspace rows only", { skip }, async () => {
  const p = await prospect("pc_sc", "pc_wc", "retry-unsub-manual.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend({ ...claimInput(p, "Retry manual body", "rm1"), manual: true }), { ok: true });
  assert.equal(await suppression.addUnsubscribe(p.unsubscribeToken), "done");
  assert.equal(await claim.resolveUnknownProspect({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "rm1" }, "retry", new Date(Date.now() + 6 * 60_000)), true);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).status, "SUPPRESSED");
  const values = ["info@retry-unsub-manual.pc-test.io", "retry-unsub-manual.pc-test.io"];
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { in: values }, workspaceId: null } }), 0);
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { in: values }, workspaceId: "pc_wc" } }), 2);
});

test("the token of an SMTP email still creates global rows after the prospect is reopened", { skip }, async () => {
  const now = new Date();
  const p = await prospect("pc_sa1", "pc_wa", "reopen-unsub.pc-test.io");
  await send(p, "Reopen unsub body.", new Date(now.getTime() - 40 * DAY));
  assert.equal(await claim.reopenProspect({ prospectId: p.id, siteProjectId: p.siteProjectId, workspaceId: p.workspaceId }, now), "ok");
  const { POST } = await import("../app/api/public/unsubscribe/[token]/route");
  const response = await POST(new Request(`http://localhost/api/public/unsubscribe/${p.unsubscribeToken}`, { method: "POST" }), {
    params: Promise.resolve({ token: p.unsubscribeToken })
  });
  assert.equal(response.status, 200);
  const values = ["info@reopen-unsub.pc-test.io", "reopen-unsub.pc-test.io"];
  assert.equal(await prisma.prospectSuppression.count({ where: { value: { in: values }, workspaceId: null } }), 2);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).status, "SUPPRESSED");
});

test("reopening a REPLIED prospect clears repliedAt", { skip }, async () => {
  const now = new Date();
  const p = await prospect("pc_sa1", "pc_wa", "replied-reopen.pc-test.io");
  await send(p, "Replied body.", new Date(now.getTime() - 40 * DAY));
  await prisma.prospect.update({ where: { id: p.id }, data: { status: "REPLIED", repliedAt: new Date(now.getTime() - 35 * DAY) } });
  assert.equal(await claim.reopenProspect({ prospectId: p.id, siteProjectId: p.siteProjectId, workspaceId: p.workspaceId }, now), "ok");
  const row = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(row.status, "NEW");
  assert.equal(row.repliedAt, null);
});

test("a manual claim resolved as sent stays MANUAL, so its token only suppresses inside the workspace", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "manualres.pc-test.io");
  assert.deepEqual(await claim.claimProspectSend({ ...claimInput(p, "Manual body", "m1"), manual: true }), { ok: true });
  assert.equal(await claim.resolveUnknownProspect({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "m1" }, "sent", new Date(Date.now() + 6 * 60_000)), true);
  const sent = await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } });
  assert.equal(sent.status, "SENT");
  assert.equal(sent.sentVia, "MANUAL");
  assert.equal(await suppression.addUnsubscribe(p.unsubscribeToken), "done");
  const rows = await prisma.prospectSuppression.findMany({ where: { value: { in: ["info@manualres.pc-test.io", "manualres.pc-test.io"] } } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.workspaceId === "pc_wa"));
});

test("unsubscribe of a prospect SENT over MANUAL is scoped to its workspace", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "manualsent.pc-test.io", { status: "SENT", sentVia: "MANUAL", sentAt: new Date() });
  assert.equal(await suppression.addUnsubscribe(p.unsubscribeToken), "done");
  const rows = await prisma.prospectSuppression.findMany({ where: { value: { in: ["info@manualsent.pc-test.io", "manualsent.pc-test.io"] } } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.workspaceId === "pc_wa"));
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).status, "SUPPRESSED");
});

test("two concurrent drafts at the monthly limit - 1: exactly one is counted", { skip }, async () => {
  const now = new Date();
  await workspace("pc_wq_race", "PRO");
  await site("pc_wq_race_s", "pc_wq_race", "none");
  await countedProspects("pc_wq_race", "pc_wq_race_s", 99, now);
  const a = await prospect("pc_wq_race_s", "pc_wq_race", "qa.pc-test.io");
  const b = await prospect("pc_wq_race_s", "pc_wq_race", "qb.pc-test.io");
  const count = (id: string) =>
    prisma.$transaction(async (tx) => {
      await quota.assertProspectQuota(tx, "pc_wq_race", now);
      await tx.prospect.update({ where: { id }, data: { countedAt: now } });
    });
  const results = await Promise.allSettled([count(a.id), count(b.id)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.equal(rejected.reason.code, "prospectsExhausted");
  assert.deepEqual(await quota.prospectAllowance("pc_wq_race", now), { limit: 100, used: 100 });
});

test("an SMTP send with a Message-ID records exactly one history row at the send time", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "pr-smtp.pc-test.io", { messageId: "<pr_m1@example.com>" });
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "Msg body", "pr_a1")), { ok: true });
  const at = new Date(Date.now() - 12_345);
  assert.equal(await claim.finishProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "pr_a1" }, { sent: true, via: "SMTP", at }), true);
  const rows = await prisma.prospectSentMessage.findMany({ where: { prospectId: p.id } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].messageId, "<pr_m1@example.com>");
  assert.equal(rows[0].sentAt.getTime(), at.getTime());
});

test("a MANUAL send creates no history row", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "pr-manual.pc-test.io", { messageId: "<pr_m2@example.com>" });
  assert.deepEqual(await claim.claimProspectSend({ ...claimInput(p, "Msg manual", "pr_a2"), manual: true }), { ok: true });
  assert.equal(await claim.finishProspectSend({ prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "pr_a2" }, { sent: true, via: "MANUAL", at: new Date() }), true);
  assert.equal(await prisma.prospectSentMessage.count({ where: { prospectId: p.id } }), 0);
});

test("resolving an UNKNOWN SMTP send as sent creates the history row", { skip }, async () => {
  const p = await prospect("pc_sa1", "pc_wa", "pr-unknown.pc-test.io", { messageId: "<pr_m3@example.com>" });
  assert.deepEqual(await claim.claimProspectSend(claimInput(p, "Msg unknown", "pr_a3")), { ok: true });
  const input = { prospectId: p.id, siteProjectId: p.siteProjectId, attemptId: "pr_a3" };
  assert.equal(await claim.resolveUnknownProspect(input, "sent", new Date(Date.now() + 6 * 60_000)), true);
  const rows = await prisma.prospectSentMessage.findMany({ where: { prospectId: p.id } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].messageId, "<pr_m3@example.com>");
});
