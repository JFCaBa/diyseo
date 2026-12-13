// Runs against a real Postgres only when QUOTA_TEST_DATABASE_URL is set (a
// disposable database with all migrations applied); skipped otherwise.
// Other DB test files share the database: this file only creates and removes
// rows whose ids start with "pq_".
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

const url = process.env.QUOTA_TEST_DATABASE_URL;
const skip = !url;
if (url) process.env.DATABASE_URL = url;

let quota: typeof import("../lib/prospects/quota");
let prisma: typeof import("../lib/prisma").prisma;

const DAY = 24 * 60 * 60 * 1000;

async function cleanup() {
  await prisma.workspace.deleteMany({ where: { id: { startsWith: "pq_" } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "pq_" } } });
}

/** A PRO workspace with one site; returns their ids. */
async function world() {
  const workspaceId = `pq_w_${randomUUID().slice(0, 8)}`;
  const siteProjectId = `pq_s_${randomUUID().slice(0, 8)}`;
  await prisma.user.create({ data: { id: `pq_u_${workspaceId}`, email: `${workspaceId}@pq-test.io` } });
  await prisma.workspace.create({ data: { id: workspaceId, ownerId: `pq_u_${workspaceId}`, plan: "PRO" } });
  await prisma.siteProject.create({ data: { id: siteProjectId, workspaceId, name: "Site", domain: "https://site.example" } });
  return { workspaceId, siteProjectId };
}

async function prospect(ids: { workspaceId: string; siteProjectId: string }, extra: Record<string, unknown> = {}) {
  const domain = `${randomUUID().slice(0, 8)}.pq-test.io`;
  return prisma.prospect.create({
    data: {
      ...ids,
      domain,
      websiteUrl: `https://${domain}`,
      name: domain,
      source: "SEARCH",
      status: "NEW",
      unsubscribeToken: randomUUID(),
      ...extra
    }
  });
}

before(async () => {
  if (skip) return;
  quota = await import("../lib/prospects/quota");
  ({ prisma } = await import("../lib/prisma"));
  await cleanup();
});

beforeEach(async () => {
  if (skip) return;
  await cleanup();
});

after(async () => {
  if (skip) return;
  await cleanup();
  await prisma.$disconnect();
});

test("a rewrite reservation returns the previous rewrittenAt, and releasing it frees today's rewrite", { skip }, async () => {
  const ids = await world();
  const now = new Date();
  const yesterday = new Date(now.getTime() - DAY);
  const p = await prospect(ids, { rewrittenAt: yesterday });
  const input = { ...ids, prospectId: p.id, siteDailyCeiling: 100, rewrite: true };

  const reserved = await quota.reserveScoring(input, now);
  assert.deepEqual(reserved, { previousRewrittenAt: yesterday });
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).rewrittenAt?.getTime(), now.getTime());

  await quota.releaseRewrite(p.id, now, yesterday);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).rewrittenAt?.getTime(), yesterday.getTime());

  // The day's rewrite was given back: a second reservation the same day succeeds.
  const later = new Date(now.getTime() + 1000);
  assert.deepEqual(await quota.reserveScoring(input, later), { previousRewrittenAt: yesterday });
});

test("a never-rewritten prospect reserves with previousRewrittenAt null; a scoring reservation returns null too", { skip }, async () => {
  const ids = await world();
  const now = new Date();
  const p = await prospect(ids);
  assert.deepEqual(await quota.reserveScoring({ ...ids, prospectId: p.id, siteDailyCeiling: 100, rewrite: true }, now), {
    previousRewrittenAt: null
  });
  await quota.releaseRewrite(p.id, now, null);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).rewrittenAt, null);

  const q = await prospect(ids);
  assert.deepEqual(await quota.reserveScoring({ ...ids, prospectId: q.id, siteDailyCeiling: 100 }, now), { previousRewrittenAt: null });
});

test("releaseRewrite does nothing once rewrittenAt has changed to another value", { skip }, async () => {
  const ids = await world();
  const now = new Date();
  const previous = new Date(now.getTime() - DAY);
  const other = new Date(now.getTime() + 5000);
  const p = await prospect(ids, { rewrittenAt: other });
  await quota.releaseRewrite(p.id, now, previous);
  assert.equal((await prisma.prospect.findUniqueOrThrow({ where: { id: p.id } })).rewrittenAt?.getTime(), other.getTime());
});
