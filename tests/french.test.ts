import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { NextRequest } from "next/server";

import { checkoutCurrency } from "../lib/billing-currency";
import { intlLocale, isUiLocale, resolveUiLocale, uiLocaleCookie } from "../lib/i18n/locale";
import { en } from "../lib/i18n/messages/en";
import { es } from "../lib/i18n/messages/es";
import { fr } from "../lib/i18n/messages/fr";
import { pt } from "../lib/i18n/messages/pt";
import { createT, formatDateMedium, formatPlanPrice } from "../lib/i18n/translate";
import { LANDING_COPY, LANDING_CURRENCY, LANDING_PATH } from "../lib/landing/copy";
import { blogHtmlLang, blogOgLocale, formatBlogDate, getBlogStrings } from "../lib/public-blog-i18n";
import { middleware } from "../middleware";

function flatten(value: unknown, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof child === "string") out.set(path, child);
    else for (const [k, v] of flatten(child, path)) out.set(k, v);
  }
  return out;
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("fr is a UI locale: cookie, Accept-Language (fr-FR, fr-CA) and Intl", () => {
  assert.equal(isUiLocale("fr"), true);
  assert.equal(resolveUiLocale({ cookie: "fr", acceptLanguage: "en" }), "fr");
  assert.equal(resolveUiLocale({ acceptLanguage: "fr-FR,fr;q=0.9,en;q=0.8" }), "fr");
  assert.equal(resolveUiLocale({ acceptLanguage: "fr-CA" }), "fr");
  assert.equal(resolveUiLocale({ acceptLanguage: "de,it" }), "en");
  assert.equal(uiLocaleCookie("fr", true)?.value, "fr");
  assert.equal(intlLocale("fr"), "fr-FR");
});

test("the French catalog has every English key, with the same placeholders", () => {
  const source = flatten(en);
  const target = flatten(fr);
  assert.deepEqual([...target.keys()].sort(), [...source.keys()].sort());
  for (const [key, text] of source) {
    assert.deepEqual(placeholders(target.get(key)!), placeholders(text), key);
  }
});

// "ton" is left out: it is also the noun "tone".
test("the French catalog uses vous, never tu", () => {
  for (const [key, text] of flatten(fr)) {
    assert.doesNotMatch(text, /(?<!\p{L})(tu|tes|toi|ta|tiens?|tienne)(?!\p{L})/iu, key);
  }
});

test("the switcher names French in every language, and fr text is French", () => {
  for (const messages of [en, es, pt, fr]) assert.equal(messages.localeSwitcher.fr, "Français");
  assert.notEqual(createT("fr")("nav.settings"), createT("en")("nav.settings"));
});

test("French dates and prices use fr-FR, billed in euros by default", () => {
  assert.equal(formatDateMedium(new Date("2026-11-25T12:00:00Z"), "fr"), new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" }).format(new Date("2026-11-25T12:00:00Z")));
  assert.equal(formatPlanPrice(29, "eur", "fr").replace(/\s/g, " "), "29 €");
  assert.equal(checkoutCurrency({ customerCurrency: null, locale: "fr" }), "eur");
  assert.equal(checkoutCurrency({ customerCurrency: "gbp", locale: "fr" }), "gbp");
});

test("/fr landing: French copy with the same shape, euros, public with page language fr", () => {
  const shape = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(shape) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)])) : typeof value;
  assert.deepEqual(shape(LANDING_COPY.fr), shape(LANDING_COPY.en));
  assert.equal(LANDING_PATH.fr, "/fr");
  assert.equal(LANDING_CURRENCY.fr, "eur");

  const res = middleware(new NextRequest("http://x/fr", { headers: { "x-diyseo-page-locale": "en" } }));
  assert.equal(res.headers.get("x-middleware-next"), "1");
  assert.equal(res.headers.get("x-middleware-request-x-diyseo-page-locale"), "fr");
});

test("public blog chrome in French", () => {
  const strings = getBlogStrings("fr");
  assert.deepEqual(Object.keys(strings).sort(), Object.keys(getBlogStrings("en")).sort());
  assert.equal(formatBlogDate("2026-11-23T12:00:00Z", "fr"), "23 novembre 2026");
  assert.equal(blogHtmlLang("fr"), "fr");
  assert.equal(blogOgLocale("fr"), "fr_FR");
  assert.ok(!strings.indexIntro("X").includes("DIYSEO"));
});

test("embed.js has French strings for every English key", () => {
  const source = readFileSync("public/embed.js", "utf8");
  const block = /var STRINGS = (\{[\s\S]*?\n  \});/.exec(source);
  assert.ok(block);
  const STRINGS = new Function(`return ${block[1]};`)() as Record<string, Record<string, string>>;
  assert.deepEqual(Object.keys(STRINGS.fr).sort(), Object.keys(STRINGS.en).sort());
  assert.match(source, /"fr-FR"/);
});
