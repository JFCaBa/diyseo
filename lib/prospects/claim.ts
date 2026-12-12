import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { bodyHash, RESEND_AFTER_DAYS, UNKNOWN_AFTER_MS } from "@/lib/prospects/rules";
import { isSuppressed, suppressionValuesFor } from "@/lib/prospects/suppression";
import { lockWorkspace } from "@/lib/quota";

type Tx = Prisma.TransactionClient;

export type ClaimRefusal = "not_claimable" | "suppressed" | "recently_contacted" | "same_text" | "no_connection";

const DAY_MS = 24 * 60 * 60 * 1000;

function resendCutoff(now: Date): Date {
  return new Date(now.getTime() - RESEND_AFTER_DAYS * DAY_MS);
}

/**
 * Records that this body went to this domain at `sentAt` (the newest send wins if the same text was sent before).
 * The caller holds the workspace lock, taken before any prospect row is written so lock order is always the same.
 */
async function recordSentHash(tx: Tx, p: { workspaceId: string; domain: string; body: string | null }, sentAt: Date) {
  const hash = bodyHash(p.body ?? "");
  await tx.prospectSentHash.upsert({
    where: { workspaceId_domain_bodyHash: { workspaceId: p.workspaceId, domain: p.domain, bodyHash: hash } },
    create: { workspaceId: p.workspaceId, domain: p.domain, bodyHash: hash, sentAt },
    update: { sentAt }
  });
}

/**
 * Moves a NEW/FAILED prospect of this site to SENDING under `attemptId`, after the recipient guardrails, all under
 * the workspace lock so two sends to one domain (even from two sites) cannot both pass. Suppression is checked here
 * only: a send already SENDING completes even if an unsubscribe lands meanwhile (accepted race).
 */
export async function claimProspectSend(
  input: { prospectId: string; siteProjectId: string; workspaceId: string; attemptId: string; subject: string; body: string; manual?: boolean },
  now: Date = new Date()
): Promise<{ ok: true } | { ok: false; reason: ClaimRefusal }> {
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);
    const claimable: Prisma.ProspectWhereInput = {
      id: input.prospectId,
      siteProjectId: input.siteProjectId,
      workspaceId: input.workspaceId,
      status: { in: ["NEW", "FAILED"] }
    };

    const prospect = await tx.prospect.findFirst({ where: claimable, select: { email: true, domain: true } });
    if (!prospect?.email) return { ok: false, reason: "not_claimable" };

    if (!input.manual) {
      const connection = await tx.siteMailConnection.findUnique({ where: { siteProjectId: input.siteProjectId }, select: { verifiedAt: true } });
      if (!connection?.verifiedAt) return { ok: false, reason: "no_connection" };
    }

    if (await isSuppressed(tx, input.workspaceId, suppressionValuesFor({ email: prospect.email, domain: prospect.domain }))) {
      return { ok: false, reason: "suppressed" };
    }

    const domain = { workspaceId: input.workspaceId, domain: prospect.domain };
    const [recentHash, inFlight] = await Promise.all([
      tx.prospectSentHash.findFirst({ where: { ...domain, sentAt: { gt: resendCutoff(now) } }, select: { id: true } }),
      // A send to this domain still in progress has no hash yet.
      tx.prospect.findFirst({ where: { ...domain, status: "SENDING", id: { not: input.prospectId } }, select: { id: true } })
    ]);
    if (recentHash || inFlight) return { ok: false, reason: "recently_contacted" };

    const sameText = await tx.prospectSentHash.findFirst({ where: { ...domain, bodyHash: bodyHash(input.body) }, select: { id: true } });
    if (sameText) return { ok: false, reason: "same_text" };

    const { count } = await tx.prospect.updateMany({
      where: claimable,
      data: { status: "SENDING", attemptId: input.attemptId, subject: input.subject, body: input.body }
    });
    return count === 1 ? { ok: true } : { ok: false, reason: "not_claimable" };
  });
}

/**
 * Writes the outcome of a send, only while that same attempt still holds the prospect (SENDING with its attemptId).
 * A sent outcome records the body hash in the same transaction.
 */
export async function finishProspectSend(
  input: { prospectId: string; siteProjectId: string; attemptId: string },
  outcome: { sent: true; via: "SMTP" | "MANUAL"; at: Date } | { sent: false; error: string }
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const where: Prisma.ProspectWhereInput = { id: input.prospectId, siteProjectId: input.siteProjectId, attemptId: input.attemptId, status: "SENDING" };
    const prospect = await tx.prospect.findFirst({ where, select: { workspaceId: true, domain: true, body: true } });
    if (!prospect) return false;
    await lockWorkspace(tx, prospect.workspaceId);

    const { count } = await tx.prospect.updateMany({
      where,
      data: outcome.sent
        ? { status: "SENT", sentAt: outcome.at, sentVia: outcome.via, error: null, attemptId: null }
        : { status: "FAILED", error: outcome.error, attemptId: null }
    });
    if (count !== 1) return false;
    if (outcome.sent) await recordSentHash(tx, prospect, outcome.at);
    return true;
  });
}

/**
 * The user's answer to an UNKNOWN send. Written only if the attempt is still the same one and has not been
 * refreshed for UNKNOWN_AFTER_MS. "sent" records the body hash in the same transaction.
 */
export async function resolveUnknownProspect(
  input: { prospectId: string; siteProjectId: string; attemptId: string | null },
  outcome: "sent" | "retry",
  now: Date
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const where: Prisma.ProspectWhereInput = {
      id: input.prospectId,
      siteProjectId: input.siteProjectId,
      attemptId: input.attemptId,
      status: "SENDING",
      updatedAt: { lt: new Date(now.getTime() - UNKNOWN_AFTER_MS) }
    };
    const prospect = await tx.prospect.findFirst({ where, select: { workspaceId: true, domain: true, body: true } });
    if (!prospect) return false;
    await lockWorkspace(tx, prospect.workspaceId);

    const { count } = await tx.prospect.updateMany({
      where,
      data:
        outcome === "sent"
          ? { status: "SENT", sentAt: now, sentVia: "SMTP", error: null, attemptId: null }
          : { status: "FAILED", error: null, attemptId: null }
    });
    if (count !== 1) return false;
    if (outcome === "sent") await recordSentHash(tx, prospect, now);
    return true;
  });
}

/** "Write again": a SENT/REPLIED prospect goes back to NEW once the domain's last send in the workspace is over 30 days old. */
export async function reopenProspect(
  input: { prospectId: string; siteProjectId: string; workspaceId: string },
  now: Date
): Promise<"ok" | "too_soon" | "not_sent"> {
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);
    const where: Prisma.ProspectWhereInput = {
      id: input.prospectId,
      siteProjectId: input.siteProjectId,
      workspaceId: input.workspaceId,
      status: { in: ["SENT", "REPLIED"] }
    };
    const prospect = await tx.prospect.findFirst({ where, select: { domain: true } });
    if (!prospect) return "not_sent";

    const last = await tx.prospectSentHash.findFirst({
      where: { workspaceId: input.workspaceId, domain: prospect.domain },
      orderBy: { sentAt: "desc" },
      select: { sentAt: true }
    });
    if (last && last.sentAt > resendCutoff(now)) return "too_soon";

    const { count } = await tx.prospect.updateMany({ where, data: { status: "NEW", attemptId: null, error: null } });
    return count === 1 ? "ok" : "not_sent";
  });
}
