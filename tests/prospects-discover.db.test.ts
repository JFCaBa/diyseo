// Runs against a real Postgres only when QUOTA_TEST_DATABASE_URL is set (a
// disposable database with all migrations applied); skipped otherwise.
// Search, page visits and the AI are in-memory fakes: nothing here calls Serper,
// an AI provider or the network. Other DB test files share the database: this
// file only creates and removes rows whose ids start with "pd_".
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import type { DiscoverDeps } from "../lib/prospects/discover";
import type { SearchHit } from "../lib/prospects/search";
import type { VisitResult } from "../lib/prospects/visit";
import type { ProspectAssessment } from "../lib/validations";

const url = process.env.QUOTA_TEST_DATABASE_URL;
const skip = !url;
if (url) process.env.DATABASE_URL = url;

type Discover = typeof import("../lib/prospects/discover");

let discover: Discover;
let prisma: typeof import("../lib/prisma").prisma;

const DAY = 24 * 60 * 60 * 1000;
let tag = "";

async function cleanup() {
  await prisma.workspace.deleteMany({ where: { id: { startsWith: "pd_" } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "pd_" } } });
}

/** A distinct registrable domain per test run, so tests never see each other's rows. */
function d(name: string) {
  return `${name}-${tag}.com`;
}

async function workspace(plan = "PRO", trialEndsAt: Date | null = null) {
  const id = `pd_w_${randomUUID().slice(0, 8)}`;
  await prisma.user.create({ data: { id: `pd_u_${id}`, email: `${id}@pd-test.io` } });
  await prisma.workspace.create({ data: { id, ownerId: `pd_u_${id}`, plan, trialEndsAt } });
  return id;
}

async function site(workspaceId: string, profile: Record<string, unknown> = {}) {
  const id = `pd_s_${randomUUID().slice(0, 8)}`;
  await prisma.siteProject.create({ data: { id, workspaceId, name: "Academia", domain: "https://academia.example" } });
  await prisma.brandProfile.create({ data: { siteProjectId: id, businessType: "SEO software", contentLanguage: "es" } });
  await prisma.prospectProfile.create({
    data: {
      siteProjectId: id,
      enabled: true,
      offer: "SEO blogs",
      target: "Academias",
      locations: ["Valencia"],
      language: "es",
      fitSignals: "small",
      exclusionSignals: "franchise",
      excludedDomains: [],
      messageGuidance: "short",
      links: [],
      queries: ["academia"],
      signature: "Jose",
      dailyLimit: 10,
      acknowledgedAt: new Date(),
      acknowledgedByUserId: `pd_u_${workspaceId}`,
      // Keeps this site out of other tests' claimDueSite calls unless a test opts in.
      runLeaseUntil: new Date(Date.now() + DAY),
      ...profile
    }
  });
  return id;
}

async function prospect(siteProjectId: string, workspaceId: string, domain: string, extra: Record<string, unknown> = {}) {
  return prisma.prospect.create({
    data: {
      workspaceId,
      siteProjectId,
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

function assessment(fit: number, extra: Partial<ProspectAssessment> = {}): ProspectAssessment {
  return {
    fit,
    reason: `fit ${fit}`,
    matched: fit >= 60 ? ["small"] : [],
    excluded: [],
    size: "small",
    sizeEvidence: "",
    businessName: "Biz",
    freeEmailIsBusiness: false,
    freeEmailEvidence: "",
    subject: "Una idea para tu web",
    body: "Hola, he visto vuestra web y creo que un blog os ayudaría a captar alumnos.",
    ...extra
  };
}

type World = {
  hits?: (query: string, page: number) => SearchHit[];
  /** Queries whose search throws (a Serper timeout). */
  failing?: string[];
  pages?: Record<string, string>;
  fit?: Record<string, ProspectAssessment>;
  onAssess?: () => Promise<void>;
};

function fakes(world: World) {
  const searches: Array<{ query: string; location: string; page: number }> = [];
  const visits: string[] = [];
  const assessed: string[] = [];
  const angles: Array<string | null> = [];
  const deps: DiscoverDeps = {
    db: prisma,
    now: () => new Date(),
    search: (async (query: string, opts: { location: string; page: number }) => {
      searches.push({ query, location: opts.location, page: opts.page });
      if (world.failing?.includes(query)) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return world.hits ? world.hits(query, opts.page) : [];
    }) as unknown as DiscoverDeps["search"],
    visit: (async (u: string): Promise<VisitResult> => {
      visits.push(u);
      const html = world.pages?.[u];
      return html === undefined ? { ok: false, reason: "unreachable" } : { ok: true, finalHost: new URL(u).hostname, pages: [{ url: u, html }] };
    }) as unknown as DiscoverDeps["visit"],
    ai: {
      assessProspect: async (ctx: { candidate: { url: string }; angle?: { name: string } }) => {
        assessed.push(ctx.candidate.url);
        angles.push(ctx.angle?.name ?? null);
        await world.onAssess?.();
        const a = world.fit?.[ctx.candidate.url];
        if (!a) throw new Error(`no fake assessment for ${ctx.candidate.url}`);
        return a;
      }
    } as unknown as DiscoverDeps["ai"]
  };
  return { deps, searches, visits, assessed, angles };
}

function hit(domain: string): SearchHit {
  return { name: domain, url: `https://${domain}/`, source: "web", query: "academia Valencia" };
}

/** The claim a cron call would hand over: the site with the lease it currently holds (set by `site()`). */
async function claimOf(siteId: string) {
  const { runLeaseUntil } = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: siteId }, select: { runLeaseUntil: true } });
  assert.ok(runLeaseUntil);
  return { siteId, leaseUntil: runLeaseUntil };
}

async function statusOf(siteProjectId: string, domain: string) {
  const row = await prisma.prospect.findUnique({ where: { siteProjectId_domain: { siteProjectId, domain } } });
  return row?.status ?? null;
}

before(async () => {
  if (skip) return;
  discover = await import("../lib/prospects/discover");
  prisma = (await import("../lib/prisma")).prisma;
  await cleanup();
});

beforeEach(() => {
  tag = randomUUID().slice(0, 8);
});

after(async () => {
  if (skip || !prisma) return;
  await cleanup();
  await prisma.$disconnect();
});

test("fit 80 with a role email is drafted, fit 40 auto-discarded, no email stays NO_EMAIL", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const [good, weak, mute] = [d("good"), d("weak"), d("mute")];
  const { deps } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(good), hit(weak), hit(mute)] : []),
    pages: {
      [`https://${good}/`]: `<p>Escríbenos a info@${good}</p>`,
      [`https://${weak}/`]: `<p>contacto@${weak}</p>`,
      [`https://${mute}/`]: "<p>Sin correo</p>"
    },
    fit: { [`https://${good}/`]: assessment(80), [`https://${weak}/`]: assessment(40) }
  });

  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.drafted, 1);
  assert.equal(result.noEmail, 1);
  assert.equal(result.scored, 2);

  const drafted = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain: good } } });
  assert.equal(drafted.status, "NEW");
  assert.equal(drafted.email, `info@${good}`);
  assert.equal(drafted.emailKind, "own-domain-role");
  assert.equal(drafted.fit, 80);
  assert.equal(drafted.subject, "Una idea para tu web");
  assert.ok(drafted.countedAt);
  assert.ok(drafted.scoredAt);
  assert.deepEqual(drafted.signals, { matched: ["small"], excluded: [] });
  assert.match(drafted.unsubscribeToken, /^[A-Za-z0-9_-]{32}$/);

  const discarded = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain: weak } } });
  assert.equal(discarded.status, "AUTO_DISCARDED");
  assert.equal(discarded.reason, "fit 40");
  assert.equal(discarded.countedAt, null);
  assert.equal(await statusOf(s, mute), "NO_EMAIL");

  const profile = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } });
  assert.ok(profile.lastRunAt);
  assert.equal(profile.runLeaseUntil, null);
});

test("a domain emailed from another site of the workspace is skipped; one already in this site too", { skip }, async () => {
  const ws = await workspace();
  const a = await site(ws);
  const b = await site(ws);
  const [sent, mine] = [d("sent"), d("mine")];
  await prospect(a, ws, sent, { status: "SENT", sentAt: new Date(Date.now() - 2 * DAY), email: `info@${sent}` });
  await prisma.prospectSentHash.create({ data: { workspaceId: ws, domain: sent, bodyHash: "h", sentAt: new Date(Date.now() - 2 * DAY) } });
  await prospect(b, ws, mine, { status: "DISCARDED" });
  const { deps, visits } = fakes({ hits: (_q, page) => (page === 1 ? [hit(sent), hit(mine)] : []) });

  const result = await discover.runProspectingForSite(await claimOf(b), deps);
  assert.equal(result.drafted, 0);
  assert.deepEqual(visits, []);
  assert.equal(await statusOf(b, sent), null);
  assert.equal(await statusOf(b, mine), "DISCARDED");
});

test("a domain emailed from site A 10 days ago is skipped in site B; one only AUTO_DISCARDED in A is processed", { skip }, async () => {
  const ws = await workspace();
  const a = await site(ws);
  const b = await site(ws);
  const [emailed, discarded] = [d("emailed"), d("discarded")];
  await prisma.prospectSentHash.create({ data: { workspaceId: ws, domain: emailed, bodyHash: "h", sentAt: new Date(Date.now() - 10 * DAY) } });
  await prospect(a, ws, discarded, { status: "AUTO_DISCARDED" });
  const { deps, visits } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(emailed), hit(discarded)] : []),
    pages: { [`https://${discarded}/`]: `<p>info@${discarded}</p>` },
    fit: { [`https://${discarded}/`]: assessment(75) }
  });

  const result = await discover.runProspectingForSite(await claimOf(b), deps);
  assert.equal(result.drafted, 1);
  assert.deepEqual(visits, [`https://${discarded}/`]);
  assert.equal(await statusOf(b, emailed), null);
  assert.equal(await statusOf(b, discarded), "NEW");
});

test("dailyLimit 1 stops after the first draft", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 1 });
  const [one, two] = [d("one"), d("two")];
  const { deps, visits } = fakes({
    hits: () => [hit(one), hit(two)],
    pages: { [`https://${one}/`]: `<p>info@${one}</p>`, [`https://${two}/`]: `<p>info@${two}</p>` },
    fit: { [`https://${one}/`]: assessment(90), [`https://${two}/`]: assessment(90) }
  });

  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.drafted, 1);
  assert.equal(result.stoppedBy, "daily");
  assert.deepEqual(visits, [`https://${one}/`]);
  assert.equal(await statusOf(s, two), null);
});

test("a PRO workspace with 100 counted this month stops by quota: no search, no NEW row", { skip }, async () => {
  const ws = await workspace("PRO");
  const other = await site(ws);
  const s = await site(ws);
  await prisma.prospect.createMany({
    data: Array.from({ length: 100 }, (_, i) => ({
      workspaceId: ws,
      siteProjectId: other,
      domain: d(`used${i}`),
      websiteUrl: "https://x",
      name: "x",
      source: "SEARCH" as const,
      status: "SENT" as const,
      unsubscribeToken: randomUUID(),
      countedAt: new Date()
    }))
  });
  const { deps, searches } = fakes({ hits: () => [hit(d("late"))] });

  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "quota");
  assert.equal(searches.length, 0);
  assert.equal(await prisma.prospect.count({ where: { siteProjectId: s } }), 0);
});

test("a workspace with no prospects in its plan makes no Serper call at all", { skip }, async () => {
  const ws = await workspace("STARTER");
  const s = await site(ws);
  const { deps, searches } = fakes({ hits: () => [hit(d("x"))] });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "quota");
  assert.equal(searches.length, 0);
});

test("the quota running out during a run rolls the draft back, deletes the row and stops by quota", { skip }, async () => {
  const ws = await workspace("TRIAL", new Date(Date.now() + 7 * DAY));
  const other = await site(ws);
  const s = await site(ws);
  await prisma.prospect.createMany({
    data: Array.from({ length: 9 }, (_, i) => ({
      workspaceId: ws,
      siteProjectId: other,
      domain: d(`used${i}`),
      websiteUrl: "https://x",
      name: "x",
      source: "SEARCH" as const,
      status: "SENT" as const,
      unsubscribeToken: randomUUID(),
      countedAt: new Date()
    }))
  });
  const [racy, next] = [d("racy"), d("next")];
  const { deps, visits } = fakes({
    hits: () => [hit(racy), hit(next)],
    pages: { [`https://${racy}/`]: `<p>info@${racy}</p>`, [`https://${next}/`]: `<p>info@${next}</p>` },
    fit: { [`https://${racy}/`]: assessment(90), [`https://${next}/`]: assessment(90) },
    // Another site of the workspace takes the last prospect while this one is being assessed.
    onAssess: async () => {
      await prospect(other, ws, d("parallel"), { countedAt: new Date() });
    }
  });

  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "quota");
  assert.equal(result.drafted, 0);
  assert.equal(await statusOf(s, racy), null);
  assert.deepEqual(visits, [`https://${racy}/`]);
  assert.equal(await prisma.prospect.count({ where: { siteProjectId: s, status: "NEW" } }), 0);
});

test("a free-provider address that the AI does not confirm as the business stays NO_EMAIL", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const free = d("free");
  const { deps } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(free)] : []),
    pages: { [`https://${free}/`]: "<p>pepe.garcia@gmail.com</p>" },
    fit: { [`https://${free}/`]: assessment(90, { freeEmailIsBusiness: false }) }
  });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.drafted, 0);
  assert.equal(result.noEmail, 1);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain: free } } });
  assert.equal(row.status, "NO_EMAIL");
  assert.equal(row.countedAt, null);
});

test("an isolated assessment failure keeps a role email but never an unconfirmed free-provider address", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const [free, role] = [d("freefail"), d("rolefail")];
  const { deps } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(free), hit(role)] : []),
    pages: { [`https://${free}/`]: "<p>pepe.garcia@gmail.com</p>", [`https://${role}/`]: `<p>info@${role}</p>` }
    // No fake assessments: both throw (2 in a row, below the outage streak).
  });
  const result = await quietly(async () => discover.runProspectingForSite(await claimOf(s), deps));
  assert.notEqual(result.stoppedBy, "ai");
  const freeRow = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain: free } } });
  assert.deepEqual([freeRow.status, freeRow.reason, freeRow.email, freeRow.emailKind], ["AUTO_DISCARDED", "assessment_failed", null, null]);
  const roleRow = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain: role } } });
  assert.deepEqual([roleRow.status, roleRow.email, roleRow.emailKind], ["AUTO_DISCARDED", `info@${role}`, "own-domain-role"]);
});

test("a suppressed domain is never visited and a suppressed email is never assessed", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const [blocked, mail] = [d("blocked"), d("mail")];
  await prisma.prospectSuppression.createMany({
    data: [
      { workspaceId: ws, value: blocked, kind: "DOMAIN", reason: "MANUAL" },
      { workspaceId: ws, value: `info@${mail}`, kind: "EMAIL", reason: "MANUAL" }
    ]
  });
  const { deps, visits, assessed } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(blocked), hit(mail)] : []),
    pages: { [`https://${mail}/`]: `<p>info@${mail}</p>` }
  });
  await discover.runProspectingForSite(await claimOf(s), deps);
  assert.deepEqual(visits, [`https://${mail}/`]);
  assert.deepEqual(assessed, []);
  assert.equal(await statusOf(s, blocked), null);
  assert.equal(await statusOf(s, mail), "SUPPRESSED");
});

test("a profile without the legal acknowledgement runs nothing", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { acknowledgedAt: null, acknowledgedByUserId: null });
  const { deps, searches } = fakes({ hits: () => [hit(d("x"))] });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.deepEqual(result, { found: 0, scored: 0, drafted: 0, noEmail: 0 });
  assert.equal(searches.length, 0);
});

test("the page cursor advances when a page only returns already-seen domains", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 1 });
  const seen = [d("s1"), d("s2"), d("s3"), d("s4"), d("s5")];
  for (const domain of seen) await prospect(s, ws, domain, { status: "DISCARDED" });
  const { deps, searches } = fakes({ hits: () => seen.map(hit) });

  await discover.runProspectingForSite(await claimOf(s), deps);
  // Per-run Serper cap: dailyLimit * 2 = 2 calls.
  assert.deepEqual(searches.map((c) => c.page), [1, 2]);
  const profile = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } });
  assert.deepEqual(profile.searchCursor, { "academia|Valencia": 3 });
});

test("the cursor stays on a page of mostly new domains when the run stops partway through it", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 1 });
  const [first, second] = [d("first"), d("second")];
  const { deps, searches } = fakes({
    hits: () => [hit(first), hit(second)],
    pages: { [`https://${first}/`]: `<p>info@${first}</p>` },
    fit: { [`https://${first}/`]: assessment(90) }
  });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "daily");
  assert.deepEqual(searches.map((c) => c.page), [1]);
  const profile = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } });
  assert.deepEqual(profile.searchCursor, { "academia|Valencia": 1 });
});

test("an empty page advances the cursor and page 5 wraps to 1", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 1, queries: ["a", "b"], searchCursor: { "b|Valencia": 5 } });
  const { deps, searches } = fakes({ hits: () => [] });
  await discover.runProspectingForSite(await claimOf(s), deps);
  assert.deepEqual(
    searches.map((c) => `${c.query}:${c.page}`),
    ["a:1", "b:5"]
  );
  const profile = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } });
  assert.deepEqual(profile.searchCursor, { "a|Valencia": 2, "b|Valencia": 1 });
});

test("a page of new domains fully processed in one run makes the next day's search ask for page 2", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 1 });
  const [noMail, drafted] = [d("nomail"), d("drafted")];
  const { deps, searches } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(noMail), hit(drafted)] : []),
    pages: { [`https://${drafted}/`]: `<p>info@${drafted}</p>` },
    fit: { [`https://${drafted}/`]: assessment(90) }
  });
  const first = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(first.stoppedBy, "daily");
  assert.deepEqual(searches.map((c) => c.page), [1]);
  assert.deepEqual((await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } })).searchCursor, { "academia|Valencia": 2 });

  const tomorrow = new Date(Date.now() + DAY);
  await prisma.prospectProfile.update({ where: { siteProjectId: s }, data: { runLeaseUntil: new Date(tomorrow.getTime() + DAY) } });
  await discover.runProspectingForSite(await claimOf(s), { ...deps, now: () => tomorrow });
  assert.equal(searches[1]?.page, 2);
});

test("a scoring ceiling already reached at run start stops by scoring with no search or visit", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 1 });
  // Site ceiling = 3 x dailyLimit = 3 scorings today; none of them drafted, so the daily budget is untouched.
  for (let i = 0; i < 3; i++) await prospect(s, ws, d(`full${i}`), { status: "AUTO_DISCARDED", scoredAt: new Date() });
  await prospect(s, ws, d("queued"), { status: "QUEUED", source: "CSV" });
  const { deps, searches, visits, assessed } = fakes({ hits: () => [hit(d("never"))] });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "scoring");
  assert.deepEqual([searches, visits, assessed], [[], [], []]);
});

test("the workspace scoring ceiling reached by another site stops a run at start", { skip }, async () => {
  const { WORKSPACE_DAILY_SCORING } = await import("../lib/prospects/rules");
  const ws = await workspace();
  const other = await site(ws);
  const s = await site(ws);
  await prisma.prospect.createMany({
    data: Array.from({ length: WORKSPACE_DAILY_SCORING }, (_, i) => ({
      workspaceId: ws,
      siteProjectId: other,
      domain: d(`ws${i}`),
      websiteUrl: `https://${d(`ws${i}`)}`,
      name: "x",
      source: "SEARCH" as const,
      status: "AUTO_DISCARDED" as const,
      unsubscribeToken: randomUUID(),
      scoredAt: new Date()
    }))
  });
  const { deps, searches, visits } = fakes({ hits: () => [hit(d("never"))] });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "scoring");
  assert.deepEqual([searches, visits], [[], []]);
});

test("an exhausted scoring ceiling deletes the just-created row and stops by scoring", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 1 });
  // Ceiling = 3 x dailyLimit = 3 scorings today: 2 already spent, the run's first candidate takes the last one.
  for (let i = 0; i < 2; i++) await prospect(s, ws, d(`scored${i}`), { status: "AUTO_DISCARDED", scoredAt: new Date() });
  const [low, late] = [d("low"), d("late")];
  const { deps, assessed } = fakes({
    hits: () => [hit(low), hit(late)],
    pages: { [`https://${low}/`]: `<p>info@${low}</p>`, [`https://${late}/`]: `<p>info@${late}</p>` },
    fit: { [`https://${low}/`]: assessment(40), [`https://${late}/`]: assessment(90) }
  });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "scoring");
  assert.deepEqual(assessed, [`https://${low}/`]);
  assert.equal(await statusOf(s, late), null);
});

test("QUEUED CSV rows are processed first and reused; on quota they stay QUEUED", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const [csv, stuck] = [d("csv"), d("stuck")];
  await prospect(s, ws, csv, { status: "QUEUED", source: "CSV" });
  const { deps, searches } = fakes({
    pages: { [`https://${csv}`]: `<p>info@${csv}</p>` },
    fit: { [`https://${csv}`]: assessment(85) }
  });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.drafted, 1);
  assert.ok(searches.length > 0);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain: csv } } });
  assert.equal(row.status, "NEW");
  assert.equal(row.source, "CSV");

  const starterWs = await workspace("STARTER");
  const starter = await site(starterWs);
  await prospect(starter, starterWs, stuck, { status: "QUEUED", source: "CSV" });
  const outcome = await discover.processCandidate(
    { url: `https://${stuck}`, source: "csv" },
    (await discover.loadCandidateContext(starter, prisma))!,
    fakes({}).deps
  );
  assert.equal(outcome, "quota");
  assert.equal(await statusOf(starter, stuck), "QUEUED");
});

test("an AI failure on a QUEUED row sets it aside as AUTO_DISCARDED and the run goes on to search", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const [broken, good] = [d("broken"), d("good")];
  await prospect(s, ws, broken, { status: "QUEUED", source: "CSV" });
  const { deps, searches, assessed } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(good)] : []),
    pages: { [`https://${broken}`]: `<p>info@${broken}</p>`, [`https://${good}/`]: `<p>info@${good}</p>` },
    // No fake assessment for the QUEUED row: the fake AI throws for it.
    fit: { [`https://${good}/`]: assessment(80) }
  });

  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  let result;
  try {
    result = await discover.runProspectingForSite(await claimOf(s), deps);
  } finally {
    console.error = original;
  }

  assert.equal(result.stoppedBy, undefined);
  assert.equal(result.drafted, 1);
  assert.ok(searches.length > 0);
  assert.deepEqual(assessed, [`https://${broken}`, `https://${good}/`]);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain: broken } } });
  assert.equal(row.status, "AUTO_DISCARDED");
  assert.equal(row.reason, "assessment_failed");
  assert.equal(row.countedAt, null);
  assert.equal(await statusOf(s, good), "NEW");
  // Only the error's name (and code) is logged, never its message.
  assert.deepEqual(logged, [["prospect_assessment_failed", { name: "Error", code: undefined }]]);
});

async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = original;
  }
}

test("3 assessment failures in a row stop the run with 'ai' and make those candidates retryable", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const [csv1, csv2, web1, web2] = [d("csv1"), d("csv2"), d("web1"), d("web2")];
  await prospect(s, ws, csv1, { status: "QUEUED", source: "CSV", createdAt: new Date(Date.now() - 2000) });
  await prospect(s, ws, csv2, { status: "QUEUED", source: "CSV", createdAt: new Date(Date.now() - 1000) });
  const { deps, assessed, visits } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(web1), hit(web2)] : []),
    pages: {
      [`https://${csv1}`]: `<p>info@${csv1}</p>`,
      [`https://${csv2}`]: `<p>info@${csv2}</p>`,
      [`https://${web1}/`]: `<p>info@${web1}</p>`,
      [`https://${web2}/`]: `<p>info@${web2}</p>`
    }
    // No fake assessments: the AI throws for every candidate.
  });

  const result = await quietly(async () => discover.runProspectingForSite(await claimOf(s), deps));

  assert.equal(result.stoppedBy, "ai");
  assert.deepEqual(assessed, [`https://${csv1}`, `https://${csv2}`, `https://${web1}/`]);
  assert.ok(!visits.includes(`https://${web2}/`));
  for (const domain of [csv1, csv2]) {
    const row = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain } } });
    assert.deepEqual([row.status, row.reason, row.email, row.signals], ["QUEUED", null, null, null]);
  }
  assert.equal(await statusOf(s, web1), null);
  assert.equal(await statusOf(s, web2), null);
});

test("a successful assessment resets the failure streak: isolated failures stay AUTO_DISCARDED and the run goes on", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const [bad1, good, bad2, bad3, good2] = [d("bad1"), d("good"), d("bad2"), d("bad3"), d("good2")];
  await prospect(s, ws, bad1, { status: "QUEUED", source: "CSV" });
  const { deps, assessed } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(good), hit(bad2), hit(bad3), hit(good2)] : []),
    pages: Object.fromEntries([
      [`https://${bad1}`, `<p>info@${bad1}</p>`],
      ...[good, bad2, bad3, good2].map((x) => [`https://${x}/`, `<p>info@${x}</p>`])
    ]),
    fit: { [`https://${good}/`]: assessment(80), [`https://${good2}/`]: assessment(80) }
  });

  const result = await quietly(async () => discover.runProspectingForSite(await claimOf(s), deps));

  assert.equal(result.stoppedBy, undefined);
  assert.equal(assessed.length, 5);
  assert.equal(result.drafted, 2);
  for (const domain of [bad1, bad2, bad3]) {
    const row = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain } } });
    assert.deepEqual([row.status, row.reason], ["AUTO_DISCARDED", "assessment_failed"]);
  }
});

test("recently emailed QUEUED rows do not take the daily window from a newer QUEUED row", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 2, lastRunAt: new Date() });
  const [old1, old2, fresh] = [d("old1"), d("old2"), d("fresh")];
  for (const [i, domain] of [old1, old2].entries()) {
    await prospect(s, ws, domain, { status: "QUEUED", source: "CSV", createdAt: new Date(Date.now() - (10 - i) * DAY) });
    await prisma.prospectSentHash.create({ data: { workspaceId: ws, domain, bodyHash: "h", sentAt: new Date(Date.now() - 5 * DAY) } });
  }
  await prospect(s, ws, fresh, { status: "QUEUED", source: "CSV" });
  const { deps, visits } = fakes({
    pages: { [`https://${fresh}`]: `<p>info@${fresh}</p>` },
    fit: { [`https://${fresh}`]: assessment(80) }
  });

  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.drafted, 1);
  assert.deepEqual(visits, [`https://${fresh}`]);
  assert.equal(await statusOf(s, fresh), "NEW");
  assert.equal(await statusOf(s, old1), "QUEUED");
  assert.equal(await statusOf(s, old2), "QUEUED");
});

test("QUEUED rows past the first dailyLimit are still worked through until the drafts are made", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 2 });
  const domains = [1, 2, 3, 4, 5].map((i) => d(`q${i}`));
  for (const [i, domain] of domains.entries()) {
    await prospect(s, ws, domain, { status: "QUEUED", source: "CSV", createdAt: new Date(Date.now() - (10 - i) * 1000) });
  }
  const [, , , fourth, fifth] = domains;
  // The first three have no reachable page (no email); the 4th and 5th are drafted.
  const { deps, searches, visits } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(d("web"))] : []),
    pages: { [`https://${fourth}`]: `<p>info@${fourth}</p>`, [`https://${fifth}`]: `<p>info@${fifth}</p>` },
    fit: { [`https://${fourth}`]: assessment(80), [`https://${fifth}`]: assessment(80) }
  });

  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.drafted, 2);
  assert.equal(result.noEmail, 3);
  assert.equal(result.stoppedBy, "daily");
  assert.deepEqual(searches, []);
  assert.deepEqual(visits, domains.map((domain) => `https://${domain}`));
  assert.equal(await statusOf(s, fourth), "NEW");
  assert.equal(await statusOf(s, fifth), "NEW");
});

test("claimDueSite: two concurrent claims, one gets the site; leased or unacknowledged sites are not due", { skip }, async () => {
  const ws = await workspace();
  const due = await site(ws, { runLeaseUntil: null });
  const ranToday = await site(ws, { runLeaseUntil: null, lastRunAt: new Date() });
  await site(ws, { runLeaseUntil: null, acknowledgedAt: null });
  const now = new Date();

  const results = (await Promise.all([discover.claimDueSite(now), discover.claimDueSite(now)])).map((r) => r?.siteId);
  assert.equal(results.filter((r) => r === due).length, 1);
  assert.ok(!results.includes(ranToday));
  const profile = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: due } });
  assert.ok(profile.runLeaseUntil && profile.runLeaseUntil.getTime() > now.getTime());

  // A CSV row queued after today's run makes the site due again.
  await prospect(ranToday, ws, d("queued"), { status: "QUEUED", source: "CSV" });
  assert.equal((await discover.claimDueSite(new Date()))?.siteId, ranToday);
});

test("claimDueSite returns the lease it set, and the run frees exactly that lease", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { runLeaseUntil: null });
  // Keep every other site of this file out of the way.
  await prisma.prospectProfile.updateMany({ where: { siteProjectId: { startsWith: "pd_", not: s } }, data: { runLeaseUntil: new Date(Date.now() + 30 * DAY) } });
  const now = new Date();
  const claim = await discover.claimDueSite(now);
  assert.equal(claim?.siteId, s);
  const stored = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } });
  assert.equal(stored.runLeaseUntil?.getTime(), claim!.leaseUntil.getTime());

  const { deps } = fakes({ hits: () => [] });
  await discover.runProspectingForSite(claim!, deps);
  const after = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } });
  assert.equal(after.runLeaseUntil, null);
  assert.ok(after.lastRunAt);
});

test("sites of a workspace at its scoring ceiling are not claimed, and keep their order for the next day", { skip }, async () => {
  const { WORKSPACE_DAILY_SCORING } = await import("../lib/prospects/rules");
  const ws = await workspace();
  const older = await site(ws, { runLeaseUntil: null, lastRunAt: new Date(Date.now() - 3 * DAY) });
  const newer = await site(ws, { runLeaseUntil: null, lastRunAt: new Date(Date.now() - 2 * DAY) });
  await prisma.prospect.createMany({
    data: Array.from({ length: WORKSPACE_DAILY_SCORING }, (_, i) => ({
      workspaceId: ws,
      siteProjectId: newer,
      domain: d(`ceil${i}`),
      websiteUrl: `https://${d(`ceil${i}`)}`,
      name: "x",
      source: "SEARCH" as const,
      status: "AUTO_DISCARDED" as const,
      unsubscribeToken: randomUUID(),
      scoredAt: new Date()
    }))
  });
  // Keep every other site of this file out of the way, today and tomorrow.
  await prisma.prospectProfile.updateMany({
    where: { siteProjectId: { startsWith: "pd_", notIn: [older, newer] } },
    data: { runLeaseUntil: new Date(Date.now() + 30 * DAY) }
  });

  assert.equal(await discover.claimDueSite(new Date()), null);
  assert.equal(await discover.hasDueSite(new Date()), false);
  for (const id of [older, newer]) {
    const profile = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: id } });
    assert.equal(profile.runLeaseUntil, null);
  }
  const olderBefore = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: older } });

  const tomorrow = new Date(Date.now() + DAY);
  assert.equal((await discover.claimDueSite(tomorrow))?.siteId, older);
  assert.equal((await discover.claimDueSite(tomorrow))?.siteId, newer);
  // Not stamped by the refused day: lastRunAt is unchanged.
  assert.equal(olderBefore.lastRunAt?.getTime(), (await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: older } })).lastRunAt?.getTime());
});

test("a run stops cleanly with stoppedBy deadline once RUN_DEADLINE_MS has passed", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const late = d("late");
  let clock = Date.now();
  const world = fakes({
    hits: () => {
      clock += 5 * 60_000; // the search itself outlasts the 4-minute deadline
      return [hit(late)];
    },
    pages: { [`https://${late}/`]: `<p>info@${late}</p>` },
    fit: { [`https://${late}/`]: assessment(90) }
  });
  world.deps.now = () => new Date(clock);
  const result = await discover.runProspectingForSite(await claimOf(s), world.deps);
  assert.equal(result.stoppedBy, "deadline");
  assert.equal(world.searches.length, 1);
  assert.deepEqual(world.visits, []);
  const profile = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } });
  assert.equal(profile.runLeaseUntil, null);
});

test("a run that lost its lease leaves the new holder's lease alone", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const otherLease = new Date(Date.now() + 2 * DAY);
  const { deps } = fakes({
    hits: () => [],
    pages: {}
  });
  const search = deps.search;
  deps.search = (async (...args: Parameters<typeof search>) => {
    await prisma.prospectProfile.update({ where: { siteProjectId: s }, data: { runLeaseUntil: otherLease } });
    return search(...args);
  }) as typeof search;
  await discover.runProspectingForSite(await claimOf(s), deps);
  const profile = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } });
  assert.equal(profile.runLeaseUntil?.getTime(), otherLease.getTime());
  assert.equal(profile.lastRunAt, null);
});

test("re-run the same day for fresh CSV rows: QUEUED rows are processed, no search is bought", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { lastRunAt: new Date() });
  const csv = d("csv");
  await prospect(s, ws, csv, { status: "QUEUED", source: "CSV" });
  const { deps, searches } = fakes({
    hits: () => [hit(d("never"))],
    pages: { [`https://${csv}`]: `<p>info@${csv}</p>` },
    fit: { [`https://${csv}`]: assessment(85) }
  });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.drafted, 1);
  assert.equal(searches.length, 0);
});

test("a CSV candidate without a QUEUED row is stored with source CSV", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const csv = d("csvnew");
  const { deps } = fakes({});
  const outcome = await discover.processCandidate({ url: `https://${csv}`, source: "csv" }, (await discover.loadCandidateContext(s, prisma))!, deps);
  assert.equal(outcome, "no_email");
  const row = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain: csv } } });
  assert.equal(row.source, "CSV");
});

test("claimDueSite: 101 enabled sites in a workspace without quota do not hide a due site", { skip }, async () => {
  const starved = await workspace("STARTER");
  const ids = Array.from({ length: 101 }, (_, i) => `pd_s_starved_${tag}_${i}`);
  await prisma.siteProject.createMany({ data: ids.map((id) => ({ id, workspaceId: starved, name: id, domain: `https://${id}.example` })) });
  await prisma.prospectProfile.createMany({
    data: ids.map((siteProjectId) => ({
      siteProjectId,
      enabled: true,
      offer: "o",
      target: "t",
      locations: [],
      language: "es",
      fitSignals: "",
      exclusionSignals: "",
      excludedDomains: [],
      messageGuidance: "",
      links: [],
      queries: [],
      signature: "s",
      acknowledgedAt: new Date()
    }))
  });
  const ws = await workspace();
  const good = await site(ws, { runLeaseUntil: null, lastRunAt: new Date(Date.now() - DAY - 60_000) });

  try {
    assert.equal(await discover.hasDueSite(new Date()), true);
    assert.equal((await discover.claimDueSite(new Date()))?.siteId, good);
  } finally {
    await prisma.workspace.delete({ where: { id: starved } });
  }
});

async function angleRow(siteProjectId: string, name: string, position: number, archivedAt: Date | null = null) {
  return prisma.prospectAngle.create({ data: { siteProjectId, name, guidance: `${name} guidance`, position, archivedAt } });
}

test("new drafts rotate through the active angles A, B, A", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 3 });
  const a = await angleRow(s, "Angle A", 0);
  const b = await angleRow(s, "Angle B", 1);
  const doms = [d("r1"), d("r2"), d("r3")];
  const { deps, angles } = fakes({
    hits: (_q, page) => (page === 1 ? doms.map(hit) : []),
    pages: Object.fromEntries(doms.map((x) => [`https://${x}/`, `<p>info@${x}</p>`])),
    fit: Object.fromEntries(doms.map((x) => [`https://${x}/`, assessment(80)]))
  });

  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.drafted, 3);
  assert.deepEqual(angles, ["Angle A", "Angle B", "Angle A"]);
  const rows = await prisma.prospect.findMany({ where: { siteProjectId: s, status: "NEW" }, orderBy: { countedAt: "asc" } });
  assert.deepEqual(rows.map((r) => r.angleId), [a.id, b.id, a.id]);
});

test("a site without angles drafts with no angle", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws);
  const dom = d("noangle");
  const { deps, angles } = fakes({
    hits: (_q, page) => (page === 1 ? [hit(dom)] : []),
    pages: { [`https://${dom}/`]: `<p>info@${dom}</p>` },
    fit: { [`https://${dom}/`]: assessment(80) }
  });
  await discover.runProspectingForSite(await claimOf(s), deps);
  assert.deepEqual(angles, [null]);
  const row = await prisma.prospect.findUniqueOrThrow({ where: { siteProjectId_domain: { siteProjectId: s, domain: dom } } });
  assert.equal(row.status, "NEW");
  assert.equal(row.angleId, null);
});

test("an archived angle is never chosen", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 2 });
  await angleRow(s, "Old", 0, new Date());
  const live = await angleRow(s, "Live", 1);
  const doms = [d("ar1"), d("ar2")];
  const { deps, angles } = fakes({
    hits: (_q, page) => (page === 1 ? doms.map(hit) : []),
    pages: Object.fromEntries(doms.map((x) => [`https://${x}/`, `<p>info@${x}</p>`])),
    fit: Object.fromEntries(doms.map((x) => [`https://${x}/`, assessment(80)]))
  });
  await discover.runProspectingForSite(await claimOf(s), deps);
  assert.deepEqual(angles, ["Live", "Live"]);
  const rows = await prisma.prospect.findMany({ where: { siteProjectId: s, status: "NEW" } });
  assert.deepEqual(rows.map((r) => r.angleId), [live.id, live.id]);
});

test("a search that times out skips that query for the run; the other queries still draft", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 1, queries: ["slow", "fast"] });
  const good = d("good");
  const { deps, searches } = fakes({
    failing: ["slow"],
    hits: (query) => (query === "fast" ? [hit(good)] : []),
    pages: { [`https://${good}/`]: `<p>info@${good}</p>` },
    fit: { [`https://${good}/`]: assessment(90) }
  });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "daily");
  assert.equal(await statusOf(s, good), "NEW");
  // The failed query is not asked again in the same run, and its cursor does not move.
  assert.deepEqual(searches.map((c) => `${c.query}:${c.page}`), ["slow:1", "fast:1"]);
  const profile = await prisma.prospectProfile.findUniqueOrThrow({ where: { siteProjectId: s } });
  assert.equal((profile.searchCursor as Record<string, number>)["slow|Valencia"], undefined);
});

test("3 searches in a row that fail stop the run with 'search'", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 5, queries: ["a", "b", "c", "d"] });
  const { deps, searches } = fakes({ failing: ["a", "b", "c", "d"] });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "search");
  assert.equal(searches.length, 3);
});

test("a run whose every search fails says 'search' even before 3 failures (one query, dailyLimit 1)", { skip }, async () => {
  const ws = await workspace();
  const s = await site(ws, { dailyLimit: 1, queries: ["only"] });
  const { deps, searches } = fakes({ failing: ["only"] });
  const result = await discover.runProspectingForSite(await claimOf(s), deps);
  assert.equal(result.stoppedBy, "search");
  assert.equal(searches.length, 1);
});
