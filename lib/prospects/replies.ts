// The scheduled read of a site's mailbox: replies and bounces to prospect emails, read-only over IMAP.
// Logs carry only site ids, counts and error codes: never a sender, subject or text.
import { prisma } from "@/lib/prisma";
import { describeError } from "@/lib/prospects/cron";
import { IMAP_PORT, ImapConnectError, effectiveImap, type ImapErrorCode, type ImapSettings, type MailboxReader, type RawHeaderItem } from "@/lib/prospects/imap";
import { parseBounce, parseReply, summarizeHeaders } from "@/lib/prospects/incoming";
import { classifyPending, classifyReply, type ClassifyDeps } from "@/lib/prospects/reply-classify";
import { prospectingIncluded } from "@/lib/prospects/quota";
import { applyBounce, applyReply, findBounceProspect, findReplyMatch } from "@/lib/prospects/replies-db";
import {
  BODY_MAX_BYTES,
  CLASSIFY_CALL_TIMEOUT_MS,
  FIRST_READ_MAX_DAYS,
  IMAP_LEASE_MS,
  MAX_MESSAGES_PER_CALL,
  REPLIES_MIN_GAP_MS,
  REPLIES_RUN_DEADLINE_MS,
  SNIPPET_RETENTION_DAYS
} from "@/lib/prospects/reply-rules";

const DAY_MS = 24 * 60 * 60 * 1000;
const DUE_SCAN_PAGE = 50;

export type MailboxClaim = { siteId: string; workspaceId: string; leaseUntil: Date };

export type RepliesRunResult = { read: number; replies: number; bounces: number; classified: number; error: ImapErrorCode | null };

export type RepliesRunDeps = {
  open: (settings: ImapSettings) => Promise<MailboxReader>;
  classify: ClassifyDeps["classify"];
  decrypt: (encrypted: string) => string;
  now: () => Date;
  /** Overrides for tests: the per-call classify timeout and the run deadline. */
  classifyTimeoutMs?: number;
  deadlineMs?: number;
};

type DueMailbox = { id: string; siteProjectId: string; workspaceId: string; imapCheckedAt: Date | null };

/** The due conditions that do not depend on the plan (decision D6), for both the scan and the claim. */
function dueWhere(now: Date) {
  return {
    imapEnabled: true,
    imapVerifiedAt: { not: null },
    AND: [
      { OR: [{ imapLeaseUntil: null }, { imapLeaseUntil: { lt: now } }] },
      { OR: [{ imapCheckedAt: null }, { imapCheckedAt: { lt: new Date(now.getTime() - REPLIES_MIN_GAP_MS) } }] }
    ]
  };
}

/**
 * Enabled, verified mailboxes with a free lease, not checked in the last REPLIES_MIN_GAP_MS, in workspaces whose plan
 * in force includes prospecting. Oldest check first (never checked first). Pages through every candidate, so mailboxes
 * skipped for their plan never hide a due one behind them.
 */
async function* dueMailboxes(now: Date): AsyncGenerator<DueMailbox> {
  const includedByWorkspace = new Map<string, boolean>();
  for (let offset = 0; ; offset += DUE_SCAN_PAGE) {
    const candidates = await prisma.siteMailConnection.findMany({
      where: dueWhere(now),
      orderBy: [{ imapCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      skip: offset,
      take: DUE_SCAN_PAGE,
      select: {
        id: true,
        siteProjectId: true,
        imapCheckedAt: true,
        siteProject: { select: { workspaceId: true } }
      }
    });

    for (const c of candidates) {
      const { workspaceId } = c.siteProject;
      if (!includedByWorkspace.has(workspaceId)) includedByWorkspace.set(workspaceId, await prospectingIncluded(workspaceId, now));
      if (!includedByWorkspace.get(workspaceId)) continue;
      yield { id: c.id, siteProjectId: c.siteProjectId, workspaceId, imapCheckedAt: c.imapCheckedAt };
    }

    if (candidates.length < DUE_SCAN_PAGE) return;
  }
}

/** Leases one due mailbox for IMAP_LEASE_MS through a conditional update; returns it only if this call won it. */
export async function claimDueMailbox(now: Date): Promise<MailboxClaim | null> {
  const leaseUntil = new Date(now.getTime() + IMAP_LEASE_MS);
  for await (const candidate of dueMailboxes(now)) {
    const { count } = await prisma.siteMailConnection.updateMany({
      where: {
        id: candidate.id,
        ...dueWhere(now),
        // Still due: no run finished since the scan read it (that run would have moved imapCheckedAt).
        imapCheckedAt: candidate.imapCheckedAt
      },
      data: { imapLeaseUntil: leaseUntil }
    });
    if (count === 1) return { siteId: candidate.siteProjectId, workspaceId: candidate.workspaceId, leaseUntil };
  }
  return null;
}

/** Whether another mailbox is due now (the cron route's `more`). */
export async function hasDueMailbox(now: Date): Promise<boolean> {
  for await (const _mailbox of dueMailboxes(now)) return true;
  return false;
}

/** Clears the reply snippet and subject SNIPPET_RETENTION_DAYS after the reply, over all sites (decision D8). */
export async function purgeOldReplySnippets(now: Date): Promise<number> {
  const { count } = await prisma.prospect.updateMany({
    where: { repliedAt: { lt: new Date(now.getTime() - SNIPPET_RETENTION_DAYS * DAY_MS) }, replySnippet: { not: null } },
    data: { replySnippet: null, replySubject: null }
  });
  return count;
}

/** Rejects when `classify` takes longer than `ms`, so one slow AI call cannot hold the run (classifyReply counts it as failed). */
function withTimeout(classify: ClassifyDeps["classify"], ms: number): ClassifyDeps["classify"] {
  return (ctx) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Reply classification timed out")), ms);
      classify(ctx).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        }
      );
    });
}

function errorCode(error: unknown): ImapErrorCode {
  return error instanceof ImapConnectError ? error.code : "failed";
}

/**
 * Reads one claimed mailbox. The cursor (imapUidValidity + imapLastUid) only moves past messages handled without a
 * throw; a throw stops the batch at that UID. The final write runs only while this run still holds its lease.
 */
export async function readRepliesForSite(claim: MailboxClaim, deps: RepliesRunDeps): Promise<RepliesRunResult> {
  const now = deps.now();
  const started = now.getTime();
  const { siteId, workspaceId } = claim;
  const result: RepliesRunResult = { read: 0, replies: 0, bounces: 0, classified: 0, error: null };
  const classifyDeps: ClassifyDeps = { classify: withTimeout(deps.classify, deps.classifyTimeoutMs ?? CLASSIFY_CALL_TIMEOUT_MS) };
  const deadlineMs = deps.deadlineMs ?? REPLIES_RUN_DEADLINE_MS;
  const pastDeadline = () => deps.now().getTime() - started >= deadlineMs;

  // What the final write stores. `cursor` stays undefined when the mailbox was never opened (cursor unchanged).
  let cursor: { uidValidity: string; lastUid: number | null } | undefined;
  let reader: MailboxReader | null = null;
  let readAt: Date | undefined;

  try {
    const connection = await prisma.siteMailConnection.findUnique({ where: { siteProjectId: siteId } });
    if (!connection) return result;
    readAt = connection.updatedAt;

    try {
      const effective = effectiveImap(connection);
      const password = deps.decrypt(effective.passwordEncrypted);
      reader = await deps.open({ host: effective.host, port: IMAP_PORT, username: effective.username, password });
    } catch (error) {
      result.error = errorCode(error);
      console.error(`[prospect-replies] Opening the mailbox failed for site ${siteId}: ${result.error}`);
      return result;
    }

    const incremental = reader.uidValidity === connection.imapUidValidity && connection.imapLastUid !== null;
    let items: RawHeaderItem[] = [];
    let fetchHeaders: () => Promise<RawHeaderItem[]>;
    if (incremental) {
      const lastUid = connection.imapLastUid as number;
      cursor = { uidValidity: reader.uidValidity, lastUid };
      fetchHeaders = () => reader!.headersAfterUid(lastUid, MAX_MESSAGES_PER_CALL);
    } else {
      // Reset path (first read or a new UIDVALIDITY): an old cursor is never valid for the new one.
      cursor = { uidValidity: reader.uidValidity, lastUid: null };
      // The site's first SMTP send: from ProspectSentMessage, or from the prospect itself for sends made before
      // ProspectSentMessage existed. The earlier of the two.
      const [firstMessage, firstProspect] = await Promise.all([
        prisma.prospectSentMessage.aggregate({ where: { prospect: { siteProjectId: siteId, workspaceId } }, _min: { sentAt: true } }),
        prisma.prospect.aggregate({ where: { siteProjectId: siteId, workspaceId, sentVia: "SMTP", sentAt: { not: null } }, _min: { sentAt: true } })
      ]);
      const sends = [firstMessage._min.sentAt, firstProspect._min.sentAt].filter((d): d is Date => d !== null);
      const firstSent = sends.length ? new Date(Math.min(...sends.map((d) => d.getTime()))) : null;
      if (!firstSent) {
        // Nothing was ever sent over SMTP: no message so far can be a reply. Start after the current last UID.
        cursor.lastUid = Number.isFinite(reader.uidNext) ? Math.max(reader.uidNext - 1, 0) : null;
        return result;
      }
      const floor = now.getTime() - FIRST_READ_MAX_DAYS * DAY_MS;
      const since = new Date(Math.max(firstSent.getTime(), floor));
      fetchHeaders = () => reader!.headersSince(since, MAX_MESSAGES_PER_CALL);
    }
    try {
      items = await fetchHeaders();
    } catch (error) {
      result.error = errorCode(error);
      console.error(`[prospect-replies] Listing messages failed for site ${siteId}: ${result.error}`);
      return result;
    }

    const ownAddress = connection.fromAddress.trim().toLowerCase();
    for (const item of [...items].sort((a, b) => a.uid - b.uid)) {
      if (pastDeadline()) break;
      try {
        await processItem(item, reader, claim, ownAddress, classifyDeps, now, result, pastDeadline);
      } catch (error) {
        result.error = errorCode(error);
        console.error(`[prospect-replies] Message failed for site ${siteId}: ${describeError(error)}`);
        break;
      }
      result.read++;
      cursor.lastUid = item.uid;
    }

    // Replies recorded past the deadline, or whose classification failed, are retried here or by the next run.
    await classifyPending(siteId, workspaceId, classifyDeps, now, undefined, pastDeadline);
    return result;
  } catch (error) {
    // Escaped the run (a failed query, a broken reader): stored as an error, never as a clean check.
    result.error = errorCode(error);
    throw error;
  } finally {
    try {
      // Only while this run still holds the lease claimDueMailbox gave it.
      const held = { siteProjectId: siteId, imapLeaseUntil: claim.leaseUntil };
      const done = await prisma.siteMailConnection.updateMany({
        // And only if the settings were not saved meanwhile: a save resets the cursor for the new mailbox, which this
        // run's cursor (read from the old one) must not overwrite.
        where: { ...held, ...(readAt ? { updatedAt: readAt } : {}) },
        data: {
          ...(cursor ? { imapUidValidity: cursor.uidValidity, imapLastUid: cursor.lastUid } : {}),
          imapCheckedAt: now,
          imapError: result.error,
          imapLeaseUntil: null
        }
      });
      // Settings changed during the run: free the lease and leave cursor and error to the save.
      if (done.count === 0 && readAt) await prisma.siteMailConnection.updateMany({ where: held, data: { imapCheckedAt: now, imapLeaseUntil: null } });
    } finally {
      if (reader) await reader.close();
    }
  }
}

/** One message. Throws on any failure, so the caller stops the batch at this UID. */
async function processItem(
  item: RawHeaderItem,
  reader: MailboxReader,
  claim: MailboxClaim,
  ownAddress: string,
  classifyDeps: ClassifyDeps,
  now: Date,
  result: RepliesRunResult,
  pastDeadline: () => boolean
): Promise<void> {
  const { siteId, workspaceId } = claim;
  const h = summarizeHeaders(item);
  // The user's own message (a copy in INBOX, a follow-up in the thread): processed, never a reply.
  if (h.fromAddress && h.fromAddress === ownAddress) return;
  // A missing INTERNALDATE (epoch 0) cannot be placed in a reply window.
  if (h.arrivedAt.getTime() === 0) return;
  if (h.autoReply && !h.maybeBounce) return;

  if (h.maybeBounce) {
    const source = await reader.source(h.uid, BODY_MAX_BYTES);
    // Deleted between fetches: nothing to read.
    if (source.length === 0) return;
    const bounce = await parseBounce(source);
    if (!bounce?.permanent) return;
    const prospectId = await findBounceProspect(siteId, bounce);
    if (prospectId && (await applyBounce({ siteId, workspaceId, prospectId }, now))) result.bounces++;
    return;
  }

  const match = await findReplyMatch(siteId, h);
  if (!match) return;
  const source = await reader.source(h.uid, BODY_MAX_BYTES);
  if (source.length === 0) return;
  const { subject, text } = await parseReply(source);
  const applied = await applyReply(
    { siteId, workspaceId, prospectId: match.prospectId, strength: match.strength, arrivedAt: h.arrivedAt, subject, text },
    now
  );
  if (applied === "ignored") return;
  result.replies++;
  // Past the deadline: the reply is kept, its classification waits for the next run's classifyPending.
  if (pastDeadline()) return;
  const outcome = await classifyReply({ workspaceId, prospectId: match.prospectId, subject, text }, classifyDeps, now);
  if (outcome === "classified") result.classified++;
}
