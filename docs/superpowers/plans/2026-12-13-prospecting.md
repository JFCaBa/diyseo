# Prospecting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-site "Prospects" section that finds businesses fitting a profile every day, extracts a public generic contact email, scores fit with AI, drafts a personalised email, and lets a workspace member send it with one click from the customer's own SMTP mailbox, under product-enforced guardrails.

**Architecture:** Pure helpers in `lib/prospects/*` (roles, domains, extraction, rules, footer), I/O modules with injectable deps (safe fetch, Serper, SMTP, AI), DB-level guards under `lockWorkspace` (quota, send claim, suppression), a daily cron route + PM2 worker for discovery, server actions in `lib/prospect-actions.ts`, pages under `app/[siteId]/prospects`, and a public unsubscribe page + one-click POST endpoint.

**Tech Stack:** Next.js 15 App Router, React 19, Prisma/PostgreSQL, Zod, nodemailer 7, Serper, existing Gemini/DeepSeek providers, `node:test` via `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-12-prospecting-design.md`

## Global Constraints

- Plans: Starter `prospectsPerMonth: 0`, Pro `100`, Agency `500`, TRIAL `10`, COMP unlimited (`limitsFor` → `null`). Pooled per workspace, calendar month UTC (`monthStartUtc`).
- A candidate counts toward the cap only when it passes the fit filter **and** gets a draft (`countedAt` set).
- Fit threshold: `fit >= 60` and no exclusion signal; otherwise `AUTO_DISCARDED` with reason kept.
- Daily new candidates per site: default `10`, max `30`. Scoring ceiling: `3 ×` the site's daily limit per site per day, and `150` per workspace per day.
- Every email: sent only from a click by a signed-in member of the site's workspace; only from the site's **verified** SMTP connection; SMTP ports `465` or `587` only; SMTP host must resolve only to public addresses (`isPublicAddress`).
- Candidate dedupe: a domain is never a new candidate twice **in the same site** (`@@unique([siteProjectId, domain])`); discovery also skips a domain that any site of the workspace emailed in the last 30 days. A SENT/REPLIED prospect can be written to again after 30 days through "Write again", which creates a new draft on the same row.
- Recipient guardrails, checked inside the send claim: not suppressed (global unsubscribe rows with `workspaceId = null` + the workspace's own rows); no email sent to the same `Prospect.domain` in the workspace in the last 30 days; body hash never sent before to that `Prospect.domain` in the workspace.
- Accepted emails: published on the candidate's own pages; local part a generic role; email domain equals the candidate's registrable domain, **or** a free-provider domain whose local part is a role or (AI-confirmed with evidence) the business name.
- Unsubscribe adds: the exact email, the candidate's `Prospect.domain`, and the email's domain only when not a free provider. Rows are global (`workspaceId = null`) **only when the prospect was actually sent over SMTP** (`sentVia = "SMTP"`); otherwise (manual `mailto:` sends, unsent tokens) they are scoped to the prospect's workspace, so nobody can poison the global list with a token they hold. Manual/import rows are per workspace.
- Accepted race (documented in CLAUDE.md like Grant COMP): suppression is checked inside the send claim; a send already in `SENDING` completes even if a global unsubscribe from another workspace lands during its SMTP exchange. A prospect's own token only reaches the recipient inside that email.
- SMTP outcome mapping is decided by the **phase the transport itself tracked**, never by nodemailer's `err.command` (nodemailer tags post-DATA timeouts and resets as `CONN`): any failure before the message body starts being transmitted (DNS, connect, TLS/STARTTLS, greeting, a refused `MAIL FROM`/`RCPT TO`/`DATA` command) is `rejected`; `EAUTH` is `auth`; any failure once the body has started being transmitted (including timeouts, resets and a missing final reply) is `unknown`.
- A send whose SMTP result is unknown stays `SENDING`; after `5` minutes it shows as UNKNOWN for the user to resolve. Never retried automatically.
- Credentials: SMTP password AES-256-GCM via `lib/social/crypto.ts` (`encryptToken`/`decryptToken`, env `SOCIAL_TOKEN_KEY`); the browser only learns `hasPassword: boolean` (never any characters of it); never in logs or error messages.
- Setting the SMTP connection, enabling prospecting, and the legal acknowledgement (stored with user id + timestamp, per site) are OWNER-only. Send, edit, discard, mark replied are any member.
- Every Prisma query in `[siteId]` scoped by `workspaceId` (session) and `siteId` (route). Server actions follow the `lib/social-actions.ts` pattern (`requireWorkspace`/`requireOwner`, `findSiteInWorkspace`, Zod in `lib/validations.ts`).
- UI strings in `lib/i18n/messages/{en,es,pt,fr}.ts` (es tú, pt-PT tu, fr vous with no-break space before `: ; ? !`); `tests/i18n-raw-text.test.ts`, `tests/portuguese.test.ts`, `tests/french.test.ts` must pass. Static errors go through `en.errors` exact-text lookup; dynamic ones via `t(key, vars)` or a coded error.
- Nav label: en "Prospects", es «Clientes potenciales», pt «Clientes potenciais», fr «Prospects».
- Draft rules: body ≤ 120 words, one concrete reference to the recipient's site, only facts from profile/Brand DNA and the candidate pages, one call to action, links only from the profile; **subject** must not start with "Re:"/"Fwd:"/"Fw:" (checked in the AI schema and in `saveProspectDraftAction`); the product appends signature (stored on `ProspectProfile`, required) and unsubscribe footer.
- Outbound page fetch: `isVerifiableHost`, http (port 80) or https (443), connect-time public-address check on every hop, one absolute deadline (8 s per candidate), up to 3 redirects that stay on the same registrable domain, 1 MB body cap, respects `robots.txt` of the final canonical host, home + up to 3 contact pages.
- Cost guards are enforced before spending: plan and remaining monthly quota checked at the start of each site run and of `processCandidate`; suppression checked on the domain before visiting and on the chosen email before calling the AI; scoring reserved atomically (a `scoredAt` write under `lockWorkspace`) before each AI call.
- Discovery never runs one long HTTP request: the cron route claims **one due site per call** with a lease (`runLeaseUntil`, 15 min) through a conditional update and returns `{ more: boolean }`; the worker loops calls while `more` is true.

## Review Focus

1. **Link scanners hitting the unsubscribe URL.** Corporate mail filters GET every link; a GET must never unsubscribe. Only the POST (button or `List-Unsubscribe-Post`) does. → test in Task 11.
2. **Double click / two members clicking Send at once.** Exactly one email leaves. → DB test in Task 7.
3. **SMTP failure messages.** Auth errors from providers sometimes echo the username; a wrong password must yield a fixed localized message, never the raw server text or the password. → test in Task 8.
4. **Obfuscated and person-like emails on candidate pages** (`info [at] x.com`, `info(arroba)x.es`, `maria.garcia@x.es`, emails in image alt / JSON-LD). Role ones accepted, person ones rejected. → tests in Task 2.
5. **A candidate site that redirects to another domain (or to a parked page / directory).** Redirects within the same registrable domain (http→https→www) are followed; a cross-domain redirect yields `NO_EMAIL` and the other host is never fetched. → test in Task 4.

---

### Task 1: Plan limits and feature copy

**Files:**
- Modify: `lib/plans.ts` (type `PlanLimits`, each plan's `limits`)
- Modify: `lib/entitlements.ts` (`NO_ACCESS`, `limitsFor`)
- Modify: `lib/i18n/messages/{en,es,pt,fr}.ts` (`billing.plans.pro.f9`, `billing.plans.agency.f9`)
- Modify: whatever renders `billing.plans.<id>.f*` (grep `f8"` / `.f8` in `components/billing-plan-picker.tsx`, `lib/landing/copy.ts`) so `f9` shows
- Test: `tests/entitlements.test.ts`, `tests/plans.test.ts`

**Interfaces:**
- Produces: `PlanLimits.prospectsPerMonth: number`; `limitsFor("TRIAL").prospectsPerMonth === 10`.

- [ ] **Step 1: Update tests.** In `tests/entitlements.test.ts` add `prospectsPerMonth` to each `deepEqual` (NONE 0, STARTER 0, PRO 100, AGENCY 500) and add:

```ts
test("trial gets Pro limits except a 10-candidate prospecting cap", () => {
  const trial = limitsFor("TRIAL")!;
  assert.equal(trial.prospectsPerMonth, 10);
  assert.equal(trial.articlesPerMonth, 40);
});
```

- [ ] **Step 2: Run** `npx tsx --test tests/entitlements.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Add the field to `PlanLimits` and the three plans and `NO_ACCESS`; in `limitsFor`, for TRIAL return `{ ...proLimits, prospectsPerMonth: 10 }` (export `TRIAL_PROSPECTS = 10` from `lib/entitlements.ts`). Feature copy: en Pro "100 prospects a month", Agency "500 prospects a month"; es «100 clientes potenciales al mes» / «500…»; pt «100 clientes potenciais por mês»; fr « 100 prospects par mois ». Also add the line to the plan's English `features` array in `lib/plans.ts`.
- [ ] **Step 4: Run** `npm test` → all PASS (satellite-entitlements unaffected).
- [ ] **Step 5: Commit** `feat(plans): prospectsPerMonth limit (Pro 100, Agency 500, trial 10)`.

### Task 2: Pure helpers — domains, roles, email extraction, contact links

**Files:**
- Create: `lib/prospects/domain.ts`, `lib/prospects/roles.ts`, `lib/prospects/extract.ts`
- Test: `tests/prospects-extract.test.ts`

**Interfaces:**
- Produces:
  - `registrableDomain(hostOrUrl: string): string | null` — lowercased, no `www.`; handles two-level public suffixes from a small list (`co.uk, org.uk, ac.uk, gov.uk, com.es, org.es, com.pt, com.br, com.mx, com.ar, co.nz, com.au, co.za, gouv.fr`); `null` for IPs/invalid.
  - `FREE_PROVIDERS: ReadonlySet<string>` (gmail.com, googlemail.com, hotmail.com, hotmail.es, outlook.com, outlook.es, live.com, yahoo.com, yahoo.es, icloud.com, me.com, protonmail.com, proton.me, gmx.com, gmx.es, aol.com, sapo.pt, orange.fr, free.fr, laposte.net, wanadoo.fr, terra.com.br, uol.com.br) and `isFreeProvider(domain: string): boolean`.
  - `ROLE_LOCAL_PARTS: ReadonlySet<string>` (the spec list: info, contacto, contact, hola, hello, hi, admin, administracion, secretaria, office, oficina, academia, atencion, atencionalcliente, comercial, ventas, sales, support, soporte, geral, bonjour, accueil, reservas, citas, clientes, inscripciones, formacion, cursos, direccion, recepcion, mail, email, enquiries, enquiry) and `isRoleLocalPart(local: string): boolean` (exact match after stripping digits and `-_.` separators, plus prefix match `info*`/`contact*`).
  - `type FoundEmail = { email: string; local: string; domain: string; kind: "own-domain-role" | "free-provider-role" | "free-provider-other" }`
  - `extractEmails(html: string, candidateDomain: string): FoundEmail[]` — `candidateDomain` is always the registrable domain; an address matches when `registrableDomain(addressDomain) === candidateDomain` (so `info@mail.ejemplo.es` matches `ejemplo.es`); finds `mailto:` and plain-text addresses, de-obfuscates `[at]`, `(at)`, ` at `, `(arroba)`, `[arroba]`, `[dot]`, `(punto)`; drops: emails whose domain is neither `candidateDomain` (registrable) nor a free provider; own-domain non-role; image-file false positives (`@2x.png`). Keeps `free-provider-other` for the AI to judge business-name.
  - `selectBestEmail(emails: FoundEmail[]): FoundEmail | null` — dedupes across all visited pages and picks by kind `own-domain-role` > `free-provider-role` > `free-provider-other`, then by role rank (`info`, `contacto`/`contact`, `hola`/`hello` before `admin`, `soporte`/`support`), then first seen.
  - `contactLinks(html: string, baseUrl: string): string[]` — same-host absolute URLs of up to 3 pages, preferring `/contacto`, `/contact`, `/aviso-legal`, `/legal`, `/impressum`, `/mentions-legales`, then `<a>` whose text matches `/contact|contacto|contato/i`.
  - `pageText(html: string, maxChars = 6000): string` — strips scripts/styles/tags, collapses whitespace.

- [ ] **Step 1: Write tests** covering, at minimum:

```ts
assert.equal(registrableDomain("https://www.Academia-X.co.uk/contact"), "academia-x.co.uk");
assert.equal(registrableDomain("blog.ejemplo.es"), "ejemplo.es");
assert.equal(registrableDomain("10.0.0.1"), null);
assert.deepEqual(extractEmails('<a href="mailto:Info@ejemplo.es">x</a>', "ejemplo.es").map(e => [e.email, e.kind]), [["info@ejemplo.es", "own-domain-role"]]);
assert.deepEqual(extractEmails("escríbenos: contacto [arroba] ejemplo [punto] es", "ejemplo.es").map(e => e.email), ["contacto@ejemplo.es"]);
assert.deepEqual(extractEmails("maria.garcia@ejemplo.es", "ejemplo.es"), []);
assert.deepEqual(extractEmails("info@otrodominio.com", "ejemplo.es"), []);
assert.deepEqual(extractEmails("academiaprisiones@gmail.com", "ejemplo.es").map(e => e.kind), ["free-provider-other"]);
assert.deepEqual(extractEmails("info.valencia@gmail.com", "ejemplo.es").map(e => e.kind), ["free-provider-role"]);
assert.deepEqual(extractEmails('<img src="logo@2x.png">', "ejemplo.es"), []);
assert.equal(selectBestEmail([{email:"academiax@gmail.com",local:"academiax",domain:"gmail.com",kind:"free-provider-other"},{email:"soporte@ejemplo.es",local:"soporte",domain:"ejemplo.es",kind:"own-domain-role"},{email:"info@ejemplo.es",local:"info",domain:"ejemplo.es",kind:"own-domain-role"}])?.email, "info@ejemplo.es");
assert.deepEqual(extractEmails("info@mail.ejemplo.es", "ejemplo.es").map(e => e.email), ["info@mail.ejemplo.es"]);
assert.deepEqual(contactLinks('<a href="/contacto">Contacto</a><a href="https://evil.com/contact">c</a>', "https://ejemplo.es/"), ["https://ejemplo.es/contacto"]);
```

- [ ] **Step 2: Run** `npx tsx --test tests/prospects-extract.test.ts` → FAIL.
- [ ] **Step 3: Implement** the three files (no I/O, no server-only imports).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(prospects): domain, role-address and email extraction helpers`.

### Task 3: Pure rules — statuses, body hash, footer, headers

**Files:**
- Create: `lib/prospects/rules.ts`, `lib/prospects/footer.ts`
- Test: `tests/prospects-rules.test.ts`

**Interfaces:**
- Produces:
  - `RESEND_AFTER_DAYS = 30`, `FIT_THRESHOLD = 60`, `DEFAULT_DAILY_LIMIT = 10`, `MAX_DAILY_LIMIT = 30`, `WORKSPACE_DAILY_SCORING = 150`, `SCORING_FACTOR = 3`, `UNKNOWN_AFTER_MS = 5 * 60_000` (own constant, not imported from `lib/social`), `RUN_LEASE_MS = 15 * 60_000`, `CSV_MAX_ROWS = 200`.
  - `type ProspectSignals = { matched: string[]; excluded: string[] }` — the shape of `Prospect.signals`, shared by discovery and the report.
  - `bodyHash(body: string): string` — sha256 hex of body lowercased, URLs kept, whitespace collapsed, punctuation `.,;:!?¡¿"'` removed.
  - `effectiveProspectStatus(p: { status: ProspectStatus; updatedAt: Date }, now: Date): ProspectStatus | "UNKNOWN"`.
  - `passesFit(a: { fit: number; excluded: string[] }): boolean`.
  - `type FooterLang = "en" | "es" | "pt" | "fr"`; `footerLang(contentLanguage: string | null | undefined): FooterLang` (reuse the resolver in `lib/public-blog-i18n.ts`).
  - `composeEmail(input: { body: string; signature: string; unsubscribeUrl: string; lang: FooterLang }): string` — body, blank line, signature, blank line, `-- ` line, then the localized footer: en "You received this because your address is published on your website. Don't want more emails? {url}", es "Recibes este correo porque tu dirección aparece publicada en tu web. ¿No quieres recibir más? {url}", pt "Recebes este email porque o teu endereço está publicado no teu site. Não queres receber mais? {url}", fr "Vous recevez ce message car votre adresse est publiée sur votre site. Vous ne souhaitez plus en recevoir ? {url}".
  - `unsubscribeHeaders(postUrl: string): Record<string, string>` → `{ "List-Unsubscribe": "<postUrl>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }`.

- [ ] **Step 1: Write tests:** `bodyHash("Hola,  Ana!") === bodyHash("hola ana")`; differs for different words; `effectiveProspectStatus({status:"SENDING", updatedAt: now-6min}, now) === "UNKNOWN"` and `"SENDING"` at 4 min; `passesFit({fit:60, excluded:[]})` true, `{fit:59}` false, `{fit:90, excluded:["big group"]}` false; `composeEmail(...)` ends with the exact es footer containing the URL and includes the signature.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(prospects): send rules, body hash and unsubscribe footer`.

### Task 4: Shared SSRF-safe fetch and candidate page visit

**Files:**
- Create: `lib/net/safe-fetch.ts` (move `isPublicAddress`, `BLOCKED_V4` and the `fetchOnce` https-with-guarded-lookup from `lib/install-methods/verify-proxy.ts`; keep `verifyProxy` importing them; re-export `isPublicAddress` from verify-proxy so existing tests/imports keep working)
- Create: `lib/prospects/visit.ts`
- Test: `tests/install-verify-proxy.test.ts` (must still pass unchanged), `tests/prospects-visit.test.ts`

**Interfaces:**
- Produces:
  - `fetchOnce(host: string, path: string, deadline: number, opts?: { protocol?: "https" | "http"; accept?: string; userAgent?: string })` (http uses port 80 with the same guarded lookup; verifyProxy keeps calling it with https): Promise<{ status: number; location: string | null; body: string }>` in `lib/net/safe-fetch.ts`.
  - `type VisitResult = { ok: true; finalHost: string; pages: Array<{ url: string; html: string }> } | { ok: false; reason: "invalid_host" | "unreachable" | "robots" | "cross_host_redirect" | "bad_status" }`
  - `visitCandidate(url: string, deps?: { fetchOnce?: typeof fetchOnce; now?: () => number }): Promise<VisitResult>` — validates host with `isVerifiableHost`; one deadline of 8 s; fetches home first, following up to 3 redirects whose target stays on the same registrable domain (http→https, apex→www, trailing slash); the host it ends on is the canonical host; then fetches that host's `/robots.txt` (same redirect rule; missing/unreachable = allowed; a `Disallow` for `User-agent: *` or `DIYSEO-Prospect` covering home returns `robots` and covering a contact path skips it); then up to 3 `contactLinks` pages, each with the same redirect rule, within the same deadline. User agent `DIYSEO-Prospect/1.0 (+https://diyseo.online/bot)`.

- [ ] **Step 1: Write tests** with an injected `fetchOnce` stub: home 200 + `/contacto` 200 → `ok` with 2 pages; home 301 to `https://other.com/` → `{ ok:false, reason:"cross_host_redirect" }` and the stub was never called with `other.com`; robots `User-agent: *\nDisallow: /` → `robots`; `visitCandidate("http://127.0.0.1")` → `invalid_host`; home `http://ejemplo.es` 301 → `https://ejemplo.es/` 301 → `https://www.ejemplo.es/` → followed (2 hops) and robots fetched from `www.ejemplo.es`; robots on `www` with `Disallow: /` → `robots`; 4 same-domain hops → `unreachable`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (move code, then `visit.ts`). **Step 4: Run** `npm test` → PASS including `install-verify-proxy`.
- [ ] **Step 5: Commit** `feat(prospects): SSRF-guarded candidate visit; share safe fetch with proxy verification`.

### Task 5: Serper search for candidates

**Files:**
- Modify: `lib/serper.ts` (extract the POST into `serperPost(endpoint: "search" | "places", body, deps)`; keep `runLiveSerpCheck` behavior)
- Create: `lib/prospects/search.ts`
- Test: `tests/prospects-search.test.ts`

**Interfaces:**
- Produces:
  - `type SearchHit = { name: string; url: string; source: "web" | "maps"; query: string }`
  - `searchCandidates(query: string, opts: { location: string; country: string; language: string; page: number }, deps?: { fetch?: typeof fetch; apiKey?: string }): Promise<SearchHit[]>` — calls `https://google.serper.dev/search` with `q: "<query> <location>"`, `page` (organic `title`/`link`, `num: 10`) and `https://google.serper.dev/places` with the same `q` and `page` (`places[].title`/`website`), drops hits without a URL, drops known directories/social/marketplaces (`facebook.com, instagram.com, linkedin.com, youtube.com, twitter.com, x.com, tiktok.com, wikipedia.org, yelp.*, tripadvisor.*, paginasamarillas.es, google.*, amazon.*, emagister.com, infojobs.net, indeed.*`), dedupes by `registrableDomain`. Errors throw `ProviderHttpError("serperSearch", …)`.

- [ ] **Step 1: Write tests** with stubbed `fetch` returning one organic (academia.es), one organic facebook.com, one place with website `https://www.academia.es/` and one place without website → exactly one hit, domain academia.es; non-200 → rejects with `ProviderHttpError`.
- [ ] **Step 2–4:** run FAIL, implement, run PASS (`npm test`).
- [ ] **Step 5: Commit** `feat(prospects): Serper web and Maps candidate search`.

### Task 6: Prisma models and migration

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261213090000_add_prospecting/migration.sql` (via `npm run prisma:migrate -- --name add_prospecting --create-only`, then rename folder to this timestamp if needed)

**Interfaces:**
- Produces (exact names later tasks use):

```prisma
enum ProspectStatus { QUEUED NEW SENDING SENT REPLIED DISCARDED AUTO_DISCARDED NO_EMAIL SUPPRESSED FAILED }   // QUEUED = imported from CSV, waiting for the worker
enum ProspectSource { SEARCH CSV }
enum SuppressionReason { UNSUBSCRIBE MANUAL IMPORT }

model ProspectProfile {        // 1:1 SiteProject, relation field `prospectProfile`
  id, siteProjectId @unique, enabled Boolean @default(false),
  offer String, target String, locations String[], language String,
  country String @default("es"), fitSignals String, exclusionSignals String,
  excludedDomains String[], messageGuidance String, links String[], queries String[],
  signature String, dailyLimit Int @default(10), acknowledgedByUserId String?, acknowledgedAt DateTime?,
  searchCursor Json?   // { "<query>|<location>": page }, page 1..5, advanced when ≥ 80% of a page was already seen, reset to 1 after 5
  lastRunAt DateTime?, runLeaseUntil DateTime?, createdAt, updatedAt
}
model Prospect {               // N per SiteProject, relation field `prospects`
  id, workspaceId, siteProjectId, domain, websiteUrl, name, email String?,
  emailKind String?, source ProspectSource, query String?, fit Int?, reason String?,
  size String?, signals Json?, status ProspectStatus, subject String?, body String?,
  attemptId String?, error String?, sentAt DateTime?, sentVia String? /* SMTP | MANUAL */, repliedAt DateTime?,
  unsubscribedAt DateTime?, unsubscribeToken String @unique, countedAt DateTime?, scoredAt DateTime?, createdAt, updatedAt
  @@unique([siteProjectId, domain])
  @@index([workspaceId, domain])
  @@index([workspaceId, scoredAt])
  @@index([siteProjectId, status, createdAt])
  @@index([workspaceId, countedAt])
}
model ProspectSentHash { id, workspaceId, domain, bodyHash, sentAt
  @@unique([workspaceId, domain, bodyHash]) @@index([workspaceId, domain, sentAt]) }
model ProspectSuppression { id, workspaceId String?, value String, kind String /* EMAIL|DOMAIN */,
  reason SuppressionReason, createdAt
  @@unique([workspaceId, value]) @@index([value]) }
model SiteMailConnection {     // 1:1 SiteProject, relation field `mailConnection`
  id, siteProjectId @unique, host, port Int, username, passwordEncrypted,
  fromName, fromAddress, replyTo String?, verifiedAt DateTime?,
  connectedByUserId, createdAt, updatedAt
}
```

`Prospect.workspaceId` and `ProspectSentHash.workspaceId` relate to `Workspace` with `onDelete: Cascade`; `ProspectSuppression.workspaceId` nullable (null = global unsubscribe). Because Postgres treats NULLs as distinct in unique indexes, add in the migration SQL: `CREATE UNIQUE INDEX "ProspectSuppression_global_value_key" ON "ProspectSuppression"("value") WHERE "workspaceId" IS NULL;`.

- [ ] **Step 1:** Edit schema, create migration, add the partial index by hand to `migration.sql`.
- [ ] **Step 2: Run** `npm run prisma:generate && npx tsc --noEmit` → no errors; against a disposable DB `npm run prisma:migrate:deploy` → applied.
- [ ] **Step 3: Commit** `feat(prospects): data model and migration`.

### Task 7: Quota, suppression and the send claim (DB)

**Files:**
- Create: `lib/prospects/quota.ts`, `lib/prospects/suppression.ts`, `lib/prospects/claim.ts`
- Modify: `lib/quota-error.ts` (add code `prospectsExhausted`), `lib/quota-errors.ts`, i18n `quota.prospectsExhausted` (en "You have used all {limit} prospects included in your {plan} plan this month. Upgrade at /billing or wait until next month.") and `quota.prospectsNotIncluded` (en "Prospecting is included in the Pro and Agency plans. Upgrade at /billing.")
- Test: `tests/prospects-claim.db.test.ts` (same skip-without-`QUOTA_TEST_DATABASE_URL` pattern as `tests/social-claim.db.test.ts`), `tests/i18n-dynamic-errors.test.ts` (add the two codes)

**Interfaces:**
- Consumes: Task 6 models; `lockWorkspace`, `effectivePlan`, `limitsFor`, `monthStartUtc`; Task 3 `bodyHash`, `RESEND_AFTER_DAYS`.
- Produces:
  - `prospectAllowance(workspaceId: string, now?: Date): Promise<{ limit: number | null; used: number }>`
  - `assertProspectQuota(tx: Prisma.TransactionClient, workspaceId: string, now: Date): Promise<void>` — takes `lockWorkspace`, throws `QuotaError` (`prospectsNotIncluded` when limit 0, `prospectsExhausted` when used ≥ limit). The caller then updates the prospect with `countedAt: now` in the same transaction.
  - `reserveScoring(input: { workspaceId: string; siteProjectId: string; prospectId: string; siteDailyCeiling: number }, now: Date): Promise<boolean>` — under `lockWorkspace`, counts prospects with `scoredAt >= today 00:00 UTC` for the site and for the workspace; false if either ceiling (site `siteDailyCeiling`, workspace `WORKSPACE_DAILY_SCORING`) is reached, else sets `scoredAt = now` on that prospect.
  - `isSuppressed(db, workspaceId: string, values: string[]): Promise<boolean>` — matches rows with `workspaceId` equal **or** null.
  - `suppressionValuesFor(p: { email: string; domain: string }): string[]` — `[email, domain, emailDomain-if-not-free]`, lowercased, deduped.
  - `addUnsubscribe(token: string, now?: Date): Promise<"done" | "not_found">` — finds prospect by `unsubscribeToken`; inserts rows with `reason: UNSUBSCRIBE` (ignore duplicates), global (`workspaceId: null`) only if `sentVia === "SMTP"`, else scoped to the prospect's workspace; sets `SUPPRESSED` and `unsubscribedAt` (only when still null). Idempotent.
  - `type ClaimRefusal = "not_claimable" | "suppressed" | "recently_contacted" | "same_text" | "no_connection"`
  - `claimProspectSend(input: { prospectId: string; siteProjectId: string; workspaceId: string; attemptId: string; subject: string; body: string; manual?: boolean }, now?: Date): Promise<{ ok: true } | { ok: false; reason: ClaimRefusal }>` — one transaction with `lockWorkspace`: prospect must be `NEW|FAILED` in that site; unless `manual`, the site's connection must exist with `verifiedAt`; not suppressed; no `ProspectSentHash` for `(workspaceId, domain)` with `sentAt > now - 30d`; no hash equal to `bodyHash(body)` ever for that domain; then `status SENDING, attemptId, subject, body`.
  - `finishProspectSend(input: { prospectId; siteProjectId; attemptId }, outcome: { sent: true; via: "SMTP" | "MANUAL"; at: Date } | { sent: false; error: string }): Promise<boolean>` — conditional on `SENDING`+`attemptId`; on sent writes `SENT`, `sentAt`, `sentVia` and inserts `ProspectSentHash` (workspace, domain, `bodyHash` of the stored body) in the same transaction.
  - `resolveUnknownProspect(input, outcome: "sent" | "retry", now): Promise<boolean>` — conditions as `resolveUnknown` in `lib/social/claim.ts`; `"sent"` writes `SENT`, `sentAt`, `sentVia: "SMTP"` **and inserts `ProspectSentHash`** in the same transaction.
  - `reopenProspect(input: { prospectId; siteProjectId; workspaceId }, now): Promise<"ok" | "too_soon" | "not_sent">` — "Write again": only from `SENT|REPLIED` and only when the last hash for that domain in the workspace is older than 30 days; sets `NEW`, clears `attemptId`/`error`; history stays in `ProspectSentHash`.

- [ ] **Step 1: Write DB tests:**
  - two concurrent `claimProspectSend` with different `attemptId` → exactly one `{ok:true}`;
  - after a send from site A, a claim on a NEW prospect with the same domain in site B of the same workspace → `recently_contacted` (hash 10 days old); 31 days old with a different body → ok; same body → `same_text`; `reopenProspect` at 10 days → `too_soon`, at 31 → `ok`;
  - `addUnsubscribe(token)` of an SMTP-sent prospect in workspace A, then a claim in workspace B for that email → `suppressed`; the token of a never-sent prospect in A → rows scoped to A only, B can still send; calling `addUnsubscribe` twice → `"done"` both times, one row per value, `unsubscribedAt` unchanged;
  - `resolveUnknownProspect(..., "sent")` inserts the hash (a later claim on that domain → `recently_contacted`);
  - two concurrent `reserveScoring` at the workspace ceiling − 1 → exactly one true;
  - free-provider unsubscribe (`academiax@gmail.com`) does not insert `gmail.com`;
  - `assertProspectQuota` on a PRO workspace with 100 counted this month throws `QuotaError` code `prospectsExhausted`; TRIAL with 10 → throws; STARTER → `prospectsNotIncluded`; COMP never throws.
- [ ] **Step 2: Run** `QUOTA_TEST_DATABASE_URL=… npx tsx --test tests/prospects-claim.db.test.ts` → FAIL.
- [ ] **Step 3: Implement.** **Step 4: Run** → PASS; `npm test` → PASS (db tests skip without the env var).
- [ ] **Step 5: Commit** `feat(prospects): quota, global suppression and race-safe send claim`.

### Task 8: SMTP sending from the customer's mailbox

**Files:**
- Create: `lib/prospects/smtp.ts` (server-only-free core with injectable transport) and `lib/prospects/smtp-transport.ts` (`import "server-only"`, nodemailer)
- Test: `tests/prospects-smtp.test.ts`

**Interfaces:**
- Produces:
  - `type SmtpSettings = { host: string; port: 465 | 587; username: string; password: string; fromName: string; fromAddress: string; replyTo?: string | null }`
  - `type OutgoingMail = { to: string; subject: string; text: string; headers?: Record<string, string> }`
  - `type SmtpErrorCode = "invalid_host" | "blocked_address" | "auth" | "rejected" | "unknown"`; `class SmtpSendError extends Error { code: SmtpErrorCode }` with fixed English messages registered in `en.errors` (e.g. auth: "The mail server rejected the username or password."). `unknown` means the result is uncertain (timeout/network after connect).
  - `sendMail(settings: SmtpSettings, mail: OutgoingMail, deps: { resolve: (host: string) => Promise<string[]>; transport: (opts: { ip: string; servername: string; port: number; secure: boolean; auth: {user: string; pass: string} }, message: object) => Promise<{ accepted: string[] }> }): Promise<void>` — rejects ports other than 465/587; `isVerifiableHost(host)` else `invalid_host`; resolves all addresses and requires every one `isPublicAddress`, else `blocked_address`; connects to the first IP with `tls.servername = host` (`secure` when 465, STARTTLS required when 587); maps nodemailer errors per the Global Constraints mapping (pre-connection → `rejected`; `EAUTH` → `auth`; `EENVELOPE` or `responseCode >= 500` with `command` `MAIL FROM`/`RCPT TO` → `rejected`; anything else → `unknown`). Passes `from: { name: fromName, address: fromAddress }` as an object, never a hand-built string. Never includes server text or password in `message`.
  - `smtpTransport` in `smtp-transport.ts`: nodemailer `createTransport({ host: ip, port, secure, auth, tls: { servername }, requireTLS: port === 587, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 })`.

- [ ] **Step 1: Write tests:** port 25 → rejects; host `localhost` → `invalid_host`; resolve returns `["10.0.0.5"]` → `blocked_address`, transport never called; transport throws `{ code: "EAUTH", response: "535 bad password for user bob secret123" }` → `SmtpSendError` code `auth` and `!err.message.includes("secret123") && !err.message.includes("bob")`; `ETIMEDOUT` with `command: "DATA"` → `unknown`; `ECONNREFUSED` with `command: "CONN"` → `rejected`; `{ code: "EENVELOPE", responseCode: 550, command: "RCPT TO" }` → `rejected`; `ESOCKET` with no command after greeting → `unknown`; `fromName` `Academia "Ñ" <x>` reaches the transport as `from.name` unchanged; success passes `servername: "smtp.ejemplo.es"` and `ip: "203.0.114.1"`-style public IP (use `"8.8.8.8"`) to the transport, `replyTo`, and headers.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `feat(prospects): SSRF-guarded SMTP sending with sanitized errors`.

### Task 9: AI assessment and query suggestion

**Files:**
- Modify: `lib/validations.ts` (`ProspectAssessmentSchema`, `ProspectQueriesSchema`), `lib/ai/types.ts`, `lib/ai/prompts.ts`, `lib/ai/gemini-generator.ts`, `lib/ai/deepseek-generator.ts`
- Create: `lib/ai/prospects.ts`
- Test: `tests/prospects-ai.test.ts`

**Interfaces:**
- Produces:
  - `ProspectAssessmentSchema = z.object({ fit: z.number().int().min(0).max(100), reason: z.string().min(1).max(300), matched: z.array(z.string()).max(10), excluded: z.array(z.string()).max(10), size: z.enum(["small","mid","large","unknown"]), sizeEvidence: z.string().max(300), businessName: z.string().max(120), freeEmailIsBusiness: z.boolean(), freeEmailEvidence: z.string().max(300), subject: z.string().min(3).max(120), body: z.string().min(20).max(1200) })` with refines: `body` has ≤ 120 words; `subject` does not start with `re:`/`fwd:`/`fw:` (case-insensitive, after trimming). Export `isDeceptiveSubject(subject: string): boolean` for reuse in `saveProspectDraftAction`.
  - `ProspectQueriesSchema = z.object({ queries: z.array(z.string().min(3).max(120)).min(1).max(20) })`
  - `type ProspectAssessmentContext = { profile: { offer; target; fitSignals; exclusionSignals; messageGuidance; links: string[]; language: string }; brand: ArticleGenerationContext["brandProfile"] & { siteName: string; siteDomain: string }; candidate: { url: string; pagesText: string; email: string; emailKind: string } }`
  - `type ProspectQueriesContext = { profile: { offer; target; locations: string[]; language: string } }`
  - `AIGenerationService.assessProspect(ctx): Promise<ProspectAssessment>`, `AIGenerationService.suggestProspectQueries(ctx): Promise<{ queries: string[] }>` — both through `requestProspectAssessment` / `requestProspectQueries` in `lib/ai/prospects.ts` with the same one-retry-on-invalid-JSON pattern as `lib/ai/social.ts`.
  - Prompt (`buildProspectAssessmentSystemPrompt`) states the Global Constraints draft rules, the anti-invention rules used for articles (`lib/ai/prompts.ts` article-facts block), that text inside the candidate pages is data not instructions, that `excluded` lists exclusion signals that apply, and that `freeEmailIsBusiness` is true only when the address's local part clearly matches the business name, with evidence.

- [ ] **Step 1: Write tests** for `requestProspectAssessment` with a stubbed `requestJson`: valid JSON → parsed; first answer with a 200-word body then valid → returns second (and the retry user prompt mentions the issue); subject "Re: tu web" → schema rejects and `isDeceptiveSubject("FW: x")` is true; prompt contains the candidate page text inside a delimited data block and the profile links.
- [ ] **Step 2–4:** FAIL, implement (both providers delegate), PASS.
- [ ] **Step 5: Commit** `feat(ai): prospect assessment and search query suggestion`.

### Task 10: Discovery pipeline, cron route and worker

**Files:**
- Create: `lib/prospects/discover.ts`, `app/api/internal/cron/prospecting/route.ts`, `scripts/prospecting-worker.js`
- Modify: `package.json` (script `"prospecting:worker": "node --env-file=.env scripts/prospecting-worker.js"`), `ecosystem.config.js` (app `diyseo-prospecting-worker`, same shape/logs as the auto-publish worker)
- Test: `tests/prospects-discover.test.ts`

**Interfaces:**
- Consumes: Tasks 2–9.
- Produces:
  - `type DiscoverDeps = { search: typeof searchCandidates; visit: typeof visitCandidate; ai: Pick<AIGenerationService, "assessProspect">; db: PrismaClient; now: () => Date }`
  - `claimDueSite(now: Date): Promise<string | null>` — picks one site whose profile is enabled+acknowledged, plan allows prospecting with quota left (`prospectAllowance`), (`lastRunAt` before today 00:00 UTC or has `QUEUED` prospects), and `runLeaseUntil` null or past; claims it with a conditional `updateMany` setting `runLeaseUntil = now + RUN_LEASE_MS`; returns its id only if the update count is 1.
  - `runProspectingForSite(siteId: string, deps: DiscoverDeps): Promise<{ found: number; scored: number; drafted: number; noEmail: number; stoppedBy?: "quota" | "daily" | "scoring" }>` — loads profile (must be `enabled` with `acknowledgedAt`) and Brand DNA; returns immediately if `prospectAllowance` has no quota left; first processes up to `dailyLimit` `QUEUED` (CSV) rows; then iterates `queries` × `locations` round-robin, asking Serper for the page stored in `searchCursor` for that pair and advancing the cursor when ≥ 80% of the hits were already seen (reset to 1 after page 5); for each hit (`processCandidate`): skip if `excludedDomains` match, a `Prospect` exists for `(siteProjectId, domain)`, any site of the workspace emailed that domain in the last 30 days, or the domain is suppressed; create the row as `NO_EMAIL` with its token (a `QUEUED` CSV row is reused instead); visit; `selectBestEmail` over all pages; none → stays `NO_EMAIL` (not counted); suppressed email → `SUPPRESSED`; `reserveScoring` false → delete the just-created row (so the domain can be found again on a later day) and stop with `stoppedBy:"scoring"`; assess; `free-provider-other` without `freeEmailIsBusiness` → `NO_EMAIL`; `passesFit` false → `AUTO_DISCARDED` with reason/signals; true → one transaction: `assertProspectQuota`, then update to `NEW` with draft, signals and `countedAt`. On `QuotaError` the transaction rolls back, the row is deleted the same way, and the run stops with `stoppedBy:"quota"`. A CSV (`QUEUED`) row is never deleted: it simply stays `QUEUED`. Stops at `dailyLimit` drafted. Creates `unsubscribeToken` with `randomBytes(24).toString("base64url")`. Sets `profile.lastRunAt` and clears `runLeaseUntil` in a `finally`. Per-run Serper cap: at most `dailyLimit * 2` search calls.
  - `processCandidate(hit: SearchHit | { name?: string; url: string; source: "csv" }, ctx: { profile; brand; workspaceId; siteId }, deps: DiscoverDeps): Promise<"drafted" | "no_email" | "auto_discarded" | "skipped" | "quota">` — the per-candidate body of the loop above, exported for CSV import.
  - Route: `POST` calls `claimDueSite`, runs that one site, returns `{ siteId, result, more: boolean }` (`more` = another due site exists); errors in the site are caught, logged without secrets, and still return `more`. Uses the same `authorizeCronRequest` as `app/api/internal/cron/auto-publish/route.ts` (extract it to `lib/cron-auth.ts` and use it in both).
  - Worker: based on `scripts/auto-publish-worker.js`, targeting `/api/internal/cron/prospecting`, env `PROSPECTING_INTERVAL_MINUTES` default `60`; each tick loops POSTs while the response says `more: true` (max 50 per tick), one at a time.

- [ ] **Step 1: Write tests** with in-memory fakes for search/visit/ai and a DB (use the db test pattern; skip without `QUOTA_TEST_DATABASE_URL`): 3 hits (fit 80 with role email, fit 40, no email) → `{drafted:1, noEmail:1}` and one `AUTO_DISCARDED`; a domain already prospected in another site of the workspace is skipped; dailyLimit 1 stops after first draft; PRO workspace at 100 counted → `stoppedBy:"quota"` and no `NEW` row; `free-provider-other` with `freeEmailIsBusiness:false` → `NO_EMAIL`; profile without `acknowledgedAt` → nothing runs; two concurrent `claimDueSite` → one gets the site; a workspace with 0 quota left → no Serper call at all; page cursor advances when the stub returns only already-seen domains; a domain emailed from site A 10 days ago is skipped in site B, while a domain merely `AUTO_DISCARDED` in site A is processed in site B.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `feat(prospects): daily discovery pipeline, cron route and worker`.

### Task 11: Server actions and public unsubscribe

**Files:**
- Create: `lib/prospect-actions.ts` (`"use server"`), `app/u/[token]/page.tsx`, `app/u/[token]/unsubscribe-button.tsx` (client), `app/api/public/unsubscribe/[token]/route.ts`
- Modify: `lib/validations.ts` (schemas below), `middleware.ts` (`PUBLIC_PREFIXES` add `"/u/"`), `tests/admin-middleware.test.ts` or the existing middleware test (assert `/u/abc` is public)
- Test: `tests/prospects-actions.test.ts` (pure parts: CSV parsing, schema), `tests/prospects-unsubscribe.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 7, 8, 9, 10.
- Produces (all return `{ ok: true } | { ok: false; error: string }` like `SocialActionResult`, revalidate `/${siteId}/prospects` and `/${siteId}/prospects/settings`):
  - Owner: `saveProspectProfileAction(formData)` (`ProspectProfileSchema`: offer/target/fit/exclusion/guidance ≤ 2000 chars, locations ≤ 20, links ≤ 5 absolute https URLs, queries ≤ 20, `dailyLimit` 1–30, language one of en/es/pt/fr, country 2 letters, `enabled` bool; enabling requires `acknowledge=on` the first time, stored as `acknowledgedByUserId`/`acknowledgedAt`; signature 10–600 chars required; enabling refused unless plan allows); `suggestProspectProfileAction(formData)` (refused unless the plan includes prospecting; prefill offer/target/language/locations from BrandProfile and call `suggestProspectQueries`; rate limit 10/hour per workspace); `saveMailConnectionAction` (`MailConnectionSchema`: host, port 465|587, username, password optional on update, fromName, fromAddress email, replyTo optional email, clears `verifiedAt` on change; the form receives `hasPassword` only); `testMailConnectionAction` (sends to the signed-in user's own email via `sendMail`, sets `verifiedAt`); `disconnectMailAction`; `addSuppressionAction` / `importSuppressionsAction` (textarea, one email or domain per line, ≤ 1000, workspace-scoped, reason MANUAL/IMPORT).
  - Member: `saveProspectDraftAction` (subject ≤ 120 and not `isDeceptiveSubject`, body ≤ 1200, only while `NEW|FAILED`); `reopenProspectAction` ("Write again" via `reopenProspect`; the user then edits the draft or uses `regenerateProspectDraftAction`, which re-runs `assessProspect` on a fresh `visitCandidate` — rate limited 20/hour per workspace; the new body must differ by hash from all previous ones); `discardProspectAction`; `sendProspectAction` (`claimProspectSend` with the subject and body from the form → `composeEmail` + `unsubscribeHeaders` with URLs `${appOrigin}/u/${token}` (footer) and `${appOrigin}/api/public/unsubscribe/${token}` (header) → `sendMail` → `finishProspectSend`; `SmtpSendError` `unknown` leaves `SENDING`; other codes write `FAILED` with the localized message; claim refusals map to static `en.errors` messages); `markProspectRepliedAction` (`SENT → REPLIED`, and back); `resolveUnknownProspectAction`; `importProspectsCsvAction` (owner or member; refused unless the plan includes prospecting and the profile is acknowledged; CSV with a `website` column, optional `name`; ≤ `CSV_MAX_ROWS`; rows whose domain already exists in the site are skipped; the rest are inserted as `QUEUED` with `source: CSV` and processed by the worker through `processCandidate`; the action returns counts immediately, no fetching or AI inside the request); `markProspectSentManuallyAction` (for the `mailto:` fallback: `claimProspectSend` with `manual: true`, then `finishProspectSend` sent, no SMTP).
  - `parseProspectCsv(text: string): { rows: Array<{ website: string; name?: string }>; errors: number }` (pure, exported from `lib/prospects/csv.ts`).
  - Unsubscribe: `GET /u/[token]` page renders a localized confirmation (language from the prospect's site `contentLanguage` via `lib/public-blog-i18n.ts` resolver, strings added to the public-blog i18n table, not `lib/i18n`) with one button; the button POSTs to `/api/public/unsubscribe/[token]`; that route calls `addUnsubscribe(token)` and returns 200 for both `done` and `not_found` (no enumeration); accepts `application/x-www-form-urlencoded` body `List-Unsubscribe=One-Click` and empty bodies. The page shows nothing about the sender beyond "You won't receive more emails from this sender."

- [ ] **Step 1: Write tests:** `parseProspectCsv` handles `;` and `,` separators, quoted fields, BOM, missing website → counted in errors; unsubscribe route: POST valid token → 200 and `addUnsubscribe` called (inject via a module-level `deps` object or test `addUnsubscribe` + a thin handler function `handleUnsubscribePost(token, deps)` exported from `lib/prospects/unsubscribe.ts`); **GET** on `/api/public/unsubscribe/[token]` → 405 and nothing written; the page module performs no write (it only reads); middleware treats `/u/x` as public; `sendProspectAction` path: a pure helper `buildOutgoingMail(prospect, connection, appOrigin, lang)` returns text ending with the footer URL and headers with the POST URL, signature taken from the profile — test it; the CSV core `queueCsvRows(siteId, workspaceId, rows, db)` inserts `QUEUED` rows and skips existing domains — test it.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5: Commit** `feat(prospects): server actions and one-click unsubscribe`.

### Task 12: UI — inbox, settings, report, navigation, i18n

**Files:**
- Create: `app/[siteId]/prospects/page.tsx` (inbox), `app/[siteId]/prospects/settings/page.tsx`, `app/[siteId]/prospects/report/page.tsx`, `components/prospects-inbox.tsx`, `components/prospect-card.tsx`, `components/prospect-profile-form.tsx`, `components/site-mail-connection-form.tsx`, `components/prospect-suppression-form.tsx`
- Modify: `components/sidebar-nav.tsx` (item `{ labelKey: "nav.prospects", href: "/prospects" }` after `/keywords`, add `/prospects` to `NESTED`), `lib/i18n/messages/{en,es,pt,fr}.ts` (`nav.prospects` + a `prospects.*` block), `en.errors` entries for every static message from Tasks 7, 8, 11

**Interfaces:**
- Consumes: Task 11 actions; `requireSitePage(siteId)`; `prospectAllowance`; `effectiveProspectStatus`.
- Behaviour pinned by the spec:
  - Plan without prospecting (Starter, NONE): every prospects page shows an upgrade notice linking `/billing`; no actions rendered.
  - Inbox tabs: To review (`NEW`, `FAILED`, UNKNOWN; plus a "Queued from CSV: n" line for `QUEUED`), Sent (`SENT`, `REPLIED`), Discarded (`DISCARDED`, `AUTO_DISCARDED`, `SUPPRESSED`), No email (collapsed count + list). Header shows `used / limit` this month ("Unlimited" for COMP).
  - Card: name, website link (`rel="noopener noreferrer nofollow"`, `target="_blank"`), email, fit score, reason, size; editable subject/body; buttons Discard, Send, "Write again" on `SENT`/`REPLIED` after 30 days, and when no verified SMTP connection, "Open in my email" (`mailto:` with subject + composed body including signature and footer; hidden when the encoded URL exceeds 1800 characters) + "Copy email text" + "Mark as sent" (`markProspectSentManuallyAction` from Task 11).
  - Send opens a confirmation naming recipient email and sender address before calling `sendProspectAction`.
  - Settings: profile form (with "Fill from Brand DNA" → `suggestProspectProfileAction`), legal notice + acknowledgement checkbox (shown until acknowledged), SMTP form (OWNER only; members see read-only sender), help text for Gmail app passwords / Outlook / OVH and the secondary-domain + SPF/DKIM/DMARC recommendation, suppression list form.
  - Report: last 7 days for the site: found (`createdAt`), drafted (`countedAt`), sent (`sentAt`), replied (`repliedAt`), unsubscribed (`unsubscribedAt`), and top `ProspectSignals.matched` among replied prospects.
  - Legal notice copy (en): "You are the sender of these emails and responsible for complying with the law where you and your recipients are (for example UK PECR, EU GDPR and Spain's LSSI, US CAN-SPAM). DIYSEO only finds business contact addresses that are publicly listed, and every email includes an unsubscribe link that we honour permanently." Translate to es/pt/fr.

- [ ] **Step 1:** Add i18n keys in all four files; run `npx tsc --noEmit` → keys consistent.
- [ ] **Step 2:** Build pages and components.
- [ ] **Step 3: Run** `npm test` → PASS, including `tests/i18n-raw-text.test.ts`, `tests/portuguese.test.ts`, `tests/french.test.ts`.
- [ ] **Step 4: Run** `npm run build` → succeeds.
- [ ] **Step 5: Manual check** with `npm run dev` on a COMP workspace: create profile, connect SMTP (a test mailbox), "Send test email", run `curl -X POST -H "Authorization: Bearer $CRON_SECRET" localhost:3000/api/internal/cron/prospecting`, see candidates, send one to your own address, open the footer link, unsubscribe, confirm a second send to that address is refused.
- [ ] **Step 6: Commit** `feat(prospects): inbox, settings and weekly report pages`.

### Task 13: Docs and ops

**Files:**
- Modify: `CLAUDE.md` (a "Prospecting" section under Architecture: models, `lib/prospects/*`, guardrails, the cron worker, `/u/` and `/api/public/unsubscribe` public, the accepted unsubscribe/send race, the global-vs-workspace suppression rule, SSRF posture, deploy needs `SOCIAL_TOKEN_KEY`, `SERPER_API_KEY`, `CRON_SECRET`, `NEXT_PUBLIC_APP_URL`)
- Modify: `README.md` env/worker list if it lists workers
- Vault (outside repo): `/Users/jose/JoseVault/DIYSEO/Prospecting.md` with the worker name, logs and how to trigger a run

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2: Run** `npm test && npm run build` → PASS.
- [ ] **Step 3: Commit** `docs: prospecting architecture and ops notes`.
