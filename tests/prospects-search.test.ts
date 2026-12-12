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
