"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";

import { getAIGenerationService } from "@/lib/ai";
import { getAppOrigin } from "@/lib/app-origin";
import { getLocalizeMessage, getT } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { claimProspectSend, finishProspectSend, reopenProspect, resolveUnknownProspect, type ClaimRefusal } from "@/lib/prospects/claim";
import { parseProspectCsv, queueCsvRows } from "@/lib/prospects/csv";
import { activeAngles, saveProfileAngles } from "@/lib/prospects/angles-db";
import { buildAssessmentContext, errorLogFields, loadCandidateContext, siteScoringCeiling } from "@/lib/prospects/discover";
import { footerLang } from "@/lib/prospects/footer";
import { IMAP_PORT, ImapConnectError, effectiveImap, imapSettingsChanged, openInbox } from "@/lib/prospects/imap";
import { imapDeps } from "@/lib/prospects/imap-transport";
import { setReplyClass } from "@/lib/prospects/reply-classify";
import { suppressReplyStop } from "@/lib/prospects/replies-db";
import { newMessageId } from "@/lib/prospects/reply-rules";
import { buildOutgoingMail, isAbsoluteAppOrigin } from "@/lib/prospects/outgoing";
import { profileSiteDefaults } from "@/lib/prospects/profile-defaults";
import { prospectingIncluded, releaseRewrite, reserveScoring, utcDayStart } from "@/lib/prospects/quota";
import { bodyHash, CSV_MAX_ROWS, effectiveProspectStatus } from "@/lib/prospects/rules";
import { SmtpSendError, sendMail, type OutgoingMail, type SmtpSettings } from "@/lib/prospects/smtp";
import { smtpDeps } from "@/lib/prospects/smtp-transport";
import { visitCandidate } from "@/lib/prospects/visit";
import { createFixedWindowLimiter } from "@/lib/rate-limit";
import { SocialConfigError, decryptToken, encryptToken } from "@/lib/social/crypto";
import {
  ImportSuppressionsSchema,
  MailConnectionSchema,
  MarkProspectRepliedSchema,
  ProspectDraftSchema,
  ProspectIdSchema,
  ProspectProfileSchema,
  ProspectReplyClassSchema,
  ProspectRewriteSchema,
  ResolveUnknownProspectSchema,
  SiteIdSchema,
  SuggestProspectProfileSchema,
  SuppressionEntrySchema,
  parseSuppressionEntry
} from "@/lib/validations";
import { lockWorkspace } from "@/lib/quota";
import { requireOwner, requireWorkspace } from "@/lib/workspace-context";
import { findSiteInWorkspace } from "@/lib/workspace-guards";

export type ProspectActionResult = { ok: true } | { ok: false; error: string };
type Failure = { ok: false; error: string };
export type ProspectSuggestion = {
  offer: string;
  target: string;
  locations: string[];
  language: string;
  queries: string[];
  fitSignals: string;
  exclusionSignals: string;
  messageGuidance: string;
  painPoints: string;
  objection: string;
  angles: Array<{ name: string; guidance: string }>;
  links: string[];
  signature: string;
};
export type ProspectSuggestionResult = { ok: true; suggestion: ProspectSuggestion } | Failure;
export type ProspectCsvImportResult = { ok: true; queued: number; skipped: number; invalid: number } | Failure;
export type SuppressionImportResult = { ok: true; added: number; invalid: number } | Failure;

// Static messages: they live in en.errors (+ es/pt/fr) and the UI shows them through localizeMessage.
const NOT_FOUND = "Not found.";
const OWNER_ONLY = "Only the workspace owner can manage prospecting.";
const RETRY = "Something went wrong, please try again.";
const MAIL_NOT_CONFIGURED = "Mail sending is not configured on this server (SOCIAL_TOKEN_KEY).";
const PLAN_REQUIRED = "Prospecting is not included in your current plan. Upgrade at /billing.";
const ACK_REQUIRED = "Tick the acknowledgement to enable prospecting.";
const PROFILE_REQUIRED = "Set up prospecting for this site and accept the acknowledgement first.";
const SUGGEST_NEEDS_INPUT = "Describe your offer and who you want to reach first, or fill in the Brand DNA.";
const TOO_MANY_SUGGESTIONS = "Too many suggestions, try again in an hour.";
const SUGGEST_FAILED = "The AI could not suggest search queries, please try again.";
const PASSWORD_REQUIRED = "Enter the mail password.";
const NO_MAIL_CONNECTION = "Connect your mail server first.";
const TOO_MANY_TESTS = "Too many test emails, try again in an hour.";
const NO_USER_EMAIL = "Your account has no email address to send the test to.";
const PASSWORD_UNREADABLE = "The saved mail password cannot be read: connect the mail server again.";
const DRAFT_NOT_EDITABLE = "This draft can no longer be edited.";
const PROSPECT_CHANGED = "This prospect changed meanwhile, reload the page.";
const NOT_WAITING = "This email is not waiting for a check.";
const TOO_MANY_REWRITES = "Too many rewrites, try again in an hour.";
const REWRITE_FAILED = "The AI could not write a new draft, please try again.";
const SITE_UNREACHABLE = "The prospect's website could not be read right now, please try again later.";
const SAME_DRAFT = "The AI wrote a text this business already received. Try again or edit the draft.";
const APP_URL_MISSING = "The app URL is not configured (NEXT_PUBLIC_APP_URL must be an absolute URL), so the unsubscribe link cannot be built.";
const CSV_TOO_LARGE = "The CSV file is too large.";
const SUPPRESSION_INVALID = "Enter an email address or a domain.";
const RECENTLY_CONTACTED = "This business was emailed in the last 30 days.";
const MAIL_SETTINGS_CHANGED = "The mail settings changed during the test. Send a new test email.";
const TOO_MANY_IMAP_TESTS = "Too many mailbox tests, try again in an hour.";
const SCORING_LIMIT = "Today's AI limit for prospects is reached, try again tomorrow.";
const UNKNOWN_ANGLE = "This angle no longer exists. Reload the page and try again.";
const REWRITE_ONCE_PER_DAY = "This draft was already written today. You can write a new one tomorrow.";

const CLAIM_REFUSALS: Record<ClaimRefusal, string> = {
  not_claimable: "This prospect can no longer be sent.",
  suppressed: "This address is on the suppression list.",
  recently_contacted: RECENTLY_CONTACTED,
  same_text: "This exact text was already sent to this business. Change the message.",
  no_connection: "Connect and verify your mail server before sending."
};

const CSV_MAX_BYTES = 512 * 1024;
const HOUR_MS = 60 * 60_000;

const suggestAllowed = createFixedWindowLimiter({ limit: 10, windowMs: HOUR_MS });
const rewriteAllowed = createFixedWindowLimiter({ limit: 20, windowMs: HOUR_MS });
const testEmailAllowed = createFixedWindowLimiter({ limit: 5, windowMs: HOUR_MS });
const testImapAllowed = createFixedWindowLimiter({ limit: 5, windowMs: HOUR_MS });

const fail = (error: string): Failure => ({ ok: false, error });

async function memberOrNull() {
  return requireWorkspace().catch((error: unknown) => {
    if (error instanceof Error && error.message === "Unauthorized") return null;
    throw error;
  });
}

async function ownerOrNull() {
  return requireOwner().catch((error: unknown) => {
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "Forbidden")) return null;
    throw error;
  });
}

function fields(formData: FormData) {
  return Object.fromEntries(Array.from(formData.entries()).filter(([, v]) => typeof v === "string"));
}

async function parseFailure(issues: { message: string }[]): Promise<Failure> {
  const localizeMessage = await getLocalizeMessage();
  return fail(localizeMessage(issues[0]?.message ?? RETRY));
}

function revalidateProspects(siteId: string) {
  revalidatePath(`/${siteId}/prospects`);
  revalidatePath(`/${siteId}/prospects/settings`);
}

// ---------------------------------------------------------------------------------------------------------------
// Owner: profile, suggestion, mail connection, suppression list
// ---------------------------------------------------------------------------------------------------------------

export type SavedAngle = { id: string; name: string; guidance: string };
export type ProspectProfileSaveResult = { ok: true; angles: SavedAngle[] } | Failure;

export async function saveProspectProfileAction(formData: FormData): Promise<ProspectProfileSaveResult> {
  const owner = await ownerOrNull();
  if (!owner) return fail(OWNER_ONLY);
  const parsed = ProspectProfileSchema.safeParse(fields(formData));
  if (!parsed.success) return parseFailure(parsed.error.issues);
  const { siteId, enabled, acknowledge, angles, ...values } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, owner.workspaceId))) return fail(NOT_FOUND);

  const existing = await prisma.prospectProfile.findUnique({ where: { siteProjectId: siteId }, select: { acknowledgedAt: true } });
  const acknowledged = Boolean(existing?.acknowledgedAt);
  if (enabled) {
    if (!(await prospectingIncluded(owner.workspaceId))) return fail(PLAN_REQUIRED);
    if (!acknowledged && !acknowledge) return fail(ACK_REQUIRED);
  }
  // The first acknowledgement is kept: who accepted it, and when.
  const acknowledgement = !acknowledged && acknowledge ? { acknowledgedByUserId: owner.userId, acknowledgedAt: new Date() } : {};

  const data = { ...values, enabled, ...acknowledgement };
  const saved = await prisma.$transaction(async (tx) => {
    // The angle save locks the workspace first, so two saves of the same site are serialized.
    const result = await saveProfileAngles(tx, owner.workspaceId, siteId, angles, new Date());
    if (result !== "ok") return result;
    await tx.prospectProfile.upsert({
      where: { siteProjectId: siteId },
      create: { siteProjectId: siteId, ...data },
      update: data
    });
    return activeAngles(tx, owner.workspaceId, siteId);
  });
  if (saved === "unknown_angle") return fail(UNKNOWN_ANGLE);
  revalidateProspects(siteId);
  return { ok: true, angles: saved };
}

export async function suggestProspectProfileAction(formData: FormData): Promise<ProspectSuggestionResult> {
  const owner = await ownerOrNull();
  if (!owner) return fail(OWNER_ONLY);
  const parsed = SuggestProspectProfileSchema.safeParse(fields(formData));
  if (!parsed.success) return parseFailure(parsed.error.issues);
  const { siteId } = parsed.data;

  const site = await prisma.siteProject.findFirst({
    where: { id: siteId, workspaceId: owner.workspaceId },
    select: {
      name: true,
      domain: true,
      brandProfile: {
        select: {
          businessType: true,
          targetAudience: true,
          serviceArea: true,
          contentLanguage: true,
          brandVoiceTone: true,
          topicsToAvoid: true,
          keyThemes: true
        }
      },
      prospectProfile: { select: { offer: true, target: true, locations: true, language: true } },
      mailConnection: { select: { fromName: true } }
    }
  });
  if (!site) return fail(NOT_FOUND);
  if (!(await prospectingIncluded(owner.workspaceId))) return fail(PLAN_REQUIRED);

  const brand = site.brandProfile;
  const saved = site.prospectProfile;
  const serviceArea = brand?.serviceArea?.trim().slice(0, 120);
  const offer = (parsed.data.offer || saved?.offer || brand?.businessType || "").trim().slice(0, 2000);
  const target = (parsed.data.target || saved?.target || brand?.targetAudience || "").trim().slice(0, 2000);
  const locations = parsed.data.locations.length > 0 ? parsed.data.locations : saved?.locations.length ? saved.locations : serviceArea ? [serviceArea] : [];
  const requested = parsed.data.language;
  const language = ["en", "es", "pt", "fr"].includes(requested) ? requested : saved?.language || footerLang(brand?.contentLanguage);
  if (!offer || !target) return fail(SUGGEST_NEEDS_INPUT);
  if (!suggestAllowed(owner.workspaceId)) return fail(TOO_MANY_SUGGESTIONS);

  try {
    const ai = await getAIGenerationService().suggestProspectQueries({
      profile: { offer, target, locations, language },
      brand: { voiceTone: brand?.brandVoiceTone, topicsToAvoid: brand?.topicsToAvoid, keyThemes: brand?.keyThemes }
    });
    const defaults = profileSiteDefaults({ name: site.name, domain: site.domain, fromName: site.mailConnection?.fromName ?? null });
    return { ok: true, suggestion: { offer, target, locations, language, ...ai, ...defaults } };
  } catch (error) {
    console.error("prospect_suggestion_failed", errorLogFields(error));
    return fail(SUGGEST_FAILED);
  }
}

export async function saveMailConnectionAction(formData: FormData): Promise<ProspectActionResult> {
  const owner = await ownerOrNull();
  if (!owner) return fail(OWNER_ONLY);
  const parsed = MailConnectionSchema.safeParse(fields(formData));
  if (!parsed.success) return parseFailure(parsed.error.issues);
  const { siteId, password, imapEnabled, imapHost, imapUsername, imapPassword, imapUseSmtpPassword, ...settings } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, owner.workspaceId))) return fail(NOT_FOUND);
  if (!(await prospectingIncluded(owner.workspaceId))) return fail(PLAN_REQUIRED);

  const existing = await prisma.siteMailConnection.findUnique({ where: { siteProjectId: siteId } });
  if (!existing && !password) return fail(PASSWORD_REQUIRED);

  let passwordEncrypted = existing?.passwordEncrypted ?? "";
  // Ticking "use the sending password" drops the own IMAP password (null inherits the SMTP one).
  let imapPasswordEncrypted = imapUseSmtpPassword ? null : (existing?.imapPasswordEncrypted ?? null);
  try {
    if (password) passwordEncrypted = encryptToken(password);
    if (imapPassword && !imapUseSmtpPassword) imapPasswordEncrypted = encryptToken(imapPassword);
  } catch (error) {
    return fail(error instanceof SocialConfigError ? MAIL_NOT_CONFIGURED : RETRY);
  }

  // Any change (including a new password) needs a fresh test email before prospects can be sent.
  const unchanged =
    existing !== null &&
    !password &&
    existing.host === settings.host &&
    existing.port === settings.port &&
    existing.username === settings.username &&
    existing.fromName === settings.fromName &&
    existing.fromAddress === settings.fromAddress &&
    existing.replyTo === settings.replyTo;

  // A different mailbox or credentials to read: the reading test and the read position start over.
  // Turning reading off keeps the stored fields (it only stops reading).
  const imapCredentials = { host: settings.host, username: settings.username, passwordEncrypted, imapHost, imapUsername, imapPasswordEncrypted };
  const imapReset = imapSettingsChanged(existing, imapCredentials)
    ? { imapVerifiedAt: null, imapUidValidity: null, imapLastUid: null, imapError: null }
    : {};

  const data = {
    ...settings,
    passwordEncrypted,
    connectedByUserId: owner.userId,
    verifiedAt: unchanged ? existing.verifiedAt : null,
    imapEnabled,
    imapHost,
    imapUsername,
    imapPasswordEncrypted,
    imapPort: imapEnabled ? IMAP_PORT : (existing?.imapPort ?? null),
    ...imapReset
  };
  await prisma.siteMailConnection.upsert({
    where: { siteProjectId: siteId },
    create: { siteProjectId: siteId, ...data },
    update: data
  });
  revalidateProspects(siteId);
  return { ok: true };
}

export async function testMailConnectionAction(formData: FormData): Promise<ProspectActionResult> {
  const owner = await ownerOrNull();
  if (!owner) return fail(OWNER_ONLY);
  const parsed = SiteIdSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, owner.workspaceId))) return fail(NOT_FOUND);
  if (!(await prospectingIncluded(owner.workspaceId))) return fail(PLAN_REQUIRED);

  const connection = await prisma.siteMailConnection.findUnique({ where: { siteProjectId: siteId } });
  if (!connection) return fail(NO_MAIL_CONNECTION);
  const user = await prisma.user.findUnique({ where: { id: owner.userId }, select: { email: true } });
  if (!user?.email) return fail(NO_USER_EMAIL);
  if (!testEmailAllowed(siteId)) return fail(TOO_MANY_TESTS);

  let password: string;
  try {
    password = decryptToken(connection.passwordEncrypted);
  } catch (error) {
    return fail(error instanceof SocialConfigError ? MAIL_NOT_CONFIGURED : PASSWORD_UNREADABLE);
  }

  const t = await getT();
  try {
    await sendMail(
      settingsFrom(connection, password),
      { to: user.email, subject: t("prospectActions.testEmailSubject"), text: t("prospectActions.testEmailBody") },
      smtpDeps
    );
  } catch (error) {
    if (error instanceof SmtpSendError) return fail(error.message);
    console.error("prospect_test_email_failed", { siteId });
    return fail(RETRY);
  }

  // Verified only if the settings tested are still the saved ones.
  const { count } = await prisma.siteMailConnection.updateMany({
    where: { siteProjectId: siteId, updatedAt: connection.updatedAt },
    data: { verifiedAt: new Date() }
  });
  revalidateProspects(siteId);
  if (count === 0) return fail(MAIL_SETTINGS_CHANGED);
  return { ok: true };
}

/** Opens the site's INBOX read-only with the saved settings and closes it again. Nothing is read. */
export async function testImapConnectionAction(formData: FormData): Promise<ProspectActionResult> {
  const owner = await ownerOrNull();
  if (!owner) return fail(OWNER_ONLY);
  const parsed = SiteIdSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, owner.workspaceId))) return fail(NOT_FOUND);
  if (!(await prospectingIncluded(owner.workspaceId))) return fail(PLAN_REQUIRED);

  const connection = await prisma.siteMailConnection.findUnique({ where: { siteProjectId: siteId } });
  if (!connection) return fail(NO_MAIL_CONNECTION);
  if (!testImapAllowed(siteId)) return fail(TOO_MANY_IMAP_TESTS);

  const effective = effectiveImap(connection);
  let password: string;
  try {
    password = decryptToken(effective.passwordEncrypted);
  } catch (error) {
    return fail(error instanceof SocialConfigError ? MAIL_NOT_CONFIGURED : PASSWORD_UNREADABLE);
  }

  try {
    const reader = await openInbox({ host: effective.host, port: IMAP_PORT, username: effective.username, password }, imapDeps);
    await reader.close();
  } catch (error) {
    if (error instanceof ImapConnectError) return fail(error.message);
    console.error("prospect_imap_test_failed", { siteId });
    return fail(RETRY);
  }

  // Verified only if the settings tested are still the saved ones.
  const { count } = await prisma.siteMailConnection.updateMany({
    where: { siteProjectId: siteId, updatedAt: connection.updatedAt },
    data: { imapVerifiedAt: new Date() }
  });
  revalidateProspects(siteId);
  if (count === 0) return fail(MAIL_SETTINGS_CHANGED);
  return { ok: true };
}

export async function disconnectMailAction(formData: FormData): Promise<ProspectActionResult> {
  const owner = await ownerOrNull();
  if (!owner) return fail(OWNER_ONLY);
  const parsed = SiteIdSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, owner.workspaceId))) return fail(NOT_FOUND);
  await prisma.siteMailConnection.deleteMany({ where: { siteProjectId: siteId } });
  revalidateProspects(siteId);
  return { ok: true };
}

async function insertSuppressions(workspaceId: string, entries: Array<{ value: string; kind: "EMAIL" | "DOMAIN" }>, reason: "MANUAL" | "IMPORT") {
  if (entries.length === 0) return 0;
  const { count } = await prisma.prospectSuppression.createMany({
    data: entries.map((entry) => ({ workspaceId, value: entry.value, kind: entry.kind, reason })),
    skipDuplicates: true
  });
  return count;
}

export async function addSuppressionAction(formData: FormData): Promise<ProspectActionResult> {
  const owner = await ownerOrNull();
  if (!owner) return fail(OWNER_ONLY);
  const parsed = SuppressionEntrySchema.safeParse(fields(formData));
  if (!parsed.success) return parseFailure(parsed.error.issues);
  const { siteId, value } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, owner.workspaceId))) return fail(NOT_FOUND);
  const entry = parseSuppressionEntry(value);
  if (!entry) return fail(SUPPRESSION_INVALID);
  await insertSuppressions(owner.workspaceId, [entry], "MANUAL");
  revalidateProspects(siteId);
  return { ok: true };
}

export async function importSuppressionsAction(formData: FormData): Promise<SuppressionImportResult> {
  const owner = await ownerOrNull();
  if (!owner) return fail(OWNER_ONLY);
  const parsed = ImportSuppressionsSchema.safeParse(fields(formData));
  if (!parsed.success) return parseFailure(parsed.error.issues);
  const { siteId, values } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, owner.workspaceId))) return fail(NOT_FOUND);

  const entries = new Map<string, { value: string; kind: "EMAIL" | "DOMAIN" }>();
  let invalid = 0;
  for (const line of values) {
    const entry = parseSuppressionEntry(line);
    if (entry) entries.set(entry.value, entry);
    else invalid++;
  }
  const added = await insertSuppressions(owner.workspaceId, [...entries.values()], "IMPORT");
  revalidateProspects(siteId);
  return { ok: true, added, invalid };
}

// ---------------------------------------------------------------------------------------------------------------
// Member: drafts, sending, outcomes, CSV import
// ---------------------------------------------------------------------------------------------------------------

function settingsFrom(
  connection: { host: string; port: number; username: string; fromName: string; fromAddress: string; replyTo: string | null },
  password: string
): SmtpSettings {
  return {
    host: connection.host,
    port: connection.port as SmtpSettings["port"],
    username: connection.username,
    password,
    fromName: connection.fromName,
    fromAddress: connection.fromAddress,
    replyTo: connection.replyTo
  };
}

export async function saveProspectDraftAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const parsed = ProspectDraftSchema.safeParse(fields(formData));
  if (!parsed.success) return parseFailure(parsed.error.issues);
  const { siteId, prospectId, subject, body } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);
  if (!(await prospectingIncluded(member.workspaceId))) return fail(PLAN_REQUIRED);

  const { count } = await prisma.prospect.updateMany({
    where: { id: prospectId, siteProjectId: siteId, workspaceId: member.workspaceId, status: { in: ["NEW", "FAILED"] } },
    data: { subject, body }
  });
  if (count === 0) return fail(DRAFT_NOT_EDITABLE);
  revalidateProspects(siteId);
  return { ok: true };
}

export async function discardProspectAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const parsed = ProspectIdSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId, prospectId } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);

  const { count } = await prisma.prospect.updateMany({
    where: { id: prospectId, siteProjectId: siteId, workspaceId: member.workspaceId, status: { in: ["NEW", "FAILED"] } },
    data: { status: "DISCARDED", error: null }
  });
  if (count === 0) return fail(PROSPECT_CHANGED);
  revalidateProspects(siteId);
  return { ok: true };
}

export async function reopenProspectAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const parsed = ProspectIdSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId, prospectId } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);
  if (!(await prospectingIncluded(member.workspaceId))) return fail(PLAN_REQUIRED);

  const result = await reopenProspect({ prospectId, siteProjectId: siteId, workspaceId: member.workspaceId }, new Date());
  if (result === "too_soon") return fail(RECENTLY_CONTACTED);
  if (result === "not_sent") return fail(PROSPECT_CHANGED);
  revalidateProspects(siteId);
  return { ok: true };
}

/**
 * A fresh draft from a new visit of the prospect's site, written with the chosen angle (or the prospect's current
 * one). The new body must differ from every one sent to that domain. A rewrite that does not store a new draft
 * gives the day's rewrite (and its scoring slot) back.
 */
export async function regenerateProspectDraftAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const parsed = ProspectRewriteSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId, prospectId, angleId } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);

  const editable = { id: prospectId, siteProjectId: siteId, workspaceId: member.workspaceId, status: { in: ["NEW" as const, "FAILED" as const] } };
  const prospect = await prisma.prospect.findFirst({
    where: editable,
    select: { websiteUrl: true, domain: true, email: true, emailKind: true, body: true, rewrittenAt: true, angleId: true, sentAt: true }
  });
  if (!prospect?.email) return fail(DRAFT_NOT_EDITABLE);
  const now = new Date();
  // One rewrite per prospect per UTC day (a draft discovered today can still be rewritten once), checked before any
  // visit or AI call; the reservation below enforces it again under the workspace lock.
  if (prospect.rewrittenAt && prospect.rewrittenAt >= utcDayStart(now)) return fail(REWRITE_ONCE_PER_DAY);
  if (!(await prospectingIncluded(member.workspaceId))) return fail(PLAN_REQUIRED);

  // A chosen angle must be one of the site's active angles; without a choice the prospect keeps its current angle,
  // even an archived one.
  const angleSelect = { id: true, name: true, guidance: true } as const;
  // A reopened (already sent) prospect keeps its angle: a submitted choice is ignored.
  const chosenAngleId = prospect.sentAt ? undefined : angleId;
  const angle = chosenAngleId
    ? await prisma.prospectAngle.findFirst({
        where: { id: chosenAngleId, siteProjectId: siteId, archivedAt: null, siteProject: { workspaceId: member.workspaceId } },
        select: angleSelect
      })
    : prospect.angleId
      ? await prisma.prospectAngle.findFirst({
          where: { id: prospect.angleId, siteProjectId: siteId, siteProject: { workspaceId: member.workspaceId } },
          select: angleSelect
        })
      : null;
  if (chosenAngleId && !angle) return fail(UNKNOWN_ANGLE);

  const ctx = await loadCandidateContext(siteId, prisma);
  if (!ctx?.profile.acknowledgedAt) return fail(PROFILE_REQUIRED);
  if (!rewriteAllowed(member.workspaceId)) return fail(TOO_MANY_REWRITES);

  const visit = await visitCandidate(prospect.websiteUrl);
  if (!visit.ok) return fail(SITE_UNREACHABLE);

  const { profile } = ctx;
  // A rewrite is an AI call like discovery's scoring, under the same daily ceilings; it sets rewrittenAt, not scoredAt.
  const reserved = await reserveScoring(
    { workspaceId: member.workspaceId, siteProjectId: siteId, prospectId, siteDailyCeiling: siteScoringCeiling(profile.dailyLimit), rewrite: true },
    now
  );
  // A concurrent rewrite of the same prospect that won the reservation also lands here.
  if (!reserved) return fail(SCORING_LIMIT);

  // Any exit below that does not store the new draft (AI failure, same draft, prospect changed, a thrown error)
  // gives the day's rewrite back.
  let saved = false;
  try {
    let assessment;
    try {
      assessment = await getAIGenerationService().assessProspect(
        buildAssessmentContext(ctx, { url: prospect.websiteUrl, pages: visit.pages, email: prospect.email, emailKind: prospect.emailKind ?? "" }, angle)
      );
    } catch (error) {
      console.error("prospect_rewrite_failed", errorLogFields(error));
      return fail(REWRITE_FAILED);
    }

    const sent = await prisma.prospectSentHash.findMany({
      where: { workspaceId: member.workspaceId, domain: prospect.domain },
      select: { bodyHash: true }
    });
    const previous = new Set([...sent.map((row) => row.bodyHash), ...(prospect.body ? [bodyHash(prospect.body)] : [])]);
    if (previous.has(bodyHash(assessment.body))) return fail(SAME_DRAFT);

    const { count } = await prisma.prospect.updateMany({
      where: editable,
      data: { subject: assessment.subject, body: assessment.body, ...(prospect.sentAt ? {} : { angleId: angle?.id ?? null }) }
    });
    if (count === 0) return fail(DRAFT_NOT_EDITABLE);
    saved = true;
  } finally {
    if (!saved) await releaseRewrite(prospectId, now, reserved.previousRewrittenAt);
  }
  revalidateProspects(siteId);
  return { ok: true };
}

/** Sends the draft (subject and body as on screen) from the site's verified mailbox. Never retried automatically. */
export async function sendProspectAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const parsed = ProspectDraftSchema.safeParse(fields(formData));
  if (!parsed.success) return parseFailure(parsed.error.issues);
  const { siteId, prospectId, subject, body } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);
  if (!(await prospectingIncluded(member.workspaceId))) return fail(PLAN_REQUIRED);

  const appOrigin = getAppOrigin();
  if (!isAbsoluteAppOrigin(appOrigin)) return fail(APP_URL_MISSING);

  const [profile, connection] = await Promise.all([
    prisma.prospectProfile.findUnique({ where: { siteProjectId: siteId }, select: { signature: true, language: true, acknowledgedAt: true } }),
    prisma.siteMailConnection.findUnique({ where: { siteProjectId: siteId } })
  ]);
  if (!profile?.acknowledgedAt) return fail(PROFILE_REQUIRED);
  if (!connection?.verifiedAt) return fail(CLAIM_REFUSALS.no_connection);

  let password: string;
  try {
    password = decryptToken(connection.passwordEncrypted);
  } catch (error) {
    return fail(error instanceof SocialConfigError ? MAIL_NOT_CONFIGURED : PASSWORD_UNREADABLE);
  }

  const attemptId = randomUUID();
  const claim = await claimProspectSend({ prospectId, siteProjectId: siteId, workspaceId: member.workspaceId, attemptId, subject, body });
  if (!claim.ok) return fail(CLAIM_REFUSALS[claim.reason]);
  const mine = { prospectId, siteProjectId: siteId, attemptId };

  const prospect = await prisma.prospect.findFirst({
    where: { id: prospectId, siteProjectId: siteId, attemptId, status: "SENDING" },
    select: { email: true, subject: true, body: true, unsubscribeToken: true }
  });
  if (!prospect?.email || !prospect.subject || !prospect.body) {
    await finishProspectSend(mine, { sent: false, error: RETRY });
    return fail(RETRY);
  }

  let mail: OutgoingMail;
  try {
    // Stored before sending, so an UNKNOWN send that is later resolved as sent still has its Message-ID on record.
    const messageId = newMessageId(connection.fromAddress, randomUUID());
    const stored = await prisma.prospect.updateMany({ where: { id: prospectId, siteProjectId: siteId, attemptId, status: "SENDING" }, data: { messageId } });
    if (stored.count !== 1) throw new Error("attempt_lost");
    mail = buildOutgoingMail(
      { email: prospect.email, subject: prospect.subject, body: prospect.body, unsubscribeToken: prospect.unsubscribeToken },
      profile,
      appOrigin,
      footerLang(profile.language),
      messageId
    );
  } catch {
    // Nothing reached the mail server: the draft becomes sendable again rather than staying SENDING.
    await finishProspectSend(mine, { sent: false, error: RETRY });
    revalidateProspects(siteId);
    return fail(RETRY);
  }

  try {
    await sendMail(settingsFrom(connection, password), mail, smtpDeps);
  } catch (error) {
    if (error instanceof SmtpSendError && error.code !== "unknown") {
      // Certainly not sent: the draft becomes sendable again, with the reason (an en.errors text) stored for the UI.
      await finishProspectSend(mine, { sent: false, error: error.message });
      revalidateProspects(siteId);
      return fail(error.message);
    }
    // May have been sent: stay SENDING so it is never emailed twice; after 5 minutes it shows as UNKNOWN.
    console.error("prospect_send_unknown", { prospectId });
    revalidateProspects(siteId);
    return fail(error instanceof SmtpSendError ? error.message : new SmtpSendError("unknown").message);
  }

  const recorded = await finishProspectSend(mine, { sent: true, via: "SMTP", at: new Date() });
  if (!recorded) console.error("prospect_send_result_not_recorded", { prospectId });
  revalidateProspects(siteId);
  return { ok: true };
}

/** The `mailto:` fallback: the user sent the email from their own mail app. Same guardrails, no SMTP. */
export async function markProspectSentManuallyAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const parsed = ProspectDraftSchema.safeParse(fields(formData));
  if (!parsed.success) return parseFailure(parsed.error.issues);
  const { siteId, prospectId, subject, body } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);
  if (!(await prospectingIncluded(member.workspaceId))) return fail(PLAN_REQUIRED);

  const profile = await prisma.prospectProfile.findUnique({ where: { siteProjectId: siteId }, select: { acknowledgedAt: true } });
  if (!profile?.acknowledgedAt) return fail(PROFILE_REQUIRED);

  const attemptId = randomUUID();
  const claim = await claimProspectSend({ prospectId, siteProjectId: siteId, workspaceId: member.workspaceId, attemptId, subject, body, manual: true });
  if (!claim.ok) return fail(CLAIM_REFUSALS[claim.reason]);
  const recorded = await finishProspectSend({ prospectId, siteProjectId: siteId, attemptId }, { sent: true, via: "MANUAL", at: new Date() });
  if (!recorded) return fail(PROSPECT_CHANGED);
  revalidateProspects(siteId);
  return { ok: true };
}

export async function markProspectRepliedAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const parsed = MarkProspectRepliedSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId, prospectId, replied } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);

  const scope = { id: prospectId, siteProjectId: siteId, workspaceId: member.workspaceId };
  const { count } = replied
    ? await prisma.prospect.updateMany({ where: { ...scope, status: "SENT" }, data: { status: "REPLIED", repliedAt: new Date(), repliedVia: "MANUAL" } })
    : await prisma.prospect.updateMany({
        where: { ...scope, status: "REPLIED" },
        // Unmarking clears every reply field, so a wrong detection can always be corrected.
        data: {
          status: "SENT",
          repliedAt: null,
          repliedVia: null,
          replyMatch: null,
          replySubject: null,
          replySnippet: null,
          replyClass: null,
          replyClassifiedAt: null,
          replyClassifyAttempts: 0
        }
      });
  if (count === 0) return fail(PROSPECT_CHANGED);
  revalidateProspects(siteId);
  return { ok: true };
}

export async function setProspectReplyClassAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const ids = ProspectIdSchema.safeParse(fields(formData));
  const cls = ProspectReplyClassSchema.safeParse(fields(formData));
  if (!ids.success || !cls.success) return fail(NOT_FOUND);
  const { siteId, prospectId } = ids.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);
  const done = await setReplyClass({ siteId, workspaceId: member.workspaceId, prospectId, replyClass: cls.data.replyClass });
  if (!done) return fail(PROSPECT_CHANGED);
  revalidateProspects(siteId);
  return { ok: true };
}

/** A weak STOP (matched by sender or domain only) is never suppressed on its own: the user confirms it here. */
export async function suppressProspectReplyAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const parsed = ProspectIdSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId, prospectId } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);

  const done = await prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, member.workspaceId);
    const prospect = await tx.prospect.findFirst({
      where: { id: prospectId, siteProjectId: siteId, workspaceId: member.workspaceId, replyClass: "STOP", replyMatch: "WEAK", status: { in: ["SENT", "REPLIED"] } },
      select: { email: true, domain: true }
    });
    if (!prospect) return false;
    await suppressReplyStop(tx, { workspaceId: member.workspaceId, email: prospect.email ?? "", domain: prospect.domain }, "MANUAL");
    return true;
  });
  if (!done) return fail(PROSPECT_CHANGED);
  revalidateProspects(siteId);
  return { ok: true };
}

export async function resolveUnknownProspectAction(formData: FormData): Promise<ProspectActionResult> {
  const member = await memberOrNull();
  if (!member) return fail(NOT_FOUND);
  const parsed = ResolveUnknownProspectSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId, prospectId, outcome } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, member.workspaceId))) return fail(NOT_FOUND);

  const now = new Date();
  const prospect = await prisma.prospect.findFirst({
    where: { id: prospectId, siteProjectId: siteId, workspaceId: member.workspaceId },
    select: { status: true, updatedAt: true, attemptId: true }
  });
  if (!prospect || effectiveProspectStatus(prospect, now) !== "UNKNOWN") return fail(NOT_WAITING);

  const resolved = await resolveUnknownProspect({ prospectId, siteProjectId: siteId, attemptId: prospect.attemptId }, outcome, now);
  if (!resolved) return fail(PROSPECT_CHANGED);
  revalidateProspects(siteId);
  return { ok: true };
}

/** The `csv` field: pasted text or an uploaded file. Null when it is too large. */
async function csvText(formData: FormData): Promise<string | null> {
  const value = formData.get("csv");
  if (value === null) return "";
  if (typeof value === "string") return value.length > CSV_MAX_BYTES ? null : value;
  if (value.size > CSV_MAX_BYTES) return null;
  return value.text();
}

/** Queues the customer's own list for the worker; returns counts at once (no fetching or AI in the request). */
export async function importProspectsCsvAction(formData: FormData): Promise<ProspectCsvImportResult> {
  // Importing a list decides whom the workspace prospects, like the profile: owner-only.
  const owner = await ownerOrNull();
  if (!owner) return fail(OWNER_ONLY);
  const parsed = SiteIdSchema.safeParse(fields(formData));
  if (!parsed.success) return fail(NOT_FOUND);
  const { siteId } = parsed.data;
  if (!(await findSiteInWorkspace(siteId, owner.workspaceId))) return fail(NOT_FOUND);
  if (!(await prospectingIncluded(owner.workspaceId))) return fail(PLAN_REQUIRED);
  const profile = await prisma.prospectProfile.findUnique({ where: { siteProjectId: siteId }, select: { acknowledgedAt: true } });
  if (!profile?.acknowledgedAt) return fail(PROFILE_REQUIRED);

  const text = await csvText(formData);
  if (text === null) return fail(CSV_TOO_LARGE);
  const { rows, errors } = parseProspectCsv(text);
  if (rows.length + errors > CSV_MAX_ROWS) {
    const t = await getT();
    return fail(t("prospectActions.csvTooManyRows", { max: CSV_MAX_ROWS }));
  }

  const { queued, skipped } = await queueCsvRows(siteId, owner.workspaceId, rows, prisma);
  revalidateProspects(siteId);
  return { ok: true, queued, skipped, invalid: errors };
}
