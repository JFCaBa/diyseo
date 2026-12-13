import assert from "node:assert/strict";
import test from "node:test";
import { searchCandidates } from "@/lib/prospects/search";
import { ProviderHttpError } from "@/lib/provider-error";

const opts = { location: "Madrid", country: "es", language: "es", page: 1 };

function stub(status = 200, onCall?: (url: string, body: any) => void): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    onCall?.(url, JSON.parse(String(init.body)));
    if (status !== 200) return new Response("boom", { status });
    if (url.endsWith("/search")) {
      return Response.json({
        organic: [
          { title: "Academia", link: "https://academia.es/cursos" },
          { title: "FB", link: "https://www.facebook.com/academia" },
          { title: "Google UK", link: "https://www.google.co.uk/x" },
          { title: "IP", link: "http://10.0.0.1/" },
        ],
      });
    }
    return Response.json({
      places: [
        { title: "Academia Maps", website: "https://www.academia.es/" },
        { title: "No site" },
        { title: "Otra", website: "https://otra.es" },
      ],
    });
  }) as unknown as typeof fetch;
}

test("web + maps: filters directories, no-url, dedupes by domain", async () => {
  const calls: { url: string; body: any }[] = [];
  const hits = await searchCandidates("academia", opts, {
    apiKey: "k",
    fetch: stub(200, (url, body) => calls.push({ url, body })),
  });
  assert.deepEqual(hits.map((h) => [h.url, h.source]), [
    ["https://academia.es/cursos", "web"],
    ["https://otra.es", "maps"],
  ]);
  assert.equal(hits[0].query, "academia Madrid");
  assert.deepEqual(calls.map((c) => c.url), ["https://google.serper.dev/search", "https://google.serper.dev/places"]);
  assert.equal(calls[0].body.q, "academia Madrid");
  assert.equal(calls[0].body.num, 10);
  assert.equal(calls[1].body.page, 1);
});

test("non-200 rejects with ProviderHttpError", async () => {
  await assert.rejects(searchCandidates("a", opts, { apiKey: "k", fetch: stub(500) }), ProviderHttpError);
});

test("serperPost aborts a request that hangs past its timeout", async () => {
  const { serperPost } = await import("@/lib/serper");
  const signals: (AbortSignal | null | undefined)[] = [];
  const hanging = ((_url: string, init: RequestInit) => {
    signals.push(init.signal);
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  }) as unknown as typeof fetch;

  // AbortSignal.timeout's timer does not keep the process alive (Node 20): hold it open while we wait.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await assert.rejects(serperPost("search", { q: "x" }, { apiKey: "k", fetch: hanging, timeoutMs: 20 }), (e: Error) => e.name === "TimeoutError");
  } finally {
    clearInterval(keepAlive);
  }
  // The default applies a signal too; null leaves the request without one.
  const ok = ((_url: string, init: RequestInit) => {
    signals.push(init.signal);
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  await serperPost("search", { q: "x" }, { apiKey: "k", fetch: ok });
  await serperPost("search", { q: "x" }, { apiKey: "k", fetch: ok, timeoutMs: null });
  assert.ok(signals[1] instanceof AbortSignal);
  assert.equal(signals[2], undefined);
});

test("search hits drop tracking parameters (srsltid, utm_*, gclid, fbclid) and keep the rest of the URL", async () => {
  const { stripTrackingParams } = await import("@/lib/prospects/search");
  assert.equal(stripTrackingParams("https://academia-geopol.es/?srsltid=AY6E962"), "https://academia-geopol.es/");
  assert.equal(stripTrackingParams("https://a.es/cursos?utm_source=g&id=4&gclid=x#top"), "https://a.es/cursos?id=4#top");
  assert.equal(stripTrackingParams("https://a.es/?fbclid=1&utm_medium=x"), "https://a.es/");
  assert.equal(stripTrackingParams("not a url"), "not a url");
});
