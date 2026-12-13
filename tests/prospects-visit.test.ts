import assert from "node:assert/strict";
import { test } from "node:test";

import { parseRobots, visitCandidate } from "@/lib/prospects/visit";

type Reply = { status: number; location?: string | null; body?: string } | Error;
type Call = { url: string; userAgent?: string; accept?: string };

/** Fake fetchOnce: routes keyed by "protocol://host/path"; unknown routes 404. */
function stub(routes: Record<string, Reply>) {
  const calls: Call[] = [];
  const fetchOnce = async (
    host: string,
    path: string,
    _deadline: number,
    opts: { protocol?: "https" | "http"; accept?: string; userAgent?: string } = {}
  ) => {
    const url = `${opts.protocol ?? "https"}://${host}${path}`;
    calls.push({ url, userAgent: opts.userAgent, accept: opts.accept });
    const reply = routes[url];
    if (reply instanceof Error) throw reply;
    if (!reply) return { status: 404, location: null, body: "" };
    return { status: reply.status, location: reply.location ?? null, body: reply.body ?? "" };
  };
  return { fetchOnce, calls };
}

const homeWithContact = `<html><body><a href="/contacto">Contacto</a></body></html>`;

test("home 200 + /contacto 200 gives ok with two pages", async () => {
  const { fetchOnce, calls } = stub({
    "https://ejemplo.es/": { status: 200, body: homeWithContact },
    "https://ejemplo.es/contacto": { status: 200, body: "<p>info@ejemplo.es</p>" }
  });
  const result = await visitCandidate("https://ejemplo.es", { fetchOnce });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.finalHost, "ejemplo.es");
  assert.deepEqual(result.pages.map((p) => p.url), ["https://ejemplo.es/", "https://ejemplo.es/contacto"]);
  assert.equal(result.pages[1].html, "<p>info@ejemplo.es</p>");
  assert.ok(calls.some((c) => c.url === "https://ejemplo.es/robots.txt"));
  assert.ok(calls.every((c) => c.userAgent === "DIYSEO-Prospect/1.0 (+https://diyseo.online/bot)"));
});

test("a cross-domain home redirect stops without calling the other host", async () => {
  const { fetchOnce, calls } = stub({
    "https://ejemplo.es/": { status: 301, location: "https://other.com/" },
    "https://other.com/": { status: 200, body: "x" }
  });
  const result = await visitCandidate("https://ejemplo.es", { fetchOnce });

  assert.deepEqual(result, { ok: false, reason: "cross_host_redirect" });
  assert.ok(calls.every((c) => !c.url.includes("other.com")));
});

test("redirects to an IP, a port or a non-http scheme are cross-host", async () => {
  for (const location of ["https://127.0.0.1/", "https://ejemplo.es:8443/", "ftp://ejemplo.es/", "https://ejemplo.es.evil.com/"]) {
    const { fetchOnce, calls } = stub({ "https://ejemplo.es/": { status: 302, location } });
    const result = await visitCandidate("https://ejemplo.es", { fetchOnce });
    assert.deepEqual(result, { ok: false, reason: "cross_host_redirect" }, location);
    assert.deepEqual(calls.map((c) => c.url), ["https://ejemplo.es/robots.txt", "https://ejemplo.es/"], location);
  }
});

test("robots Disallow: / for * refuses the visit", async () => {
  const { fetchOnce, calls } = stub({
    "https://ejemplo.es/": { status: 200, body: homeWithContact },
    "https://ejemplo.es/robots.txt": { status: 200, body: "User-agent: *\nDisallow: /" }
  });
  const result = await visitCandidate("https://ejemplo.es", { fetchOnce });

  assert.deepEqual(result, { ok: false, reason: "robots" });
  // robots.txt is read first, so a disallowed home page is never fetched.
  assert.deepEqual(calls.map((c) => c.url), ["https://ejemplo.es/robots.txt"]);
});

test("robots for DIYSEO-Prospect covering a contact path skips that page only", async () => {
  const { fetchOnce, calls } = stub({
    "https://ejemplo.es/": { status: 200, body: `<a href="/contacto">c</a><a href="/aviso-legal">l</a>` },
    "https://ejemplo.es/robots.txt": { status: 200, body: "User-agent: Googlebot\nDisallow: /aviso-legal\n\nUser-agent: diyseo-prospect\nDisallow: /contacto # private\n" },
    "https://ejemplo.es/aviso-legal": { status: 200, body: "legal" }
  });
  const result = await visitCandidate("https://ejemplo.es", { fetchOnce });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.pages.map((p) => p.url), ["https://ejemplo.es/", "https://ejemplo.es/aviso-legal"]);
  assert.ok(calls.every((c) => !c.url.endsWith("/contacto")));
});

test("missing or unreachable robots.txt allows the visit", async () => {
  const { fetchOnce } = stub({
    "https://ejemplo.es/": { status: 200, body: "home" },
    "https://ejemplo.es/robots.txt": new Error("boom")
  });
  const result = await visitCandidate("https://ejemplo.es", { fetchOnce });
  assert.equal(result.ok, true);
});

test("unsafe hosts never reach the network", async () => {
  const { fetchOnce, calls } = stub({});
  for (const url of ["http://127.0.0.1", "https://localhost", "https://intranet.local", "https://ejemplo.es:8080", "ftp://ejemplo.es", "not a url", "http://[::1]/"]) {
    assert.deepEqual(await visitCandidate(url, { fetchOnce }), { ok: false, reason: "invalid_host" }, url);
  }
  assert.equal(calls.length, 0);
});

test("http apex to https apex to https www is followed and robots come from www", async () => {
  const { fetchOnce, calls } = stub({
    "http://ejemplo.es/": { status: 301, location: "https://ejemplo.es/" },
    "https://ejemplo.es/": { status: 301, location: "https://www.ejemplo.es/" },
    "https://www.ejemplo.es/": { status: 200, body: homeWithContact },
    "https://www.ejemplo.es/contacto": { status: 200, body: "contact" }
  });
  const result = await visitCandidate("http://ejemplo.es", { fetchOnce });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.finalHost, "www.ejemplo.es");
  assert.equal(result.pages[0].url, "https://www.ejemplo.es/");
  assert.ok(calls.some((c) => c.url === "https://www.ejemplo.es/robots.txt"));
  assert.ok(calls.every((c) => c.url !== "https://ejemplo.es/robots.txt"));
});

test("robots Disallow: / on the www canonical host refuses the visit", async () => {
  const { fetchOnce } = stub({
    "http://ejemplo.es/": { status: 301, location: "https://ejemplo.es/" },
    "https://ejemplo.es/": { status: 301, location: "https://www.ejemplo.es/" },
    "https://www.ejemplo.es/": { status: 200, body: homeWithContact },
    "https://www.ejemplo.es/robots.txt": { status: 200, body: "User-agent: *\nDisallow: /\n" }
  });
  assert.deepEqual(await visitCandidate("http://ejemplo.es", { fetchOnce }), { ok: false, reason: "robots" });
});

test("four same-domain redirects are unreachable", async () => {
  const { fetchOnce, calls } = stub({
    "https://ejemplo.es/": { status: 301, location: "/a" },
    "https://ejemplo.es/a": { status: 301, location: "/b" },
    "https://ejemplo.es/b": { status: 301, location: "/c" },
    "https://ejemplo.es/c": { status: 301, location: "/d" },
    "https://ejemplo.es/d": { status: 200, body: "home" }
  });
  assert.deepEqual(await visitCandidate("https://ejemplo.es", { fetchOnce }), { ok: false, reason: "unreachable" });
  // robots.txt, then the home page and its three redirects.
  assert.equal(calls.length, 5);
});

test("three same-domain redirects are followed", async () => {
  const { fetchOnce } = stub({
    "https://ejemplo.es/": { status: 301, location: "/a" },
    "https://ejemplo.es/a": { status: 301, location: "/b" },
    "https://ejemplo.es/b": { status: 301, location: "/c" },
    "https://ejemplo.es/c": { status: 200, body: "home" }
  });
  const result = await visitCandidate("https://ejemplo.es", { fetchOnce });
  assert.equal(result.ok, true);
});

test("home errors and non-2xx statuses are reported", async () => {
  assert.deepEqual(
    await visitCandidate("https://ejemplo.es", stub({ "https://ejemplo.es/": new Error("timeout") })),
    { ok: false, reason: "unreachable" }
  );
  assert.deepEqual(
    await visitCandidate("https://ejemplo.es", stub({ "https://ejemplo.es/": { status: 500 } })),
    { ok: false, reason: "bad_status" }
  );
});

test("contact pages are skipped once the deadline has passed", async () => {
  let clock = 0;
  const { fetchOnce, calls } = stub({
    "https://ejemplo.es/": { status: 200, body: homeWithContact },
    "https://ejemplo.es/contacto": { status: 200, body: "c" }
  });
  const slow: typeof fetchOnce = async (...args) => {
    const reply = await fetchOnce(...args);
    clock += 5_000;
    return reply;
  };
  const result = await visitCandidate("https://ejemplo.es", { fetchOnce: slow, now: () => clock });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.pages.length, 1);
  assert.ok(calls.every((c) => !c.url.endsWith("/contacto")));
});

test("parseRobots reads * and DIYSEO-Prospect groups only", () => {
  const rules = parseRobots("User-agent: Googlebot\nDisallow: /g\n\nUser-agent: Bing\nUser-agent: *\nDisallow: /tmp\nAllow: /tmp/ok\nDisallow:\n\nUser-agent: DIYSEO-Prospect\nDisallow: /p\n");
  assert.deepEqual(rules, ["/tmp", "/p"]);
});

test("an https chain never redirects back to http on the same domain", async () => {
  const { fetchOnce, calls } = stub({
    "https://ejemplo.es/": { status: 301, location: "http://www.ejemplo.es/" },
    "http://www.ejemplo.es/": { status: 200, body: "home" }
  });
  assert.deepEqual(await visitCandidate("https://ejemplo.es", { fetchOnce }), { ok: false, reason: "cross_host_redirect" });
  assert.deepEqual(calls.map((c) => c.url), ["https://ejemplo.es/robots.txt", "https://ejemplo.es/"]);
});

test("parseRobots handles a ~1 MB file of unique rules in linear time", () => {
  const lines = ["User-agent: *"];
  let size = 0;
  for (let i = 0; size < 1_000_000; i += 1) {
    const line = `Disallow: /${i}`;
    lines.push(line);
    size += line.length + 1;
  }
  const started = performance.now();
  const rules = parseRobots(lines.join("\n"));
  const elapsed = performance.now() - started;

  assert.equal(rules.length, lines.length - 1);
  assert.ok(elapsed < 300, `took ${elapsed} ms`);
});

test("parseRobots stays linear with a huge User-agent group", () => {
  const agents = Array.from({ length: 35_000 }, (_, i) => `User-agent: a${i}`);
  const rules = Array.from({ length: 35_000 }, (_, i) => `Disallow: /${i}`);

  for (const [extra, expected] of [[[], 0], [["User-agent: *"], 35_000]] as const) {
    const started = performance.now();
    const parsed = parseRobots([...agents, ...extra, ...rules].join("\n"));
    const elapsed = performance.now() - started;

    assert.equal(parsed.length, expected);
    if (expected) assert.equal(parsed[0], "/0");
    assert.ok(elapsed < 300, `took ${elapsed} ms`);
  }
});
