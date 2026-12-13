# Problem-first prospect drafts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two new prospecting-profile fields, «Problemas que resuelves» (`painPoints`) and «Objeción que hay que resolver» (`objection`). The AI suggests them, the user edits them, and the draft prompt uses them to write every first email in the order hook → pains → solution → objection → one call to action, for any business.

**Architecture:**
- The fields are plain text columns on `ProspectProfile`, saved by the existing profile form and action.
- The suggestion prompt and schema gain the two fields.
- The draft prompt reads them from `ProspectAssessmentContext.profile` and switches to the problem-first structure only when `painPoints` is non-empty.
- The draft word limit moves from 120 to 170 in one shared constant.

**Tech Stack:** Next.js 15, Prisma/Postgres, Zod 3, `node:test` via tsx, the in-house i18n (en/es/pt/fr).

**Spec:** `docs/superpowers/specs/2026-12-13-prospecting-problem-first-design.md`

## Global Constraints

- Generic: nothing specific to a business, a sector or serfuncionario in code, prompts, tests or copy. Use test fixtures from varied businesses (for example a physio clinic, a bookkeeping firm).
- `painPoints`: up to 4 non-empty lines and 600 characters. `objection`: up to 300 characters. Both are optional and default to `""`.
- Draft body limits: at most **170 words** and **1600 characters**. They live in `lib/prospects/rules.ts` as `DRAFT_MAX_WORDS = 170` and `DRAFT_MAX_CHARS = 1600`, used by the AI schema, the edit schema and the card counter.
- When `painPoints` is empty, the draft prompt keeps today's draft rules (apart from the new word limit).
- Pains are presented as a pattern ("what we see in businesses like yours"), never as a fact about the recipient. The anti-invention rules (`articleFactsRules`) stay.
- Plain text only. A list is one item per line, starting with "- " or "1. ".
- i18n:
  - every new UI string goes in en/es/pt/fr;
  - es uses tú, pt is pt-PT with tu, fr uses vous with a no-break space (U+00A0) before `: ; ? !`;
  - static error strings live in `en.errors` and the other locales;
  - `tests/i18n-raw-text.test.ts` must pass.
- Migration: additive, hand-checked. Remove any `DROP INDEX "ProspectSuppression_global_value_key"` line that Prisma generates.
- The public repo must contain no customer names, emails or IPs.
- Test DB: `QUOTA_TEST_DATABASE_URL=postgresql://postgres:pg@localhost:55432/postgres`.

## Review Focus

1. An existing profile with empty `painPoints` must draft exactly as before, apart from the word limit. Test in Task 3.
2. A suggestion response that leaves out `painPoints` or `objection`, or gives the wrong type, must still return the queries. Test in Task 2.
3. A user who writes 5 pain lines, or more than 600 characters, gets a localized validation message, not a crash or silent truncation. Test in Task 1.
4. A user-edited draft of 150 words must save and send; the card counter must show "/ 170". Test in Task 3.
5. The suggestion must not overwrite pain points or an objection the user already wrote (the `keep()` behaviour of the form). Test in Task 2.

---

### Task 1: The two profile fields, end to end, with no AI

**Files:**
- Modify: `prisma/schema.prisma` (`model ProspectProfile`): add `painPoints String @default("")` and `objection String @default("")` after `messageGuidance`.
- Create: `prisma/migrations/20261214110000_add_prospect_pain_points/migration.sql`, containing two `ALTER TABLE "ProspectProfile" ADD COLUMN … TEXT NOT NULL DEFAULT ''`.
- Modify: `lib/validations.ts` (`ProspectProfileSchema`).
- Modify: `lib/prospect-actions.ts`. `saveProspectProfileAction` already spreads `values`; confirm the new fields reach the upsert.
- Modify: `app/[siteId]/prospects/settings/page.tsx`: select and pass the fields (next to `messageGuidance`, around lines 135 and 165).
- Modify: `components/prospect-profile-form.tsx`: add two textareas right after the message-guidance field.
- Modify: `lib/i18n/messages/{en,es,pt,fr}.ts`.
- Test: `tests/prospects-actions.test.ts`, or the existing validation test file for `ProspectProfileSchema`.

**Interfaces:**
- Produces: `ProspectProfile.painPoints: string` and `ProspectProfile.objection: string`, plus the form field names `painPoints` and `objection`.

- [ ] **Step 1: Write the failing tests** for `ProspectProfileSchema`:
  - a valid base input plus `painPoints: "Patients drop out after two sessions\nNo-shows"` and `objection: "It does not replace your staff."` parses to the same strings, trimmed;
  - omitting both gives `""` for each;
  - 5 non-empty lines fails with the message `"Add up to 4 problems, one per line."`;
  - 601 characters fails with `"The problems can have at most 600 characters."`;
  - an `objection` of 301 characters fails with `"The objection can have at most 300 characters."`;
  - empty lines do not count toward the 4.
- [ ] **Step 2: Run** `npx tsx --test tests/<file>`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Add the schema fields. The three messages above go in `en.errors` with their translations.
  - Add the migration, then run `npx prisma generate` and `DATABASE_URL=<test DB> npx prisma migrate deploy`.
  - Add the form textareas with the labels below (and their hints):
    - painPoints label: en "Problems you solve", es «Problemas que resuelves»;
    - painPoints hint: en "Up to 4 short lines, in your customer's words. The email opens with one of them.";
    - objection label: en "Objection to answer", es «Objeción que hay que resolver»;
    - objection hint: en "The doubt that stops them saying yes, answered in one or two sentences.";
    - pt and fr are written in the same spirit.
  - Add the settings page select and pass-through.
- [ ] **Step 4: Run** the focused test, `npx tsc --noEmit` and `npx tsx --test tests/i18n-raw-text.test.ts tests/portuguese.test.ts tests/french.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(prospects): pain points and objection in the prospecting profile`.

### Task 2: The suggestion proposes pain points and an objection

**Files:**
- Modify: `lib/validations.ts` (`ProspectQueriesSchema`).
- Modify: `lib/ai/prompts.ts` (`buildProspectQueriesSystemPrompt`).
- Modify: `lib/ai/types.ts` (the return type of `suggestProspectQueries`).
- Modify: the providers (`lib/ai/*`), if they map fields explicitly.
- Modify: `lib/prospect-actions.ts` (`ProspectSuggestion`, `suggestProspectProfileAction`).
- Modify: `components/prospect-profile-form.tsx` (apply the suggestion with `keep()`).
- Test: `tests/prospects-ai.test.ts`.

**Interfaces:**
- Consumes: the Task 1 form fields.
- Produces: `ProspectSuggestion.painPoints: string` and `ProspectSuggestion.objection: string`.

- [ ] **Step 1: Write the failing tests:**
  - `ProspectQueriesSchema` parses `{queries: ["a b c"], painPoints: "x\ny", objection: "z"}` with both fields kept.
  - A response with no `painPoints`/`objection`, or with `painPoints: 42`, still parses: the fields become `""` and the queries are kept.
  - The suggestion schema applies the same limits as the profile, so a suggestion can always be saved. Each field that breaks a limit becomes `""` and the queries are kept:
    - `painPoints` longer than 600 characters becomes `""`;
    - `painPoints` with 5 non-empty lines becomes `""`;
    - an `objection` longer than 300 characters becomes `""`.
    Use the `.catch("")` pattern, as with `messageGuidance`.
  - `buildProspectQueriesSystemPrompt(...)` mentions `painPoints` and `objection`, and its JSON example contains both keys.
  - The form's suggestion merge keeps a non-empty user value. Test the pure merge if it can be extracted; otherwise test the source with the file's existing source-check pattern.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The prompt lines:
  - `painPoints`: "2 to 4 short lines, one per line, each a problem the target commonly has that the offer solves, in the customer's own words; general patterns, not claims about any one business";
  - `objection`: "one or two sentences answering the most likely doubt that stops the target saying yes, using only what the offer states".
- [ ] **Step 4: Run** the focused tests and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(prospects): suggest pain points and an objection`.

### Task 3: The problem-first draft and the 170-word limit

**Files:**
- Modify: `lib/prospects/rules.ts`: add `DRAFT_MAX_WORDS = 170` and `DRAFT_MAX_CHARS = 1600`.
- Modify: `lib/validations.ts`: `ProspectAssessmentSchema.body` (lines 483-487) and the draft-edit schema body (around lines 682-687) use the constants. The messages become "Write a message of up to 1600 characters." and "The message can have at most 170 words." Update `en.errors` (keys `draftBodyLength` and `draftBodyWords`) and es/pt/fr.
- Modify: `components/prospect-card.tsx`: the counter compares with `DRAFT_MAX_WORDS` and the textarea limit uses `DRAFT_MAX_CHARS`. `prospects.card.words` becomes "Words: {count} / {max}" in all 4 locales, with `max` passed in.
- Modify: `lib/ai/types.ts` (`ProspectAssessmentContext.profile` gains `painPoints: string` and `objection: string`).
- Modify: `lib/prospects/discover.ts` (`buildAssessmentContext`, around line 140) to pass both fields. This also covers rewrites, which use the same builder.
- Modify: `lib/ai/prompts.ts` (`buildProspectAssessmentSystemPrompt`).
- Modify: `CLAUDE.md`: one bullet in the Prospecting section.
- Test: `tests/prospects-ai.test.ts`, `tests/prospects-rules.test.ts`, `tests/prospects-actions.test.ts`.

**Interfaces:**
- Consumes: `ProspectProfile.painPoints` and `ProspectProfile.objection` (Task 1).
- Produces: `DRAFT_MAX_WORDS` and `DRAFT_MAX_CHARS`.

- [ ] **Step 1: Write the failing tests:**
  - With `painPoints: ""` and `objection: ""`, the system prompt contains "at most 170 words" and does not contain the strings "PAIN POINTS" or "OBJECTION". Apart from the word limit, the draft rules are unchanged: assert that the existing rule lines (greeting, first person plural, one call to action) are still present.
  - With `painPoints: "No-shows\nPatients drop out"` and `objection: "It does not replace your staff."`, the prompt contains a block `--- PAIN POINTS ---` listing both lines and a line `Objection to answer: It does not replace your staff.`. Its draft rules state the order hook, 2 to 4 pains as a plain-text list, solution, objection, one call to action, and that the pains are patterns seen in similar businesses, never facts about this recipient.
  - With an angle and pain points, the prompt says the hook follows the angle.
  - `ProspectAssessmentSchema` accepts a 165-word body of 1,100 characters and rejects 171 words.
  - The draft-edit schema accepts 150 words and rejects 171, with "The message can have at most 170 words.".
  - The card source uses `DRAFT_MAX_WORDS` (source check).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** as described above. Only the rule wording is free, and it must satisfy the assertions.
- [ ] **Step 4: Run** the focused tests, `npx tsc --noEmit`, then the full `npm test` with `QUOTA_TEST_DATABASE_URL`. Expected: all PASS.
- [ ] **Step 5: Commit** `feat(prospects): problem-first drafts of up to 170 words`.

## After the tasks

- The controller checks the settings form and a card in the browser locally (`next dev -p 3100` against the test DB).
- Final whole-branch review, consenso on the branch diff, then merge and deploy only with Jose's approval.
- After deploy, fill serfuncionario's two fields and regenerate the 10 drafts. This is a production data change made through the app UI, and it needs Jose's go-ahead.
