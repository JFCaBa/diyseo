const DEFAULT_PORT = "3000";
// One site per request; a tick stops after this many even if more sites are due.
const MAX_CALLS_PER_TICK = 50;

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
}

function resolveBaseUrl() {
  const explicitBaseUrl = process.env.AUTO_PUBLISH_BASE_URL?.trim();

  if (explicitBaseUrl) {
    return explicitBaseUrl.replace(/\/$/, "");
  }

  const port = process.env.PORT?.trim() || DEFAULT_PORT;
  return `http://127.0.0.1:${port}`;
}

// A tick gives up after this many failed calls in a row (the server is down or erroring on every site).
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * One tick: calls `runOnce` while it reports more due sites, up to `maxCalls`. A 5xx, a timeout or a network error
 * does not end the tick by itself (the next call claims the next due site), but a 4xx (bad secret, missing route:
 * every call would fail the same way) or `maxConsecutiveFailures` failures in a row do.
 * `runOnce` resolves to { more: boolean } or { failed: true, status?: number }.
 */
async function runTick(runOnce, { maxCalls = MAX_CALLS_PER_TICK, maxConsecutiveFailures = MAX_CONSECUTIVE_FAILURES, log = console } = {}) {
  let failures = 0;
  for (let call = 0; call < maxCalls; call++) {
    let outcome;
    try {
      outcome = await runOnce();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error(`[prospecting-worker] Request error: ${message}`);
      outcome = { failed: true };
    }

    if (!outcome.failed) {
      failures = 0;
      if (!outcome.more) return;
      continue;
    }

    if (outcome.status >= 400 && outcome.status < 500) {
      log.error(`[prospecting-worker] Stopping this tick after a ${outcome.status} response.`);
      return;
    }
    failures++;
    if (failures >= maxConsecutiveFailures) {
      log.error(`[prospecting-worker] Stopping this tick after ${failures} failed calls in a row.`);
      return;
    }
  }
}

/**
 * The worker's loops, each with its own route, interval and request timeout:
 * - prospecting: RUN_DEADLINE_MS (lib/prospects/rules.ts, 4 min) + 1 min for the candidate in progress when it passes;
 * - prospect-replies: reading one mailbox, REPLIES_RUN_DEADLINE_MS (lib/prospects/reply-rules.ts, 90 s) plus the
 *   message in progress and the classification retries.
 */
function loops(env) {
  return [
    {
      name: "prospecting",
      route: "/api/internal/cron/prospecting",
      intervalMinutes: parsePositiveInteger(env.PROSPECTING_INTERVAL_MINUTES, 60),
      timeoutMs: 5 * 60 * 1000
    },
    {
      name: "prospect-replies",
      route: "/api/internal/cron/prospect-replies",
      intervalMinutes: parsePositiveInteger(env.PROSPECT_REPLIES_INTERVAL_MINUTES, 15),
      timeoutMs: 3 * 60 * 1000
    }
  ];
}

/** One POST to `endpoint`: resolves to { more } when it succeeded, { failed, status } otherwise. */
function createRunOnce({ endpoint, cronSecret, timeoutMs, fetchImpl = fetch, log = console }) {
  return async function runOnce() {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cronSecret}`
      },
      signal: AbortSignal.timeout(timeoutMs)
    });

    const body = await response.text();

    if (!response.ok) {
      log.error(`[prospecting-worker] Request to ${endpoint} failed with ${response.status} ${response.statusText}: ${body.slice(0, 500)}`);
      return { failed: true, status: response.status };
    }

    log.log(`[prospecting-worker] Run succeeded: ${body.slice(0, 500)}`);

    try {
      return { more: JSON.parse(body).more === true };
    } catch {
      return { failed: true };
    }
  };
}

function main() {
  const baseUrl = resolveBaseUrl();
  const cronSecret = process.env.CRON_SECRET?.trim();

  if (!cronSecret) {
    console.error("[prospecting-worker] CRON_SECRET is not configured. Worker cannot start.");
    process.exit(1);
  }

  for (const loop of loops(process.env)) {
    const endpoint = `${baseUrl}${loop.route}`;
    const runOnce = createRunOnce({ endpoint, cronSecret, timeoutMs: loop.timeoutMs });
    // Each loop has its own flag: a long prospecting run never holds back reading replies, and the other way round.
    let running = false;

    async function tick() {
      if (running) {
        console.warn(`[prospecting-worker] Previous ${loop.name} run still in progress. Skipping this interval.`);
        return;
      }

      running = true;
      try {
        await runTick(runOnce);
      } finally {
        running = false;
      }
    }

    console.log(`[prospecting-worker] Starting ${loop.name}. Endpoint=${endpoint} Interval=${loop.intervalMinutes}m`);

    tick();
    setInterval(tick, loop.intervalMinutes * 60 * 1000);
  }
}

module.exports = { runTick, loops, createRunOnce };

if (require.main === module) {
  main();
}
