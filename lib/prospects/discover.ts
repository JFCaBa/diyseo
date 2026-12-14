import { Prisma, type PrismaClient, type ProspectProfile, type ProspectStatus } from "@prisma/client";
import { ZodError } from "zod";

import { getAIGenerationService } from "@/lib/ai";
import type { AIGenerationService, ProspectAssessmentContext } from "@/lib/ai/types";
import { prisma } from "@/lib/prisma";
import { registrableDomain } from "@/lib/prospects/domain";
import { extractEmails, pageText, selectBestEmail } from "@/lib/prospects/extract";
import { assertProspectQuota, prospectAllowance, reserveScoring, scoringCeilingReached, utcDayStart } from "@/lib/prospects/quota";
import {
  ASSESSMENT_FAILED_REASON,
  MAX_DAILY_LIMIT,
  RESEND_AFTER_DAYS,
  RUN_DEADLINE_MS,
  RUN_LEASE_MS,
  SCORING_FACTOR,
  newUnsubscribeToken,
  passesFit,
  type ProspectSignals
} from "@/lib/prospects/rules";
import { searchCandidates, type SearchHit } from "@/lib/prospects/search";
import { chooseAngleFor } from "@/lib/prospects/angles-db";
import { isSuppressed, suppressionValuesFor } from "@/lib/prospects/suppression";
import { visitCandidate } from "@/lib/prospects/visit";
import { isQuotaError } from "@/lib/quota-error";

export type DiscoverDeps = {
  search: typeof searchCandidates;
  visit: typeof visitCandidate;
  ai: Pick<AIGenerationService, "assessProspect">;
  db: PrismaClient;
  now: () => Date;
};

/** What processCandidate needs about the site it prospects for. */
export type CandidateContext = {
  profile: ProspectProfile;
  brand: ProspectAssessmentContext["brand"];
  workspaceId: string;
  siteId: string;
};

export type CandidateInput = SearchHit | { name?: string; url: string; source: "csv" };

/** "scoring": today's scoring ceiling was reached before the AI call, so the run must stop. */
/** "failed": the AI assessment threw; the candidate is set aside and the run goes on. */
export type CandidateOutcome = "drafted" | "no_email" | "auto_discarded" | "failed" | "skipped" | "quota" | "scoring";

export type RunResult = {
  found: number;
  scored: number;
  drafted: number;
  noEmail: number;
  /**
   * "ai": MAX_AI_FAILURE_STREAK assessments in a row failed (likely a provider outage); those rows were made retryable.
   * "search": MAX_SEARCH_FAILURE_STREAK searches in a row failed.
   */
  stoppedBy?: "quota" | "daily" | "scoring" | "deadline" | "ai" | "search";
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PAGE = 5;
const SEEN_RATIO_TO_ADVANCE = 0.8;
const DUE_SCAN_PAGE = 100;
const MAX_AI_FAILURE_STREAK = 3;
/** Searches in a row that may fail (timeout, provider error) before a run stops; each failed query is skipped. */
const MAX_SEARCH_FAILURE_STREAK = 3;

export function defaultDiscoverDeps(): DiscoverDeps {
  return {
    search: searchCandidates,
    visit: visitCandidate,
    // Resolved per call so a misconfigured provider fails the candidate, not the module load.
    ai: { assessProspect: (ctx) => getAIGenerationService().assessProspect(ctx) },
    db: prisma,
    now: () => new Date()
  };
}

function clampDailyLimit(value: number): number {
  return Math.min(Math.max(Math.trunc(value) || 1, 1), MAX_DAILY_LIMIT);
}

/** A site's daily AI scoring ceiling: SCORING_FACTOR times its (clamped) daily limit. */
export function siteScoringCeiling(dailyLimit: number): number {
  return clampDailyLimit(dailyLimit) * SCORING_FACTOR;
}

async function hasProspectQuota(workspaceId: string, now: Date): Promise<boolean> {
  const { limit, used } = await prospectAllowance(workspaceId, now);
  return limit === null || used < limit;
}

/** A provider error's code (e.g. an HTTP status or Zod issue code), never its message, which can quote page text. */
function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown; status?: unknown }).code ?? (error as { status?: unknown }).status;
  return typeof code === "string" || typeof code === "number" ? String(code) : undefined;
}

/**
 * What may be logged about a provider error: its name and code, never its message. A schema error adds the paths
 * and codes of what failed (`body:custom`), which carry no page or draft text.
 */
export function errorLogFields(error: unknown): { name: string; code: string | undefined; issues?: string[] } {
  const fields = { name: error instanceof Error ? error.name : "unknown", code: errorCode(error) };
  if (error instanceof ZodError) return { ...fields, issues: error.issues.map((issue) => `${issue.path.join(".")}:${issue.code}`) };
  return fields;
}

function isExcludedDomain(domain: string, excluded: string[]): boolean {
  return excluded.some((entry) => registrableDomain(entry) === domain);
}

/** Profile, brand and scope for one site, or null when the site has no prospecting profile. */
export async function loadCandidateContext(siteId: string, db: PrismaClient): Promise<CandidateContext | null> {
  const profile = await db.prospectProfile.findUnique({
    where: { siteProjectId: siteId },
    include: { siteProject: { select: { workspaceId: true, name: true, domain: true, brandProfile: true } } }
  });
  if (!profile) return null;

  const { siteProject, ...row } = profile;
  const brandProfile = siteProject.brandProfile;
  return {
    profile: row,
    brand: {
      contentLanguage: brandProfile?.contentLanguage,
      businessType: brandProfile?.businessType,
      brandVoiceTone: brandProfile?.brandVoiceTone,
      targetAudience: brandProfile?.targetAudience,
      serviceArea: brandProfile?.serviceArea,
      topicsToAvoid: brandProfile?.topicsToAvoid,
      keyThemes: brandProfile?.keyThemes,
      siteName: siteProject.name,
      siteDomain: siteProject.domain
    },
    workspaceId: siteProject.workspaceId,
    siteId
  };
}

/** What the AI sees about a candidate: the site's prospecting profile and Brand DNA, and the candidate's pages as text. */
export function buildAssessmentContext(
  ctx: Pick<CandidateContext, "profile" | "brand">,
  candidate: { url: string; pages: Array<{ url: string; html: string }>; email: string; emailKind: string },
  angle?: { name: string; guidance: string } | null
): ProspectAssessmentContext {
  const { profile } = ctx;
  return {
    profile: {
      offer: profile.offer,
      target: profile.target,
      fitSignals: profile.fitSignals,
      exclusionSignals: profile.exclusionSignals,
      messageGuidance: profile.messageGuidance,
      links: profile.links,
      language: profile.language,
      painPoints: profile.painPoints,
      objection: profile.objection
    },
    brand: ctx.brand,
    candidate: {
      url: candidate.url,
      pagesText: candidate.pages.map((page) => `${page.url}\n${pageText(page.html)}`).join("\n\n"),
      email: candidate.email,
      emailKind: candidate.emailKind
    },
    ...(angle ? { angle: { name: angle.name, guidance: angle.guidance } } : {})
  };
}

/**
 * The per-candidate body of a discovery run, also used by CSV import. Every cost is guarded before it is spent:
 * quota first, then dedupe and domain suppression before the visit, email suppression before the AI, and a
 * scoring reservation right before the AI call. A search candidate gets a fresh row; a CSV candidate reuses its
 * QUEUED row, which is never deleted.
 */
export async function processCandidate(hit: CandidateInput, ctx: CandidateContext, deps: DiscoverDeps): Promise<CandidateOutcome> {
  const { db } = deps;
  const now = deps.now();
  const domain = registrableDomain(hit.url);
  if (!domain) return "skipped";
  if (!(await hasProspectQuota(ctx.workspaceId, now))) return "quota";

  const existing = await db.prospect.findUnique({
    where: { siteProjectId_domain: { siteProjectId: ctx.siteId, domain } },
    select: { id: true, status: true }
  });
  const queued = hit.source === "csv" && existing?.status === "QUEUED" ? existing : null;
  if (existing && !queued) return "skipped";

  const setQueued = (data: Prisma.ProspectUpdateManyMutationInput) =>
    queued ? db.prospect.updateMany({ where: { id: queued.id, status: "QUEUED" }, data }) : null;

  if (isExcludedDomain(domain, ctx.profile.excludedDomains)) {
    const signals: ProspectSignals = { matched: [], excluded: [domain] };
    await setQueued({ status: "AUTO_DISCARDED", signals });
    return "skipped";
  }

  const since = new Date(now.getTime() - RESEND_AFTER_DAYS * DAY_MS);
  const emailed = await db.prospectSentHash.findFirst({
    where: { workspaceId: ctx.workspaceId, domain, sentAt: { gte: since } },
    select: { id: true }
  });
  // A recently emailed CSV row stays QUEUED: it becomes eligible again once the 30 days pass.
  if (emailed) return "skipped";

  if (await isSuppressed(db, ctx.workspaceId, [domain])) {
    await setQueued({ status: "SUPPRESSED" });
    return "skipped";
  }

  let rowId: string;
  if (queued) {
    rowId = queued.id;
  } else {
    try {
      const row = await db.prospect.create({
        data: {
          workspaceId: ctx.workspaceId,
          siteProjectId: ctx.siteId,
          domain,
          websiteUrl: hit.url,
          name: hit.name?.trim() || domain,
          source: hit.source === "csv" ? "CSV" : "SEARCH",
          query: hit.source === "csv" ? null : hit.query,
          status: "NO_EMAIL",
          unsubscribeToken: newUnsubscribeToken()
        },
        select: { id: true }
      });
      rowId = row.id;
    } catch (error) {
      // Another run created this domain for the site in the meantime.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "skipped";
      throw error;
    }
  }

  const fromStatus: ProspectStatus = queued ? "QUEUED" : "NO_EMAIL";
  const update = (data: Prisma.ProspectUpdateManyMutationInput) =>
    db.prospect.updateMany({ where: { id: rowId, status: fromStatus }, data });
  // Gives the domain back so a later day can find it again; a CSV row simply stays QUEUED.
  const release = async () => {
    if (!queued) await db.prospect.deleteMany({ where: { id: rowId, status: "NO_EMAIL", countedAt: null } });
  };

  const visit = await deps.visit(hit.url);
  const best = visit.ok ? selectBestEmail(visit.pages.flatMap((page) => extractEmails(page.html, domain))) : null;
  if (!visit.ok || !best) {
    if (queued) await update({ status: "NO_EMAIL" });
    return "no_email";
  }

  if (await isSuppressed(db, ctx.workspaceId, suppressionValuesFor({ email: best.email, domain }))) {
    await update({ status: "SUPPRESSED", email: best.email, emailKind: best.kind });
    return "skipped";
  }

  const reserved = await reserveScoring(
    {
      workspaceId: ctx.workspaceId,
      siteProjectId: ctx.siteId,
      prospectId: rowId,
      siteDailyCeiling: siteScoringCeiling(ctx.profile.dailyLimit)
    },
    now
  );
  if (!reserved) {
    await release();
    return "scoring";
  }

  let assessment: Awaited<ReturnType<DiscoverDeps["ai"]["assessProspect"]>>;
  const angle = await chooseAngleFor(db, ctx.siteId, now);
  try {
    assessment = await deps.ai.assessProspect(
      buildAssessmentContext(ctx, { url: hit.url, pages: visit.pages, email: best.email, emailKind: best.kind }, angle)
    );
  } catch (error) {
    // A provider or schema failure sets this candidate aside for good (its scoring is spent); the run goes on.
    console.error("prospect_assessment_failed", errorLogFields(error));
    const signals: ProspectSignals = { matched: [], excluded: [] };
    // An unconfirmed free-provider address (not a role) is never kept: it may be a person's own mailbox.
    const keepEmail = best.kind === "free-provider-other" ? {} : { email: best.email, emailKind: best.kind };
    await update({ status: "AUTO_DISCARDED", reason: ASSESSMENT_FAILED_REASON, signals, ...keepEmail });
    return "failed";
  }

  const signals: ProspectSignals = { matched: assessment.matched, excluded: assessment.excluded };
  const assessed = {
    name: assessment.businessName.trim() || hit.name?.trim() || domain,
    fit: assessment.fit,
    reason: assessment.reason,
    size: assessment.size,
    signals
  };

  if (best.kind === "free-provider-other" && !assessment.freeEmailIsBusiness) {
    await update({ ...assessed, status: "NO_EMAIL" });
    return "no_email";
  }

  if (!passesFit(assessment)) {
    await update({ ...assessed, status: "AUTO_DISCARDED", email: best.email, emailKind: best.kind });
    return "auto_discarded";
  }

  try {
    const drafted = await db.$transaction(async (tx) => {
      await assertProspectQuota(tx, ctx.workspaceId, now);
      const { count } = await tx.prospect.updateMany({
        where: { id: rowId, status: fromStatus },
        data: {
          ...assessed,
          status: "NEW",
          email: best.email,
          emailKind: best.kind,
          subject: assessment.subject,
          body: assessment.body,
          angleId: angle?.id ?? null,
          countedAt: now
        }
      });
      return count === 1;
    });
    return drafted ? "drafted" : "skipped";
  } catch (error) {
    if (isQuotaError(error)) {
      await release();
      return "quota";
    }
    throw error;
  }
}

type SearchCursor = Record<string, number>;

function parseCursor(value: Prisma.JsonValue | null): SearchCursor {
  const cursor: SearchCursor = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return cursor;
  for (const [key, page] of Object.entries(value)) {
    if (typeof page === "number" && Number.isInteger(page) && page >= 1 && page <= MAX_PAGE) cursor[key] = page;
  }
  return cursor;
}

/**
 * One site's daily run: QUEUED CSV rows first, then queries x locations round-robin, each pair asking for the page in
 * `searchCursor`. Stops at the day's draft budget, when the quota or the scoring ceiling runs out, after
 * `dailyLimit * 2` search calls, or once RUN_DEADLINE_MS has passed. Records `lastRunAt` and frees the lease, but only
 * while it still holds the lease it was claimed with.
 */
export async function runProspectingForSite(claim: SiteClaim, deps: DiscoverDeps): Promise<RunResult> {
  const { db } = deps;
  const { siteId } = claim;
  const now = deps.now();
  const deadline = now.getTime() + RUN_DEADLINE_MS;
  const result: RunResult = { found: 0, scored: 0, drafted: 0, noEmail: 0 };
  let cursor: SearchCursor | null = null;

  try {
    const ctx = await loadCandidateContext(siteId, db);
    if (!ctx) return result;
    const { profile } = ctx;
    if (!profile.enabled || !profile.acknowledgedAt) return result;
    if (!(await hasProspectQuota(ctx.workspaceId, now))) {
      result.stoppedBy = "quota";
      return result;
    }

    const dayStart = utcDayStart(now);
    const dailyLimit = clampDailyLimit(profile.dailyLimit);
    // Drafts already made today (an earlier run, e.g. for a later CSV import) use up the same daily budget.
    const draftedToday = await db.prospect.count({ where: { siteProjectId: siteId, countedAt: { gte: dayStart } } });
    const budget = dailyLimit - draftedToday;
    if (budget <= 0) {
      result.stoppedBy = "daily";
      return result;
    }

    // Today's scoring ceiling (site or workspace) already reached: no search or visit would lead to an AI call.
    if (await scoringCeilingReached({ workspaceId: ctx.workspaceId, siteProjectId: siteId, siteDailyCeiling: siteScoringCeiling(profile.dailyLimit) }, now, db)) {
      result.stoppedBy = "scoring";
      return result;
    }

    // Domains whose assessment failed since the last one that succeeded.
    let failureStreak: string[] = [];
    const runDeps: DiscoverDeps = {
      ...deps,
      ai: {
        assessProspect: async (assessCtx) => {
          result.scored++;
          const assessment = await deps.ai.assessProspect(assessCtx);
          failureStreak = [];
          return assessment;
        }
      }
    };

    /**
     * Several failures in a row point at the provider, not the candidates: undo the streak's discards so those
     * candidates are tried again later (a CSV row goes back to QUEUED; a search row is deleted so the domain can be
     * found again) and stop the run.
     */
    const stopForAiOutage = async () => {
      const streakRows = {
        siteProjectId: siteId,
        domain: { in: failureStreak },
        status: "AUTO_DISCARDED" as const,
        reason: ASSESSMENT_FAILED_REASON,
        countedAt: null
      };
      await db.prospect.updateMany({
        where: { ...streakRows, source: "CSV" },
        data: { status: "QUEUED", reason: null, signals: Prisma.DbNull, email: null, emailKind: null }
      });
      await db.prospect.deleteMany({ where: { ...streakRows, source: "SEARCH" } });
      console.error("prospect_run_stopped_ai_failures", { siteId, failures: failureStreak.length });
      result.stoppedBy = "ai";
    };

    /** True (and stoppedBy "deadline") once the run is out of time. */
    const pastDeadline = (): boolean => {
      if (deps.now().getTime() < deadline) return false;
      result.stoppedBy = "deadline";
      return true;
    };

    /** Tallies an outcome; true when the run must stop. */
    const tally = async (outcome: CandidateOutcome, url: string): Promise<boolean> => {
      if (outcome === "no_email") result.noEmail++;
      if (outcome === "failed") {
        const domain = registrableDomain(url);
        if (domain) failureStreak.push(domain);
        if (failureStreak.length >= MAX_AI_FAILURE_STREAK) {
          await stopForAiOutage();
          return true;
        }
      }
      if (outcome === "quota" || outcome === "scoring") {
        result.stoppedBy = outcome;
        return true;
      }
      if (outcome === "drafted" && ++result.drafted >= budget) {
        result.stoppedBy = "daily";
        return true;
      }
      return false;
    };

    // CSV rows for a domain the workspace emailed in the last 30 days stay QUEUED but out of today's window, so they
    // never crowd out newer rows; they come back once the 30 days pass.
    const recentlyEmailed = await db.prospectSentHash.findMany({
      where: { workspaceId: ctx.workspaceId, sentAt: { gte: new Date(now.getTime() - RESEND_AFTER_DAYS * DAY_MS) } },
      distinct: ["domain"],
      select: { domain: true }
    });
    // Oldest first, page by page, until the day's drafts are made or the run stops; at most as many rows as the
    // site may score today, so rows without an email cannot hold back the ones after them.
    const excludedDomains = recentlyEmailed.map((row) => row.domain);
    const maxQueued = dailyLimit * SCORING_FACTOR;
    const seenQueued: string[] = [];
    while (seenQueued.length < maxQueued) {
      const queuedRows = await db.prospect.findMany({
        where: { siteProjectId: siteId, status: "QUEUED", domain: { notIn: excludedDomains }, id: { notIn: seenQueued } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: Math.min(dailyLimit, maxQueued - seenQueued.length),
        select: { id: true, name: true, websiteUrl: true }
      });
      if (queuedRows.length === 0) break;
      for (const row of queuedRows) {
        seenQueued.push(row.id);
        if (pastDeadline()) return result;
        result.found++;
        const outcome = await processCandidate({ name: row.name, url: row.websiteUrl, source: "csv" }, ctx, runDeps);
        if (await tally(outcome, row.websiteUrl)) return result;
      }
    }

    // Already ran today: this run was only for CSV rows queued since, so no search is bought.
    if (profile.lastRunAt && profile.lastRunAt >= dayStart) return result;

    const runCursor = parseCursor(profile.searchCursor);
    const locations = profile.locations.length > 0 ? profile.locations : [""];
    const pairs = profile.queries.flatMap((query) => locations.map((location) => ({ query, location, key: `${query}|${location}` })));
    // Pages fetched within this run move on even when the stored cursor stays, so no page is bought twice per run.
    const nextPage = new Map(pairs.map((pair) => [pair.key, runCursor[pair.key] ?? 1]));
    let active = pairs;
    const failedPairs = new Set<string>();
    let searchFailures = 0;
    let searchSucceeded = false;
    // Counts searchCandidates calls; each one makes 2 Serper requests (web + places).
    const maxCalls = dailyLimit * 2;
    let calls = 0;

    while (active.length > 0 && calls < maxCalls) {
      for (const pair of active) {
        if (calls >= maxCalls) break;
        if (pastDeadline()) return result;
        const page = nextPage.get(pair.key) ?? 1;
        calls++;
        let hits: Awaited<ReturnType<DiscoverDeps["search"]>>;
        try {
          hits = await deps.search(pair.query, { location: pair.location, country: profile.country, language: profile.language, page });
        } catch (error) {
          // A timeout or error on one search drops that query for this run (its cursor stays); several in a row
          // point at the search provider, so the run stops.
          console.error("prospect_search_failed", { siteId, ...errorLogFields(error) });
          failedPairs.add(pair.key);
          if (++searchFailures >= MAX_SEARCH_FAILURE_STREAK) {
            result.stoppedBy = "search";
            return result;
          }
          continue;
        }
        searchFailures = 0;
        searchSucceeded = true;
        result.found += hits.length;

        const advanced = page >= MAX_PAGE ? 1 : page + 1;
        // If the run stops partway through this page, the stored cursor only moves on when the page was mostly
        // known before it was processed.
        const domains = [...new Set(hits.map((h) => registrableDomain(h.url)).filter((x): x is string => Boolean(x)))];
        const seen = domains.length > 0 ? await db.prospect.count({ where: { siteProjectId: siteId, domain: { in: domains } } }) : 0;
        const mostlySeen = domains.length === 0 || seen >= SEEN_RATIO_TO_ADVANCE * domains.length;
        runCursor[pair.key] = mostlySeen ? advanced : page;
        cursor = runCursor;
        nextPage.set(pair.key, page + 1);

        for (const [index, hit] of hits.entries()) {
          if (pastDeadline()) return result;
          const stop = await tally(await processCandidate(hit, ctx, runDeps), hit.url);
          // The page's last hit was handled (a "daily" stop means it was drafted; a quota, scoring or AI stop gives
          // the candidate back): every hit is now known, so a later run asks for the next page.
          if (index === hits.length - 1 && (!stop || result.stoppedBy === "daily")) runCursor[pair.key] = advanced;
          if (stop) return result;
        }
      }
      active = active.filter((pair) => !failedPairs.has(pair.key) && (nextPage.get(pair.key) ?? 1) <= MAX_PAGE);
    }
    // Every search failed, even if the run ran out of calls or queries before the streak was reached.
    if (failedPairs.size > 0 && !searchSucceeded) result.stoppedBy = "search";

    return result;
  } finally {
    await db.prospectProfile.updateMany({
      // Only while this run still holds the lease claimDueSite gave it.
      where: { siteProjectId: siteId, runLeaseUntil: claim.leaseUntil },
      data: { lastRunAt: now, runLeaseUntil: null, ...(cursor ? { searchCursor: cursor } : {}) }
    });
  }
}

type DueSite = { id: string; siteProjectId: string; lastRunAt: Date | null };

/**
 * Enabled, acknowledged sites with quota left and today's scoring ceiling (site and workspace) not reached, whose lease is free and that have not run today, or that got QUEUED
 * (CSV) rows after their last run. Oldest run first. Pages through every candidate, so sites skipped for having no
 * plan or quota left can never hide a due site behind them.
 */
async function* dueSites(now: Date): AsyncGenerator<DueSite> {
  const dayStart = utcDayStart(now);
  const quotaByWorkspace = new Map<string, boolean>();

  for (let offset = 0; ; offset += DUE_SCAN_PAGE) {
    const candidates = await prisma.prospectProfile.findMany({
      where: {
        enabled: true,
        acknowledgedAt: { not: null },
        AND: [
          { OR: [{ runLeaseUntil: null }, { runLeaseUntil: { lt: now } }] },
          {
            OR: [
              { lastRunAt: null },
              { lastRunAt: { lt: dayStart } },
              { siteProject: { prospects: { some: { status: "QUEUED" } } } }
            ]
          }
        ]
      },
      orderBy: [{ lastRunAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      skip: offset,
      take: DUE_SCAN_PAGE,
      select: { id: true, siteProjectId: true, lastRunAt: true, dailyLimit: true, siteProject: { select: { workspaceId: true } } }
    });

    for (const candidate of candidates) {
      const { lastRunAt } = candidate;
      if (lastRunAt && lastRunAt >= dayStart) {
        // Ran today: due again only for CSV rows queued after that run (rows it left QUEUED wait for tomorrow).
        const fresh = await prisma.prospect.count({
          where: { siteProjectId: candidate.siteProjectId, status: "QUEUED", createdAt: { gt: lastRunAt } }
        });
        if (fresh === 0) continue;
      }
      const workspaceId = candidate.siteProject.workspaceId;
      if (!quotaByWorkspace.has(workspaceId)) quotaByWorkspace.set(workspaceId, await hasProspectQuota(workspaceId, now));
      if (!quotaByWorkspace.get(workspaceId)) continue;
      // A site that cannot score today is not claimed, so it is not stamped with lastRunAt and keeps its place in
      // the queue for tomorrow (otherwise the same siblings of a workspace at its ceiling would starve forever).
      const ceiling = { workspaceId, siteProjectId: candidate.siteProjectId, siteDailyCeiling: siteScoringCeiling(candidate.dailyLimit) };
      if (await scoringCeilingReached(ceiling, now)) continue;
      yield { id: candidate.id, siteProjectId: candidate.siteProjectId, lastRunAt };
    }

    if (candidates.length < DUE_SCAN_PAGE) return;
  }
}

/** A site leased by claimDueSite, with the lease it holds (runProspectingForSite releases only that lease). */
export type SiteClaim = { siteId: string; leaseUntil: Date };

/** Leases one due site for RUN_LEASE_MS through a conditional update; returns it only if this call won it. */
export async function claimDueSite(now: Date): Promise<SiteClaim | null> {
  const leaseUntil = new Date(now.getTime() + RUN_LEASE_MS);
  for await (const candidate of dueSites(now)) {
    const { count } = await prisma.prospectProfile.updateMany({
      where: {
        id: candidate.id,
        enabled: true,
        acknowledgedAt: { not: null },
        // Still due: no run finished since the scan read it (that run would have moved lastRunAt).
        lastRunAt: candidate.lastRunAt,
        OR: [{ runLeaseUntil: null }, { runLeaseUntil: { lt: now } }]
      },
      data: { runLeaseUntil: leaseUntil }
    });
    if (count === 1) return { siteId: candidate.siteProjectId, leaseUntil };
  }
  return null;
}

/** Whether another site is due now (the cron route's `more`). */
export async function hasDueSite(now: Date): Promise<boolean> {
  for await (const _site of dueSites(now)) return true;
  return false;
}
