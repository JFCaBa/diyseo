const DEFAULT_INTERVAL_MINUTES = 60;
const DEFAULT_PORT = "3000";
const CRON_ROUTE = "/api/internal/cron/prospecting";
// One site per request; a tick stops after this many even if more sites are due.
const MAX_CALLS_PER_TICK = 50;
// RUN_DEADLINE_MS (lib/prospects/rules.ts, 4 min) + 1 min for the candidate in progress when it passes.
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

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

const baseUrl = resolveBaseUrl();
const cronSecret = process.env.CRON_SECRET?.trim();
const intervalMinutes = parsePositiveInteger(process.env.PROSPECTING_INTERVAL_MINUTES, DEFAULT_INTERVAL_MINUTES);
const intervalMs = intervalMinutes * 60 * 1000;

if (!cronSecret) {
  console.error("[prospecting-worker] CRON_SECRET is not configured. Worker cannot start.");
  process.exit(1);
}

const endpoint = `${baseUrl}${CRON_ROUTE}`;
let running = false;

/** One POST; returns whether another site is due ("unknown" when the call failed). */
async function runOnce() {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cronSecret}`
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  const body = await response.text();

  if (!response.ok) {
    console.error(
      `[prospecting-worker] Request failed with ${response.status} ${response.statusText}: ${body.slice(0, 500)}`
    );
    return "unknown";
  }

  console.log(`[prospecting-worker] Run succeeded: ${body.slice(0, 500)}`);

  try {
    return JSON.parse(body).more === true;
  } catch {
    return "unknown";
  }
}

async function tick() {
  if (running) {
    console.warn("[prospecting-worker] Previous run still in progress. Skipping this interval.");
    return;
  }

  running = true;

  try {
    for (let call = 0; call < MAX_CALLS_PER_TICK; call++) {
      // A failed or timed-out call does not end the tick: the next call claims the next due site.
      let more = "unknown";
      try {
        more = await runOnce();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[prospecting-worker] Request error: ${message}`);
      }
      if (more === false) break;
    }
  } finally {
    running = false;
  }
}

console.log(`[prospecting-worker] Starting. Endpoint=${endpoint} Interval=${intervalMinutes}m`);

tick();
setInterval(tick, intervalMs);
