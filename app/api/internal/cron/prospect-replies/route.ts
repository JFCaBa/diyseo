import { NextResponse } from "next/server";

import { getAIGenerationService } from "@/lib/ai";
import { authorizeCronRequest } from "@/lib/cron-auth";
import { handleProspectRepliesCron } from "@/lib/prospects/cron";
import { openInbox } from "@/lib/prospects/imap";
import { imapDeps } from "@/lib/prospects/imap-transport";
import { claimDueMailbox, hasDueMailbox, purgeOldReplySnippets, readRepliesForSite } from "@/lib/prospects/replies";
import { decryptToken } from "@/lib/social/crypto";

/** Reads one due mailbox (replies and bounces) per call; the worker calls again while `more` is true. */
export async function POST(request: Request) {
  const authorization = authorizeCronRequest(request);

  if (!authorization.ok) {
    return NextResponse.json({ error: authorization.error }, { status: authorization.status });
  }

  return handleProspectRepliesCron({
    purgeOldReplySnippets,
    claimDueMailbox,
    runForMailbox: (claim) =>
      readRepliesForSite(claim, {
        open: (settings) => openInbox(settings, imapDeps),
        // Resolved per call so a misconfigured provider fails the classification, not the module load.
        classify: (ctx) => getAIGenerationService().classifyProspectReply(ctx),
        decrypt: decryptToken,
        now: () => new Date()
      }),
    hasDueMailbox
  });
}
