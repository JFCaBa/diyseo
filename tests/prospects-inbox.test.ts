import assert from "node:assert/strict";
import { test } from "node:test";

import { angleViewOf, canWriteAgain, inboxTab, reportSince, lastReadAgo, replyViewOf, sortForReview, topMatchedSignals } from "@/lib/prospects/inbox";
import { MAILTO_MAX_LENGTH, manualEmailClipboard, manualEmailText, prospectMailto } from "@/lib/prospects/mailto";

const DAY = 24 * 60 * 60_000;

test("inboxTab puts each status in its tab", () => {
  assert.equal(inboxTab("NEW"), "review");
  assert.equal(inboxTab("FAILED"), "review");
  assert.equal(inboxTab("UNKNOWN"), "review");
  assert.equal(inboxTab("SENDING"), "review");
  assert.equal(inboxTab("SENT"), "sent");
  assert.equal(inboxTab("REPLIED"), "sent");
  assert.equal(inboxTab("DISCARDED"), "discarded");
  assert.equal(inboxTab("AUTO_DISCARDED"), "discarded");
  assert.equal(inboxTab("SUPPRESSED"), "discarded");
  assert.equal(inboxTab("NO_EMAIL"), "noEmail");
  assert.equal(inboxTab("QUEUED"), null);
});

test("sortForReview puts unknown results first, then failed sends, keeping order otherwise", () => {
  const items = [
    { id: "a", status: "NEW" as const },
    { id: "b", status: "FAILED" as const },
    { id: "c", status: "UNKNOWN" as const },
    { id: "d", status: "NEW" as const },
    { id: "e", status: "SENDING" as const }
  ];
  assert.deepEqual(sortForReview(items).map((i) => i.id), ["c", "b", "a", "d", "e"]);
});

test("canWriteAgain only after 30 days on sent or replied prospects", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  assert.equal(canWriteAgain({ status: "SENT", sentAt: new Date(now.getTime() - 29 * DAY) }, now), false);
  assert.equal(canWriteAgain({ status: "SENT", sentAt: new Date(now.getTime() - 30 * DAY) }, now), true);
  assert.equal(canWriteAgain({ status: "REPLIED", sentAt: new Date(now.getTime() - 40 * DAY) }, now), true);
  assert.equal(canWriteAgain({ status: "NEW", sentAt: new Date(now.getTime() - 40 * DAY) }, now), false);
  assert.equal(canWriteAgain({ status: "UNKNOWN", sentAt: null }, now), false);
});

test("reportSince is seven days back", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  assert.equal(reportSince(now).toISOString(), "2026-12-06T12:00:00.000Z");
});

test("topMatchedSignals counts each signal once per prospect, case-insensitively, and ignores bad JSON", () => {
  const top = topMatchedSignals([
    { matched: ["Online booking", "online booking", "Old website"], excluded: [] },
    { matched: ["old website"], excluded: [] },
    { matched: ["Online booking"] },
    null,
    "nope",
    { matched: "not an array" },
    { matched: [3, "", "Few reviews"] }
  ]);
  assert.deepEqual(top, [
    { signal: "Old website", count: 2 },
    { signal: "Online booking", count: 2 },
    { signal: "Few reviews", count: 1 }
  ]);
  assert.equal(topMatchedSignals([{ matched: ["a", "b", "c"] }], 2).length, 2);
});

const mail = {
  email: "info@example.com",
  subject: "A question about your bookings",
  body: "Hello,\n\nI saw your site.",
  signature: "Ana — Example Studio",
  unsubscribeUrl: "https://app.example.com/u/tok_123",
  lang: "en" as const
};

test("manual email text has the body, the signature and the unsubscribe footer", () => {
  const text = manualEmailText(mail);
  assert.ok(text.startsWith("Hello,\n\nI saw your site.\n\nAna — Example Studio\n\n-- \n"));
  assert.ok(text.endsWith("https://app.example.com/u/tok_123"));
  assert.ok(manualEmailClipboard(mail).startsWith("A question about your bookings\n\nHello,"));
});

test("prospectMailto encodes subject and full text, and is null past the length limit", () => {
  const href = prospectMailto(mail);
  assert.ok(href);
  assert.ok(href.startsWith("mailto:info@example.com?subject=A%20question%20about%20your%20bookings&body="));
  assert.equal(decodeURIComponent(href.split("&body=")[1]), manualEmailText(mail));
  assert.ok(href.length <= MAILTO_MAX_LENGTH);
  assert.equal(prospectMailto({ ...mail, body: "word ".repeat(400) }), null);
});

test("a realistic 165-word Spanish draft with signature and unsubscribe URL still gets a mailto", () => {
  const sentence = "Hola, os escribimos desde Example Studio porque vimos que vuestra clínica ofrece reservas por teléfono y queremos ayudaros a reducir las ausencias con recordatorios automáticos. ";
  const words = (sentence.repeat(10).split(/\s+/).filter(Boolean)).slice(0, 165).join(" ") + ".";
  const es = { ...mail, lang: "es" as const, subject: "Una idea para reducir ausencias en vuestra clínica", body: words, signature: "Ana García — Example Studio" };
  assert.equal(words.split(/\s+/).length, 165);
  assert.ok(prospectMailto(es));
  assert.equal(prospectMailto({ ...es, body: es.body + " " + "añadido ".repeat(150) }), null);
  assert.equal(MAILTO_MAX_LENGTH, 2000);
});

test("the mailto helper stays client-safe (no node: imports)", async () => {
  const { readFileSync } = await import("node:fs");
  for (const file of ["lib/prospects/mailto.ts", "lib/prospects/footer.ts", "lib/public-blog-i18n.ts"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /from "node:/, file);
  }
});

test("the mail connection form never receives the stored password, only hasPassword", async () => {
  const { readFileSync } = await import("node:fs");
  assert.doesNotMatch(readFileSync("components/site-mail-connection-form.tsx", "utf8"), /passwordEncrypted/);
  const page = readFileSync("app/[siteId]/prospects/settings/page.tsx", "utf8");
  const uses = page.match(/passwordEncrypted/g) ?? [];
  // Selected once, read once to compute hasPassword.
  assert.equal(uses.length, 2);
  assert.match(page, /hasPassword: mail\.passwordEncrypted\.length > 0/);
});

test("the sidebar splits Site, Blog and Outreach; Outreach shows its three pages only when the plan includes prospecting", async () => {
  const { readFileSync } = await import("node:fs");
  const nav = readFileSync("components/sidebar-nav.tsx", "utf8");
  assert.match(nav, /labelKey: "nav\.site",\s*items: \[\s*\{ labelKey: "nav\.dashboard", href: "" \},\s*\{ labelKey: "nav\.brandDna", href: "\/brand-dna" \},\s*\{ labelKey: "nav\.settings", href: "\/settings" \}\s*\]/);
  assert.match(nav, /\{ labelKey: "nav\.prospectsInbox", href: "\/prospects" \},\s*\{ labelKey: "nav\.prospectsReport", href: "\/prospects\/report" \},\s*\{ labelKey: "nav\.prospectsSettings", href: "\/prospects\/settings" \}/);
  assert.match(nav, /translate\(prospecting \? outreachGroup : outreachUpgrade\)/);
  // The inbox must not stay highlighted on the report and settings pages.
  assert.doesNotMatch(nav, /NESTED = new Set\(\[[^\]]*"\/prospects"/);
  const layout = readFileSync("app/[siteId]/layout.tsx", "utf8");
  assert.match(layout, /prospecting=\{prospecting\}/);
});

test("includesProspecting: Pro, Agency, trial and COMP yes; Starter and no plan no", async () => {
  const { includesProspecting } = await import("../lib/entitlements");
  assert.equal(includesProspecting("PRO"), true);
  assert.equal(includesProspecting("AGENCY"), true);
  assert.equal(includesProspecting("TRIAL"), true);
  assert.equal(includesProspecting("COMP"), true);
  assert.equal(includesProspecting("STARTER"), false);
  assert.equal(includesProspecting("NONE"), false);
});

test("the inbox UI: SMTP sending needs an absolute app URL, copying reports failures, CSV import is owner-only", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync("app/[siteId]/prospects/page.tsx", "utf8");
  assert.match(page, /const sender =\s+ready && connection\?\.verifiedAt && isAbsoluteAppOrigin\(appOrigin\)/);
  assert.match(page, /canImport=\{isOwner\}/);
  const card = readFileSync("components/prospect-card.tsx", "utf8");
  assert.match(card, /\(\) => setMessage\(\{ ok: false, text: t\("prospects\.card\.copyFailed"\) \}\)/);
  const mail = readFileSync("components/site-mail-connection-form.tsx", "utf8");
  assert.match(mail, /onClick=\{\(\) => setConfirmDisconnect\(false\)\}/);
});

test("without the plan, the settings page lets an owner disconnect mail and manage suppressions; members get only the notice", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync("app/[siteId]/prospects/settings/page.tsx", "utf8");
  const noPlan = page.slice(page.indexOf("if (allowance.limit === 0) {"), page.indexOf("const site = await prisma.siteProject.findFirst("));
  assert.match(noPlan, /if \(!isOwner\) \{\s+return \(\s+<section className="space-y-8">\s+\{header\}\s+<ProspectsUpgradeNotice \/>\s+<\/section>\s+\);\s+\}/);
  assert.match(noPlan, /<ProspectsUpgradeNotice \/>\s+<SiteMailConnectionForm siteId=\{siteId\} isOwner \{\.\.\.mailProps\(mail\)\} disconnectOnly \/>\s+\{suppressionForm\(suppressionData\)\}/);
  assert.match(noPlan, /siteProject: \{ workspaceId \}/);

  const form = readFileSync("components/site-mail-connection-form.tsx", "utf8");
  // Disconnect-only hides the test button and the settings form (save and test need the plan).
  assert.match(form, /\{disconnectOnly \? null : \(\s+<button type="button" className=\{secondary\} disabled=\{pending\} onClick=\{\(\) => run\(testMailConnectionAction,/);
  assert.match(form, /\{disconnectOnly \? null : \(\s+<>\s+<p className="mt-2 text-xs text-slate-500">\{t\("prospects\.mail\.testHint"\)\}<\/p>\s+<form\s+key=\{settings\?\.updatedAt \?\? "disconnected"\}/);
});

test("angleViewOf returns the angle or null", () => {
  const names = new Map([["a1", "Price"]]);
  assert.deepEqual(angleViewOf("a1", names), { id: "a1", name: "Price" });
  assert.equal(angleViewOf(null, names), null);
  assert.equal(angleViewOf("gone", names), null);
});

test("replyViewOf is null without repliedAt and flags only a weak STOP", () => {
  const base = { repliedAt: null, replyClass: null, replySubject: null, replySnippet: null, replyMatch: null };
  assert.equal(replyViewOf(base), null);
  const at = new Date("2026-12-01T00:00:00Z");
  assert.deepEqual(replyViewOf({ ...base, repliedAt: at, replyClass: "STOP", replyMatch: "WEAK", replySubject: "Re: hi", replySnippet: "no" }), {
    class: "STOP",
    subject: "Re: hi",
    snippet: "no",
    weakStop: true
  });
  assert.equal(replyViewOf({ ...base, repliedAt: at, replyClass: "STOP", replyMatch: "STRONG" })?.weakStop, false);
  assert.equal(replyViewOf({ ...base, repliedAt: at, replyClass: "OTHER", replyMatch: "WEAK" })?.weakStop, false);
  assert.equal(replyViewOf({ ...base, repliedAt: at })?.class, null);
});

test("BOUNCED is listed under the sent tab", () => {
  assert.equal(inboxTab("BOUNCED"), "sent");
});

test("lastReadAgo gives minutes below an hour and hours from 60 minutes", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  assert.deepEqual(lastReadAgo(new Date("2026-12-13T11:55:00Z"), now), { unit: "minutes", value: 5 });
  assert.deepEqual(lastReadAgo(new Date("2026-12-13T12:00:30Z"), now), { unit: "minutes", value: 0 });
  assert.deepEqual(lastReadAgo(new Date("2026-12-13T11:00:00Z"), now), { unit: "hours", value: 1 });
  assert.deepEqual(lastReadAgo(new Date("2026-12-13T08:30:00Z"), now), { unit: "hours", value: 3 });
});
