import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { NextRequest } from "next/server";

import { getBlogStrings } from "@/lib/public-blog-i18n";
import { handleUnsubscribeGet, handleUnsubscribePost } from "@/lib/prospects/unsubscribe";
import { middleware } from "../middleware";

function recorder(result: "done" | "not_found" | Error) {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      addUnsubscribe: async (token: string) => {
        calls.push(token);
        if (result instanceof Error) throw result;
        return result;
      }
    }
  };
}

test("POST with a valid token unsubscribes and answers 200", async () => {
  const { calls, deps } = recorder("done");
  const res = await handleUnsubscribePost("tok_ABC-123", deps);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, ["tok_ABC-123"]);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("POST with an unknown token also answers 200 (no enumeration)", async () => {
  const { calls, deps } = recorder("not_found");
  const res = await handleUnsubscribePost("unknown", deps);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, ["unknown"]);
});

test("POST with a malformed token answers 200 without touching the database", async () => {
  const { calls, deps } = recorder("done");
  assert.equal((await handleUnsubscribePost("bad token!", deps)).status, 200);
  assert.equal((await handleUnsubscribePost("x".repeat(200), deps)).status, 200);
  assert.deepEqual(calls, []);
});

test("POST answers 500 when the write fails, so the page can offer a retry", async () => {
  const { deps } = recorder(new Error("db down"));
  const logged: string[] = [];
  const res = await handleUnsubscribePost("tok", { ...deps, logError: (event) => logged.push(event) });
  assert.equal(res.status, 500);
  assert.deepEqual(logged, ["prospect_unsubscribe_failed"]);
});

test("GET on the one-click endpoint answers 405 and writes nothing", async () => {
  const res = handleUnsubscribeGet();
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("allow"), "POST");

  const route = await import("../app/api/public/unsubscribe/[token]/route");
  const routeRes = await route.GET();
  assert.equal(routeRes.status, 405);
  assert.equal(typeof route.POST, "function");
  const source = readFileSync("app/api/public/unsubscribe/[token]/route.ts", "utf8");
  // GET must not reach the write path.
  assert.match(source, /export function GET\(\)\s*{\s*return handleUnsubscribeGet\(\);\s*}/);
});

test("the /u/[token] page only reads: no unsubscribe call and no Prisma write", () => {
  const source = readFileSync("app/u/[token]/page.tsx", "utf8");
  assert.doesNotMatch(source, /addUnsubscribe|handleUnsubscribePost/);
  assert.doesNotMatch(source, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany|\$transaction|\$executeRaw)\s*\(/);
  assert.match(source, /findUnique\(/);
  const button = readFileSync("app/u/[token]/unsubscribe-button.tsx", "utf8");
  assert.match(button, /method: "POST"/);
  assert.match(button, /\/api\/public\/unsubscribe\//);
});

test("middleware treats /u/<token> as public", () => {
  const res = middleware(new NextRequest("http://x/u/abc"));
  assert.equal(res.headers.get("x-middleware-next"), "1");
  assert.equal(res.headers.get("location"), null);
});

test("unsubscribe page copy exists in every blog locale and names nothing but 'this sender'", () => {
  const en = getBlogStrings("en");
  assert.equal(en.unsubscribeDone, "Done. You won't receive more emails from this sender.");
  for (const locale of ["en", "es", "pt", "fr"] as const) {
    const s = getBlogStrings(locale);
    for (const key of ["unsubscribeTitle", "unsubscribeIntro", "unsubscribeButton", "unsubscribeWorking", "unsubscribeDone", "unsubscribeError"] as const) {
      assert.ok(s[key].length > 0, `${locale}.${key}`);
    }
  }
});

test("the /u/[token] page language follows the prospecting profile, then the Brand DNA", async () => {
  const { unsubscribePageLocale } = await import("@/lib/prospects/unsubscribe");
  assert.equal(unsubscribePageLocale({ prospectProfile: { language: "fr" }, brandProfile: { contentLanguage: "es" } }), "fr");
  assert.equal(unsubscribePageLocale({ prospectProfile: { language: "" }, brandProfile: { contentLanguage: "pt-BR" } }), "pt");
  assert.equal(unsubscribePageLocale({ prospectProfile: null, brandProfile: { contentLanguage: "es" } }), "es");
  assert.equal(unsubscribePageLocale(null), "en");
  assert.match(readFileSync("app/u/[token]/page.tsx", "utf8"), /unsubscribePageLocale\(prospect\?\.siteProject\)/);
});
