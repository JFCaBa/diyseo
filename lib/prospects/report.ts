export const REPORT_WEEKS = 8;
export const FEW_DATA_SENT = 20;
export const SENT_PAGE_SIZE = 50;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/** The Monday 00:00 UTC at or before `date`. */
export function weekStartUtc(date: Date): Date {
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  return new Date(midnight - sinceMonday * DAY_MS);
}

export function reportWindowStart(now: Date): Date {
  return new Date(weekStartUtc(now).getTime() - (REPORT_WEEKS - 1) * WEEK_MS);
}

export type WeekRow = { weekStart: Date; sent: number; replied: number; unsubscribed: number };

type Stamps = { sentAt: Date | null; repliedAt: Date | null; unsubscribedAt: Date | null };

export function weeklyActivity(rows: Stamps[], now: Date): WeekRow[] {
  const start = reportWindowStart(now).getTime();
  const weeks: WeekRow[] = Array.from({ length: REPORT_WEEKS }, (_, i) => ({
    weekStart: new Date(start + i * WEEK_MS),
    sent: 0,
    replied: 0,
    unsubscribed: 0
  }));
  const add = (at: Date | null, key: "sent" | "replied" | "unsubscribed") => {
    if (!at) return;
    const time = at.getTime();
    if (time < start || time > now.getTime()) return;
    const index = Math.floor((time - start) / WEEK_MS);
    if (index >= 0 && index < REPORT_WEEKS) weeks[index][key] += 1;
  };
  for (const row of rows) {
    add(row.sentAt, "sent");
    add(row.repliedAt, "replied");
    add(row.unsubscribedAt, "unsubscribed");
  }
  return weeks;
}

export type AngleCohort = {
  angleId: string | null;
  sent: number;
  replied: number;
  unsubscribed: number;
  /** Replies (repliedAt set) classified INTERESTED or INFO_REQUEST. */
  interested: number;
  bounced: number;
  replyRate: number;
  fewData: boolean;
};

export function angleCohorts(rows: Array<Stamps & { angleId: string | null; replyClass?: string | null; bouncedAt?: Date | null }>, now: Date): AngleCohort[] {
  const start = reportWindowStart(now).getTime();
  const byAngle = new Map<string | null, { sent: number; replied: number; unsubscribed: number; interested: number; bounced: number }>();
  for (const row of rows) {
    if (!row.sentAt) continue;
    const time = row.sentAt.getTime();
    if (time < start || time > now.getTime()) continue;
    const entry = byAngle.get(row.angleId) ?? { sent: 0, replied: 0, unsubscribed: 0, interested: 0, bounced: 0 };
    entry.sent += 1;
    if (row.repliedAt) entry.replied += 1;
    if (row.unsubscribedAt) entry.unsubscribed += 1;
    if (row.repliedAt && (row.replyClass === "INTERESTED" || row.replyClass === "INFO_REQUEST")) entry.interested += 1;
    if (row.bouncedAt) entry.bounced += 1;
    byAngle.set(row.angleId, entry);
  }
  return [...byAngle.entries()]
    .map(([angleId, c]) => ({
      angleId,
      ...c,
      replyRate: c.sent ? c.replied / c.sent : 0,
      fewData: c.sent < FEW_DATA_SENT
    }))
    .sort((a, b) => b.sent - a.sent);
}

/** The page to show: not an integer or below 1 gives 1; above the last page gives the last. */
export function reportPage(raw: string | undefined, total: number): number {
  const last = Math.max(1, Math.ceil(total / SENT_PAGE_SIZE));
  if (!raw || !/^\d+$/.test(raw)) return 1;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) return 1;
  return Math.min(n, last);
}
