import type { RunResult, SiteClaim } from "@/lib/prospects/discover";
import type { MailboxClaim, RepliesRunResult } from "@/lib/prospects/replies";

export type ProspectingCronDeps = {
  claimDueSite: (now: Date) => Promise<SiteClaim | null>;
  runForSite: (claim: SiteClaim) => Promise<RunResult>;
  hasDueSite: (now: Date) => Promise<boolean>;
  logError?: (message: string) => void;
};

const FAILED = { error: "Prospecting cron failed." };

/** Error name plus a code/status when present: never the message, which can carry provider responses or page text. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const extra = error as { code?: unknown; status?: unknown };
  const detail = [extra.code, extra.status].filter((v) => typeof v === "string" || typeof v === "number").join(" ");
  return detail ? `${error.name} (${detail})` : error.name;
}

/**
 * One cron call: claims one due site, runs it and says whether another is due (`more`). A failed claim or run answers
 * 500 with a fixed body, so the worker counts it as a failure (it stops a tick after 3 in a row). The failed run still
 * frees its lease and stamps `lastRunAt` (runProspectingForSite's finally), so the same site is not claimed again in
 * a loop.
 */
export async function handleProspectingCron(deps: ProspectingCronDeps): Promise<Response> {
  const logError = deps.logError ?? console.error;

  let claim: SiteClaim | null;
  try {
    claim = await deps.claimDueSite(new Date());
  } catch (error) {
    logError(`[prospecting] Claiming a due site failed: ${describeError(error)}`);
    return Response.json(FAILED, { status: 500 });
  }

  const siteId = claim?.siteId ?? null;
  let result: RunResult | null = null;
  if (claim) {
    try {
      result = await deps.runForSite(claim);
    } catch (error) {
      logError(`[prospecting] Run failed for site ${siteId}: ${describeError(error)}`);
      return Response.json(FAILED, { status: 500 });
    }
  }

  try {
    const more = await deps.hasDueSite(new Date());
    return Response.json({ siteId, result, more });
  } catch (error) {
    logError(`[prospecting] Checking for more due sites failed: ${describeError(error)}`);
    return Response.json({ siteId, result, more: false });
  }
}

export type ProspectRepliesCronDeps = {
  purgeOldReplySnippets: (now: Date) => Promise<number>;
  claimDueMailbox: (now: Date) => Promise<MailboxClaim | null>;
  runForMailbox: (claim: MailboxClaim) => Promise<RepliesRunResult>;
  hasDueMailbox: (now: Date) => Promise<boolean>;
  logError?: (message: string) => void;
};

const REPLIES_FAILED = { error: "Prospect replies cron failed." };

/**
 * One replies cron call: purges reply snippets past retention (all sites), then claims one due mailbox, reads it and
 * says whether another is due (`more`). Same failure shape as handleProspectingCron. A failed purge is logged and the
 * read goes on: the next call purges again.
 */
export async function handleProspectRepliesCron(deps: ProspectRepliesCronDeps): Promise<Response> {
  const logError = deps.logError ?? console.error;

  try {
    await deps.purgeOldReplySnippets(new Date());
  } catch (error) {
    logError(`[prospect-replies] Purging old reply snippets failed: ${describeError(error)}`);
  }

  let claim: MailboxClaim | null;
  try {
    claim = await deps.claimDueMailbox(new Date());
  } catch (error) {
    logError(`[prospect-replies] Claiming a due mailbox failed: ${describeError(error)}`);
    return Response.json(REPLIES_FAILED, { status: 500 });
  }

  const siteId = claim?.siteId ?? null;
  let result: RepliesRunResult | null = null;
  if (claim) {
    try {
      result = await deps.runForMailbox(claim);
    } catch (error) {
      logError(`[prospect-replies] Run failed for site ${siteId}: ${describeError(error)}`);
      return Response.json(REPLIES_FAILED, { status: 500 });
    }
  }

  try {
    const more = await deps.hasDueMailbox(new Date());
    return Response.json({ siteId, result, more });
  } catch (error) {
    logError(`[prospect-replies] Checking for more due mailboxes failed: ${describeError(error)}`);
    return Response.json({ siteId, result, more: false });
  }
}
