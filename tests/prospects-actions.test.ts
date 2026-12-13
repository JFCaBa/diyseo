import assert from "node:assert/strict";
import { test } from "node:test";

import { CSV_MAX_ROWS } from "@/lib/prospects/rules";
import { parseProspectCsv } from "@/lib/prospects/csv";
import { imapSettingsChanged } from "@/lib/prospects/imap";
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

test("MailConnectionSchema reads the IMAP fields: checkboxes, empty means inherit", () => {
  const off = MailConnectionSchema.parse(connection);
  assert.equal(off.imapEnabled, false);
  assert.equal(off.imapHost, null);
  assert.equal(off.imapUsername, null);
  assert.equal(off.imapPassword, "");
  assert.equal(off.imapUseSmtpPassword, false);

  const on = MailConnectionSchema.parse({
    ...connection,
    imapEnabled: "on",
    imapHost: " IMAP.Example.com ",
    imapUsername: " lee@example.com ",
    imapPassword: " pa ss ",
    imapUseSmtpPassword: "on"
  });
  assert.equal(on.imapEnabled, true);
  assert.equal(on.imapHost, "imap.example.com");
  assert.equal(on.imapUsername, "lee@example.com");
  assert.equal(on.imapPassword, " pa ss ");
  assert.equal(on.imapUseSmtpPassword, true);

  assert.equal(MailConnectionSchema.safeParse({ ...connection, imapHost: "localhost" }).success, false);
  assert.equal(MailConnectionSchema.safeParse({ ...connection, imapHost: "10.0.0.1" }).success, false);
  assert.equal(MailConnectionSchema.safeParse({ ...connection, imapUsername: "x".repeat(255) }).success, false);
  assert.equal(MailConnectionSchema.safeParse({ ...connection, imapPassword: "x".repeat(501) }).success, false);
});

const imapSaved = {
  host: "smtp.example.com",
  username: "hola@example.com",
  passwordEncrypted: "enc-smtp",
  imapHost: null,
  imapUsername: null,
  imapPasswordEncrypted: null
};

test("imapSettingsChanged: the same values are unchanged", () => {
  assert.equal(imapSettingsChanged(imapSaved, { ...imapSaved }), false);
  // A change that does not alter the effective value (SMTP host change while IMAP has its own host).
  const ownHost = { ...imapSaved, imapHost: "imap.example.com" };
  assert.equal(imapSettingsChanged(ownHost, { ...ownHost, host: "smtp2.example.com" }), false);
});

test("imapSettingsChanged: a new SMTP password counts while the IMAP password is inherited", () => {
  assert.equal(imapSettingsChanged(imapSaved, { ...imapSaved, passwordEncrypted: "enc-smtp-2" }), true);
  const own = { ...imapSaved, imapPasswordEncrypted: "enc-imap" };
  assert.equal(imapSettingsChanged(own, { ...own, passwordEncrypted: "enc-smtp-2" }), false);
});

test("imapSettingsChanged: a host or username change counts, inherited or own", () => {
  assert.equal(imapSettingsChanged(imapSaved, { ...imapSaved, host: "smtp2.example.com" }), true);
  assert.equal(imapSettingsChanged(imapSaved, { ...imapSaved, imapHost: "imap.example.com" }), true);
  assert.equal(imapSettingsChanged(imapSaved, { ...imapSaved, username: "otro@example.com" }), true);
  assert.equal(imapSettingsChanged(imapSaved, { ...imapSaved, imapUsername: "lee@example.com" }), true);
  // Setting the IMAP host to the SMTP host explicitly is the same effective host.
  assert.equal(imapSettingsChanged(imapSaved, { ...imapSaved, imapHost: "smtp.example.com" }), false);
});

test("imapSettingsChanged: going back to the SMTP password counts", () => {
  const own = { ...imapSaved, imapPasswordEncrypted: "enc-imap" };
  assert.equal(imapSettingsChanged(own, { ...own, imapPasswordEncrypted: null }), true);
  assert.equal(imapSettingsChanged(imapSaved, { ...imapSaved, imapPasswordEncrypted: "enc-imap" }), true);
});

test("imapSettingsChanged: a first save counts", () => {
  assert.equal(imapSettingsChanged(null, imapSaved), true);
});

test("ProspectDraftSchema refuses deceptive or long subjects and long bodies", () => {
  const draft = { siteId: "s1", prospectId: "p1", subject: "Una idea para vuestro blog", body: "Hola, he visto vuestra web." };
  assert.equal(ProspectDraftSchema.safeParse(draft).success, true);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, subject: "Re: vuestro blog" }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, subject: "FWD: x" }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, subject: "Una idea\r\nBcc: x@evil.test" }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, subject: "Una idea\npara ti" }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, subject: "Una idea para ti\n" }).data?.subject, "Una idea para ti");
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, subject: "x".repeat(121) }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, body: "x".repeat(1600) }).success, true);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, body: "x".repeat(1601) }).success, false);
  assert.equal(ProspectDraftSchema.safeParse({ ...draft, body: "palabra ".repeat(150) }).success, true);
  const tooMany = ProspectDraftSchema.safeParse({ ...draft, body: "palabra ".repeat(171) });
  assert.equal(tooMany.success, false);
  assert.deepEqual(tooMany.error?.issues.map((issue) => issue.message), ["The message can have at most 170 words."]);
});

test("the draft card counts words against DRAFT_MAX_WORDS and caps the message at DRAFT_MAX_CHARS", async () => {
  const { readFileSync } = await import("node:fs");
  const card = readFileSync("components/prospect-card.tsx", "utf8");
  assert.match(card, /words > DRAFT_MAX_WORDS/);
  assert.match(card, /max: DRAFT_MAX_WORDS/);
  assert.match(card, /maxLength=\{DRAFT_MAX_CHARS\}/);
  assert.doesNotMatch(card, /words > 120/);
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
    "es",
    "<m1@example.com>"
  );
  assert.equal(mail.messageId, "<m1@example.com>");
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

// The actions need a signed-in session, so these check their structure in the source (like the catalog test above).
async function actionSource(name: string) {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("lib/prospect-actions.ts", "utf8");
  const start = source.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, name);
  const end = source.indexOf("\nexport ", start + 1);
  return source.slice(start, end < 0 ? undefined : end);
}

test("importProspectsCsvAction is owner-only", async () => {
  const body = await actionSource("importProspectsCsvAction");
  assert.match(body, /await ownerOrNull\(\);\n\s+if \(!owner\) return fail\(OWNER_ONLY\);/);
  assert.doesNotMatch(body, /memberOrNull/);
});

test("regenerateProspectDraftAction reserves a scoring before the AI call and maps a refusal", async () => {
  const body = await actionSource("regenerateProspectDraftAction");
  const reserve = body.indexOf("await reserveScoring(");
  assert.ok(reserve > 0);
  assert.ok(reserve < body.indexOf(".assessProspect("));
  assert.match(body, /if \(!reserved\) return fail\(SCORING_LIMIT\);/);
});

test("regenerateProspectDraftAction allows one rewrite per prospect per UTC day, checked before the visit", async () => {
  const body = await actionSource("regenerateProspectDraftAction");
  const check = body.indexOf("if (prospect.rewrittenAt && prospect.rewrittenAt >= utcDayStart(now)) return fail(REWRITE_ONCE_PER_DAY);");
  assert.ok(check > 0);
  assert.ok(check < body.indexOf("await visitCandidate("));
  assert.ok(check < body.indexOf(".assessProspect("));
  assert.match(body, /rewrite: true/);
  assert.doesNotMatch(body, /scoredAt:/);
});

test("regenerateProspectDraftAction gives the day's rewrite back on every exit that does not store the draft", async () => {
  const body = await actionSource("regenerateProspectDraftAction");
  assert.match(body, /ProspectRewriteSchema\.safeParse\(/);
  assert.doesNotMatch(body, /ProspectIdSchema/);
  const reserve = body.indexOf("await reserveScoring(");
  const tryAt = body.indexOf("try {", reserve);
  assert.ok(reserve > 0 && tryAt > reserve);
  // The AI failure and the same-draft exits sit inside the try whose finally releases the rewrite.
  const guarded = body.slice(tryAt);
  assert.ok(guarded.indexOf("return fail(REWRITE_FAILED);") > 0);
  assert.ok(guarded.indexOf("return fail(SAME_DRAFT);") > 0);
  assert.match(
    guarded,
    /\} finally \{\s*if \(!saved\) await releaseRewrite\(prospectId, now, reserved\.previousRewrittenAt\);\s*\}/
  );
  assert.ok(guarded.indexOf("return fail(SAME_DRAFT);") < guarded.indexOf("} finally {"));
  assert.ok(guarded.indexOf("return fail(REWRITE_FAILED);") < guarded.indexOf("} finally {"));
  // saved is set only right after the draft was stored.
  assert.match(body, /if \(count === 0\) return fail\(DRAFT_NOT_EDITABLE\);\s*saved = true;/);
});

test("regenerateProspectDraftAction rewrites with a chosen active angle, or the prospect's current one", async () => {
  const body = await actionSource("regenerateProspectDraftAction");
  assert.match(body, /archivedAt: null/);
  assert.match(body, /return fail\(UNKNOWN_ANGLE\);/);
  assert.match(body, /siteProject: \{ workspaceId: member\.workspaceId \}/);
  assert.match(body, /buildAssessmentContext\([\s\S]*?, angle\)/);
  assert.match(body, /data: \{ subject: assessment\.subject, body: assessment\.body, \.\.\.\(prospect\.sentAt \? \{\} : \{ angleId: angle\?\.id \?\? null \}\) \}/);
});

test("AI failures in the prospect actions log only the error name and code", async () => {
  for (const name of ["suggestProspectProfileAction", "regenerateProspectDraftAction"]) {
    const body = await actionSource(name);
    assert.doesNotMatch(body, /error\.message/, name);
    assert.match(body, /console\.error\("prospect_\w+_failed", errorLogFields\(error\)\);/, name);
  }
});

test("sendProspectAction: a mail that cannot be built finishes the claim as not sent", async () => {
  const body = await actionSource("sendProspectAction");
  const build = body.slice(body.indexOf("buildOutgoingMail("));
  const guarded = build.slice(0, build.indexOf("await sendMail("));
  assert.match(body, /try \{\n[\s\S]*?newMessageId\([\s\S]*?mail = buildOutgoingMail\(/);
  assert.match(guarded, /catch \{[\s\S]*await finishProspectSend\(mine, \{ sent: false, error: RETRY \}\);[\s\S]*return fail\(RETRY\);/);
});

test("testMailConnectionAction reports settings that changed during the test instead of success", async () => {
  const body = await actionSource("testMailConnectionAction");
  assert.match(body, /const \{ count \} = await prisma\.siteMailConnection\.updateMany\(/);
  assert.match(body, /if \(count === 0\) return fail\(MAIL_SETTINGS_CHANGED\);/);
});

test("the plan check guards drafting and sending, but not what must keep working after a downgrade", async () => {
  const planCheck = /if \(!\(await prospectingIncluded\((member|owner)\.workspaceId\)\)\) return fail\(PLAN_REQUIRED\);/;
  for (const name of [
    "sendProspectAction",
    "markProspectSentManuallyAction",
    "reopenProspectAction",
    "saveProspectDraftAction",
    "saveMailConnectionAction",
    "testMailConnectionAction",
    "regenerateProspectDraftAction",
    "importProspectsCsvAction"
  ]) {
    assert.match(await actionSource(name), planCheck, name);
  }
  for (const name of [
    "resolveUnknownProspectAction",
    "discardProspectAction",
    "markProspectRepliedAction",
    "disconnectMailAction",
    "addSuppressionAction",
    "importSuppressionsAction"
  ]) {
    assert.doesNotMatch(await actionSource(name), /prospectingIncluded/, name);
  }
});

test("discovery and rewrites build the AI context with the same helper", async () => {
  const body = await actionSource("regenerateProspectDraftAction");
  assert.match(body, /assessProspect\(\s*buildAssessmentContext\(ctx,/);
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync("lib/prospects/discover.ts", "utf8"), /deps\.ai\.assessProspect\(\s*buildAssessmentContext\(ctx,/);
});

test("buildAssessmentContext copies the profile fields and turns pages into text", async () => {
  const { buildAssessmentContext } = await import("@/lib/prospects/discover");
  const profile = {
    offer: "o", target: "t", fitSignals: "f", exclusionSignals: "e", messageGuidance: "m", links: ["https://x.example"], language: "es",
    painPoints: "p1\np2", objection: "ob", dailyLimit: 10
  } as unknown as Parameters<typeof buildAssessmentContext>[0]["profile"];
  const ctx = buildAssessmentContext(
    { profile, brand: { siteName: "S" } as Parameters<typeof buildAssessmentContext>[0]["brand"] },
    { url: "https://c.example", pages: [{ url: "https://c.example/", html: "<p>Hola</p>" }], email: "info@c.example", emailKind: "own-domain-role" }
  );
  assert.deepEqual(ctx.profile, {
    offer: "o", target: "t", fitSignals: "f", exclusionSignals: "e", messageGuidance: "m", links: ["https://x.example"], language: "es",
    painPoints: "p1\np2", objection: "ob"
  });
  assert.equal(ctx.candidate.email, "info@c.example");
  assert.match(ctx.candidate.pagesText, /^https:\/\/c\.example\/\n.*Hola/);
});

test("profile defaults from the site: link to the real domain, signature from the sender or site name", async () => {
  const { profileSiteDefaults } = await import("@/lib/prospects/profile-defaults");
  assert.deepEqual(profileSiteDefaults({ name: "SerFuncionario", domain: "serfuncionario.com", fromName: null }), {
    links: ["https://serfuncionario.com"],
    signature: "SerFuncionario\nhttps://serfuncionario.com"
  });
  assert.deepEqual(profileSiteDefaults({ name: "Site", domain: "https://www.ejemplo.es/", fromName: "Ana · Ejemplo" }), {
    links: ["https://www.ejemplo.es"],
    signature: "Ana · Ejemplo\nhttps://www.ejemplo.es"
  });
  // A placeholder domain gives no link, and the signature keeps only the name when it is long enough.
  const placeholder = profileSiteDefaults({ name: "Mi negocio local", domain: "fisioruzafa.example.com", fromName: null });
  assert.deepEqual(placeholder, { links: [], signature: "Mi negocio local" });
  assert.deepEqual(profileSiteDefaults({ name: "Bar", domain: "demo.example.com", fromName: null }), { links: [], signature: "" });
});

test("regenerateProspectDraftAction never moves a sent prospect to another angle", async () => {
  const body = await actionSource("regenerateProspectDraftAction");
  assert.match(body, /sentAt: true/);
  assert.match(body, /const chosenAngleId = prospect\.sentAt \? undefined : angleId;/);
  assert.match(body, /\.\.\.\(prospect\.sentAt \? \{\} : \{ angleId: angle\?\.id \?\? null \}\)/);
});

test("suppressProspectReplyAction suppresses a weak STOP under the workspace lock, as MANUAL", async () => {
  const body = await actionSource("suppressProspectReplyAction");
  assert.match(body, /await memberOrNull\(\);/);
  assert.match(body, /lockWorkspace\(tx, member\.workspaceId\)/);
  assert.match(body, /suppressReplyStop\(tx, [^)]*"MANUAL"\)/);
  assert.match(body, /replyClass: "STOP"/);
  assert.match(body, /replyMatch: "WEAK"/);
  assert.match(body, /siteProjectId: siteId/);
  assert.match(body, /workspaceId: member\.workspaceId/);
});

test("setProspectReplyClassAction is a member action over setReplyClass", async () => {
  const body = await actionSource("setProspectReplyClassAction");
  assert.match(body, /await memberOrNull\(\);/);
  assert.match(body, /setReplyClass\(/);
});

test("markProspectRepliedAction marks as MANUAL and unmarking clears every reply field", async () => {
  const body = await actionSource("markProspectRepliedAction");
  assert.match(body, /repliedVia: "MANUAL"/);
  for (const field of ["repliedAt", "repliedVia", "replyMatch", "replySubject", "replySnippet", "replyClass", "replyClassifiedAt", "replyClassifyAttempts"]) {
    assert.match(body, new RegExp(`${field}: (null|0)`), field);
  }
});
