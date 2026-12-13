import type { Prisma } from "@prisma/client";

import { effectivePlan, includesProspecting, limitsFor, monthStartUtc } from "@/lib/entitlements";
import { prisma } from "@/lib/prisma";
import { WORKSPACE_DAILY_SCORING } from "@/lib/prospects/rules";
import { QuotaError } from "@/lib/quota-error";
import { lockWorkspace } from "@/lib/quota";

type Tx = Prisma.TransactionClient;

async function planFor(db: Tx | typeof prisma, workspaceId: string, now: Date) {
  const workspace = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { plan: true, trialEndsAt: true } });
  const plan = effectivePlan(workspace, now);
  const limits = limitsFor(plan);
  return { plan, limit: limits ? limits.prospectsPerMonth : null };
}

function countedThisMonth(db: Tx | typeof prisma, workspaceId: string, now: Date) {
  return db.prospect.count({ where: { workspaceId, countedAt: { gte: monthStartUtc(now) } } });
}

/** This month's prospect cap (`null` = unlimited) and how many prospects already counted toward it. */
export async function prospectAllowance(workspaceId: string, now: Date = new Date()): Promise<{ limit: number | null; used: number }> {
  const [{ limit }, used] = await Promise.all([planFor(prisma, workspaceId, now), countedThisMonth(prisma, workspaceId, now)]);
  return { limit, used };
}

/** Whether the workspace's plan in force includes prospecting: unlimited (COMP) or a monthly cap above zero. */
export async function prospectingIncluded(workspaceId: string, now: Date = new Date()): Promise<boolean> {
  const { plan } = await planFor(prisma, workspaceId, now);
  return includesProspecting(plan);
}

/**
 * Takes the workspace lock and throws a QuotaError when no prospect is left this month. The caller sets
 * `countedAt: now` on the prospect in the same transaction, so two parallel drafts cannot both take the last one.
 */
export async function assertProspectQuota(tx: Tx, workspaceId: string, now: Date): Promise<void> {
  await lockWorkspace(tx, workspaceId);
  const { plan, limit } = await planFor(tx, workspaceId, now);
  if (limit === null) return;

  if (limit === 0) {
    throw new QuotaError("Prospecting is included in the Pro and Agency plans. Upgrade at /billing.", "prospectsNotIncluded");
  }

  if ((await countedThisMonth(tx, workspaceId, now)) >= limit) {
    throw new QuotaError(
      `You have used all ${limit} prospects included in your ${plan.toLowerCase()} plan this month. Upgrade at /billing or wait until next month.`,
      "prospectsExhausted",
      { limit, plan: plan.toLowerCase() }
    );
  }
}

/** Midnight UTC of `now`'s day: the daily scoring ceilings and the draft budget count from here. */
export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Today's (UTC) AI scorings, for the site and for the whole workspace: discovery scorings (`scoredAt`) plus draft
 * rewrites (`rewrittenAt`). A prospect scored and rewritten today counts twice, once per AI call.
 */
async function scoredToday(db: Pick<Tx, "prospect">, workspaceId: string, siteProjectId: string, now: Date): Promise<[number, number]> {
  const since = { gte: utcDayStart(now) };
  const [siteScored, siteRewritten, workspaceScored, workspaceRewritten] = await Promise.all([
    db.prospect.count({ where: { workspaceId, siteProjectId, scoredAt: since } }),
    db.prospect.count({ where: { workspaceId, siteProjectId, rewrittenAt: since } }),
    db.prospect.count({ where: { workspaceId, scoredAt: since } }),
    db.prospect.count({ where: { workspaceId, rewrittenAt: since } })
  ]);
  return [siteScored + siteRewritten, workspaceScored + workspaceRewritten];
}

/** True when the site or the workspace already reached today's (UTC) scoring ceiling. Read-only, no lock. */
export async function scoringCeilingReached(
  input: { workspaceId: string; siteProjectId: string; siteDailyCeiling: number },
  now: Date,
  db: Pick<Tx, "prospect"> = prisma
): Promise<boolean> {
  const [site, workspace] = await scoredToday(db, input.workspaceId, input.siteProjectId, now);
  return site >= input.siteDailyCeiling || workspace >= WORKSPACE_DAILY_SCORING;
}

/**
 * Reserves one AI call for a prospect before it is made: under the workspace lock, refuses when today's (UTC) AI
 * calls reached the site ceiling or WORKSPACE_DAILY_SCORING. A discovery scoring writes `scoredAt = now`; a
 * `rewrite` writes `rewrittenAt = now` instead (scoredAt keeps the discovery time) and is refused when the prospect
 * was already rewritten today, so a draft is rewritten at most once per prospect per day.
 * Returns false when refused. A rewrite returns the `rewrittenAt` it replaced, read under the same lock, so a
 * rewrite that does not store its draft can give the day's rewrite back with `releaseRewrite`; a scoring returns null.
 */
export async function reserveScoring(
  input: { workspaceId: string; siteProjectId: string; prospectId: string; siteDailyCeiling: number; rewrite?: boolean },
  now: Date
): Promise<false | { previousRewrittenAt: Date | null }> {
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);
    const [site, workspace] = await scoredToday(tx, input.workspaceId, input.siteProjectId, now);
    if (site >= input.siteDailyCeiling || workspace >= WORKSPACE_DAILY_SCORING) return false;

    const row = { id: input.prospectId, siteProjectId: input.siteProjectId, workspaceId: input.workspaceId };
    if (!input.rewrite) {
      const { count } = await tx.prospect.updateMany({ where: row, data: { scoredAt: now } });
      return count === 1 ? { previousRewrittenAt: null } : false;
    }

    const current = await tx.prospect.findFirst({ where: row, select: { rewrittenAt: true } });
    if (!current) return false;
    const { count } = await tx.prospect.updateMany({
      where: { ...row, OR: [{ rewrittenAt: null }, { rewrittenAt: { lt: utcDayStart(now) } }] },
      data: { rewrittenAt: now }
    });
    return count === 1 ? { previousRewrittenAt: current.rewrittenAt } : false;
  });
}

/**
 * Gives back a rewrite reserved at `reservedAt` that did not store a new draft: restores the previous `rewrittenAt`,
 * which frees today's rewrite and its scoring slot. Compare-and-set, so it never undoes a later reservation.
 */
export async function releaseRewrite(prospectId: string, reservedAt: Date, previous: Date | null): Promise<void> {
  await prisma.prospect.updateMany({ where: { id: prospectId, rewrittenAt: reservedAt }, data: { rewrittenAt: previous } });
}
