# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev                      # Next.js dev server on :3000
npm run build                    # production build
npm run start                    # run the built app
npm run lint                     # next lint (not configured; do not rely on it)
npm test                         # tsx --test tests/*.test.ts

npm run prisma:generate          # regenerate Prisma client (also runs postinstall)
npm run prisma:migrate           # create + apply a new dev migration
npm run prisma:migrate:deploy    # apply committed migrations (prod + CI)
npm run prisma:seed              # run prisma/seed.ts (demo workspace/site/articles)
```

Tests are plain `node:test` files run through `tsx` (`npm test`). `npm run lint` is not configured.

`prisma.config.ts` manually loads `.env.local` then `.env` before invoking Prisma, so Prisma CLI commands pick up `DATABASE_URL` without a separate dotenv step. `postinstall` runs `prisma generate`, so after `npm install` the client is always in sync with `prisma/schema.prisma`.

## Architecture

Next.js 15 App Router + React 19 + Prisma (PostgreSQL) + Tailwind + Zod. TypeScript path alias `@/*` maps to the repo root.

### Two parallel surfaces on one app

The app serves two distinct audiences from the same Next process, split by route prefix:

- **User workspace** — auth-gated. Routes at `/`, `/settings`, `/new-site`, and the multi-tenant tree under `app/[siteId]/...` (dashboard, `brand-dna`, `articles`, `articles/[articleId]`, `articles/new`, `keywords`, `calendar`, `analytics`). `[siteId]` is the active site within the user's workspace; pages in this signed-in `[siteId]` area (not `/admin`, which is global and has its own guards) must always scope Prisma queries by both `workspaceId` (from session) and `siteId` (from the route param).
- **Public blog + widget feed** — unauthenticated. Routes under `app/blog/...` (`/blog`, `/blog/[siteId]`, `/blog/[siteId]/[slug]`, plus `rss.xml`, `atom.xml`, `sitemap.xml`, and `/blog/robots.txt`), and JSON endpoints under `app/api/public/sites/[siteId]/{articles,config}`. These must only ever return `PUBLISHED` articles and must not leak workspace-internal fields.
  - Blog chrome language (titles, navigation, empty states, dates, feed `<language>`) follows the site's `BrandProfile.contentLanguage` through `lib/public-blog-i18n.ts`: en/es/pt/fr only (pt-BR resolves to pt, fr-CA to fr), anything unrecognized falls back to English. `public/embed.js` keeps an ES5 copy of the resolver; both are tested against `tests/fixtures/blog-locale-cases.ts`. `<html lang>` stays `en` (one static root layout); the language is set on `<main>`.

`public/embed.js` is the third-party widget script served at `/embed.js`. It reads `data-site` / `data-base-path` / `data-theme` / `data-title` from the `<script>` tag and fetches from `/api/public/sites/:siteId/{articles,config}`. The public API response shape (see README) and the embed script's attribute contract are load-bearing — downstream sites depend on them, so don't change field names or status semantics without intent.

### Admin area (`/admin`)

Operator panel (dashboard, users, per-user plan actions, payments, analytics), separate from the user workspace above.

- Gated by `ADMIN_EMAILS` (comma separated, case-insensitive; unset means nobody is admin) through the four helpers in `lib/admin-auth.ts`: `getAdmin`, `requireAdmin` (pages/layout), `requireAdminAction` (server actions), `adminRouteGuard` (route handlers).
- Middleware does not make the admin decision (it only sees a cookie and skips URLs with a dot), so every admin page, route handler and action must call its helper.
- Deploy: an `ADMIN_EMAILS` address must also be able to sign in (listed in `ALLOWED_EMAILS`, or `SIGNUP_OPEN=true`). `ADMIN_EMAILS` must be set in the server `.env` before deploying: unset fails closed, and `/admin` (including backups and restore) returns 404 for everyone.
- Grant COMP checks the workspace's pending Stripe Checkout (read-only) before its transaction; a `complete` session is reconciled via `syncWorkspaceFromStripe` first. Accepted race: a Checkout can still be created in the milliseconds between that pre-check and the plan transaction (`startCheckout` takes `lockWorkspace`, the admin check runs before it).
- Stripe is read-only from the admin; revenue and payments are cached 5 minutes.
- Plan actions (grant/revoke COMP, extend trial) go through `lib/admin-plan-service.ts` under `lockWorkspace`, with an idempotent `opId` and an `AdminAuditLog` row.

### Social posts

The article page can turn an article into Facebook, Instagram, X and LinkedIn posts (spec: `docs/superpowers/specs/2026-11-17-social-posts-design.md`).

- Models: `SiteSocialConnection` (one per site; holds the Meta **Page** token, AES-256-GCM with `SOCIAL_TOKEN_KEY`; only `tokenLast4` ever reaches a page) and `SocialPost` (one per article and network, `@@unique([articleId, network])`).
- Code: pure helpers in `lib/social/*` (limits, rules, crypto, Graph client with injectable `fetch`, image crop, share URLs), actions in `lib/social-actions.ts`, UI in `components/social-posts-panel.tsx` and `components/site-social-connection-form.tsx`.
- Facebook and Instagram publish through the Graph API. X and LinkedIn only open their compose screens (intent URLs): there is no API.
- No double posting:
  - every post write is conditional on its status;
  - publish claims first (`claimSocialPost`) and writes the result under its `attemptId`;
  - a 5xx, timeout or network error on the publishing call leaves the post PUBLISHING, and after 5 minutes it shows as UNKNOWN for the user to resolve. It is never retried automatically.
- `GET /api/public/sites/[siteId]/social-image/[articleId]` is public: it serves a JPEG of the cover of PUBLISHED articles only, from local `/uploads` covers only (no remote fetch).
- Deploy needs `SOCIAL_TOKEN_KEY` (`openssl rand -base64 32`); without it connecting and publishing fail closed, and drafts still work. Photo posts also need an absolute `NEXT_PUBLIC_APP_URL`, because Meta fetches the image from it.

### Prospecting

Finds businesses that fit a site's offer, drafts a first email for each and lets the user send it (spec: `docs/superpowers/specs/2026-12-12-prospecting-design.md`). Nothing is ever sent without the user pressing send.

- Models: `ProspectProfile` (one per site: offer, target, queries, `dailyLimit` 10 by default and 30 at most, `enabled`, and the user's acknowledgement), `Prospect` (unique `(siteProjectId, domain)`; `countedAt` is what counts against the plan), `ProspectSentHash`, `ProspectSuppression` and `SiteMailConnection` (one per site; the SMTP password is AES-256-GCM with `SOCIAL_TOKEN_KEY`).
- Code: `lib/prospects/*` (`discover` pipeline and run lease, `search` via Serper, `visit` + `extract`, `claim` send guardrails, `suppression`, `quota`, `smtp`, `rules` constants), actions in `lib/prospect-actions.ts`, and the inbox, settings and weekly report pages under `app/[siteId]/...`.
- Runner: PM2 `diyseo-prospecting-worker` (`scripts/prospecting-worker.js`, every `PROSPECTING_INTERVAL_MINUTES`, 60 by default) POSTs `/api/internal/cron/prospecting` with `CRON_SECRET`. One site per call, leased for 15 minutes with a conditional update; a run stops starting new searches and candidates after 4 minutes, or after 3 AI assessment failures in a row (those candidates are made retryable; an isolated failure is discarded). A search that fails (Serper timeout or error) skips its query for that run; 3 in a row, or every search failing, stop it with `search`. An AI answer is cut to size on cosmetic fields; a body over the word limit gets one retry told its real count, and failures log only the failing paths. The worker calls again while the response says `more`, up to 50 calls per tick; a tick ends early on any 4xx response or after 3 failed calls in a row.
- Plans: Pro 100, Agency 500 and trial 10 prospects a month; COMP has no limit; Starter has none included. `assertProspectQuota` takes `lockWorkspace` and the prospect gets `countedAt` in the same transaction. AI scoring is reserved before each call (`reserveScoring`), capped per site and at 150 a day per workspace; a draft rewrite counts toward the same caps (`rewrittenAt`, once per prospect per UTC day). A site whose site or workspace cap is reached is not claimed by the cron, so it keeps its place for the next day.
- Guardrails (`claimProspectSend`, all under `lockWorkspace`): the prospect must be NEW or FAILED, SMTP needs a verified connection, and the email, its domain and the email's domain (free providers excluded) must not be suppressed. A domain is not contacted again for 30 days, and the same body (normalized hash) is never sent twice to a domain. Each email carries an unsubscribe link and `List-Unsubscribe` one-click headers, which need an absolute `NEXT_PUBLIC_APP_URL`.
- Suppression scope: an unsubscribe is global (`workspaceId` null) only when the email went out over SMTP. A manual (`mailto:`) send suppresses only inside its own workspace, so a token holder cannot poison the global list.
- Public unsubscribe: `/u/[token]` (confirmation page) and `POST /api/public/unsubscribe/[token]` (RFC 8058). GET never unsubscribes, and every token gets the same 200. Both are public in middleware.
- Accepted race: a send already SENDING completes even if an unsubscribe lands meanwhile. The finish step then marks it SUPPRESSED and, for SMTP, ensures the global rows.
- SMTP outcome follows the phase the session reached (`runSmtpSession`): a failure before the body is `rejected`, EAUTH is `auth`, and a failure once the body started is `unknown`. An unknown outcome is never retried automatically: SENDING after 5 minutes shows as UNKNOWN and the user resolves it.
- SSRF: `SiteMailConnection.host` is user-controlled, so `sendMail` checks `isVerifiableHost`, every resolved address must be public, and it connects to the vetted IP (TLS verifies the host name). Only ports 465 and 587; errors are fixed strings with no server reply. Visiting candidate sites (`lib/prospects/visit.ts`) uses the same public-address check on every hop, reads `robots.txt` before the home page (nothing else is fetched when `/` is disallowed), follows up to 3 redirects that stay on the candidate's registrable domain with no https-to-http downgrade, and works under one 8 s deadline. Do not weaken either guard.
- Migrations: the partial unique index `ProspectSuppression_global_value_key` (global rows, `workspaceId` null) is hand-written, since Prisma cannot express it. `prisma migrate dev` will generate a `DROP INDEX` for it: remove that line from every future generated migration.
- Angles: `ProspectAngle` (at most 3 active per site; removing one archives it with `archivedAt`, it is never deleted). They are saved with the profile under `lockWorkspace` (`lib/prospects/angles-db.ts`). Each new draft gets the active angle with the fewest drafts (`countedAt`) in the last 30 days (`chooseAngleFor`); its name and guidance go into the draft prompt and it is stored as `Prospect.angleId`. The inbox shows the angle, and a rewrite can pick another one.
- Problem-first drafts: `ProspectProfile.painPoints` (up to 4 lines) and `objection` are optional. When `painPoints` is set, the draft prompt (`buildProspectAssessmentSystemPrompt`, also used by rewrites) asks for a hook, 2 to 4 pains as a plain-text list presented as patterns seen in similar businesses (never facts about the recipient), the solution, the objection answered and one call to action; with an angle, the hook follows it. When `painPoints` is empty, the objection is ignored and the draft keeps its plain shape. A draft body has at most 170 words and 1600 characters (`DRAFT_MAX_WORDS` / `DRAFT_MAX_CHARS` in `lib/prospects/draft-limits.ts`, re-exported from `rules.ts`).
- Rewrites: a rewrite that does not store a new draft (AI failure, same text, not editable, any throw) gives the day's rewrite back. `reserveScoring` returns the previous `rewrittenAt`, and `releaseRewrite` restores it with a compare-and-set.
- Report: `/prospects/report` keeps the 7-day cards. It adds an 8-week chart (Monday-UTC weeks, each event in its own week), a per-angle cohort table (emails sent in the window, and how many of those replied or unsubscribed) and the sent list, 50 per page. The logic is in `lib/prospects/report.ts`.
- Reply reading: with `imapEnabled` and a verified read (`imapVerifiedAt`), `POST /api/internal/cron/prospect-replies` (`CRON_SECRET`) reads one due mailbox per call. The PM2 worker has a second loop for it, every `PROSPECT_REPLIES_INTERVAL_MINUTES` (15 by default), calling again while the response says `more`. A mailbox is leased for 5 minutes (`imapLeaseUntil`, conditional update), is read at most every 10 minutes and a run stops after 90 s. The code is `lib/prospects/replies.ts` and `reply-rules.ts`; `imapflow` reads and `mailparser` parses.
- The mailbox is read-only: INBOX is opened read-only, bodies are fetched with PEEK, and no flag is set and nothing is moved or deleted. Only port 993 with direct TLS, up to 200 messages per call and 64 KB of body per matched message. The cursor (`imapUidValidity` + `imapLastUid`) only moves past messages handled without a throw; a new UIDVALIDITY or a first read starts from the site's first SMTP send, at most 60 days back.
- Anti-spoofing: only our own Message-ID, in `In-Reply-To` / `References` or in the original headers of a bounce (plus the recipient for a bounce), may suppress or mark a prospect BOUNCED. A match by sender or domain is weak: it counts as a reply and is classified, and a weak STOP shows a button the user presses. Everything suppressed here is workspace-scoped, and free-provider domains are never suppressed.
- Classification: the AI gets the subject and at most 2,000 characters, as untrusted data, with a 20 s timeout per call. It is capped at 100 a day per workspace (`ProspectReplyUsage`, UTC day) and 3 attempts per prospect; retries use the subject and snippet, since the full text is never stored.
- Retention: only a snippet of at most 300 characters (quotes and signature removed) and the subject are kept, and they are purged 180 days after `repliedAt` at the start of every replies cron call, whether or not reading is still on. Never log a body, snippet, subject or sender address.
- SSRF: `SiteMailConnection.imapHost` is user-controlled, so `lib/prospects/imap.ts` applies the same checks as `sendMail` (`isVerifiableHost`, every resolved address public, connect to the vetted IP with TLS verifying the host name, fixed error codes). Do not weaken it.
- Deploy needs `SERPER_API_KEY`, `CRON_SECRET`, `SOCIAL_TOKEN_KEY` (without it connecting a mailbox fails closed) and an absolute `NEXT_PUBLIC_APP_URL`; `PROSPECTING_INTERVAL_MINUTES` and `PROSPECT_REPLIES_INTERVAL_MINUTES` are optional.

### Install methods (SEO attribution)

The install card on the site dashboard offers the widget snippet plus two ways to serve the blog under the client domain.

- **Reverse proxy:** configs for Cloudflare, Nginx and Apache are generated in `lib/install-methods/proxy-configs.ts`. The proxy must send `X-Forwarded-Host`; `lib/public-urls.ts` then emits client-host canonicals. `POST /api/internal/sites/[siteId]/verify-proxy` fetches `https://<site domain>/blog` and checks the `diyseo-site` meta marker (emitted by the blog index) and the canonical host. `SiteProject.domain` is user-controlled, so the fetch is SSRF-guarded (`isVerifiableHost`, public-address check at connect time, one absolute deadline, one same-host redirect). Do not weaken that guard.
- **Static export:** `POST /api/internal/sites/[siteId]/export` renders the site's public pages through the app's own origin with the client `x-forwarded-host`, inlines the stylesheets, strips scripts and returns a ZIP (limits in `EXPORT_LIMITS`). `staticExportedAt` is the start of the export; "changed since export" is computed in `lib/install-methods/export-status.ts`.
- Both routes sit under `/api/internal/sites`, which middleware does not protect, so each calls `denyUnlessSiteOwner` first (`tests/install-guards.test.ts`).

### Auth and middleware

NextAuth v5 (beta) with Google provider, database session strategy, Prisma adapter.

- `auth.config.ts` is the edge-safe config (providers + `authorized` callback). Used by both `middleware.ts` and `lib/auth.ts`.
- `lib/auth.ts` is the full server config with the Prisma adapter, session callback, and an `ensureUserWorkspace` hook that runs on `signIn` to provision a `Workspace` + default `SiteProject` + `BrandProfile` for new users.
- `middleware.ts` is a custom, edge-safe cookie check, not the `authorized` callback: on every non-asset route (it skips URLs with a dot) it redirects to `/` when no session cookie exists, except for a short list of public paths (`/`, `/blog`, `/api/auth`, `/api/public`, `/api/v1`, the Stripe webhook, and a few others). It only checks that a cookie exists, so every page and action still validates the session itself.
- `types/next-auth.d.ts` extends the session to include `user.id` and `user.workspaceId`.
- `session.user.workspaceId` is the canonical scope for admin reads/writes — use it rather than re-deriving ownership from `user.id`.

### Data model (prisma/schema.prisma)

`User ──1:1── Workspace ──1:N── SiteProject ──1:1── BrandProfile` and `SiteProject ──1:N── {Article, Keyword}`. `Article.keywordId` is a nullable FK with `SetNull`. `Article` has a composite unique `(siteProjectId, slug)` and an index on `(siteProjectId, status, publishedAt)` — public listings rely on this index. `ArticleStatus` is `DRAFT | PUBLISHED`; `KeywordStatus` is `NEW | USED`.

### Signed-in UI language (en/es/pt/fr)

The signed-in app (not `/admin`, landing, legal pages or the public blog, which has its own `lib/public-blog-i18n.ts`) is multilingual through the in-house layer in `lib/i18n/`, with no URL prefix and no dependency.

- The locale is `"en" | "es" | "pt" | "fr"` (Portuguese is pt-PT, French is fr-FR; a pt-BR or fr-CA browser also gets it), read from the `diyseo-locale` cookie (set by the switcher through `setUiLocale`), else the best `Accept-Language` match, else English. English output must stay identical to the original strings.
- Add a string in `lib/i18n/messages/en.ts` (the exact English), `es.ts` (Spain Spanish, informal tú) and `pt.ts` (European Portuguese, informal tu) and `fr.ts` (France French, formal vous, no-break space before `: ; ? !`); `tsc` fails if the keys differ and `tests/portuguese.test.ts` / `tests/french.test.ts` check placeholders. Server code: `const t = await getT()`; client components: `useT()`. Dates and numbers go through `formatDate`/`formatNumber` with the active locale (never change the time zone); counts use separate `*One`/`*Other` keys.
- Messages that come from Zod schemas, static `lib/*` errors or static action successes are English strings looked up by exact text in `en.errors`/`en.notices` (`localizeMessage` / `useLocalizeMessage`); a new one must be added there with a unique English value. Messages with runtime values never go through that lookup: use `t(key, vars)` in the action, or give the error a `code` and `vars` and map it by code (see `lib/provider-error.ts`, `lib/quota-error.ts` and their `localize*` helpers, tested in `tests/i18n-dynamic-errors.test.ts`).
- The landing has four fixed-language URLs: `/` (English, prices in pounds), `/es` (Spanish), `/pt` (Portuguese) and `/fr` (French), all three in euros, with hreflang alternates. Copy lives in `lib/landing/copy.ts`; plan texts come from the app's `billing.plans.*`. Middleware sets `x-diyseo-page-locale` for those paths only (the root layout uses it for `<html lang>`), and signing up from `/es`, `/pt` or `/fr` sets the `diyseo-locale` cookie to that language.
- Currency: the six live prices are GBP with an EUR `currency_options` entry (same amounts). `checkoutCurrency` (lib/billing-currency.ts) picks the Stripe customer's existing currency, else GBP for the English UI and EUR for Spanish, Portuguese and French; the billing page shows prices in that same currency.
- `tests/i18n-raw-text.test.ts` scans every `.tsx` under `app/` and `components/` for raw English JSX text and text attributes (`placeholder`, `title`, `aria-label`, `alt`, `label`, `description`). A new screen must pass it; the only exceptions are the reasoned `IGNORED_FILES` entries.

### Server actions + validation

`lib/actions.ts` (`"use server"`) is the entry point for every admin mutation (create/update site, brand DNA, article CRUD, status toggle, scheduling, keyword assignment). Actions read `FormData`, parse through a Zod schema from `lib/validations.ts`, mutate via `lib/prisma.ts`, then call `revalidatePath` and/or `redirect`. When adding a mutation, follow this pattern — add the Zod schema in `lib/validations.ts`, add the server action in `lib/actions.ts`, and pass the action to a client form component rather than building a `/api/internal` route.

### AI layer

`lib/ai/index.ts` picks a provider by `AI_PROVIDER` env (`gemini` | `deepseek`) and returns an `AIGenerationService` (`lib/ai/types.ts`) with two methods: `generateArticle(ArticleGenerationContext)` and `generateBrandDNA(BrandDNAGenerationContext)`. Both return Zod-validated shapes (`GeneratedArticleInput`, `GeneratedBrandDNAInput`) from `lib/validations.ts`. Prompts live in `lib/ai/prompts.ts`. New providers: add a class implementing `AIGenerationService`, register it in the switch in `index.ts`.

`lib/generate-article.ts` and `lib/generate-brand-dna.ts` are the higher-level orchestration called from server actions — they load the `BrandProfile`, call the AI service, validate, and persist.

### Known edges to watch

- `NEXT_PUBLIC_APP_URL` is used to build absolute URLs in feeds/sitemap/robots and in the embed snippet — setting this wrong in prod breaks canonical links and feed discovery.
- The app relies on `ensureUserWorkspace` at sign-in time to guarantee every authenticated user has exactly one workspace and at least one site. Admin pages assume this invariant and can 404 or crash if it's bypassed.
- The Docker image does not run migrations or provision Postgres — `npm run prisma:migrate:deploy` must be run against the target DB before serving traffic.
