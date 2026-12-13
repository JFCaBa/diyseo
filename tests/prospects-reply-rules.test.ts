import test from "node:test";
import assert from "node:assert/strict";
import {
  newMessageId,
  parseMessageIdList,
  isAutoReply,
  replyBodyText,
  snippetOf,
} from "../lib/prospects/reply-rules";

test("newMessageId uses the lowercased domain", () => {
  assert.equal(newMessageId("Hola@Example.COM", "abc"), "<abc@example.com>");
  assert.throws(() => newMessageId("nodomain", "x"));
});

test("parseMessageIdList extracts, lowercases and dedupes", () => {
  assert.deepEqual(parseMessageIdList("<A@x.com> <b@y.com>\r\n <a@x.com>"), ["<a@x.com>", "<b@y.com>"]);
  assert.deepEqual(parseMessageIdList(null), []);
  assert.deepEqual(parseMessageIdList(["<a@x.com>", "<A@x.com> <c@z.com>"]), ["<a@x.com>", "<c@z.com>"]);
});

test("isAutoReply", () => {
  assert.equal(isAutoReply(new Map([["auto-submitted", "auto-replied"]])), true);
  assert.equal(isAutoReply(new Map([["auto-submitted", "no"]])), false);
  assert.equal(isAutoReply(new Map([["precedence", "Bulk"]])), true);
  assert.equal(isAutoReply(new Map([["x-autoreply", "yes"]])), true);
  assert.equal(isAutoReply(new Map()), false);
});

test("replyBodyText strips quotes and signatures", () => {
  assert.equal(
    replyBodyText("Sí, me interesa.\n\nEl lun, 8 dic 2026 a las 10:00, Ana <a@x.com> escribió:\n> Hola"),
    "Sí, me interesa.",
  );
  assert.equal(replyBodyText("Gracias\n-- \nAna\nDirectora"), "Gracias");
  assert.equal(replyBodyText("Ok\n-----Original Message-----\nfoo"), "Ok");
  assert.equal(replyBodyText("Ok\n> quoted\nmore"), "Ok\nmore");
  assert.equal(replyBodyText("Oui\nLe 8 déc. 2026, Ana a écrit :\n> x"), "Oui");
  assert.equal(replyBodyText("Sim\nDe: Ana\nEnviado: ontem\nfoo"), "Sim");
  assert.equal(replyBodyText("Hello\nFrom: me\nthing\nother"), "Hello\nFrom: me\nthing\nother");
});

test("snippetOf is bounded", () => {
  assert.ok(snippetOf("a ".repeat(400)).length <= 300);
  assert.equal(snippetOf("  a \n b  "), "a b");
});

test("replyBodyText cuts Outlook headers in es, pt and fr", () => {
  assert.equal(replyBodyText("Vale\nDe: Ana <a@example.com>\nEnviado el: lunes, 8 de diciembre\nPara: yo\nfoo"), "Vale");
  assert.equal(replyBodyText("Ok\nDe: Ana <a@example.com>\nEnviada em: segunda-feira, 8 de dezembro\nPara: eu\nfoo"), "Ok");
  assert.equal(replyBodyText("Bien\nDe : Ana <a@example.com>\nEnvoyé : lundi 8 décembre\nÀ : moi\nfoo"), "Bien");
});

test("replyBodyText cuts one-line and wrapped English quote headers", () => {
  assert.equal(replyBodyText("Yes\nOn Mon, 8 Dec 2026 at 10:00, Ana <a@example.com> wrote:\n> hi"), "Yes");
  assert.equal(replyBodyText("Yes\nOn Mon, 8 Dec 2026 at 10:00, Ana <a@example.com>\nwrote:\n> hi"), "Yes");
  assert.equal(replyBodyText("Sí\nEl lun, 8 dic 2026 a las 10:00, Ana <a@example.com>\nescribió:\n> hi"), "Sí");
  assert.equal(replyBodyText("Oui\nLe lun. 8 déc. 2026 à 10:00, Ana <a@example.com>\na écrit :\n> hi"), "Oui");
});
