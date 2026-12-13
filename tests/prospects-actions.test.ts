import assert from "node:assert/strict";
import { test } from "node:test";

import { CSV_MAX_ROWS } from "@/lib/prospects/rules";
import { parseProspectCsv } from "@/lib/prospects/csv";
import { buildOutgoingMail } from "@/lib/prospects/outgoing";
import {
  MailConnectionSchema,
  ProspectDraftSchema,
  ProspectProfileSchema,
  parseSuppressionEntry
} from "@/lib/validations";

test("parseProspectCsv reads a comma CSV with a website and a name column", () => {
  const { rows, errors } = parseProspectCsv("name,website\nAcademia X,academiax.es\nFisio Y,https://www.fisioy.com/contacto\n");
  assert.equal(errors, 0);
  assert.deepEqual(rows, [
    { website: "https://academiax.es/", name: "Academia X" },
    { website: "https://www.fisioy.com/contacto", name: "Fisio Y" }
  ]);
});

test("parseProspectCsv detects ; separators, strips a BOM and ignores header case", () => {
  const { rows, errors } = parseProspectCsv("﻿Website;Name\r\nacademiax.es;Academia X\r\n");
  assert.equal(errors, 0);
  assert.deepEqual(rows, [{ website: "https://academiax.es/", name: "Academia X" }]);
});

test("parseProspectCsv handles quoted fields with separators, escaped quotes and newlines", () => {
  const csv = 'website,name\n"academiax.es","Academia ""X"", Valencia"\n"fisioy.com","Fisio\nY"\n';
  const { rows, errors } = parseProspectCsv(csv);
  assert.equal(errors, 0);
  assert.deepEqual(rows, [
    { website: "https://academiax.es/", name: 'Academia "X", Valencia' },
    { website: "https://fisioy.com/", name: "Fisio\nY" }
  ]);
});

test("parseProspectCsv counts rows without a usable website as errors and skips blank lines", () => {
  const { rows, errors } = parseProspectCsv("website,name\n,No site\nnot a domain,Bad\n\nftp://x.com,Ftp\nok.es,\n");
  assert.deepEqual(rows, [{ website: "https://ok.es/" }]);
  assert.equal(errors, 3);
});

test("parseProspectCsv without a website column counts every data row as an error", () => {
  assert.deepEqual(parseProspectCsv("name,url\nA,a.es\nB,b.es\n"), { rows: [], errors: 2 });
  assert.deepEqual(parseProspectCsv(""), { rows: [], errors: 0 });
});

test("parseProspectCsv works with only the website column", () => {
  assert.deepEqual(parseProspectCsv("website\nhttp://a.es"), { rows: [{ website: "http://a.es/" }], errors: 0 });
  assert.ok(CSV_MAX_ROWS >= 100);
});

const profile = {
  siteId: "s1",
  offer: "SEO blogs for local businesses",
  target: "Language academies",
  fitSignals: "",
  exclusionSignals: "",
  messageGuidance: "",
  locations: "Valencia\n\n Madrid \n",
  links: "https://diyseo.online/demo",
  queries: "academia de inglés",
  excludedDomains: "",
  dailyLimit: "10",
  language: "es",
  country: "ES",
  signature: "Jose, DIYSEO - diyseo.online"
};

test("ProspectProfileSchema splits lines, lowercases the country and reads checkboxes", () => {
  const parsed = ProspectProfileSchema.parse({ ...profile, enabled: "on" });
  assert.deepEqual(parsed.locations, ["Valencia", "Madrid"]);
  assert.deepEqual(parsed.links, ["https://diyseo.online/demo"]);
  assert.equal(parsed.country, "es");
  assert.equal(parsed.dailyLimit, 10);
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.acknowledge, false);
});

test("ProspectProfileSchema enforces the limits", () => {
  const bad = (extra: Record<string, unknown>) => ProspectProfileSchema.safeParse({ ...profile, ...extra }).success;
  assert.equal(bad({}), true);
  assert.equal(bad({ offer: "x".repeat(2001) }), false);
  assert.equal(bad({ dailyLimit: "31" }), false);
  assert.equal(bad({ dailyLimit: "0" }), false);
  assert.equal(bad({ language: "de" }), false);
  assert.equal(bad({ country: "esp" }), false);
  assert.equal(bad({ signature: "short" }), false);
  assert.equal(bad({ signature: "x".repeat(601) }), false);
  assert.equal(bad({ links: "http://insecure.example" }), false);
  assert.equal(bad({ links: "/relative" }), false);
  assert.equal(bad({ links: Array.from({ length: 6 }, (_, i) => `https://a${i}.es`).join("\n") }), false);
  assert.equal(bad({ locations: Array.from({ length: 21 }, (_, i) => `L${i}`).join("\n") }), false);
  assert.equal(bad({ queries: Array.from({ length: 21 }, (_, i) => `q${i}`).join("\n") }), false);
});

const connection = {
  siteId: "s1",
  host: "SMTP.Example.com",
  port: "587",
  username: "hola@example.com",
  password: "",
  fromName: "Jose",
  fromAddress: "hola@example.com",
  replyTo: ""
};

test("MailConnectionSchema accepts ports 465/587 only, an optional password and reply-to", () => {
  const parsed = MailConnectionSchema.parse(connection);
  assert.equal(parsed.host, "smtp.example.com");
  assert.equal(parsed.port, 587);
  assert.equal(parsed.password, "");
  assert.equal(parsed.replyTo, null);
  assert.equal(MailConnectionSchema.safeParse({ ...connection, port: "25" }).success, false);
  assert.equal(MailConnectionSchema.safeParse({ ...connection, port: "465" }).success, true);
  assert.equal(MailConnectionSchema.safeParse({ ...connection, host: "localhost" }).success, false);
  assert.equal(MailConnectionSchema.safeParse({ ...connection, fromAddress: "nope" }).success, false);
  assert.equal(MailConnectionSchema.safeParse({ ...connection, replyTo: "nope" }).success, false);
  assert.equal(MailConnectionSchema.parse({ ...connection, replyTo: "r@example.com" }).replyTo, "r@example.com");
});

test("ProspectDraftSchema refuses deceptive or long subjects and long bodies", () => {
  const draft = { siteId: "s1", prospectId: "p1", subject: "Una idea para vuestro blog", body: "Hola, he visto vuestra web." };
  assert.equal(ProspectDraftSchema.safeParse(draft).success, true);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, subject: "Re: vuestro blog" }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, subject: "FWD: x" }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, subject: "x".repeat(121) }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, body: "x".repeat(1201) }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, body: "palabra ".repeat(121) }).success, false);
});

test("parseSuppressionEntry accepts emails and domains, normalised", () => {
  assert.deepEqual(parseSuppressionEntry(" Info@Example.com "), { value: "info@example.com", kind: "EMAIL" });
  assert.deepEqual(parseSuppressionEntry("https://www.example.co.uk/x"), { value: "example.co.uk", kind: "DOMAIN" });
  assert.equal(parseSuppressionEntry("not a thing"), null);
  assert.equal(parseSuppressionEntry(""), null);
});

test("buildOutgoingMail appends the signature and footer link, and sets the one-click headers", () => {
  const mail = buildOutgoingMail(
    { email: "info@academiax.es", subject: "Una idea", body: "Hola, he visto vuestra web.", unsubscribeToken: "tok_123" },
    { signature: "Jose\nDIYSEO" },
    "https://app.diyseo.online",
    "es"
  );
  assert.equal(mail.to, "info@academiax.es");
  assert.equal(mail.subject, "Una idea");
  assert.ok(mail.text.startsWith("Hola, he visto vuestra web.\n\nJose\nDIYSEO\n\n-- \n"));
  assert.ok(mail.text.endsWith("https://app.diyseo.online/u/tok_123"));
  assert.ok(mail.text.includes("¿No quieres recibir más?"));
  assert.deepEqual(mail.headers, {
    "List-Unsubscribe": "<https://app.diyseo.online/api/public/unsubscribe/tok_123>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
  });
});

test("every static message lib/prospect-actions.ts returns is in the errors catalog", async () => {
  const { readFileSync } = await import("node:fs");
  const { en } = await import("@/lib/i18n/messages/en");
  const source = readFileSync("lib/prospect-actions.ts", "utf8");
  const constants = [...source.matchAll(/^const [A-Z_]+ = "([^"]+)";/gm)].map((match) => match[1]);
  const refusals = [...source.matchAll(/^  [a-z_]+: "([^"]+)",?$/gm)].map((match) => match[1]);
  const inline = [...source.matchAll(/fail\("([^"]+)"\)/g)].map((match) => match[1]);
  const messages = [...constants, ...refusals, ...inline];
  assert.ok(messages.length >= 25);
  const catalog = new Set<string>(Object.values(en.errors));
  assert.deepEqual(messages.filter((message) => !catalog.has(message)), []);
});
