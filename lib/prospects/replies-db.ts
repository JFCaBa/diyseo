// Matching incoming replies and bounces to prospects, and applying them. Never log a sender, subject or text.
import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { isFreeProvider, registrableDomain } from "@/lib/prospects/domain";
import type { BounceInfo, HeaderSummary } from "@/lib/prospects/incoming";
import { REPLY_WINDOW_DAYS, snippetOf } from "@/lib/prospects/reply-rules";
import { suppressionValuesFor } from "@/lib/prospects/suppression";
import { lockWorkspace } from "@/lib/quota";

const WINDOW_MS = REPLY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
const SUBJECT_MAX = 300;
const OPEN_STATUSES = ["SENT", "REPLIED"] as const;

export type ReplyMatch = { prospectId: string; strength: "STRONG" | "WEAK" };

/** Prospects of this site (SENT or REPLIED) whose send message ids match, case-insensitively, with that row's sentAt. */
async function byMessageIds(siteId: string, ids: string[]) {
  const wanted = [...new Set(ids.map((i) => i.trim().toLowerCase()).filter(Boolean))];
  if (wanted.length === 0) return [];
  const rows = await prisma.$queryRaw<{ prospectId: string; sentAt: Date }[]>`
    SELECT m."prospectId", m."sentAt" FROM "ProspectSentMessage" m
    JOIN "Prospect" p ON p."id" = m."prospectId"
    WHERE lower(m."messageId") = ANY(${wanted}) AND p."siteProjectId" = ${siteId} AND p."status"::text IN ('SENT', 'REPLIED')`;
  return rows;
}

export async function findReplyMatch(siteId: string, h: HeaderSummary): Promise<ReplyMatch | null> {
  const at = h.arrivedAt.getTime();
  const inWindow = (sentAt: Date) => at >= sentAt.getTime() && at <= sentAt.getTime() + WINDOW_MS;

  const strong = (await byMessageIds(siteId, h.references)).filter((r) => inWindow(r.sentAt)).sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
  if (strong[0]) return { prospectId: strong[0].prospectId, strength: "STRONG" };

  const from = h.fromAddress?.trim().toLowerCase();
  if (!from) return null;
  const windowWhere = { gte: new Date(at - WINDOW_MS), lte: h.arrivedAt };
  const base = { siteProjectId: siteId, status: { in: [...OPEN_STATUSES] }, sentAt: windowWhere };

  const byEmail = await prisma.prospect.findFirst({ where: { ...base, email: { equals: from, mode: "insensitive" } }, orderBy: { sentAt: "desc" }, select: { id: true } });
  if (byEmail) return { prospectId: byEmail.id, strength: "WEAK" };

  const fromDomain = from.slice(from.lastIndexOf("@") + 1);
  const domain = fromDomain ? registrableDomain(fromDomain) : null;
  if (!domain || isFreeProvider(domain) || isFreeProvider(fromDomain)) return null;
  const byDomain = await prisma.prospect.findFirst({ where: { ...base, domain }, orderBy: { sentAt: "desc" }, select: { id: true } });
  return byDomain ? { prospectId: byDomain.id, strength: "WEAK" } : null;
}

export type ApplyReplyInput = {
  siteId: string;
  workspaceId: string;
  prospectId: string;
  strength: "STRONG" | "WEAK";
  arrivedAt: Date;
  subject: string;
  text: string;
};

export async function applyReply(input: ApplyReplyInput, _now: Date): Promise<"recorded" | "enriched" | "ignored"> {
  const scope = { id: input.prospectId, siteProjectId: input.siteId, workspaceId: input.workspaceId };
  const fields = { replyMatch: input.strength, replySubject: input.subject.slice(0, SUBJECT_MAX), replySnippet: snippetOf(input.text) };
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);
    const recorded = await tx.prospect.updateMany({
      where: { ...scope, status: "SENT", repliedAt: null },
      data: { status: "REPLIED", repliedAt: input.arrivedAt, repliedVia: "IMAP", ...fields }
    });
    if (recorded.count > 0) return "recorded" as const;
    const enriched = await tx.prospect.updateMany({
      where: { ...scope, status: "REPLIED", repliedVia: "MANUAL", replySnippet: null },
      data: fields
    });
    return enriched.count > 0 ? ("enriched" as const) : ("ignored" as const);
  });
}

/**
 * Strong match only: one of our Message-IDs in the bounce's original headers, and the bounced recipient is the
 * prospect's own address. A temporary bounce never matches.
 */
export async function findBounceProspect(siteId: string, b: BounceInfo): Promise<string | null> {
  if (!b.permanent) return null;
  const rows = await byMessageIds(siteId, b.originalMessageIds);
  if (rows.length === 0) return null;
  const recipients = new Set(b.recipients.map((r) => r.trim().toLowerCase()));
  const candidates = await prisma.prospect.findMany({
    where: { id: { in: rows.map((r) => r.prospectId) }, siteProjectId: siteId },
    select: { id: true, email: true }
  });
  return candidates.find((c) => c.email && recipients.has(c.email.toLowerCase()))?.id ?? null;
}

export async function applyBounce(input: { siteId: string; workspaceId: string; prospectId: string }, now: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, input.workspaceId);
    const p = await tx.prospect.findFirst({
      where: { id: input.prospectId, siteProjectId: input.siteId, workspaceId: input.workspaceId, status: "SENT" },
      select: { email: true }
    });
    if (!p) return false;
    const done = await tx.prospect.updateMany({
      where: { id: input.prospectId, siteProjectId: input.siteId, workspaceId: input.workspaceId, status: "SENT" },
      data: { status: "BOUNCED", bouncedAt: now }
    });
    if (done.count === 0) return false;
    if (p.email) {
      await tx.prospectSuppression.createMany({
        data: [{ workspaceId: input.workspaceId, value: p.email.trim().toLowerCase(), kind: "EMAIL", reason: "BOUNCE" }],
        skipDuplicates: true
      });
    }
    return true;
  });
}

/** Workspace-scoped rows for the email, the prospect's domain and the email's domain (free providers excluded). */
export async function suppressReplyStop(
  tx: Prisma.TransactionClient,
  p: { workspaceId: string; email: string; domain: string },
  reason: "REPLY_STOP" | "MANUAL"
) {
  const values = suppressionValuesFor({ email: p.email, domain: p.domain })
    .filter((v) => v.includes("@") || !isFreeProvider(v))
    .sort();
  if (values.length === 0) return;
  await tx.prospectSuppression.createMany({
    data: values.map((value) => ({ workspaceId: p.workspaceId, value, kind: value.includes("@") ? "EMAIL" : "DOMAIN", reason })),
    skipDuplicates: true
  });
}
