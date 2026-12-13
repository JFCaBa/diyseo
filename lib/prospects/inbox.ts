import type { ReplyClassValue } from "@/lib/validations";
import { RESEND_AFTER_DAYS, type ProspectStatus } from "@/lib/prospects/rules";

/** A prospect's status as the inbox shows it: SENDING older than 5 minutes is UNKNOWN (`effectiveProspectStatus`). */
export type DisplayStatus = ProspectStatus | "UNKNOWN";

export type InboxTab = "review" | "sent" | "discarded" | "noEmail";

export const INBOX_TABS: readonly InboxTab[] = ["review", "sent", "discarded", "noEmail"];

/** Stored statuses behind each tab (QUEUED rows are only counted: the worker has not visited them yet). */
export const TAB_STATUSES: Record<InboxTab, ProspectStatus[]> = {
  review: ["NEW", "FAILED", "SENDING"],
  sent: ["SENT", "REPLIED", "BOUNCED"],
  discarded: ["DISCARDED", "AUTO_DISCARDED", "SUPPRESSED"],
  noEmail: ["NO_EMAIL"]
};

/** The tab a prospect is listed under, or null for QUEUED. A send in flight stays in "To review" until it settles. */
export function inboxTab(status: DisplayStatus): InboxTab | null {
  if (status === "UNKNOWN") return "review";
  for (const tab of INBOX_TABS) if (TAB_STATUSES[tab].includes(status)) return tab;
  return null;
}

const ORDER: Partial<Record<DisplayStatus, number>> = { UNKNOWN: 0, FAILED: 1, NEW: 2, SENDING: 3 };

/** "To review" order: results to resolve first, then failed sends, then drafts; otherwise the given order is kept. */
export function sortForReview<T extends { status: DisplayStatus }>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (ORDER[a.item.status] ?? 9) - (ORDER[b.item.status] ?? 9) || a.index - b.index)
    .map(({ item }) => item);
}

/** The angle a prospect was written with, or null when it has none or the id is unknown. */
export function angleViewOf(angleId: string | null, names: Map<string, string>): { id: string; name: string } | null {
  if (!angleId) return null;
  const name = names.get(angleId);
  return name === undefined ? null : { id: angleId, name };
}

const DAY_MS = 24 * 60 * 60_000;

/** "Write again" is offered on a sent or replied prospect once its last send is RESEND_AFTER_DAYS old (the action re-checks the whole workspace). */
export function canWriteAgain(p: { status: DisplayStatus; sentAt: Date | null }, now: Date): boolean {
  if (p.status !== "SENT" && p.status !== "REPLIED") return false;
  if (!p.sentAt) return true;
  return now.getTime() - p.sentAt.getTime() >= RESEND_AFTER_DAYS * DAY_MS;
}

export const REPORT_DAYS = 7;

export function reportSince(now: Date): Date {
  return new Date(now.getTime() - REPORT_DAYS * DAY_MS);
}

/** The most frequent `ProspectSignals.matched` entries (case-insensitive) across the given `signals` JSON values. */
export function topMatchedSignals(values: unknown[], limit = 5): Array<{ signal: string; count: number }> {
  const counts = new Map<string, { signal: string; count: number }>();
  for (const value of values) {
    const matched = value && typeof value === "object" && Array.isArray((value as { matched?: unknown }).matched) ? (value as { matched: unknown[] }).matched : [];
    const seen = new Set<string>();
    for (const entry of matched) {
      if (typeof entry !== "string") continue;
      const signal = entry.trim();
      const key = signal.toLowerCase();
      if (!signal || seen.has(key)) continue;
      seen.add(key);
      const current = counts.get(key);
      if (current) current.count++;
      else counts.set(key, { signal, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.signal.localeCompare(b.signal)).slice(0, limit);
}

export type ReplyView = { class: ReplyClassValue | null; subject: string | null; snippet: string | null; weakStop: boolean };

const REPLY_CLASSES: readonly string[] = ["INTERESTED", "INFO_REQUEST", "NOT_INTERESTED", "STOP", "OTHER"];

/** What the card shows of a reply, or null when there is none. A weak STOP (matched by sender or domain only) is never applied by itself: the user presses "Suppress". */
export function replyViewOf(p: {
  repliedAt: Date | null;
  replyClass: string | null;
  replySubject: string | null;
  replySnippet: string | null;
  replyMatch: string | null;
}): ReplyView | null {
  if (!p.repliedAt) return null;
  const replyClass = p.replyClass && REPLY_CLASSES.includes(p.replyClass) ? (p.replyClass as ReplyClassValue) : null;
  return { class: replyClass, subject: p.replySubject, snippet: p.replySnippet, weakStop: replyClass === "STOP" && p.replyMatch === "WEAK" };
}

/** How long ago the mailbox was last read, computed on the server so the client never needs its own clock. */
export function lastReadAgo(checkedAt: Date, now: Date): { unit: "minutes" | "hours"; value: number } {
  const minutes = Math.max(0, Math.floor((now.getTime() - checkedAt.getTime()) / 60_000));
  return minutes >= 60 ? { unit: "hours", value: Math.floor(minutes / 60) } : { unit: "minutes", value: minutes };
}
