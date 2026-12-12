# Prospecting (find and email potential customers) — design

Date: 2026-12-12. Status: approved by the user 2026-12-13; brainstormed with the user; decisions quoted or marked as theirs below. Everything marked *(Claude's call)* can be changed by the user.

## Intent

The idea came from a serFuncionario partner (Juan): a bot that finds online academies and exam tutors every day, judges whether each one fits, and sends a personalised email about serFuncionario, with a report of who was contacted. The user (Jose) wants it **business-agnostic**, not tied to serFuncionario, and decided it is a **product feature for diyseo customers** ("vamos con el segundo caso"), not only an internal tool. We will dogfood it for serFuncionario, MyCarPlate and diyseo itself.

The value for a customer: a steady list of businesses that fit their offer, each with a public contact email and a ready-to-send personalised first email, sent from the customer's own mailbox with one click, without spamming or repeating themselves.

Juan's requirements, generalised:
- target only businesses that buy what the customer sells (for serFuncionario: academies preparing exams that serFuncionario covers);
- prefer small and mid-size targets, exclude big groups (for serFuncionario: an academy preparing 1–3 exams fits, one preparing ~10 is a big group);
- a contact log so the same recipient is never emailed more than once a month and never gets the same text twice;
- configurable: offer, target, competitors to skip, message style, frequency;
- humans validate recipients and messages first; automation later.

The user: "Quizá una parte manual, botón enviar, cuando se encuentren posibles destinatarios, etc., de momento." So in v1, **finding is automatic, sending is always a human click**.

## Goals (v1)

1. Per site, a **prospecting profile**: what the business offers, who it targets (business type, location(s), language), fit signals, exclusion signals (e.g. "prepares more than 3 exams", "is a competitor"), domains to never contact, and message guidance (tone, call to action, links such as a website or video). The first version of the profile is prefilled from the site's Brand DNA.
2. A **periodic search** finds new candidates for each enabled profile, visits each candidate's website, extracts a **public generic contact email**, and has the AI score fit against the profile with a short reason. Candidates that fit get a **personalised draft email** in the profile's language that references something concrete from their website.
3. A **candidate inbox** per site: score, reason, website, email, draft. Actions: edit draft, discard (with optional reason), **Send**, mark as replied.
4. **Send** goes from the customer's own mailbox over **SMTP** (decided by the user: option 1). If no SMTP is configured, the button becomes "Open in my email" (a `mailto:` link with subject and body) plus "Mark as sent".
5. **Guardrails enforced by the product, not optional**: B2B only; only generic role addresses published on the candidate's site; a signature that identifies the sender; a one-click unsubscribe link in every email; a permanent per-workspace suppression list; at most one email per recipient domain per 30 days; never the same text twice to the same recipient.
6. A **weekly report** per site: candidates found, sent, replied (as marked), unsubscribed, and which fit reasons led to replies.
7. Available on **Pro and Agency only** (the user's decision), with a **monthly cap per workspace** (the user's decision: "con tope mensual").

## Non-goals (v1)

- Automatic sending without a click (planned later, once the human approval rate is high).
- "Connect with Google / Microsoft" OAuth sending (Gmail send scope needs CASA verification). Possible later.
- Reading the customer's inbox to detect replies or bounces. Replies are marked by hand.
- Automatic follow-up sequences. A second email to the same recipient is a new, manually sent draft, subject to the 30-day rule.
- Contacting individuals: social networks (Instagram, Facebook, Telegram DMs), personal email addresses. Juan also floated reaching individual exam candidates on social networks; that is explicitly out (GDPR/LSSI and platform ToS).
- Open/click tracking pixels.
- Phone numbers and LinkedIn profiles of people.

## Anti-goals (a failure even if it works)

- Any email sent without an explicit click by a signed-in workspace member.
- Emailing a personal address (e.g. `maria.garcia@…`) or an address not published on the candidate's own site.
- Emailing a suppressed address or domain, or the same domain twice within 30 days, including through double clicks or retries.
- Sending through diyseo's own infrastructure or reputation (only the customer's SMTP).
- Leaking SMTP passwords to the browser, logs or error messages.
- Drafts that invent facts about the customer's business or the recipient (same rules as `project_article_facts`: only facts from the Brand DNA/profile and the candidate's site).
- Using customer-supplied SMTP host/port to reach internal addresses (SSRF).
- Burning Serper/AI money on a workspace past its cap.

## Approaches considered

1. **New section inside the diyseo app (chosen).** Accounts, plans, Stripe, Brand DNA, AI layer, cron worker, encrypted-secret pattern and the four-language UI already exist there.
2. **Separate service in the suite** (like castelo-marketing). Rejected: it would duplicate accounts, plans and billing for no gain.
3. **Inside castelo-marketing.** Rejected: file-based state, no Prisma, no customer accounts of its own yet.

Sending path (the user picked 1):
1. **Customer's own mailbox over SMTP (chosen)**, with a `mailto:` fallback.
2. Google/Microsoft OAuth: better UX, but Gmail send scope requires a yearly paid CASA assessment. Later.
3. diyseo's sending provider (SES/Resend) with the customer's domain: rejected; those providers forbid cold email and one abusive customer would hurt everyone.

## Decisions

### Where it lives

- Route: `app/[siteId]/prospects/...` (inbox) and `app/[siteId]/prospects/settings` (profile + SMTP). Nav label "Prospects" (es «Clientes potenciales», pt «Clientes potenciais», fr «Prospects»). *(Claude's call.)*
- All queries scoped by `workspaceId` (session) and `siteId` (route), per CLAUDE.md.
- Server actions in a new `lib/prospect-actions.ts`, Zod schemas in `lib/validations.ts`, pure helpers in `lib/prospects/*` (mirroring `lib/social/*`).
- UI strings in `lib/i18n/messages/{en,es,pt,fr}.ts`; must pass `tests/i18n-raw-text.test.ts`.

### Plans and caps

- New `PlanLimits.prospectsPerMonth`: Starter 0, **Pro 100, Agency 500** *(numbers are Claude's proposal, provisional until real cost per candidate is measured)*. COMP unlimited (`limitsFor` returns null). Pooled per workspace, calendar month UTC, like articles (`monthStartUtc`).
- What counts: each candidate that passes the fit filter **and gets a draft**. Searched-and-discarded candidates do not count (but are rate-limited, below).
- **Trial: included with a cap of 10 candidates** (the user's decision, 2026-12-13): enough to try it, useless for spam. Implement as a trial override of `prospectsPerMonth`, since `limitsFor("TRIAL")` otherwise returns Pro's limits.
- A cap hit stops the search for that workspace until the next month and shows a `QuotaError` with a new code (`prospectsExhausted`), localised by code like the existing quota errors.
- Plan feature lists (`PLANS[].features`) and landing copy gain one line for Pro and Agency.

### Search

- Provider: **Serper** (already integrated in `lib/serper.ts`, key `SERPER_API_KEY`), using its web search and its Maps/places search. The user topped up Serper credits on 2026-12-12. Google Places API is plan B. *(Claude's call, agreed in principle by the user.)*
- Queries are generated from the profile (business type × each location, in the profile language), e.g. "academia oposiciones prisiones Valencia". The AI proposes the query list when the profile is saved; the user can edit it. *(Claude's call.)*
- Optional **CSV import** of the customer's own list (website column required); imported rows go through the same extraction, fit and guardrails. *(Claude's call.)*
- Dedupe by the candidate's registrable website domain (`Prospect.domain`) **per site**: a domain already seen by that site (any state) is never a new candidate again for it. Across the workspace, a domain any site emailed in the last 30 days is skipped, and the 30-day and same-text rules are workspace-wide. *(Claude's call, revised 2026-12-13 after plan review: Agency sites are often different clients with different offers, so a business discarded for one must stay available to another; the workspace-wide send rules still stop one workspace from hammering a business.)* A sent prospect can be written to again after 30 days ("Write again").
- Schedule: the existing cron worker pattern (`POST /api/internal/cron/prospecting`, `Authorization: Bearer $CRON_SECRET`, a PM2 worker like `diyseo-auto-publish-worker`). Runs **daily**; each run processes at most N new candidates per site (default 10/day, editable in the profile, ceiling 30/day: Juan's "10 to 30 a day"). *(Claude's call.)*
- A hard per-run cost guard: max Serper calls and max AI calls per site per run, so a broad query cannot drain credits. Scoring (which costs an AI call even when the candidate is then discarded) is capped at 3× the site's daily limit per site per day and 150 per workspace per day. *(Claude's call.)*
- Serper's Maps/places endpoint is not wrapped yet (`lib/serper.ts` only does web search); add it alongside.

### Website visit and email extraction

- Fetch the candidate's home page plus up to 3 likely contact pages (`/contacto`, `/contact`, `/aviso-legal`, `/legal`, `/impressum`, `/mentions-legales`, and links whose text matches "contact"). *(Claude's call.)*
- Same SSRF posture as `lib/install-methods/verify-proxy.ts`: `isVerifiableHost`, resolve and require public addresses (`isPublicAddress`), one absolute deadline, same-host redirects only, response size cap. Reuse those helpers rather than copying.
- Respect `robots.txt` disallow for the fetched paths. *(Claude's call.)*
- Email must appear on the candidate's own domain's pages (mailto or plain text, including simple obfuscations like "info [at] x.com") **and** the email's domain must match the candidate's registrable website domain. **Free-provider addresses** (gmail.com, outlook.com, hotmail.com…) are accepted only when the local part is clearly a role or the business name (`academiaprisiones@gmail.com` yes, `maria.lopez82@gmail.com` no); the AI assessment judges the business-name case and must cite the evidence (the user's decision, 2026-12-13).
- **Generic-role filter**: accept only local parts from a role list (info, contacto, contact, hola, hello, hi, admin, administracion, secretaria, office, oficina, academia, atencion, comercial, ventas, sales, support, soporte, geral, bonjour, accueil…), maintained in `lib/prospects/roles.ts` and tested. Anything that looks like a person (`nombre`, `nombre.apellido`, initials) is rejected. *(Claude's call.)*
- Candidates with no acceptable email are kept as "no email" (not counted against the cap, shown in a collapsed list) so the user can see coverage.

### Fit scoring and draft

- One AI call per candidate with the profile, a cleaned text extract of the visited pages, and the rules. Returns (Zod-validated): `fit` 0–100, `reason` (one sentence, in UI language? see below), `signals` matched/excluded, `size` estimate (small / mid / large) with evidence, `subject`, `body`.
- Threshold: fit ≥ 60 and no exclusion signal → candidate shown with draft; otherwise auto-discarded with the reason kept. *(Claude's call; threshold editable later if needed.)*
- Draft language: the profile's language (default: the site's `contentLanguage`). Reason text: same language. *(Claude's call.)*
- Draft rules (in `lib/ai/prompts.ts`): short (≤ 120 words), one concrete reference to the recipient's site, only facts from the profile/Brand DNA, one call to action, links only from the profile, no fake familiarity, no "Re:"/"Fwd:" tricks. The product appends the signature and the unsubscribe footer; the AI does not write them.
- Uses the existing provider switch in `lib/ai/index.ts` (add a method to `AIGenerationService`, e.g. `generateProspectAssessment`).

### Inbox and states

`ProspectStatus`: `NEW` (has draft, awaiting decision) → `SENDING` → `SENT` → `REPLIED`; or `DISCARDED`, `AUTO_DISCARDED`, `NO_EMAIL`, `SUPPRESSED`, `FAILED` (SMTP error, can retry by clicking again). *(Claude's call.)*

- Edit draft: subject and body; saved on the prospect row.
- Send: confirmation dialog naming the recipient email and the sender address. Then a **conditional claim** (`NEW|FAILED → SENDING` with an `attemptId`, the same pattern as `claimSocialPost`), re-check suppression and the 30-day rule inside the claim, send, write the result under the `attemptId`. Timeout/unknown SMTP result leaves `SENDING` and after 5 minutes shows as unknown for the user to resolve; never retried automatically (same rule as social posts).
- "Never the same text twice": store a normalised hash of each sent body per recipient (`Prospect.domain`, workspace-wide); refuse to send a body whose hash was already sent to that recipient.
- The **30-day rule** is keyed on `Prospect.domain` across the workspace, checked inside the send claim. *(Claude's call.)*
- **Who can send:** any workspace member with access to the site can click Send; the email goes out from the site's SMTP connection and signature. Setting the connection and enabling prospecting stays OWNER-only. *(Claude's call: that is what team seats are for; the OWNER chose the mailbox.)*
- Mark as replied: manual toggle on `SENT` rows; feeds the report.

### SMTP connection

- One per site (`SiteMailConnection`): host, port (465 or 587 only), username, password encrypted with AES-256-GCM using the existing `lib/social/crypto.ts` helpers and `SOCIAL_TOKEN_KEY` (rename of the env var is out of scope), from-name, from-address, reply-to (optional). The browser only learns whether a password is set, never any of its characters. The signature (plain text, required) lives on the prospecting profile so the `mailto:` fallback has it too. *(Claude's call.)*
- Only a workspace OWNER can set or remove it (same as the Meta connection).
- "Send test email" button: sends to the signed-in user's own address, and is the only way to mark the connection as verified. Sending prospects requires a verified connection.
- SSRF: the SMTP host must resolve to a public address at connect and at send time; only ports 465/587; one deadline (connection, greeting and socket timeouts like `lib/mailer.ts`).
- Help text for Gmail (app password with 2FA), Outlook/Microsoft 365, OVH/Zimbra; and a recommendation to use a secondary sending domain with SPF/DKIM/DMARC. The product does not check DNS in v1. *(Claude's call: help text only; a DNS check can come later.)*

### Unsubscribe and suppression

- Every sent email gets a footer line (localised in the email's language) with a link to `GET /u/<token>` on the diyseo app origin (`NEXT_PUBLIC_APP_URL`), plus `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers.
- The token is a random, unguessable id stored on the prospect row. Visiting it shows a minimal confirmation page; one-click POST adds to the suppression list the exact email address, the candidate's website domain (`Prospect.domain`), and the email's domain only when it is not a free provider (so one gmail.com unsubscribe never suppresses all of gmail.com). It marks the prospect `SUPPRESSED`. **Suppression is global across all diyseo workspaces** (the user's decision, 2026-12-13): an address or domain that unsubscribed from one customer is never emailed by any other. To stop a customer from poisoning the global list with tokens they can see (the `mailto:` fallback shows them), an unsubscribe becomes global only when that email was actually sent over the customer's verified SMTP; otherwise it applies to that workspace only. *(Claude's call, from plan review.)* Accepted race: a send already in progress completes even if a global unsubscribe from another workspace lands during its SMTP exchange. Manual and imported suppressions stay per workspace; only unsubscribes are global. Public route, so it must be added to middleware's public paths and must not reveal anything but "you won't be contacted again".
- The user can add emails/domains to the suppression list manually and import a list. The suppression list is per workspace and never expires.

### Weekly report

- In-app page per site (`/[siteId]/prospects/report`) with the week's numbers and top fit reasons for replied prospects. *(Claude's call.)*
- In-app only in v1; no report email. *(Claude's call.)*

### Data model (sketch for the builder)

- `ProspectProfile` (1:1 `SiteProject`): enabled, offer, target, locations[], language, fitSignals, exclusionSignals, excludedDomains[], messageGuidance, links[], queries[], dailyLimit.
- `Prospect` (N per site): workspaceId, domain (unique per workspace), websiteUrl, name, email, source (SEARCH | CSV), query, fit, reason, size, status, subject, body, attemptId, sentAt, repliedAt, unsubscribeToken (unique), createdAt, countedAt (when it counted toward the cap).
- `ProspectSentHash`: workspaceId, domain, bodyHash, sentAt.
- `ProspectSuppression`: workspaceId (null for global unsubscribes), value (email or domain), kind, reason (UNSUBSCRIBE | MANUAL | IMPORT), createdAt; unique (workspaceId, value), with global rows checked by every workspace.
- `SiteMailConnection` as above (no signature; it is on `ProspectProfile`).

### Legal posture (product rules, not legal advice)

The product enforces: B2B only, generic published role addresses, sender identification, one-click unsubscribe honoured immediately and permanently, 30-day spacing, low daily volume, human click per email. The settings page shows a short notice that the customer is the sender and responsible for complying with their local law (UK PECR, Spain LSSI/GDPR, US CAN-SPAM differ), and the customer (an OWNER) must tick an acknowledgement before enabling prospecting; stored with the user id and timestamp, per site. *(Claude's call.)* Wording of that notice should be checked by someone with legal knowledge before launch.

## Rollout

1. Build behind plan gating (Pro/Agency/COMP); dogfood on the serFuncionario site in our COMP workspace first, with Juan reviewing the first days of candidates and drafts.
2. Serper credits: topped up 2026-12-12.
3. Set up a secondary sending domain for serFuncionario with SPF/DKIM/DMARC (the OVH Zimbra + Cloudflare playbook) and warm it up 2–3 weeks while building.
4. Measure cost per counted candidate (Serper + AI) and revisit the 100/500 caps before announcing it on the landing.

## Decided after the builder check (2026-12-13)

The user agreed to all three proposals: unsubscribes are global across diyseo; free-provider addresses only with a role or business-name local part; trial included with a cap of 10.

## Left to the builder

Exact page layout, component split, migration details, query generation prompt wording, the exact role-address list, how many pages per candidate within the stated ceiling, the shape of cron batching, and test coverage, following the existing patterns (`lib/social/*`, `lib/install-methods/*`, `tests/*.test.ts`).
