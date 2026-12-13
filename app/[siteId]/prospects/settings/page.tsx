import type { Prisma } from "@prisma/client";

import { PageHeader } from "@/components/page-header";
import { ProspectProfileForm, type ProspectProfileValues } from "@/components/prospect-profile-form";
import { ProspectSuppressionForm } from "@/components/prospect-suppression-form";
import { ProspectsUpgradeNotice } from "@/components/prospects-chrome";
import { SiteMailConnectionForm } from "@/components/site-mail-connection-form";
import { getT } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { footerLang } from "@/lib/prospects/footer";
import { ImapConnectError, type ImapErrorCode } from "@/lib/prospects/imap";
import { lastReadAgo } from "@/lib/prospects/inbox";
import { prospectAllowance } from "@/lib/prospects/quota";
import { DEFAULT_DAILY_LIMIT } from "@/lib/prospects/rules";
import { requireSitePage } from "@/lib/workspace-context";

export const dynamic = "force-dynamic";

const SUPPRESSIONS_SHOWN = 100;

function isImapErrorCode(value: string | null): value is ImapErrorCode {
  return value === "invalid_host" || value === "blocked_address" || value === "auth" || value === "failed";
}

type ProspectsSettingsPageProps = { params: Promise<{ siteId: string }> };

export default async function ProspectsSettingsPage({ params }: ProspectsSettingsPageProps) {
  const { siteId } = await params;
  const { workspaceId, role } = await requireSitePage(siteId);
  const t = await getT();
  const allowance = await prospectAllowance(workspaceId);
  const isOwner = role === "OWNER";

  const header = (
    <PageHeader title={t("prospects.settings.title")} description={t("prospects.settings.description")} />
  );

  // Mail connection for the form: never the encrypted passwords, only whether one is saved.
  const mailSelect = {
    host: true,
    port: true,
    username: true,
    fromName: true,
    fromAddress: true,
    replyTo: true,
    verifiedAt: true,
    passwordEncrypted: true,
    updatedAt: true,
    imapEnabled: true,
    imapHost: true,
    imapUsername: true,
    imapPasswordEncrypted: true,
    imapVerifiedAt: true,
    imapCheckedAt: true,
    imapError: true
  } as const;
  const mailProps = (mail: Prisma.SiteMailConnectionGetPayload<{ select: typeof mailSelect }> | null) => ({
    sender: mail ? { fromName: mail.fromName, fromAddress: mail.fromAddress, verifiedAt: mail.verifiedAt?.toISOString() ?? null } : null,
    settings:
      isOwner && mail
        ? {
            host: mail.host,
            port: mail.port,
            username: mail.username,
            replyTo: mail.replyTo,
            hasPassword: mail.passwordEncrypted.length > 0,
            updatedAt: mail.updatedAt.toISOString(),
            imapEnabled: mail.imapEnabled,
            imapHost: mail.imapHost,
            imapUsername: mail.imapUsername,
            hasImapPassword: mail.imapPasswordEncrypted !== null,
            imapVerifiedAt: mail.imapVerifiedAt?.toISOString() ?? null,
            // Computed here so the browser never needs its own clock (no hydration mismatch).
            imapLastRead: mail.imapEnabled && mail.imapCheckedAt ? lastReadAgo(mail.imapCheckedAt, new Date()) : null,
            // A fixed en.errors text, never the server reply.
            imapError: mail.imapEnabled && isImapErrorCode(mail.imapError) ? new ImapConnectError(mail.imapError).message : null
          }
        : null
  });

  const loadSuppressions = () =>
    Promise.all([
      prisma.prospectSuppression.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        take: SUPPRESSIONS_SHOWN,
        select: { id: true, value: true, reason: true, createdAt: true }
      }),
      prisma.prospectSuppression.count({ where: { workspaceId } })
    ]);
  const suppressionForm = ([entries, total]: Awaited<ReturnType<typeof loadSuppressions>>) => (
    <ProspectSuppressionForm
      siteId={siteId}
      entries={entries.map((row) => ({ id: row.id, value: row.value, reason: row.reason, createdAt: row.createdAt.toISOString() }))}
      total={total}
    />
  );

  if (allowance.limit === 0) {
    // Without the plan, an owner can still disconnect the mail server and manage suppressions (those actions allow it).
    if (!isOwner) {
      return (
        <section className="space-y-8">
          {header}
          <ProspectsUpgradeNotice />
        </section>
      );
    }
    const [mail, suppressionData] = await Promise.all([
      prisma.siteMailConnection.findFirst({ where: { siteProjectId: siteId, siteProject: { workspaceId } }, select: mailSelect }),
      loadSuppressions()
    ]);
    return (
      <section className="space-y-8">
        {header}
        <ProspectsUpgradeNotice />
        <SiteMailConnectionForm siteId={siteId} isOwner {...mailProps(mail)} disconnectOnly />
        {suppressionForm(suppressionData)}
      </section>
    );
  }

  const site = await prisma.siteProject.findFirst({
    where: { id: siteId, workspaceId },
    select: {
      defaultSearchCountry: true,
      brandProfile: { select: { contentLanguage: true } },
      prospectProfile: {
        select: {
          enabled: true,
          offer: true,
          target: true,
          fitSignals: true,
          exclusionSignals: true,
          messageGuidance: true,
          painPoints: true,
          objection: true,
          locations: true,
          links: true,
          queries: true,
          excludedDomains: true,
          dailyLimit: true,
          language: true,
          country: true,
          signature: true,
          acknowledgedAt: true
        }
      },
      mailConnection: { select: mailSelect }
    }
  });
  if (!site) return null;
  const angleRows = await prisma.prospectAngle.findMany({
    where: { siteProjectId: siteId, archivedAt: null, siteProject: { workspaceId } },
    orderBy: { position: "asc" },
    select: { id: true, name: true, guidance: true }
  });

  const suppressionData = isOwner ? await loadSuppressions() : null;

  const profile = site.prospectProfile;
  const initial: ProspectProfileValues = {
    offer: profile?.offer ?? "",
    target: profile?.target ?? "",
    fitSignals: profile?.fitSignals ?? "",
    exclusionSignals: profile?.exclusionSignals ?? "",
    messageGuidance: profile?.messageGuidance ?? "",
    painPoints: profile?.painPoints ?? "",
    objection: profile?.objection ?? "",
    angles: angleRows,
    locations: (profile?.locations ?? []).join("\n"),
    links: (profile?.links ?? []).join("\n"),
    queries: (profile?.queries ?? []).join("\n"),
    excludedDomains: (profile?.excludedDomains ?? []).join("\n"),
    dailyLimit: String(profile?.dailyLimit ?? DEFAULT_DAILY_LIMIT),
    language: profile?.language ?? footerLang(site.brandProfile?.contentLanguage),
    country: profile?.country ?? (/^[a-z]{2}$/i.test(site.defaultSearchCountry) ? site.defaultSearchCountry.toLowerCase() : "es"),
    signature: profile?.signature ?? "",
    enabled: profile?.enabled ?? false
  };

  return (
    <section className="space-y-8">
      {header}

      {isOwner ? (
        <ProspectProfileForm siteId={siteId} initial={initial} acknowledgedAt={profile?.acknowledgedAt?.toISOString() ?? null} />
      ) : (
        <section className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
          <h2 className="text-2xl font-semibold text-ink">{t("prospects.profile.title")}</h2>
          {profile ? (
            <dl className="mt-4 grid gap-3 text-sm md:grid-cols-2">
              <div>
                <dt className="font-semibold text-ink">{t("prospects.profile.offer")}</dt>
                <dd className="mt-1 whitespace-pre-line text-slate-600">{profile.offer}</dd>
              </div>
              <div>
                <dt className="font-semibold text-ink">{t("prospects.profile.target")}</dt>
                <dd className="mt-1 whitespace-pre-line text-slate-600">{profile.target}</dd>
              </div>
              <div>
                <dt className="font-semibold text-ink">{t("prospects.profile.signature")}</dt>
                <dd className="mt-1 whitespace-pre-line text-slate-600">{profile.signature}</dd>
              </div>
              <div>
                <dt className="font-semibold text-ink">{t("prospects.profile.enabled")}</dt>
                <dd className="mt-1 text-slate-600">{profile.enabled ? t("prospects.profile.on") : t("prospects.profile.off")}</dd>
              </div>
            </dl>
          ) : (
            <p className="mt-2 text-sm text-slate-600">{t("prospects.setup.memberBody")}</p>
          )}
          <p className="mt-4 text-xs text-slate-500">{t("prospects.settings.ownerOnly")}</p>
        </section>
      )}

      <SiteMailConnectionForm siteId={siteId} isOwner={isOwner} {...mailProps(site.mailConnection)} />

      {suppressionData ? suppressionForm(suppressionData) : null}
    </section>
  );
}
