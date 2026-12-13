// AI classification of replies, capped per workspace. Never log a subject, text or sender: only ids and codes.
import type { ReplyClassValue } from "@/lib/validations";
import { describeError } from "@/lib/prospects/cron";
import { prisma } from "@/lib/prisma";
import { suppressReplyStop } from "@/lib/prospects/replies-db";
import { CLASSIFY_DAILY_LIMIT, CLASSIFY_MAX_ATTEMPTS, CLASSIFY_TEXT_MAX } from "@/lib/prospects/reply-rules";
import { utcDayStart } from "@/lib/prospects/quota";
import { lockWorkspace } from "@/lib/quota";

const SUBJECT_MAX = 300;

export type ClassifyDeps = { classify: (ctx: { subject: string; text: string }) => Promise<ReplyClassValue> };
export type ClassifyInput = { workspaceId: string; prospectId: string; subject: string; text: string };

/** Takes one classification from today's (UTC) workspace budget. Race-safe: one transaction under the workspace lock. */
export async function reserveReplyClassification(workspaceId: string, now: Date): Promise<boolean> {
  const day = utcDayStart(now);
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    await tx.prospectReplyUsage.upsert({
      where: { workspaceId_day: { workspaceId, day } },
      create: { workspaceId, day, count: 0 },
      update: {}
    });
    const taken = await tx.prospectReplyUsage.updateMany({
      where: { workspaceId, day, count: { lt: CLASSIFY_DAILY_LIMIT } },
      data: { count: { increment: 1 } }
    });
    return taken.count > 0;
  });
}

export async function classifyReply(
  input: ClassifyInput,
  deps: ClassifyDeps,
  now: Date
): Promise<"classified" | "capped" | "failed" | "skipped"> {
  const scope = { id: input.prospectId, workspaceId: input.workspaceId };
  const open = { ...scope, repliedAt: { not: null }, replyClass: null, replyClassifyAttempts: { lt: CLASSIFY_MAX_ATTEMPTS } };
  const current = await prisma.prospect.findFirst({
    where: open,
    select: { replyClassifyAttempts: true }
  });
  if (!current) return "skipped";

  if (!(await reserveReplyClassification(input.workspaceId, now))) return "capped";

  // Conditional on the attempts we read, so two callers cannot both spend the same attempt.
  const attempt = await prisma.prospect.updateMany({
    where: { ...open, replyClassifyAttempts: current.replyClassifyAttempts },
    data: { replyClassifyAttempts: { increment: 1 } }
  });
  if (attempt.count === 0) return "skipped";

  let replyClass: ReplyClassValue;
  try {
    replyClass = await deps.classify({ subject: input.subject.slice(0, SUBJECT_MAX), text: input.text.slice(0, CLASSIFY_TEXT_MAX) });
  } catch (error) {
    console.error(`[prospecting] Reply classification failed for prospect ${input.prospectId}: ${describeError(error)}`);
    return "failed";
  }

  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);
    const done = await tx.prospect.updateMany({
      // Still a reply: unmarking or "write again" during the AI call clears repliedAt, and then no class is stored.
      where: { ...scope, repliedAt: { not: null }, replyClass: null },
      data: { replyClass, replyClassifiedAt: now }
    });
    if (done.count === 0) return "skipped" as const;
    if (replyClass === "STOP") {
      const p = await tx.prospect.findFirst({ where: scope, select: { replyMatch: true, email: true, domain: true } });
      if (p?.replyMatch === "STRONG" && p.email) {
        await suppressReplyStop(tx, { workspaceId: input.workspaceId, email: p.email, domain: p.domain }, "REPLY_STOP");
      }
    }
    return "classified" as const;
  });
}

/**
 * Retries failed classifications (IMAP replies and IMAP-enriched manual ones) from the stored subject and snippet
 * (the full text is never stored). `shouldStop` (the caller's deadline) is checked before the first call and between
 * prospects.
 */
export async function classifyPending(
  siteId: string,
  workspaceId: string,
  deps: ClassifyDeps,
  now: Date,
  limit = 20,
  shouldStop: () => boolean = () => false
): Promise<void> {
  if (shouldStop()) return;
  const rows = await prisma.prospect.findMany({
    where: {
      siteProjectId: siteId,
      workspaceId,
      // IMAP replies, and manual replies the mailbox read enriched with a snippet.
      repliedVia: { in: ["IMAP", "MANUAL"] },
      repliedAt: { not: null },
      replyClass: null,
      replyClassifyAttempts: { lt: CLASSIFY_MAX_ATTEMPTS },
      replySnippet: { not: null }
    },
    orderBy: { repliedAt: "asc" },
    take: limit,
    select: { id: true, replySubject: true, replySnippet: true }
  });
  for (const row of rows) {
    if (shouldStop()) return;
    const out = await classifyReply({ workspaceId, prospectId: row.id, subject: row.replySubject ?? "", text: row.replySnippet ?? "" }, deps, now);
    if (out === "capped") return;
  }
}

/** The user sets the class by hand. Never suppresses. */
export async function setReplyClass(input: { siteId: string; workspaceId: string; prospectId: string; replyClass: ReplyClassValue }): Promise<boolean> {
  const done = await prisma.prospect.updateMany({
    where: { id: input.prospectId, siteProjectId: input.siteId, workspaceId: input.workspaceId, status: { in: ["SENT", "REPLIED"] }, repliedAt: { not: null } },
    data: { replyClass: input.replyClass, replyClassifiedAt: new Date() }
  });
  return done.count > 0;
}
