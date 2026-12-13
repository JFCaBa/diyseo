# Prospecting angles, draft template and report charts — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let each site define up to 3 outreach angles that new drafts rotate through, improve the base draft template for every customer, stop a failed rewrite from spending the day's rewrite, and turn the weekly report into a report with an 8-week chart, a per-angle table and the list of sent emails.

**Architecture:** A new `ProspectAngle` model (soft-archived, never deleted) and `Prospect.angleId`. Pure helpers in `lib/prospects/angles.ts` (pick the least-used angle, plan a save) and `lib/prospects/report.ts` (weekly buckets, per-angle cohorts) carry the logic and the unit tests; actions, discovery and pages call them. The chart is inline SVG, like `components/seo-performance-section.tsx`.

**Tech Stack:** Next.js 15 App Router, React 19, Prisma/Postgres, Zod 3, `node:test` via `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-13-prospecting-angles-design.md` (this plan covers every section except «Lectura del buzón», which gets its own plan).

## Global Constraints

- Every signed-in query is scoped by `workspaceId` and `siteProjectId` (CLAUDE.md).
- At most 3 active angles per site; `name` 1..60 chars, `guidance` 1..600 chars, both trimmed; `position` 0..2.
- Removing an angle archives it (`archivedAt = now`); angles are never hard-deleted by the app.
- Assignment window: prospects with `countedAt` in the last 30 days; tie → lowest `position`.
- Weeks are Monday 00:00 UTC to the next Monday; the chart and the tables cover the current week and the 7 before it (8 weeks).
- Per-angle reply % is shown muted with the note «few data» when the angle has fewer than 20 sent emails.
- Sent list: newest first, 50 per page.
- No new npm dependency. No chart library.
- Every new UI string goes in `lib/i18n/messages/{en,es,pt,fr}.ts` (es: tú; pt: pt-PT, tu; fr: vous, no-break space before `: ; ? !`). New Zod/action error texts go in `en.errors` with a unique English value. `tests/i18n-raw-text.test.ts` must pass.
- The generated migration must not contain `DROP INDEX "ProspectSuppression_global_value_key"`: delete that line if `prisma migrate dev` writes it.
- Nothing about sending, suppression, domain cooldown or quotas changes, except the rewrite refund in Task 5.
- Before each commit, validate the diff with the `consenso` skill (user's global rule; trivial doc-only changes excepted).

## Review Focus

- A site with no angles behaves exactly as today: drafts get `angleId` null and the prompt has no angle block (Task 4 and Task 3 tests).
- A stale page posting an archived angle, or an angle id from another site, to save or rewrite is refused, never attached (Task 2 and Task 5 tests).
- The rewrite refund never overwrites a later reservation: it only writes when `rewrittenAt` still equals this reservation's timestamp (Task 5 test).
- Week buckets at the edges: an event at Monday 00:00 UTC goes to the new week, weeks with nothing show 0, events older than 8 weeks are left out (Task 7 tests).
- A cohort reply % can never exceed 100: replies are counted only among the emails sent in the window (Task 7 test).

---

### Task 1: Angle model and pure helpers

**Files:**
- Modify: `prisma/schema.prisma` (new model `ProspectAngle`, `Prospect.angleId`, relation on `SiteProject`)
- Create: `prisma/migrations/20261214090000_add_prospect_angles/migration.sql`
- Create: `lib/prospects/angles.ts`
- Test: `tests/prospects-angles.test.ts`

**Interfaces:**
- Produces:
  - `model ProspectAngle { id String @id @default(cuid()); siteProjectId String; name String; guidance String; position Int; archivedAt DateTime?; createdAt DateTime @default(now()); updatedAt DateTime @updatedAt; siteProject SiteProject @relation(..., onDelete: Cascade); prospects Prospect[]; @@index([siteProjectId, archivedAt]) }`
  - `Prospect.angleId String?` with `angle ProspectAngle? @relation(fields: [angleId], references: [id], onDelete: SetNull)` and `@@index([siteProjectId, angleId])`.
  - `export const MAX_ANGLES = 3; export const ANGLE_WINDOW_DAYS = 30;`
  - `export type AngleRef = { id: string; position: number }`
  - `export function pickAngle(active: AngleRef[], counts: Record<string, number>): string | null`: least count, tie → lowest position, `null` when `active` is empty.
  - `export type AngleInput = { id?: string; name: string; guidance: string }`
  - `export type AngleSavePlan = { create: Array<{ name: string; guidance: string; position: number }>; update: Array<{ id: string; name: string; guidance: string; position: number }>; archive: string[] }`
  - `export function planAngleSave(activeIds: string[], submitted: AngleInput[]): AngleSavePlan | "unknown_angle" | "too_many"`: positions are the submitted order 0..n-1. A submitted `id` not in `activeIds` → `"unknown_angle"`. More than `MAX_ANGLES` submitted → `"too_many"`. Active ids not submitted → `archive`.

- [ ] **Step 1: Write the failing tests** in `tests/prospects-angles.test.ts`:
  - `pickAngle returns null without angles`: `pickAngle([], {}) === null`.
  - `pickAngle picks the least used, ties by position`: `active=[{id:"a",position:0},{id:"b",position:1},{id:"c",position:2}]`; counts `{a:2,b:1,c:1}` → `"b"`; counts `{}` → `"a"`.
  - `planAngleSave creates, updates in order and archives the rest`: `activeIds=["x","y"]`, submitted `[{id:"y",name:"Y",guidance:"g"},{name:"N",guidance:"n"}]` → `update=[{id:"y",name:"Y",guidance:"g",position:0}]`, `create=[{name:"N",guidance:"n",position:1}]`, `archive=["x"]`.
  - `planAngleSave refuses an unknown id and a fourth angle`: submitted id `"z"` not active → `"unknown_angle"`; 4 submitted → `"too_many"`.
- [ ] **Step 2: Run** `npx tsx --test tests/prospects-angles.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `lib/prospects/angles.ts`, add the schema changes, and run `npx prisma migrate dev --name add_prospect_angles --create-only` against a disposable database. Rename the folder to `20261214090000_add_prospect_angles`, remove any `DROP INDEX "ProspectSuppression_global_value_key"` line, and run `npm run prisma:generate`.
- [ ] **Step 4: Run** `npx tsx --test tests/prospects-angles.test.ts` and `npx tsc --noEmit`. Expected: PASS, no type errors.
- [ ] **Step 5: Commit** `feat(prospects): angle model and assignment helpers`.

### Task 2: Save angles with the profile, and the settings form section

**Files:**
- Modify: `lib/validations.ts` (`ProspectProfileSchema` gains `angles`)
- Modify: `lib/prospect-actions.ts` (`saveProspectProfileAction`)
- Modify: `app/[siteId]/prospects/settings/page.tsx` (load active angles into `initial`)
- Modify: `components/prospect-profile-form.tsx` (section «Enfoques»; the `messageGuidance` label becomes the common tone)
- Modify: `lib/i18n/messages/{en,es,pt,fr}.ts`
- Test: `tests/prospects-angles-save.db.test.ts` (ids prefixed `pa_`, skipped without `QUOTA_TEST_DATABASE_URL`), plus a schema case in `tests/prospects-angles.test.ts`

**Interfaces:**
- Consumes: `planAngleSave`, `MAX_ANGLES` (Task 1).
- Produces:
  - Form field `angles`: a JSON string of `AngleInput[]` (an empty array when there are none). In `ProspectProfileSchema`: `angles: z.string().default("[]")` transformed with `JSON.parse` into a `z.array(z.object({ id: z.string().min(1).optional(), name: z.string().trim().min(1).max(60), guidance: z.string().trim().min(1).max(600) })).max(3)`.
    - Invalid JSON or shape: `"Each angle needs a name (up to 60 characters) and a guidance (up to 600 characters)."`
    - More than 3: `"You can have at most 3 angles."`
    - Both texts go in `en.errors` and the other locales.
  - `ProspectProfileValues.angles: Array<{ id?: string; name: string; guidance: string }>`.
  - Action failure for `"unknown_angle"`: `"This angle no longer exists. Reload the page and try again."` (in `en.errors`).
- Behaviour:
  - The profile upsert and the angle plan run in one `prisma.$transaction` that first takes `lockWorkspace(tx, workspaceId)`, so two saves of the same site are serialized.
  - `activeIds` are read inside the transaction, with `siteProjectId: siteId, archivedAt: null`.
  - `archive` sets `archivedAt: now`.
  - `update` and `create` are scoped by `siteProjectId`.
- UI:
  - The section is below the common tone field: up to 3 rows (name input, guidance textarea, «Remove» button) and «Add angle» (hidden at 3).
  - Hint under the section: «If you change an angle's idea, better create a new one: its history stays with the old one.»
  - es: «Si cambias la idea de un enfoque, mejor crea uno nuevo: su historial se queda con el anterior.»
  - The `messageGuidance` label: en «Common tone», es «Tono común», pt «Tom comum», fr «Ton commun».

- [ ] **Step 1: Write the failing tests:**
  - **Schema** (`tests/prospects-angles.test.ts`): `ProspectProfileSchema` with a valid base payload and `angles` set to `'[{"name":"A","guidance":"g"}]'` parses to one angle. `'nope'` fails with the angle message. 4 angles fail with `"You can have at most 3 angles."`.
  - **DB** (`tests/prospects-angles-save.db.test.ts`), calling the action's internal save helper (`saveProfileAngles(tx, siteId, submitted, now)`, exported from `lib/prospects/angles-db.ts` and used by the action):
    - **Save:** saving A and B creates 2 rows at positions 0 and 1.
    - **Remove one and add one in the same save:** saving `[B(id), C]` archives A, updates B to position 0 and creates C at position 1.
    - **Ids that are not valid:** an archived id, or an id from another site → `"unknown_angle"`, and nothing changes.
- [ ] **Step 2: Run** `npx tsx --test tests/prospects-angles.test.ts`. Expected: FAIL. The DB file runs when `QUOTA_TEST_DATABASE_URL` points to a disposable Postgres with migrations applied (start one with `docker run -d --name diyseo-prospect-test-pg -e POSTGRES_PASSWORD=pg -p 55432:5432 postgres:16`, then `DATABASE_URL=… npx prisma migrate deploy`).
- [ ] **Step 3: Implement** the schema, `lib/prospects/angles-db.ts` (`saveProfileAngles`), the action, the settings page loader, the form section and the i18n strings.
- [ ] **Step 4: Run** `npm test` (with the DB URL for the DB file) and `npx tsc --noEmit`. Expected: all pass, including `tests/i18n-raw-text.test.ts`, `tests/portuguese.test.ts` and `tests/french.test.ts`.
- [ ] **Step 5: Commit** `feat(prospects): edit up to three angles in the outreach profile`.

### Task 3: Better draft template, the angle block in the prompt, and suggested angles

**Files:**
- Modify: `lib/ai/types.ts` (`ProspectAssessmentContext.angle?`; `suggestProspectQueries` also returns `angles`)
- Modify: `lib/ai/prompts.ts` (`buildProspectAssessmentSystemPrompt`, `buildProspectQueriesSystemPrompt`)
- Modify: `lib/validations.ts` (`ProspectQueriesSchema.angles`)
- Modify: `lib/prospect-actions.ts` (`suggestProspectProfileAction` returns `angles`)
- Modify: `components/prospect-profile-form.tsx` (`fillFromBrandDna` fills the angles only when the form has 0 angle rows)
- Modify: `lib/prospects/discover.ts` (`buildAssessmentContext` takes an optional angle)
- Test: `tests/prospects-ai.test.ts`

**Suggested angles:**
- `ProspectQueriesSchema` gains `angles: z.array(z.object({ name: z.string().trim().min(1).max(60), guidance: z.string().trim().min(1).max(600) })).max(3).catch([]).default([])`.
- The queries prompt asks for 2 or 3 distinct angles: different reasons the target would care, in the profile language. Its JSON shape names `angles`.
- Test: a model reply without `angles` still parses (to `[]`), and the prompt mentions `angles`.

**Interfaces:**
- Produces:
  - `ProspectAssessmentContext.angle?: { name: string; guidance: string }`.
  - `buildAssessmentContext(ctx, candidate, angle?: { name: string; guidance: string } | null)`.
- Prompt changes:
  - **Draft rules**, added after the 120-word rule:
    - `- Open with the greeting a real person would write in that language, followed by the punctuation that language uses (in Spanish "Hola," never "Hola:"). Add a name only if the pages give the contact's name.`
    - `- Write in the first person plural on behalf of the business ("we are writing from…"; in Spanish "os escribimos desde…"), never "I am from…".`
    - `- End with one easy call to action: reply to this email, a short call, or trying it, using only what the profile says.`
  - **The angle block**, only when `angle` is set, after the CUSTOMER PROFILE block:
    ```
    --- ANGLE FOR THIS EMAIL ---
    Name: <name>
    Guidance: <guidance>
    ----------------------------
    ```
    plus the draft rule `- Lead with the angle above; do not mix in other angles.`

- [ ] **Step 1: Write the failing tests:**
  - **Greeting and voice rules:** the system prompt contains the three new rule lines and still contains `at most 120 words`.
  - **Angle given:** with `angle: {name:"Academy", guidance:"Talk about student tracking"}` it contains `--- ANGLE FOR THIS EMAIL ---`, `Name: Academy` and `Lead with the angle above`.
  - **No angle:** it contains neither.
- [ ] **Step 2: Run** `npx tsx --test tests/prospects-ai.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the prompt and type changes; `buildAssessmentContext` passes `angle` through when given.
- [ ] **Step 4: Run** `npx tsx --test tests/prospects-ai.test.ts` and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(prospects): natural greeting, plural voice and the angle in the draft prompt`.

### Task 4: Assign an angle to each new draft

**Files:**
- Modify: `lib/prospects/discover.ts` (`processCandidate`)
- Create or modify: `lib/prospects/angles-db.ts` (`chooseAngleFor`)
- Test: `tests/prospects-discover.db.test.ts`

**Interfaces:**
- Consumes: `pickAngle`, `ANGLE_WINDOW_DAYS` (Task 1); `buildAssessmentContext(..., angle)` (Task 3).
- Produces: `export async function chooseAngleFor(db: Pick<Tx, "prospectAngle" | "prospect">, siteId: string, now: Date): Promise<{ id: string; name: string; guidance: string } | null>`. It reads the active angles and counts the site's prospects with `countedAt >= now - 30 days` grouped by `angleId` (`groupBy`), then calls `pickAngle`.
- Behaviour:
  - In `processCandidate`, call `chooseAngleFor` right before `deps.ai.assessProspect`, after the scoring reservation.
  - Pass the angle to `buildAssessmentContext`.
  - Write `angleId` only in the draft `updateMany` that sets `status: "NEW"`. No other outcome stores it.

- [ ] **Step 1: Write the failing DB tests** (in the existing file, `pd_` ids):
  - **Rotation:** a site with angles A (position 0) and B (position 1) and dailyLimit 3, three fit candidates → drafts get A, B, A in creation order. The fake AI records the `angle.name` it received.
  - **No angles:** a site with no angles → drafts have `angleId` null and the fake AI received no angle.
  - **Archived angle:** an archived angle is never chosen.
- [ ] **Step 2: Run** `QUOTA_TEST_DATABASE_URL=… npx tsx --test tests/prospects-discover.db.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(prospects): rotate new drafts through the site's angles`.

### Task 5: Rewrite with a chosen angle, and give back a failed rewrite

**Files:**
- Modify: `lib/prospects/quota.ts` (`reserveScoring` return value, new `releaseRewrite`)
- Modify: `lib/validations.ts` (`ProspectRewriteSchema`)
- Modify: `lib/prospect-actions.ts` (`regenerateProspectDraftAction`)
- Test: `tests/prospects-quota.db.test.ts` (new, `pq_` ids) and `tests/prospects-actions.test.ts`

**Interfaces:**
- Produces:
  - `reserveScoring(...)` now returns `Promise<false | { previousRewrittenAt: Date | null }>`.
    - Inside its transaction, when `rewrite` is true, it reads the prospect's current `rewrittenAt` before the conditional update.
    - For a non-rewrite reservation it returns `{ previousRewrittenAt: null }`.
    - Callers that test truthiness (`discover.ts`) keep working.
  - `export async function releaseRewrite(prospectId: string, reservedAt: Date, previous: Date | null): Promise<void>`: `prisma.prospect.updateMany({ where: { id: prospectId, rewrittenAt: reservedAt }, data: { rewrittenAt: previous } })`.
  - `ProspectRewriteSchema = ProspectIdSchema.extend({ angleId: z.string().min(1).optional() })`.
- Behaviour of `regenerateProspectDraftAction`:
  - **Choosing the angle.** When `angleId` is given, it must be an active angle of this site (`siteProjectId: siteId, archivedAt: null`); otherwise fail with the Task 2 `"unknown_angle"` text. When it is not given, use the prospect's current `angleId`, if that angle still exists (archived is fine for a rewrite without a choice).
  - **The draft.** Pass the angle to `buildAssessmentContext`. On success, write `subject`, `body` and `angleId` (the chosen one) in the same `updateMany`.
  - **Giving back the rewrite.** Everything after the reservation runs in `try { … } finally { if (!saved) await releaseRewrite(prospectId, now, reserved.previousRewrittenAt) }`. Any exit that did not store the new draft (AI failure, `SAME_DRAFT`, `count === 0`, a thrown error) gives the rewrite back.
  - **Concurrency.** The previous `rewrittenAt` is read inside `reserveScoring`'s transaction, under `lockWorkspace`, so two rewrites of one prospect cannot both reserve. The compare-and-set in `releaseRewrite` never undoes a later reservation.

- [ ] **Step 1: Write the failing tests:**
  - **DB, reserve and release:** `reserveScoring({rewrite:true})` on a prospect whose `rewrittenAt` was yesterday returns `{ previousRewrittenAt: <yesterday> }`. After `releaseRewrite(id, now, yesterday)` the row has yesterday again, and a second reservation the same day succeeds.
  - **DB, no overwrite:** `releaseRewrite(id, now, prev)` does nothing when `rewrittenAt` has since changed to another value.
  - **Source checks** (style of `tests/prospects-actions.test.ts`): `regenerateProspectDraftAction` calls `releaseRewrite` on the AI-failure path and the same-draft path, and parses with `ProspectRewriteSchema`.
- [ ] **Step 2: Run** the two test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` (with the DB URL) and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(prospects): a failed rewrite gives back the day's rewrite; rewrite with a chosen angle`.

### Task 6: Angle label and selector in the inbox

**Files:**
- Modify: `app/[siteId]/prospects/page.tsx` (select `angleId`; load the site's angles, active and archived, for names)
- Modify: `components/prospect-card.tsx` (`ProspectView.angle`; label; selector in the rewrite confirmation)
- Modify: `components/prospects-inbox.tsx` (pass the active angles down)
- Modify: `lib/i18n/messages/{en,es,pt,fr}.ts`
- Test: `tests/prospects-inbox.test.ts`

**Interfaces:**
- Consumes: `ProspectRewriteSchema.angleId` (Task 5).
- Produces:
  - `ProspectView.angle: { id: string; name: string } | null`.
  - Card prop `angles: Array<{ id: string; name: string }>` (active only).
- UI:
  - The label sits next to the fit badge, in drafts and in the sent tab: en «Angle: {name}», es «Enfoque: {name}», pt «Abordagem: {name}», fr «Angle : {name}».
  - When the rewrite confirmation shows and `angles.length > 0`, a `<select>` lists the active angles, with the current one selected (the first one when the current is null or archived). Its value is sent as `angleId`.
  - With no angles, there is no selector and the label is hidden.
- [ ] **Step 1: Write the failing test.** A pure helper `angleViewOf(angleId: string | null, names: Map<string, string>): { id: string; name: string } | null` in `lib/prospects/inbox.ts` returns `null` for `null`, and for an id missing from the map. Then `tests/i18n-raw-text.test.ts` covers the card.
- [ ] **Step 2: Run** `npx tsx --test tests/prospects-inbox.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(prospects): show and choose the angle in the inbox`.

### Task 7: Report with the 8-week chart, the per-angle table and the sent list

**Files:**
- Create: `lib/prospects/report.ts`
- Create: `components/prospects-weekly-chart.tsx`
- Modify: `app/[siteId]/prospects/report/page.tsx`
- Modify: `lib/i18n/messages/{en,es,pt,fr}.ts` (values of `nav.prospectsReport` and `prospects.report.title`; new keys for the chart, table and list)
- Test: `tests/prospects-report.test.ts`

**Interfaces:**
- Produces:
  - `export const REPORT_WEEKS = 8; export const FEW_DATA_SENT = 20; export const SENT_PAGE_SIZE = 50;`
  - `export function weekStartUtc(date: Date): Date`: the Monday 00:00 UTC at or before `date`.
  - `export function reportWindowStart(now: Date): Date`: `weekStartUtc(now)` minus 7 weeks.
  - `export type WeekRow = { weekStart: Date; sent: number; replied: number; unsubscribed: number }`
  - `export function weeklyActivity(rows: Array<{ sentAt: Date | null; repliedAt: Date | null; unsubscribedAt: Date | null }>, now: Date): WeekRow[]`:
    - always 8 rows, oldest first;
    - each timestamp counts in its own week;
    - timestamps before the window or after `now` are ignored.
  - `export type AngleCohort = { angleId: string | null; sent: number; replied: number; unsubscribed: number; replyRate: number; fewData: boolean }`
  - `export function angleCohorts(rows: Array<{ angleId: string | null; sentAt: Date | null; repliedAt: Date | null; unsubscribedAt: Date | null }>, now: Date): AngleCohort[]`:
    - only rows with `sentAt` in the window form the cohort;
    - `replied` and `unsubscribed` count those rows with the timestamp set (any date);
    - `replyRate = sent ? replied / sent : 0`;
    - `fewData = sent < FEW_DATA_SENT`;
    - sorted by `sent` descending.
- Page:
  - **What stays.** The 7-day cards and the signals section stay unchanged.
  - **Data.** One query loads the window's rows: `sentAt`, `repliedAt` or `unsubscribedAt` between the window start and `now`. The cohorts and the sent list also use `sentAt <= now`, so the chart, the table and the list agree. Fields: `id`, `name`, `email`, `subject`, `status`, `angleId`, `sentAt`, `repliedAt`, `unsubscribedAt`.
  - **Chart and table.** The chart and the per-angle table come from the pure functions. Angle names come from all the site's angles, archived included. `null` is labelled «No angle» (es «Sin enfoque»). The table lists only cohorts with at least one email sent in the window, archived angles included when they have sends.
  - **Sent list.** Rows with `sentAt` in the window, newest first, 50 per page via the `?page=N` search param, read through `reportPage(raw: string | undefined, total: number): number` in `lib/prospects/report.ts`: not an integer or below 1 → 1, and above the last page → the last page (minimum 1). «Show more» links to N+1 only when there is a next page. Columns: date, business, email, subject, angle, status (sent / replied / unsubscribed).
  - **Title.** en «Report», es «Informe», pt «Relatório», fr «Rapport». The 7-day description stays.
  - **Chart component** (`ProspectsWeeklyChart({ weeks, labels })`): a server-renderable SVG with 3 bars per week, a legend, week labels (`formatDate` day+month in the active locale), and `role="img"` with an `aria-label`. Colours come from existing Tailwind tokens.

- [ ] **Step 1: Write the failing tests** in `tests/prospects-report.test.ts`, with `now = 2026-12-16T10:00Z` (a Wednesday):
  - **`weekStartUtc`:** returns `2026-12-14T00:00Z`, and `weekStartUtc(2026-12-14T00:00Z)` is itself.
  - **`reportWindowStart`:** returns `2026-10-26T00:00Z`.
  - **`weeklyActivity`:**
    - returns 8 rows;
    - a send at `2026-12-14T00:00Z` counts in the last row;
    - a reply on `2026-12-01` to a send on `2026-11-20` counts in the week of 12-01;
    - a send on `2026-10-20` is ignored;
    - empty weeks are 0.
  - **`angleCohorts`:**
    - a reply to an email sent before the window does not count;
    - 2 sent and 1 replied gives `replyRate 0.5` and `fewData true`;
    - `null` angleId forms its own cohort.
  - **`reportPage`:** `undefined`, `"abc"`, `"-3"` and `"0"` all give 1; `"999"` with 120 rows gives 3; `"2"` with 0 rows gives 1.
- [ ] **Step 2: Run** `npx tsx --test tests/prospects-report.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the helpers, the chart, the page and the i18n strings.
- [ ] **Step 4: Run** `npm test` and `npx tsc --noEmit`. Expected: PASS, including the i18n tests.
- [ ] **Step 5: Commit** `feat(prospects): report with 8-week chart, per-angle results and sent list`.

### Task 8: Docs and browser check

**Files:**
- Modify: `CLAUDE.md` (Prospecting section: angles, assignment, the rewrite refund, the report)

- [ ] **Step 1: Update CLAUDE.md** with three or four lines:
  - `ProspectAngle` (at most 3 active; archived, never deleted);
  - assignment by least use in 30 days;
  - a failed rewrite is given back by `releaseRewrite`;
  - the report is 8 Monday-UTC weeks, with a per-angle cohort table.
- [ ] **Step 2: Browser check.** Run `npm run dev` against the test DB with a Pro test workspace and check in Chrome:
  - add 3 angles, save, remove one, save;
  - the inbox shows the label and the selector;
  - the report renders the chart with zero data and with seeded rows.
- [ ] **Step 3: Commit** `docs: prospecting angles and report` (doc-only: no consenso needed).
