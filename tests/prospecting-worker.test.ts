import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
type Loop = { name: string; route: string; intervalMinutes: number; timeoutMs: number };
const { runTick, loops, createRunOnce } = require("../scripts/prospecting-worker.js") as {
  runTick: (runOnce: () => Promise<unknown>, opts?: { maxCalls?: number; maxConsecutiveFailures?: number; log?: { error: () => void } }) => Promise<void>;
  loops: (env: Record<string, string | undefined>) => Loop[];
  createRunOnce: (opts: {
    endpoint: string;
    cronSecret: string;
    timeoutMs: number;
    fetchImpl: (url: string, init: { method: string; headers: Record<string, string> }) => Promise<Response>;
    log?: { log: () => void; error: () => void };
  }) => () => Promise<unknown>;
};

const quiet = { error: () => {} };

function scripted(outcomes: Array<unknown | Error>) {
  let calls = 0;
  const runOnce = async () => {
    const next = outcomes[Math.min(calls, outcomes.length - 1)];
    calls++;
    if (next instanceof Error) throw next;
    return next;
  };
  return { runOnce, calls: () => calls };
}

test("a tick keeps calling while more sites are due and stops when none is", async () => {
  const s = scripted([{ more: true }, { more: true }, { more: false }, { more: true }]);
  await runTick(s.runOnce, { log: quiet });
  assert.equal(s.calls(), 3);
});

test("a tick stops at the first 4xx response", async () => {
  const s = scripted([{ more: true }, { failed: true, status: 401 }, { more: true }]);
  await runTick(s.runOnce, { log: quiet });
  assert.equal(s.calls(), 2);
});

test("a tick stops after 3 failures in a row, but a success in between resets the count", async () => {
  const down = scripted([{ failed: true, status: 502 }, new Error("ECONNREFUSED"), { failed: true }, { more: true }]);
  await runTick(down.runOnce, { log: quiet });
  assert.equal(down.calls(), 3);

  const flaky = scripted([{ failed: true, status: 500 }, { failed: true, status: 500 }, { more: true }, { failed: true, status: 500 }, { failed: true, status: 500 }, { more: false }]);
  await runTick(flaky.runOnce, { log: quiet });
  assert.equal(flaky.calls(), 6);
});

test("a tick never makes more than maxCalls calls", async () => {
  const s = scripted([{ more: true }]);
  await runTick(s.runOnce, { maxCalls: 50, log: quiet });
  assert.equal(s.calls(), 50);
});

test("the worker runs the prospecting loop and a replies loop, each on its own interval", () => {
  assert.deepEqual(loops({}), [
    { name: "prospecting", route: "/api/internal/cron/prospecting", intervalMinutes: 60, timeoutMs: 5 * 60 * 1000 },
    { name: "prospect-replies", route: "/api/internal/cron/prospect-replies", intervalMinutes: 15, timeoutMs: 3 * 60 * 1000 }
  ]);
  const custom = loops({ PROSPECTING_INTERVAL_MINUTES: "30", PROSPECT_REPLIES_INTERVAL_MINUTES: "5" });
  assert.deepEqual(custom.map((l) => l.intervalMinutes), [30, 5]);
  assert.equal(loops({ PROSPECT_REPLIES_INTERVAL_MINUTES: "nope" })[1].intervalMinutes, 15);
});

test("the replies loop posts to the replies route with the cron secret and reads more", async () => {
  const replies = loops({}).find((l) => l.name === "prospect-replies")!;
  const seen: Array<{ url: string; method: string; auth: string }> = [];
  const runOnce = createRunOnce({
    endpoint: `http://127.0.0.1:3000${replies.route}`,
    cronSecret: "s3cret",
    timeoutMs: replies.timeoutMs,
    fetchImpl: async (url, init) => {
      seen.push({ url, method: init.method, auth: init.headers.Authorization });
      return new Response(JSON.stringify({ siteId: "x", result: null, more: true }), { status: 200 });
    },
    log: { log: () => {}, error: () => {} }
  });
  assert.deepEqual(await runOnce(), { more: true });
  assert.deepEqual(seen, [{ url: "http://127.0.0.1:3000/api/internal/cron/prospect-replies", method: "POST", auth: "Bearer s3cret" }]);
});
