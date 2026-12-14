import { createHash, randomBytes } from "node:crypto";

export type ProspectStatus =
  | "QUEUED"
  | "NEW"
  | "SENDING"
  | "SENT"
  | "REPLIED"
  | "DISCARDED"
  | "AUTO_DISCARDED"
  | "NO_EMAIL"
  | "SUPPRESSED"
  | "FAILED"
  | "BOUNCED";

export const RESEND_AFTER_DAYS = 30;
export const FIT_THRESHOLD = 60;
export const DEFAULT_DAILY_LIMIT = 10;
export const MAX_DAILY_LIMIT = 30;
export const WORKSPACE_DAILY_SCORING = 150;
export const SCORING_FACTOR = 3;
export const UNKNOWN_AFTER_MS = 5 * 60_000;
export const RUN_LEASE_MS = 15 * 60_000;
/** A site run stops starting new searches and candidates after this; must stay below RUN_LEASE_MS and the worker's 5-minute request timeout. */
export const RUN_DEADLINE_MS = 4 * 60_000;
export const CSV_MAX_ROWS = 200;
/** `Prospect.reason` of a candidate whose AI assessment failed (stored as a code; the inbox shows a localized text). */
export const ASSESSMENT_FAILED_REASON = "assessment_failed";
export { DRAFT_MAX_CHARS, DRAFT_MAX_WORDS, DRAFT_TARGET_WORDS } from "./draft-limits";

export type ProspectSignals = { matched: string[]; excluded: string[] };

export function bodyHash(body: string): string {
  const normalized = body
    .toLowerCase()
    .replace(/[.,;:!?¡¿"']/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(normalized).digest("hex");
}

/** The random, unguessable id behind a prospect's unsubscribe link. */
export function newUnsubscribeToken(): string {
  return randomBytes(24).toString("base64url");
}

export function effectiveProspectStatus(
  p: { status: ProspectStatus; updatedAt: Date },
  now: Date
): ProspectStatus | "UNKNOWN" {
  if (p.status === "SENDING" && now.getTime() - p.updatedAt.getTime() > UNKNOWN_AFTER_MS) return "UNKNOWN";
  return p.status;
}

export function passesFit(a: { fit: number; excluded: string[] }): boolean {
  return a.fit >= FIT_THRESHOLD && a.excluded.length === 0;
}
