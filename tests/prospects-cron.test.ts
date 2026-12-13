import assert from "node:assert/strict";
import { test } from "node:test";

import { handleProspectingCron, type ProspectingCronDeps } from "@/lib/prospects/cron";

const LEASE = new Date("2026-12-13T10:15:00.000Z");

function deps(overrides: Partial<ProspectingCronDeps> = {}) {
  const logged: string[] = [];
  const ran: unknown[] = [];
  const all: ProspectingCronDeps = {
    claimDueSite: async () => ({ siteId: "site_1", leaseUntil: LEASE }),
    runForSite: async (claim) => {
      ran.push(claim);
      return { found: 1, scored: 1, drafted: 1, noEmail: 0 };
    },
    hasDueSite: async () => true,
    logError: (message) => void logged.push(message),
    ...overrides
  };
  return { all, logged, ran };
}

test("a successful run answers 200 with the result and more", async () => {
  const { all, ran } = deps();
  const res = await handleProspectingCron(all);
  assert.equal(res.status, 200);
  // The run gets the claim's own lease, for its final conditional write.
  assert.deepEqual(ran, [{ siteId: "site_1", leaseUntil: LEASE }]);
  assert.deepEqual(await res.json(), { siteId: "site_1", result: { found: 1, scored: 1, drafted: 1, noEmail: 0 }, more: true });
});

test("a run that throws answers 500 with a fixed body; the log has the error name and code, never the message", async () => {
  const secret = new Error("provider said: sk-live-SECRET and page text");
  Object.assign(secret, { code: "ETIMEDOUT" });
  const { all, logged } = deps({ runForSite: async () => Promise.reject(secret) });
  const res = await handleProspectingCron(all);
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "Prospecting cron failed." });
  assert.deepEqual(logged, ["[prospecting] Run failed for site site_1: Error (ETIMEDOUT)"]);
});

test("a failed claim answers 500; no due site answers 200 with more false", async () => {
  const failed = deps({ claimDueSite: async () => Promise.reject(new Error("db down")) });
  assert.equal((await handleProspectingCron(failed.all)).status, 500);

  const idle = deps({ claimDueSite: async () => null, hasDueSite: async () => false });
  const res = await handleProspectingCron(idle.all);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { siteId: null, result: null, more: false });
});
