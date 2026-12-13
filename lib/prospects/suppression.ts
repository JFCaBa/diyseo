import type { Prisma, PrismaClient } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { isFreeProvider, registrableDomain } from "@/lib/prospects/domain";
import { lockWorkspace } from "@/lib/quota";

type SuppressionDb = Pick<PrismaClient | Prisma.TransactionClient, "prospectSuppression">;

/** The exact email, the prospect's domain, and the email's domain unless it is a free provider; lowercased, deduped. */
export function suppressionValuesFor(p: { email: string; domain: string }): string[] {
  const email = p.email.trim().toLowerCase();
  const domain = p.domain.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  const emailDomain = at >= 0 ? email.slice(at + 1) : "";
  const values = [email, domain];
  // Never a bare public suffix (`com.co`): that would suppress every business under it.
  if (emailDomain && !isFreeProvider(emailDomain) && registrableDomain(emailDomain) !== null) values.push(emailDomain);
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

type UnsubscribeTarget = { workspaceId: string; email: string | null; domain: string; sentVia: string | null };

/**
 * Inserts the unsubscribe rows for a prospect. Global (`workspaceId` null) only when its email went out over SMTP
 * (and `workspaceOnly` is not set); any other channel suppresses only inside its own workspace, so a token holder
 * cannot poison the global list. Values are sorted so two overlapping inserts take their index locks in the same order.
 */
export async function insertUnsubscribeRows(tx: Prisma.TransactionClient, p: UnsubscribeTarget, opts: { workspaceOnly?: boolean } = {}) {
  const values = (p.email ? suppressionValuesFor({ email: p.email, domain: p.domain }) : [p.domain.trim().toLowerCase()]).sort();
  const workspaceId = p.sentVia === "SMTP" && !opts.workspaceOnly ? null : p.workspaceId;
  // ON CONFLICT DO NOTHING without a target also covers the partial unique index on global values.
  await tx.prospectSuppression.createMany({
    data: values.map((value) => ({ workspaceId, value, kind: value.includes("@") ? "EMAIL" : "DOMAIN", reason: "UNSUBSCRIBE" as const })),
    skipDuplicates: true
  });
}

/**
 * Handles an unsubscribe link. Idempotent: duplicates are skipped and `unsubscribedAt` keeps its first value.
 * `sentVia` is written at claim time, so the channel is known even while the send is in flight. A SENDING prospect
 * keeps its status (so the send can still be recorded) and gets workspace rows only, since the email may never go
 * out; the finish step then marks it SUPPRESSED and, once SMTP accepted the message, adds the global rows. Runs under the workspace lock, like the send steps, so the two never interleave.
 */
export async function addUnsubscribe(token: string, now: Date = new Date()): Promise<"done" | "not_found"> {
  const found = await prisma.prospect.findUnique({ where: { unsubscribeToken: token }, select: { workspaceId: true } });
  if (!found) return "not_found";

  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, found.workspaceId);
    const prospect = await tx.prospect.findUnique({
      where: { unsubscribeToken: token },
      select: { id: true, workspaceId: true, email: true, domain: true, sentVia: true, status: true }
    });
    if (!prospect) return "not_found";

    await insertUnsubscribeRows(tx, prospect, { workspaceOnly: prospect.status === "SENDING" });
    await tx.prospect.updateMany({
      where: { id: prospect.id, unsubscribedAt: null },
      data: prospect.status === "SENDING" ? { unsubscribedAt: now } : { status: "SUPPRESSED", unsubscribedAt: now }
    });
    return "done";
  });
}
