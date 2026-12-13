import { NextResponse } from "next/server";

import { authorizeCronRequest } from "@/lib/cron-auth";
import { handleProspectingCron } from "@/lib/prospects/cron";
import { claimDueSite, defaultDiscoverDeps, hasDueSite, runProspectingForSite } from "@/lib/prospects/discover";

/** Runs prospecting for one due site per call; the worker calls again while `more` is true. */
export async function POST(request: Request) {
  const authorization = authorizeCronRequest(request);

  if (!authorization.ok) {
    return NextResponse.json({ error: authorization.error }, { status: authorization.status });
  }

  return handleProspectingCron({
    claimDueSite,
    runForSite: (siteId) => runProspectingForSite(siteId, defaultDiscoverDeps()),
    hasDueSite
  });
}
