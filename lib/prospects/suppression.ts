import type { Prisma, PrismaClient } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { isFreeProvider } from "@/lib/prospects/domain";

type SuppressionDb = Pick<PrismaClient | Prisma.TransactionClient, "prospectSuppression">;

/** The exact email, the prospect's domain, and the email's domain unless it is a free provider; lowercased, deduped. */
export function suppressionValuesFor(p: { email: string; domain: string }): string[] {
  const email = p.email.trim().toLowerCase();
  const domain = p.domain.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  const emailDomain = at >= 0 ? email.slice(at + 1) : "";
  const values = [email, domain];
  if (emailDomain && !isFreeProvider(emailDomain)) values.push(emailDomain);
  return [...new Set(values.filter(Boolean))];
}

/** True when any value is suppressed globally (`workspaceId` null) or by this workspace. */
export async function isSuppressed(db: SuppressionDb, workspaceId: string, values: string[]): Promise<boolean> {
  const wanted = [...new Set(values.map((v) => v.trim().toLowerCase()).filter(Boolean))];
  if (wanted.length === 0) return false;
  const hit = await db.prospectSuppression.findFirst({
    where: { value: { in: wanted }, OR: [{ workspaceId }, { workspaceId: null }] },
    select: { id: true }
  });
  return hit !== null;
}

/**
 * Handles an unsubscribe link. Rows are global only when the email really went out over SMTP; any other token
 * (manual sends, never-sent drafts) suppresses only inside its own workspace, so a token holder cannot poison the
 * global list. Idempotent: duplicates are skipped and `unsubscribedAt` keeps its first value.
 */
export async function addUnsubscribe(token: string, now: Date = new Date()): Promise<"done" | "not_found"> {
  const prospect = await prisma.prospect.findUnique({
    where: { unsubscribeToken: token },
    select: { id: true, workspaceId: true, email: true, domain: true, sentVia: true }
  });
  if (!prospect) return "not_found";

  const values = prospect.email
    ? suppressionValuesFor({ email: prospect.email, domain: prospect.domain })
    : [prospect.domain.trim().toLowerCase()];
  const workspaceId = prospect.sentVia === "SMTP" ? null : prospect.workspaceId;

  await prisma.$transaction(async (tx) => {
    // ON CONFLICT DO NOTHING without a target also covers the partial unique index on global values.
    await tx.prospectSuppression.createMany({
      data: values.map((value) => ({ workspaceId, value, kind: value.includes("@") ? "EMAIL" : "DOMAIN", reason: "UNSUBSCRIBE" as const })),
      skipDuplicates: true
    });
    await tx.prospect.updateMany({
      where: { id: prospect.id, unsubscribedAt: null },
      data: { status: "SUPPRESSED", unsubscribedAt: now }
    });
  });
  return "done";
}
