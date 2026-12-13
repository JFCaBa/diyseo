import { NextResponse } from "next/server";

import { authorizeCronRequest } from "@/lib/cron-auth";
import { claimDueSite, defaultDiscoverDeps, hasDueSite, runProspectingForSite, type RunResult } from "@/lib/prospects/discover";

/** Error name plus a code/status when present: never the message, which can carry provider responses or page text. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const extra = error as { code?: unknown; status?: unknown };
  const detail = [extra.code, extra.status].filter((v) => typeof v === "string" || typeof v === "number").join(" ");
  return detail ? `${error.name} (${detail})` : error.name;
}

/** Runs prospecting for one due site per call; the worker calls again while `more` is true. */
export async function POST(request: Request) {
  const authorization = authorizeCronRequest(request);

  if (!authorization.ok) {
    return NextResponse.json({ error: authorization.error }, { status: authorization.status });
  }

  let siteId: string | null;
  try {
    siteId = await claimDueSite(new Date());
  } catch (error) {
    console.error(`[prospecting] Claiming a due site failed: ${describeError(error)}`);
    return NextResponse.json({ error: "Prospecting cron failed." }, { status: 500 });
  }

  let result: RunResult | null = null;
  if (siteId) {
    try {
      result = await runProspectingForSite(siteId, defaultDiscoverDeps());
    } catch (error) {
      console.error(`[prospecting] Run failed for site ${siteId}: ${describeError(error)}`);
    }
  }

  try {
    const more = await hasDueSite(new Date());
    return NextResponse.json({ siteId, result, more });
  } catch (error) {
    console.error(`[prospecting] Checking for more due sites failed: ${describeError(error)}`);
    return NextResponse.json({ siteId, result, more: false });
  }
}
