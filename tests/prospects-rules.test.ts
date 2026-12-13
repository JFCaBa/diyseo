import assert from "node:assert/strict";
import test from "node:test";
import { DRAFT_MAX_CHARS, DRAFT_MAX_WORDS, bodyHash, effectiveProspectStatus, passesFit } from "../lib/prospects/rules";
import { composeEmail, footerLang, unsubscribeHeaders } from "../lib/prospects/footer";

test("bodyHash ignores case, punctuation and spacing", () => {
  assert.equal(bodyHash("Hola,  Ana!"), bodyHash("hola ana"));
  assert.notEqual(bodyHash("hola ana"), bodyHash("hola luis"));
  assert.notEqual(bodyHash("see a.com/x"), bodyHash("see b.com/x"));
});

test("effectiveProspectStatus turns old SENDING into UNKNOWN", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  assert.equal(effectiveProspectStatus({ status: "SENDING", updatedAt: new Date(now.getTime() - 6 * 60_000) }, now), "UNKNOWN");
  assert.equal(effectiveProspectStatus({ status: "SENDING", updatedAt: new Date(now.getTime() - 4 * 60_000) }, now), "SENDING");
  assert.equal(effectiveProspectStatus({ status: "SENT", updatedAt: new Date(0) }, now), "SENT");
});

test("passesFit", () => {
  assert.equal(passesFit({ fit: 60, excluded: [] }), true);
  assert.equal(passesFit({ fit: 59, excluded: [] }), false);
  assert.equal(passesFit({ fit: 90, excluded: ["big group"] }), false);
});

test("footerLang resolves like the blog", () => {
  assert.equal(footerLang("Español"), "es");
  assert.equal(footerLang("pt-BR"), "pt");
  assert.equal(footerLang("fr-CA"), "fr");
  assert.equal(footerLang(null), "en");
});

test("composeEmail appends signature and localized footer", () => {
  const url = "https://x.test/u/abc";
  const out = composeEmail({ body: "Hola", signature: "Ana", unsubscribeUrl: url, lang: "es" });
  assert.ok(out.includes("\n\nAna\n\n-- \n"));
  assert.ok(out.endsWith(`Recibes este correo porque tu dirección aparece publicada en tu web. ¿No quieres recibir más? ${url}`));
  assert.ok(composeEmail({ body: "b", signature: "s", unsubscribeUrl: url, lang: "fr" }).includes("recevoir ? "));
  assert.ok(composeEmail({ body: "b", signature: "s", unsubscribeUrl: url, lang: "en" }).endsWith(`Don't want more emails? ${url}`));
  assert.ok(composeEmail({ body: "b", signature: "s", unsubscribeUrl: url, lang: "pt" }).endsWith(`Não queres receber mais? ${url}`));
});

test("unsubscribeHeaders", () => {
  assert.deepEqual(unsubscribeHeaders("https://x.test/p"), {
    "List-Unsubscribe": "<https://x.test/p>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
  });
});

test("draft limits: 170 words and 1600 characters", () => {
  assert.equal(DRAFT_MAX_WORDS, 170);
  assert.equal(DRAFT_MAX_CHARS, 1600);
});
