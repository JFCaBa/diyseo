import assert from "node:assert/strict";
import test from "node:test";

import { angleCohorts, reportPage, reportWindowStart, weekStartUtc, weeklyActivity } from "../lib/prospects/report";

const now = new Date("2026-12-16T10:00:00Z");
const d = (s: string) => new Date(s);
const row = (o: Partial<{ angleId: string | null; sentAt: Date | null; repliedAt: Date | null; unsubscribedAt: Date | null }>) => ({
  angleId: null, sentAt: null, repliedAt: null, unsubscribedAt: null, ...o
});

test("weekStartUtc and reportWindowStart", () => {
  assert.equal(weekStartUtc(now).toISOString(), "2026-12-14T00:00:00.000Z");
  assert.equal(weekStartUtc(d("2026-12-14T00:00:00Z")).toISOString(), "2026-12-14T00:00:00.000Z");
  assert.equal(weekStartUtc(d("2026-12-20T23:59:59Z")).toISOString(), "2026-12-14T00:00:00.000Z");
  assert.equal(reportWindowStart(now).toISOString(), "2026-10-26T00:00:00.000Z");
});

test("weeklyActivity buckets by week", () => {
  const weeks = weeklyActivity(
    [
      row({ sentAt: d("2026-12-14T00:00:00Z") }),
      row({ sentAt: d("2026-11-20T00:00:00Z"), repliedAt: d("2026-12-01T09:00:00Z") }),
      row({ sentAt: d("2026-10-20T00:00:00Z") }),
      row({ sentAt: d("2026-12-17T00:00:00Z") })
    ],
    now
  );
  assert.equal(weeks.length, 8);
  assert.equal(weeks[7].sent, 1);
  assert.equal(weeks[0].weekStart.toISOString(), "2026-10-26T00:00:00.000Z");
  const dec1 = weeks.find((w) => w.weekStart.toISOString() === "2026-11-30T00:00:00.000Z")!;
  assert.equal(dec1.replied, 1);
  assert.equal(dec1.sent, 0);
  assert.equal(weeks.reduce((n, w) => n + w.sent, 0), 2);
  assert.equal(weeks[3].unsubscribed, 0);
});

test("angleCohorts", () => {
  const cohorts = angleCohorts(
    [
      row({ angleId: "a", sentAt: d("2026-12-01T00:00:00Z"), repliedAt: d("2026-12-02T00:00:00Z") }),
      row({ angleId: "a", sentAt: d("2026-12-02T00:00:00Z") }),
      row({ angleId: "a", sentAt: d("2026-10-01T00:00:00Z"), repliedAt: d("2026-12-02T00:00:00Z") }),
      row({ angleId: null, sentAt: d("2026-12-03T00:00:00Z") }),
      row({ angleId: null, sentAt: d("2026-12-04T00:00:00Z"), unsubscribedAt: d("2026-12-05T00:00:00Z") }),
      row({ angleId: null, sentAt: d("2026-12-04T00:00:00Z") })
    ],
    now
  );
  assert.equal(cohorts.length, 2);
  assert.equal(cohorts[0].angleId, null);
  assert.equal(cohorts[0].sent, 3);
  assert.equal(cohorts[0].unsubscribed, 1);
  const a = cohorts[1];
  assert.deepEqual([a.angleId, a.sent, a.replied, a.replyRate, a.fewData], ["a", 2, 1, 0.5, true]);
});

test("reportPage", () => {
  for (const raw of [undefined, "abc", "-3", "0", "1.5"]) assert.equal(reportPage(raw, 120), 1);
  assert.equal(reportPage("999", 120), 3);
  assert.equal(reportPage("2", 0), 1);
  assert.equal(reportPage("2", 120), 2);
});

test("angleCohorts counts interested (INTERESTED, INFO_REQUEST) and bounced among rows sent in the window", () => {
  const sentAt = d("2026-12-10T00:00:00Z");
  const cohorts = angleCohorts(
    [
      { ...row({ sentAt, repliedAt: sentAt }), replyClass: "INTERESTED", bouncedAt: null },
      { ...row({ sentAt, repliedAt: sentAt }), replyClass: "INFO_REQUEST", bouncedAt: null },
      { ...row({ sentAt, repliedAt: sentAt }), replyClass: "OTHER", bouncedAt: null },
      { ...row({ sentAt }), replyClass: null, bouncedAt: d("2026-12-11T00:00:00Z") },
      { ...row({ sentAt: d("2026-01-01T00:00:00Z") }), replyClass: "INTERESTED", bouncedAt: d("2026-01-02T00:00:00Z") },
      { ...row({ sentAt: null, repliedAt: sentAt }), replyClass: "INTERESTED", bouncedAt: sentAt }
    ],
    now
  );
  assert.equal(cohorts.length, 1);
  assert.equal(cohorts[0].sent, 4);
  assert.equal(cohorts[0].interested, 2);
  assert.equal(cohorts[0].bounced, 1);
});

test("angleCohorts counts interested only for rows with repliedAt", () => {
  const sentAt = d("2026-12-10T00:00:00Z");
  const cohorts = angleCohorts(
    [
      { ...row({ sentAt, repliedAt: sentAt }), replyClass: "INTERESTED", bouncedAt: null },
      { ...row({ sentAt }), replyClass: "INTERESTED", bouncedAt: null },
      { ...row({ sentAt }), replyClass: "INFO_REQUEST", bouncedAt: null }
    ],
    now
  );
  assert.equal(cohorts[0].interested, 1);
  assert.equal(cohorts[0].replied, 1);
});
