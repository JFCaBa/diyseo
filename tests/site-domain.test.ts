import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOMAIN_REQUIRED_MESSAGE,
  DomainRequiredError,
  PLACEHOLDER_DOMAIN_MESSAGE,
  assertRealDomain,
  domainChangeResets,
  isPlaceholderDomain,
  withRealDomain
} from "@/lib/site-domain";
import { CreateSiteSchema, UpdateSiteSchema } from "@/lib/validations";

test("isPlaceholderDomain flags the example domains and non-public hosts", () => {
  for (const value of [
    "https://example.com",
    "https://www.example.com/",
    "HTTPS://EXAMPLE.ORG",
    "example.net",
    "https://example.net",
    "http://localhost:3000",
    "https://192.168.1.1",
    "",
    null,
    undefined,
    "not a url",
    "https://fisioruzafa.example.com",
    "https://www.www.example.com",
    "https://example.com."
  ]) {
    assert.equal(isPlaceholderDomain(value), true, String(value));
  }
});

test("isPlaceholderDomain accepts real domains", () => {
  for (const value of ["https://planificaprisiones.es", "https://serfuncionario.com/", "https://example.com.es", "https://myexample.com"]) {
    assert.equal(isPlaceholderDomain(value), false, value);
  }
});

test("domainChangeResets keeps everything when only case or trailing slash change", () => {
  assert.deepEqual(domainChangeResets("https://x.com", "https://X.com/"), {});
});

test("domainChangeResets clears only the proxy check when www is added", () => {
  assert.deepEqual(domainChangeResets("https://x.com", "https://www.x.com"), { proxyVerifiedAt: null });
});

test("domainChangeResets clears proxy and Search Console when the host changes", () => {
  assert.deepEqual(domainChangeResets("https://example.com", "https://planificaprisiones.es"), {
    proxyVerifiedAt: null,
    searchConsolePropertyUrl: null,
    searchConsoleConnectedAt: null
  });
});

test("UpdateSiteSchema accepts a real domain", () => {
  assert.equal(UpdateSiteSchema.safeParse({ name: "Planifica Prisiones", domain: "https://planificaprisiones.es" }).success, true);
});

test("UpdateSiteSchema rejects the example domain", () => {
  const result = UpdateSiteSchema.safeParse({ name: "Planifica Prisiones", domain: "https://example.com" });
  assert.equal(result.success, false);
  assert.equal(result.error?.issues[0]?.message, PLACEHOLDER_DOMAIN_MESSAGE);
});

test("UpdateSiteSchema requires a full URL", () => {
  const result = UpdateSiteSchema.safeParse({ name: "Planifica Prisiones", domain: "planificaprisiones.es" });
  assert.equal(result.error?.issues[0]?.message, "Must be a valid URL (e.g., https://yourdomain.com)");
});

test("CreateSiteSchema rejects the example domain", () => {
  const result = CreateSiteSchema.safeParse({ name: "My Site", domain: "https://example.com", contentLanguage: "en" });
  assert.equal(result.error?.issues[0]?.message, PLACEHOLDER_DOMAIN_MESSAGE);
});

test("assertRealDomain throws DomainRequiredError on the example domain", () => {
  assert.throws(() => assertRealDomain("https://example.com"), (error: unknown) => {
    return error instanceof DomainRequiredError && error.message === DOMAIN_REQUIRED_MESSAGE;
  });
  assert.doesNotThrow(() => assertRealDomain("https://planificaprisiones.es"));
});

test("withRealDomain drops placeholder sites", () => {
  const sites = withRealDomain([
    { id: "a", domain: "https://example.com" },
    { id: "b", domain: "https://x.es" }
  ]);
  assert.deepEqual(sites.map((site) => site.id), ["b"]);
});

test("the domain must be an http(s) URL", () => {
  for (const domain of ["ftp://x.com", "mailto:a@b.com", "javascript://x.com/%0aalert(1)", "x.com:443"]) {
    const result = UpdateSiteSchema.safeParse({ name: "Site", domain });
    assert.equal(result.success, false, domain);
    assert.equal(result.error?.issues[0]?.message, "Must be a valid URL (e.g., https://yourdomain.com)", domain);
  }
  assert.equal(isPlaceholderDomain("ftp://x.com"), true);
});

test("a URL-prefix Search Console property is cleared when www is added", () => {
  assert.deepEqual(domainChangeResets("https://x.com", "https://www.x.com", "https://x.com/"), {
    proxyVerifiedAt: null,
    searchConsolePropertyUrl: null,
    searchConsoleConnectedAt: null
  });
  assert.deepEqual(domainChangeResets("https://x.com", "https://www.x.com", "sc-domain:x.com"), { proxyVerifiedAt: null });
});

test("domains with credentials are not public hosts", () => {
  assert.equal(isPlaceholderDomain("mailto:a@b.com"), true);
  assert.equal(isPlaceholderDomain("https://user:pass@b.com"), true);
});
