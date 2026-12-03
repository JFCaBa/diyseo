# Edit a site's name and domain; block work on the placeholder domain

Date: 2026-12-03. Reported by a client (Nicolás, planificaprisiones.es).

## Why

Sign-up creates a default site named "My Site" with domain `https://example.com`
(`lib/workspace-provisioning.ts`). There is no way to change either from the app:
the settings row only has Open, Transfer and Delete. The domain is fed to the AI
prompts, so auto-published articles link to `https://example.com/`; the live SERP
check looks for example.com; the reverse-proxy instructions and the static export
are built for example.com. Nothing tells the client, and auto-publish runs daily.
Seven production sites are in that state today.

Success: a new client cannot publish an article until the site has its real
domain, sees why, and can fix it in one place.

## Goals

- The workspace owner can edit a site's name and domain from Settings.
- While a site's domain is the placeholder (or not a public host), article
  generation is blocked, manual and automatic, with a clear localized message.
- Every page of that site shows a notice that links the owner to the edit form.

## Non-goals

- Asking for the domain during sign-up, or prefilling it from Search Console.
  (The default site stays: admin pages and `ensureUserWorkspace` rely on every
  user having one site.)
- Fixing articles already published with example.com links (data fix by hand).
- Domain uniqueness across workspaces (already not enforced by create).

## Anti-goals

- Members (non-owners) changing the domain.
- Weakening the SSRF guard on proxy verification or export.
- Changing the public API, embed contract or blog output for sites with a real domain.

## Approaches considered

1. **Keep the default site, detect the placeholder, block + notice + edit form** (chosen).
   Small, covers the 7 existing sites with no migration, keeps the sign-up invariant.
2. Drop the default site and send new users to /new-site. Cleaner onboarding, but
   breaks the "every user has a site" invariant the admin and session code assume,
   and does nothing for existing sites.
3. Generate anyway but strip the domain from prompts. Chosen against by Jose:
   articles without a real home link are still wrong for the client's SEO.

## Design

- `isPlaceholderDomain(domain)` (pure, in `lib/site-pages.ts` or a new small
  module): true when `siteOrigin(domain)` is null, or its host (without `www.`)
  is `example.com`, `example.org` or `example.net`. Unit-tested.
- **Edit:** new `UpdateSiteSchema` (name 2–50; domain a URL whose host is public
  and not a placeholder) in `lib/validations.ts`; `CreateSiteSchema` gets the
  same domain rule. New server action `updateSite(siteId, …)` in `lib/actions.ts`,
  owner only (same `requireOwner` pattern as `transferSite`), scoped by
  `workspaceId` + `siteId`. When the host changes (ignoring `www.` and case):
  clear `proxyVerifiedAt` and `searchConsolePropertyUrl`/`searchConsoleConnectedAt`.
  Revalidates the site pages.
- **UI:** an "Edit" button on each site row in `app/[siteId]/settings/page.tsx`
  (owner only) opening a small form (`components/site-edit-form.tsx`) like the
  transfer form. Strings in en/es/pt/fr; must pass `tests/i18n-raw-text.test.ts`.
- **Notice:** in `app/[siteId]/layout.tsx`, when the site's domain is a
  placeholder, a banner: "Set your website's domain before generating articles."
  Owner gets a link to Settings; a member gets "ask the workspace owner".
- **Block:** `lib/generate-article.ts` throws a coded error (pattern of
  `lib/quota-error.ts`) before calling the AI; the action maps it to the localized
  message. `runAutoPublishScheduler` skips placeholder sites (no failed attempts,
  no log spam). Brand DNA generation is allowed.
- **Other domain users while placeholder:** the live SERP check, the proxy
  instructions/verify and the static export show the same "set your domain first"
  message instead of running against example.com.

## Left to the builder

File names, exact copy (keep it short), banner styling (reuse existing notice
styles), where the coded error lives.
