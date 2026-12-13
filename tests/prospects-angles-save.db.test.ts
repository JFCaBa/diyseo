// Runs against a real Postgres only when QUOTA_TEST_DATABASE_URL is set (a
// disposable database with all migrations applied); skipped otherwise.
// Only creates and removes rows whose ids start with "pa_".
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

const url = process.env.QUOTA_TEST_DATABASE_URL;
const skip = !url;
if (url) process.env.DATABASE_URL = url;

let prisma: typeof import("../lib/prisma").prisma;
let saveProfileAngles: typeof import("../lib/prospects/angles-db").saveProfileAngles;
let activeAngles: typeof import("../lib/prospects/angles-db").activeAngles;

async function cleanup() {
  await prisma.workspace.deleteMany({ where: { id: { startsWith: "pa_" } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "pa_" } } });
}

async function site() {
  const id = `pa_w_${randomUUID().slice(0, 8)}`;
  await prisma.user.create({ data: { id: `pa_u_${id}`, email: `${id}@pa-test.io` } });
  await prisma.workspace.create({ data: { id, ownerId: `pa_u_${id}`, plan: "PRO" } });
  const siteId = `pa_s_${randomUUID().slice(0, 8)}`;
  await prisma.siteProject.create({ data: { id: siteId, workspaceId: id, name: "S", domain: "https://s.example" } });
  return { workspaceId: id, siteId };
}

const save = (ws: string, siteId: string, submitted: Array<{ id?: string; name: string; guidance: string }>) =>
  prisma.$transaction((tx) => saveProfileAngles(tx, ws, siteId, submitted, new Date()));

const active = (siteId: string) =>
  prisma.prospectAngle.findMany({ where: { siteProjectId: siteId, archivedAt: null }, orderBy: { position: "asc" } });

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../lib/prisma"));
  ({ saveProfileAngles, activeAngles } = await import("../lib/prospects/angles-db"));
  await cleanup();
});
after(async () => {
  if (skip) return;
  await cleanup();
  await prisma.$disconnect();
});

test("saving two angles creates them at positions 0 and 1", { skip }, async () => {
  const { workspaceId, siteId } = await site();
  assert.equal(await save(workspaceId, siteId, [{ name: "A", guidance: "ga" }, { name: "B", guidance: "gb" }]), "ok");
  const rows = await active(siteId);
  assert.deepEqual(rows.map((r) => [r.name, r.position]), [["A", 0], ["B", 1]]);
});

test("removing one and adding one in the same save", { skip }, async () => {
  const { workspaceId, siteId } = await site();
  await save(workspaceId, siteId, [{ name: "A", guidance: "ga" }, { name: "B", guidance: "gb" }]);
  const [a, b] = await active(siteId);
  assert.equal(await save(workspaceId, siteId, [{ id: b.id, name: "B2", guidance: "gb" }, { name: "C", guidance: "gc" }]), "ok");
  const rows = await active(siteId);
  assert.deepEqual(rows.map((r) => [r.name, r.position]), [["B2", 0], ["C", 1]]);
  assert.equal(rows[0].id, b.id);
  const archivedA = await prisma.prospectAngle.findUnique({ where: { id: a.id } });
  assert.ok(archivedA?.archivedAt);
});

test("archived ids and ids from another site are unknown_angle and change nothing", { skip }, async () => {
  const one = await site();
  const other = await site();
  await save(one.workspaceId, one.siteId, [{ name: "A", guidance: "ga" }, { name: "B", guidance: "gb" }]);
  await save(other.workspaceId, other.siteId, [{ name: "X", guidance: "gx" }]);
  const [a, b] = await active(one.siteId);
  const [x] = await active(other.siteId);
  await save(one.workspaceId, one.siteId, [{ id: b.id, name: "B", guidance: "gb" }]); // archives a
  const before = await prisma.prospectAngle.findMany({ where: { siteProjectId: one.siteId }, orderBy: { name: "asc" } });

  assert.equal(await save(one.workspaceId, one.siteId, [{ id: a.id, name: "A!", guidance: "g" }]), "unknown_angle");
  assert.equal(await save(one.workspaceId, one.siteId, [{ id: x.id, name: "X!", guidance: "g" }]), "unknown_angle");
  const after = await prisma.prospectAngle.findMany({ where: { siteProjectId: one.siteId }, orderBy: { name: "asc" } });
  assert.deepEqual(after, before);
  assert.equal((await prisma.prospectAngle.findUnique({ where: { id: x.id } }))?.name, "X");
});

test("saving again with the returned ids keeps the same rows and archives nothing", { skip }, async () => {
  const { workspaceId, siteId } = await site();
  await save(workspaceId, siteId, [{ name: "A", guidance: "ga" }]);
  const returned = await prisma.$transaction((tx) => activeAngles(tx, workspaceId, siteId));
  assert.equal(returned.length, 1);
  assert.equal(await save(workspaceId, siteId, returned), "ok");
  const rows = await active(siteId);
  assert.deepEqual(rows.map((r) => r.id), [returned[0].id]);
  assert.equal(await prisma.prospectAngle.count({ where: { siteProjectId: siteId } }), 1);
});
