import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import type { ProspectView } from "@/components/prospect-card";
import { ProspectsUpgradeNotice } from "@/components/prospects-chrome";
import { ProspectsInbox } from "@/components/prospects-inbox";
import { getAppOrigin } from "@/lib/app-origin";
import { getT, getUiLocale } from "@/lib/i18n/server";
import { formatNumber } from "@/lib/i18n/translate";
import { prisma } from "@/lib/prisma";
import { footerLang } from "@/lib/prospects/footer";
import { angleViewOf, canWriteAgain, INBOX_TABS, replyViewOf, sortForReview, TAB_STATUSES, type InboxTab } from "@/lib/prospects/inbox";
import { isAbsoluteAppOrigin, unsubscribePageUrl } from "@/lib/prospects/outgoing";
import { prospectAllowance } from "@/lib/prospects/quota";
import { ASSESSMENT_FAILED_REASON, effectiveProspectStatus, UNKNOWN_AFTER_MS } from "@/lib/prospects/rules";
import { requireSitePage } from "@/lib/workspace-context";

export const dynamic = "force-dynamic";

/** Most recent prospects listed per tab; the tab label shows the full count. */
const LIST_LIMIT = 100;

type ProspectsPageProps = { params: Promise<{ siteId: string }> };

const SELECT = {
  id: true,
  name: true,
  websiteUrl: true,
  email: true,
  fit: true,
  reason: true,
  size: true,
  status: true,
  subject: true,
  body: true,
  error: true,
  sentAt: true,
  sentVia: true,
  updatedAt: true,
  unsubscribeToken: true,
  angleId: true,
  repliedAt: true,
  replyClass: true,
  replySubject: true,
  replySnippet: true,
  replyMatch: true,
  bouncedAt: true
} as const;

export default async function ProspectsPage({ params }: ProspectsPageProps) {
  const { siteId } = await params;
  const { workspaceId, role } = await requireSitePage(siteId);
  const t = await getT();
  const locale = await getUiLocale();
  const allowance = await prospectAllowance(workspaceId);

  const header = (
    <PageHeader
      title={t("prospects.title")}
      description={t("prospects.description")}
    />
  );

  if (allowance.limit === 0) {
    return (
      <section className="space-y-8">
        {header}
        <ProspectsUpgradeNotice />
      </section>
    );
  }

  const now = new Date();
  const scope = { workspaceId, siteProjectId: siteId };
  const site = { siteProjectId: siteId, siteProject: { workspaceId } };
  const [angleRows, profile, connection, grouped, unknown, inFlight, ...tabLists] = await Promise.all([
    prisma.prospectAngle.findMany({
      where: site,
      orderBy: { position: "asc" },
      select: { id: true, name: true, archivedAt: true }
    }),
    prisma.prospectProfile.findFirst({ where: site, select: { enabled: true, acknowledgedAt: true, signature: true, language: true, lastRunAt: true } }),
    prisma.siteMailConnection.findFirst({ where: site, select: { fromName: true, fromAddress: true, verifiedAt: true } }),
    prisma.prospect.groupBy({ by: ["status"], where: scope, _count: { _all: true } }),
    prisma.prospect.count({ where: { ...scope, status: "SENDING", updatedAt: { lt: new Date(now.getTime() - UNKNOWN_AFTER_MS) } } }),
    // Sends in flight or with an unknown result are always listed, however old.
    prisma.prospect.findMany({ where: { ...scope, status: "SENDING" }, orderBy: { updatedAt: "asc" }, select: SELECT }),
    ...INBOX_TABS.map((tab) =>
      prisma.prospect.findMany({
        where: { ...scope, status: { in: TAB_STATUSES[tab].filter((status) => status !== "SENDING") } },
        orderBy: tab === "sent" ? [{ sentAt: "desc" }, { createdAt: "desc" }] : [{ createdAt: "desc" }],
        take: LIST_LIMIT,
        select: SELECT
      })
    )
  ]);

  const countOf = (statuses: string[]) => grouped.filter((g) => statuses.includes(g.status)).reduce((sum, g) => sum + g._count._all, 0);
  const counts = Object.fromEntries(INBOX_TABS.map((tab) => [tab, countOf(TAB_STATUSES[tab])])) as Record<InboxTab, number>;
  const queued = countOf(["QUEUED"]);

  // Nothing can be sent until the owner set up prospecting and accepted the acknowledgement.
  const ready = Boolean(profile?.acknowledgedAt);
  const appOrigin = getAppOrigin();
  // Every email carries an unsubscribe link, which needs an absolute app URL, whichever way it is sent.
  const sender =
    ready && connection?.verifiedAt && isAbsoluteAppOrigin(appOrigin) ? { fromName: connection.fromName, fromAddress: connection.fromAddress } : null;
  // Without a verified mailbox the member sends from their own mail app; the footer link still needs the app URL.
  const manual = ready && profile && !sender && isAbsoluteAppOrigin(appOrigin) ? { signature: profile.signature, lang: footerLang(profile.language) } : null;

  const angleNames = new Map(angleRows.map((a) => [a.id, a.name]));
  const activeAngles = angleRows.filter((a) => !a.archivedAt).map((a) => ({ id: a.id, name: a.name }));

  const toView = (p: (typeof inFlight)[number]): ProspectView => {
    const status = effectiveProspectStatus(p, now);
    const draft = status === "NEW" || status === "FAILED";
    return {
      id: p.id,
      name: p.name,
      websiteUrl: p.websiteUrl,
      email: p.email,
      fit: p.fit,
      reason: p.reason === ASSESSMENT_FAILED_REASON ? t("prospects.card.assessmentFailed") : p.reason,
      size: p.size,
      status,
      subject: p.subject ?? "",
      body: p.body ?? "",
      error: p.error,
      sentAt: p.sentAt?.toISOString() ?? null,
      sentVia: p.sentVia,
      canWriteAgain: canWriteAgain({ status, sentAt: p.sentAt }, now),
      angle: angleViewOf(p.angleId, angleNames),
      reply: replyViewOf(p),
      bouncedAt: p.bouncedAt?.toISOString() ?? null,
      // The token only leaves the server for a manual send of a draft.
      unsubscribeUrl: manual && draft ? unsubscribePageUrl(appOrigin, p.unsubscribeToken) : null
    };
  };

  const byTab = Object.fromEntries(INBOX_TABS.map((tab, index) => [tab, tabLists[index].map(toView)])) as Record<InboxTab, ProspectView[]>;
  byTab.review = sortForReview([...inFlight.map(toView), ...byTab.review]);

  const isOwner = role === "OWNER";
  const settingsHref = `/${siteId}/prospects/settings`;
  const limitText = allowance.limit === null ? t("prospects.unlimited") : formatNumber(allowance.limit, locale);

  return (
    <section className="space-y-8">
      {header}

      <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
        <span className="rounded-full bg-mist px-3 py-1 font-semibold text-ink">
          {t("prospects.usage", { used: formatNumber(allowance.used, locale), limit: limitText })}
        </span>
        {ready && !profile?.enabled ? <span>{t("prospects.paused")}</span> : null}
      </div>

      {!ready ? (
        <div className="rounded-3xl border border-line bg-white/90 p-5 text-sm text-slate-700">
          <p className="font-semibold text-ink">{t("prospects.setup.title")}</p>
          <p className="mt-1">{isOwner ? t("prospects.setup.ownerBody") : t("prospects.setup.memberBody")}</p>
          {isOwner ? (
            <Link href={settingsHref} className="mt-3 inline-flex font-semibold text-accent hover:underline">
              {t("prospects.setup.cta")}
            </Link>
          ) : null}
        </div>
      ) : !sender ? (
        <div className="rounded-3xl border border-line bg-white/90 p-5 text-sm text-slate-700">
          <p>{manual ? t("prospects.noMail.manual") : t("prospects.noMail.appUrlMissing")}</p>
          {isOwner ? (
            <Link href={`${settingsHref}#mail`} className="mt-2 inline-flex font-semibold text-accent hover:underline">
              {t("prospects.noMail.cta")}
            </Link>
          ) : null}
        </div>
      ) : null}

      <ProspectsInbox siteId={siteId} lists={byTab} counts={counts} queued={queued} unknown={unknown} sender={sender} manual={manual} angles={activeAngles} ready={ready} canImport={isOwner}
        // Only when the worker would claim the site: search on, never run, monthly quota left.
        firstSearchPending={ready && Boolean(profile?.enabled) && !profile?.lastRunAt && (allowance.limit === null || allowance.used < allowance.limit)}
      />
    </section>
  );
}
