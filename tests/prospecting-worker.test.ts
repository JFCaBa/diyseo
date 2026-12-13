import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { runTick } = require("../scripts/prospecting-worker.js") as {
  runTick: (runOnce: () => Promise<unknown>, opts?: { maxCalls?: number; maxConsecutiveFailures?: number; log?: { error: () => void } }) => Promise<void>;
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
