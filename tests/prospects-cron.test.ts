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

test("the replies cron purges old snippets first, then claims, runs and reports more", async () => {
  const { handleProspectRepliesCron } = await import("@/lib/prospects/cron");
  const order: string[] = [];
  const claim = { siteId: "site_r", workspaceId: "ws_r", leaseUntil: LEASE };
  const result = { read: 2, replies: 1, bounces: 0, classified: 1, error: null };
  const res = await handleProspectRepliesCron({
    purgeOldReplySnippets: async () => (order.push("purge"), 0),
    claimDueMailbox: async () => (order.push("claim"), claim),
    runForMailbox: async (c) => (order.push(`run:${c.siteId}`), result),
    hasDueMailbox: async () => (order.push("more"), false),
    logError: () => {}
  });
  assert.equal(res.status, 200);
  assert.deepEqual(order, ["purge", "claim", "run:site_r", "more"]);
  assert.deepEqual(await res.json(), { siteId: "site_r", result, more: false });
});

test("the replies cron answers 500 with a fixed body when the run throws, logging only the error name", async () => {
  const { handleProspectRepliesCron } = await import("@/lib/prospects/cron");
  const logged: string[] = [];
  const res = await handleProspectRepliesCron({
    purgeOldReplySnippets: async () => 0,
    claimDueMailbox: async () => ({ siteId: "site_r", workspaceId: "ws_r", leaseUntil: LEASE }),
    runForMailbox: async () => Promise.reject(new Error("from ana@example.org: secret text")),
    hasDueMailbox: async () => true,
    logError: (m) => void logged.push(m)
  });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "Prospect replies cron failed." });
  assert.deepEqual(logged, ["[prospect-replies] Run failed for site site_r: Error"]);
});
