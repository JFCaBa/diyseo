import type { Prisma } from "@prisma/client";

import { effectivePlan, limitsFor, monthStartUtc } from "@/lib/entitlements";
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
  const { limit } = await planFor(prisma, workspaceId, now);
  return limit === null || limit > 0;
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

/**
 * Reserves one AI scoring call for a prospect before it is made: under the workspace lock, refuses when today's
 * (UTC) scorings reached the site ceiling or WORKSPACE_DAILY_SCORING, else writes `scoredAt = now`.
 */
export async function reserveScoring(
  input: { workspaceId: string; siteProjectId: string; prospectId: string; siteDailyCeiling: number },
  now: Date
): Promise<boolean> {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);
    const scoredToday = { workspaceId: input.workspaceId, scoredAt: { gte: dayStart } };
    const [site, workspace] = await Promise.all([
      tx.prospect.count({ where: { ...scoredToday, siteProjectId: input.siteProjectId } }),
      tx.prospect.count({ where: scoredToday })
    ]);
    if (site >= input.siteDailyCeiling || workspace >= WORKSPACE_DAILY_SCORING) return false;

    const { count } = await tx.prospect.updateMany({
      where: { id: input.prospectId, siteProjectId: input.siteProjectId, workspaceId: input.workspaceId },
      data: { scoredAt: now }
    });
    return count === 1;
  });
}
