# Site name/domain edit + placeholder-domain block — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Owners can edit a site's name and domain; while a site's domain is a placeholder, article generation (manual and automatic), SERP checks, proxy verification and export are blocked with a localized notice.

**Architecture:** One pure module `lib/site-domain.ts` decides what a placeholder domain is and what a domain change resets. Validation, the new `updateSite` action, the generation guard, the scheduler and the notices all call it. No schema migration.

**Tech Stack:** Next.js 15 App Router, React 19 server actions, Prisma, Zod, in-house i18n (`lib/i18n`), `node:test` via `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-03-site-domain-edit-design.md`

## Global Constraints

- Branch `feat/site-domain-edit` from `main`. No per-task commits: the user's rule is a `consenso` review before every commit, so there is one commit at the end (Task 5).
- Placeholder hosts: `example.com`, `example.org`, `example.net` (a leading `www.` ignored, case-insensitive), plus anything `siteOrigin()` rejects (IP, localhost, `.local`, no dot, unparsable).
- Only the workspace OWNER edits a site (`requireOwner`, like `transferSite`). Prisma writes scoped by `workspaceId` + `siteId`.
- Success texts without runtime values go in `en.notices` (exact-text lookup), like the other actions; errors as below.
- Every new string in `lib/i18n/messages/{en,es,pt,fr}.ts`: es = Spain Spanish, informal tú; pt = European Portuguese, informal tu; fr = vous, no-break space before `: ; ? !`. Static error/success texts go in `en.errors` / `en.notices` with unique English values (exact-text lookup).
- Do not touch the SSRF guard (`isVerifiableHost`, connect-time check), the public API shape, or the embed contract.
- Brand DNA generation stays allowed on a placeholder domain.

## Review Focus

1. Domain typed as `planificaprisiones.es` (no scheme) in the edit form → the form must reject it with the existing URL message, the same as create (a URL is required). Test in Task 1.
2. `https://www.example.com/` or `HTTPS://EXAMPLE.ORG` → placeholder. Test in Task 1.
3. Changing only `https://x.com` → `https://www.x.com/` is NOT a host change: proxy verification and Search Console stay. Test in Task 1 (`domainChangeResets`).
4. Auto-publish enabled on a placeholder site → the scheduler skips it silently, with no failed attempt and no AI call. Test in Task 3 (pure filter).
5. A member (not owner) posts the edit action directly → owner-only error, no write. Covered by reusing `requireOwner`; checked in Task 5 manually.

---

### Task 1: `lib/site-domain.ts` + domain rule in the schemas

**Files:**
- Create: `lib/site-domain.ts`
- Modify: `lib/validations.ts` (`CreateSiteSchema`, new `UpdateSiteSchema` + `UpdateSiteInput` type)
- Modify: `lib/i18n/messages/{en,es,pt,fr}.ts` (`errors`)
- Test: `tests/site-domain.test.ts`

**Interfaces:**
- Produces:
  - `siteOrigin` MOVES here from `lib/site-pages.ts` (which re-exports it, so existing imports keep working). `lib/site-domain.ts` must stay browser-safe: no `node:*` imports, since a client component imports it (Task 4). `lib/site-pages.ts` dynamically imports `node:dns/promises`.
  - `isPlaceholderDomain(domain: string | null | undefined): boolean`
  - `domainHostKey(domain: string): string | null`: lower-case host without `www.`, null if unparsable.
  - `domainChangeResets(oldDomain: string, newDomain: string): { proxyVerifiedAt?: null; searchConsolePropertyUrl?: null; searchConsoleConnectedAt?: null }`: `{}` when the host keys are equal, else all three set to `null`.
  - `PLACEHOLDER_DOMAIN_MESSAGE = "Use your website's real domain, not an example one."`
  - `UpdateSiteSchema = z.object({ name, domain })`: name and domain rules are the same as `CreateSiteSchema`, and the domain gets `.refine(d => !isPlaceholderDomain(d), PLACEHOLDER_DOMAIN_MESSAGE)`. `CreateSiteSchema.domain` gets the same refine.

- [ ] **Step 1: Write failing tests** in `tests/site-domain.test.ts`:
  - `isPlaceholderDomain`: true for `https://example.com`, `https://www.example.com/`, `HTTPS://EXAMPLE.ORG`, `example.net`, `https://example.net`, `http://localhost:3000`, `https://192.168.1.1`, `""`, `null`, `"not a url"`; false for `https://planificaprisiones.es`, `https://serfuncionario.com/`, `https://example.com.es`, `https://myexample.com`.
  - `domainChangeResets("https://x.com", "https://www.X.com/")` deepEquals `{}`; `domainChangeResets("https://example.com", "https://planificaprisiones.es")` deepEquals all three keys `null`.
  - `UpdateSiteSchema.safeParse({ name: "Planifica Prisiones", domain: "https://planificaprisiones.es" }).success === true`; with `domain: "https://example.com"` the first issue message is `PLACEHOLDER_DOMAIN_MESSAGE`; with `domain: "planificaprisiones.es"` the first issue is `"Must be a valid URL (e.g., https://yourdomain.com)"`.
  - `CreateSiteSchema` rejects `https://example.com` with `PLACEHOLDER_DOMAIN_MESSAGE`.
- [ ] **Step 2:** `npx tsx --test tests/site-domain.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement.** `isPlaceholderDomain` = `siteOrigin(domain ?? "") === null` or the host key is in the set of three. Change the existing URL message in `CreateSiteSchema` from `…https://example.com)` to `…https://yourdomain.com)` (the old one suggested the now-forbidden domain); update its `en.errors` entry and the es/pt/fr values. Add `PLACEHOLDER_DOMAIN_MESSAGE` to `en.errors` (and es/pt/fr).
- [ ] **Step 4:** `npm test` → all pass, including `i18n-validation-messages` (the new Zod message must be in the catalog) and `french`/`portuguese`.

### Task 2: Edit name and domain from Settings

**Files:**
- Modify: `lib/workspace-operations.ts` (add `updateSiteInWorkspace`, `EDIT_OWNER_ONLY`)
- Modify: `lib/actions.ts` (add `updateSite`)
- Create: `components/site-edit-form.tsx`
- Modify: `app/[siteId]/settings/page.tsx` (row, owner only, before Transfer)
- Modify: `lib/i18n/messages/{en,es,pt,fr}.ts`

**Interfaces:**
- Consumes: `UpdateSiteSchema`, `UpdateSiteInput`, `domainChangeResets` (Task 1).
- Produces:
  - `EDIT_OWNER_ONLY = "Only the workspace owner can edit sites."` (in `en.errors` too).
  - `updateSiteInWorkspace(workspaceId: string, siteId: string, data: UpdateSiteInput): Promise<{ siteName: string } | null>`: in one `prisma.$transaction`: reads the site by `{ id, workspaceId }` (null if missing), then `updateMany({ where: { id, workspaceId }, data: { name, domain, ...domainChangeResets(old.domain, data.domain) } })`.
  - `updateSite(siteId: string, _prev: ActionState, formData: FormData): Promise<ActionState>`: `requireOwner()` FIRST (Forbidden → `{ error: EDIT_OWNER_ONLY }`), then trim the fields and run `UpdateSiteSchema.safeParse`, then `orNotFound(...)`. Revalidate `/settings`, `revalidatePath(`/${siteId}`, "layout")` and `revalidatePath(`/blog/${siteId}`, "layout")`. Success: `{ success: SITE_UPDATED }` with `SITE_UPDATED = "Site updated."` in `en.notices` (+ es/pt/fr); the form shows it through `localizeMessage`.
  - `SiteEditForm({ siteId, name, domain }: { siteId: string; name: string; domain: string })`: the same open/close pattern as `SiteTransferForm`. Inputs `name` (text, required) and `domain` (`type="text"` like `create-site-form.tsx`, so the localized Zod message shows instead of the browser tooltip; required, defaultValue = current, placeholder `t("settings.edit.domainPlaceholder")` = `https://yourdomain.com`).
- New keys under `settings.edit`: `open` "Edit", `title` "Edit site", `description` "Your website's name and address. Articles link to this domain.", `nameLabel` "Site name", `domainLabel` "Website domain", `domainPlaceholder` "https://yourdomain.com", `cancel` "Cancel", `save` "Save", `saving` "Saving...", `domainChangeNote` "Changing the domain resets the proxy check and the Search Console property.".

- [ ] **Step 1:** Implement the operation, action, form and row. Add the i18n keys in all four files.
- [ ] **Step 2:** `npx tsc --noEmit` passes (catches key-parity drift); `npm test` passes, including `i18n-raw-text` and `french` placeholder checks.

### Task 3: Block generation on a placeholder domain

**Files:**
- Modify: `lib/site-domain.ts` (error class + filter)
- Modify: `lib/generate-article.ts` (`getSiteGenerationContext`)
- Modify: `lib/auto-publish.ts` (`generateNextAutoArticleForSite`, `runAutoPublishScheduler`)
- Modify: `app/api/internal/sites/[siteId]/articles/generate/route.ts`, `lib/actions.ts` (auto-generate error branch)
- Modify: `lib/i18n/messages/{en,es,pt,fr}.ts` (`errors`)
- Test: `tests/site-domain.test.ts`

**Interfaces:**
- Produces:
  - `DOMAIN_REQUIRED_MESSAGE = "Set your website's domain in Settings before generating articles."`
  - `class DomainRequiredError extends Error` (message = `DOMAIN_REQUIRED_MESSAGE`, `name = "DomainRequiredError"`).
  - `assertRealDomain(domain: string): void`: throws `DomainRequiredError` when `isPlaceholderDomain`.
  - `withRealDomain<T extends { domain: string }>(sites: T[]): T[]`: drops the placeholder ones.

- [ ] **Step 1: Failing tests:** `assertRealDomain("https://example.com")` throws `DomainRequiredError` with that exact message; `assertRealDomain("https://planificaprisiones.es")` does not throw; `withRealDomain([{id:"a",domain:"https://example.com"},{id:"b",domain:"https://x.es"}])` returns only `b`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement.
- [ ] **Step 4: Wire it in.** `getSiteGenerationContext` calls `assertRealDomain(site.domain)` right after the not-found check. This covers manual generation, keyword suggestions and auto-publish, all before any credit is reserved or the AI is called. `generateNextAutoArticleForSite` selects `domain` and calls `assertRealDomain` before `assertHasArticleCredit`. `runAutoPublishScheduler` selects `domain` and applies `withRealDomain` to `sites` before counting. The error text reaches the UI through the actions' existing `error.message` path; add `DOMAIN_REQUIRED_MESSAGE` to `en.errors` (+ es/pt/fr) so `localizeMessage` translates it. Add `app/api/internal/sites/[siteId]/articles/generate/route.ts` to this task: catch `DomainRequiredError` next to the quota branch and return `400 { error: (await getLocalizeMessage())(DOMAIN_REQUIRED_MESSAGE) }`. Without that it falls into the generic 500. The auto-generate action (`lib/actions.ts`, near line 690) returns `{ error: DOMAIN_REQUIRED_MESSAGE }` for that error; its form already localizes `state.error`.
- [ ] **Step 5:** `npm test` passes.

### Task 4: Notices (banner, SERP, proxy, export)

**Files:**
- Modify: `app/[siteId]/layout.tsx` (select `domain`; banner under the header, outside `BlogOnly` so blog-only sites see it too)
- Modify: `app/[siteId]/analytics/page.tsx` (skip `runLiveSerpCheck` when placeholder; show `analytics.serpSetDomain`)
- Modify: `components/install-reverse-proxy-panel.tsx` (when `isPlaceholderDomain(siteDomain)`, show `install.proxy.setDomainFirst` instead of the configs and the Verify button)
- Modify: `app/api/internal/sites/[siteId]/verify-proxy/route.ts` (placeholder → 400 `{ ok: false, message: t("install.verifyResult.setDomain") }`, before `verifyProxy`. Also save the result conditionally: `updateMany({ where: { id: siteId, domain: site.domain }, … })`, so a verification of the old domain cannot mark a domain that was changed mid-check as verified)
- Modify: `app/api/internal/sites/[siteId]/export/route.ts` (extend the existing `!isVerifiableHost(host)` check with `|| isPlaceholderDomain(site.domain)`, reusing `install.exportResult.setDomain`)
- Modify: `lib/i18n/messages/{en,es,pt,fr}.ts`

**Interfaces:** Consumes `isPlaceholderDomain` (Task 1).

New keys: `shell.domainNotice.title` "Set your website's domain", `shell.domainNotice.owner` "Articles can't be generated until this site has its real domain. It's still the example one.", `shell.domainNotice.member` "Articles can't be generated until this site has its real domain. Ask the workspace owner to set it.", `shell.domainNotice.link` "Set the domain", which links to `/${siteId}/settings`. Also `analytics.serpSetDomain` "Set your website's domain in Settings to check live rankings.", `install.proxy.setDomainFirst` "Set your website's domain in Settings first; the proxy setup is built for it.", and `install.verifyResult.setDomain` "Set your website's domain in Settings before verifying.".

- [ ] **Step 1:** Implement. The banner uses the existing amber/notice styling in the codebase (grep for an existing warning box and reuse its classes). `isOwner` is already computed in the layout.
- [ ] **Step 2:** `npx tsc --noEmit` and `npm test` pass. `tests/install-guards.test.ts` still passes: `denyUnlessSiteOwner` stays first in both routes.

### Task 5: Verify, review, commit

- [ ] **Step 1:** `npm test`, `npx tsc --noEmit` and `npm run build` all pass.
- [ ] **Step 2:** Manual check with `npm run dev` against the local DB. On a site with `https://example.com`: the banner shows; generating an article shows the localized error in es and en; the analytics SERP check shows the notice; the install proxy panel shows the notice. Edit the site to `https://planificaprisiones.es`: the banner disappears, and `proxyVerifiedAt`/`searchConsolePropertyUrl` are null in the DB if they were set. As a MEMBER: no Edit button, and posting the action returns the owner-only error.
- [ ] **Step 3:** Run the `consenso` skill on `git diff main`. Fix what it confirms.
- [ ] **Step 4:** Commit on `feat/site-domain-edit`:
  `feat(sites): edit site name/domain; block generation on the example domain`. Merging and deploying wait for Jose.
