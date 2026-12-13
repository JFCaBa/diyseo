// Runs against a real Postgres only when QUOTA_TEST_DATABASE_URL is set (a
// disposable database with all migrations applied); skipped otherwise.
// Only creates and removes rows whose ids start with "pcsv_".
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

const url = process.env.QUOTA_TEST_DATABASE_URL;
const skip = !url;
if (url) process.env.DATABASE_URL = url;

let csv: typeof import("../lib/prospects/csv");
let prisma: typeof import("../lib/prisma").prisma;

const WS = "pcsv_w";
const SITE = "pcsv_s";
const OTHER_SITE = "pcsv_s2";

async function cleanup() {
  await prisma.workspace.deleteMany({ where: { id: WS } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "pcsv_" } } });
}

before(async () => {
  if (skip) return;
  csv = await import("../lib/prospects/csv");
  ({ prisma } = await import("../lib/prisma"));
  await cleanup();
  await prisma.user.create({ data: { id: "pcsv_u", email: "pcsv@pcsv-test.io" } });
  await prisma.workspace.create({ data: { id: WS, ownerId: "pcsv_u", plan: "PRO" } });
  await prisma.siteProject.createMany({
    data: [
      { id: SITE, workspaceId: WS, name: SITE, domain: "https://pcsv.example" },
      { id: OTHER_SITE, workspaceId: WS, name: OTHER_SITE, domain: "https://pcsv2.example" }
    ]
  });
});

after(async () => {
  if (skip) return;
  await cleanup();
  await prisma.$disconnect();
});

test("queueCsvRows inserts QUEUED CSV rows and skips domains the site already has", { skip }, async () => {
  await prisma.prospect.create({
    data: {
      workspaceId: WS,
      siteProjectId: SITE,
      domain: "existing.es",
      websiteUrl: "https://existing.es",
      name: "Existing",
      source: "SEARCH",
      status: "SENT",
      unsubscribeToken: "pcsv_tok_existing"
    }
  });
  // Another site of the workspace having the domain does not block this site.
  await prisma.prospect.create({
    data: {
      workspaceId: WS,
      siteProjectId: OTHER_SITE,
      domain: "elsewhere.es",
      websiteUrl: "https://elsewhere.es",
      name: "Elsewhere",
      source: "SEARCH",
      status: "NEW",
      unsubscribeToken: "pcsv_tok_elsewhere"
    }
  });

  const result = await csv.queueCsvRows(
    SITE,
    WS,
    [
      { website: "https://www.existing.es/contacto", name: "Dup of existing" },
      { website: "https://new-one.es/", name: "  New One  " },
      { website: "https://new-one.es/otra", name: "Same domain twice" },
      { website: "https://elsewhere.es/" },
      { website: "not a url" }
    ],
    prisma
  );
  assert.deepEqual(result, { queued: 2, skipped: 3 });

  const rows = await prisma.prospect.findMany({ where: { siteProjectId: SITE, source: "CSV" }, orderBy: { domain: "asc" } });
  assert.deepEqual(
    rows.map((r) => [r.domain, r.name, r.status, r.websiteUrl, r.countedAt]),
    [
      ["elsewhere.es", "elsewhere.es", "QUEUED", "https://elsewhere.es/", null],
      ["new-one.es", "New One", "QUEUED", "https://new-one.es/", null]
    ]
  );
  assert.ok(rows.every((r) => r.workspaceId === WS && r.unsubscribeToken.length >= 30));
  assert.notEqual(rows[0].unsubscribeToken, rows[1].unsubscribeToken);

  // Importing the same file again queues nothing.
  assert.deepEqual(await csv.queueCsvRows(SITE, WS, [{ website: "https://new-one.es/" }], prisma), { queued: 0, skipped: 1 });
});
