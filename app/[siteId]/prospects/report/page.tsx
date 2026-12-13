import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { ProspectsUpgradeNotice } from "@/components/prospects-chrome";
import { getT, getUiLocale } from "@/lib/i18n/server";
import { formatDate, formatDateMedium, formatNumber } from "@/lib/i18n/translate";
import { ProspectsWeeklyChart } from "@/components/prospects-weekly-chart";
import { prisma } from "@/lib/prisma";
import { reportSince, topMatchedSignals } from "@/lib/prospects/inbox";
import { prospectAllowance } from "@/lib/prospects/quota";
import {
  SENT_PAGE_SIZE,
  angleCohorts,
  reportPage,
  reportWindowStart,
  weeklyActivity
} from "@/lib/prospects/report";
import { requireSitePage } from "@/lib/workspace-context";

export const dynamic = "force-dynamic";

type ProspectsReportPageProps = {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
};

export default async function ProspectsReportPage({ params, searchParams }: ProspectsReportPageProps) {
  const { siteId } = await params;
  const { page: rawPage } = await searchParams;
  const { workspaceId } = await requireSitePage(siteId);
  const t = await getT();
  const locale = await getUiLocale();
  const allowance = await prospectAllowance(workspaceId);

  const header = (
    <PageHeader title={t("prospects.report.title")} description={t("prospects.report.description")} />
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
  const since = reportSince(now);
  const scope = { workspaceId, siteProjectId: siteId };
  const windowStart = reportWindowStart(now);
  const inWindow = { gte: windowStart, lte: now };
  const sentInWindow = { ...scope, sentAt: inWindow };
  const [found, drafted, sent, replied, unsubscribed, repliedSignals, windowRows, angles, sentTotal] = await Promise.all([
    prisma.prospect.count({ where: { ...scope, createdAt: { gte: since } } }),
    prisma.prospect.count({ where: { ...scope, countedAt: { gte: since } } }),
    prisma.prospect.count({ where: { ...scope, sentAt: { gte: since } } }),
    prisma.prospect.count({ where: { ...scope, repliedAt: { gte: since } } }),
    prisma.prospect.count({ where: { ...scope, unsubscribedAt: { gte: since } } }),
    prisma.prospect.findMany({
      where: { ...scope, repliedAt: { gte: since } },
      select: { signals: true },
      // The newest 500 replies, in a stable order.
      orderBy: [{ repliedAt: "desc" }, { id: "desc" }],
      take: 500
    }),
    prisma.prospect.findMany({
      where: {
        ...scope,
        OR: [{ sentAt: inWindow }, { repliedAt: inWindow }, { unsubscribedAt: inWindow }]
      },
      select: { angleId: true, sentAt: true, repliedAt: true, unsubscribedAt: true, replyClass: true, bouncedAt: true }
    }),
    prisma.prospectAngle.findMany({ where: { siteProjectId: siteId, siteProject: { workspaceId } }, select: { id: true, name: true } }),
    prisma.prospect.count({ where: sentInWindow })
  ]);
  const page = reportPage(typeof rawPage === "string" ? rawPage : undefined, sentTotal);
  const sentRows = await prisma.prospect.findMany({
    where: sentInWindow,
    select: {
      id: true,
      name: true,
      email: true,
      subject: true,
      status: true,
      angleId: true,
      sentAt: true,
      repliedAt: true,
      unsubscribedAt: true,
      replyClass: true,
      bouncedAt: true
    },
    orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * SENT_PAGE_SIZE,
    take: SENT_PAGE_SIZE
  });
  const weeks = weeklyActivity(windowRows, now);
  const cohorts = angleCohorts(windowRows, now);
  const angleNames = new Map(angles.map((a) => [a.id, a.name]));
  const angleLabel = (id: string | null) => (id ? (angleNames.get(id) ?? t("prospects.report.noAngle")) : t("prospects.report.noAngle"));
  const hasNext = page * SENT_PAGE_SIZE < sentTotal;
  const classLabels: Record<string, string> = {
    INTERESTED: t("prospects.card.classInterested"),
    INFO_REQUEST: t("prospects.card.classInfoRequest"),
    NOT_INTERESTED: t("prospects.card.classNotInterested"),
    STOP: t("prospects.card.classStop"),
    OTHER: t("prospects.card.classOther")
  };
  const rowStatus = (p: { repliedAt: Date | null; unsubscribedAt: Date | null; replyClass: string | null; bouncedAt: Date | null }) =>
    p.bouncedAt
      ? t("prospects.report.statusBounced")
      : p.repliedAt
        ? p.replyClass && classLabels[p.replyClass]
          ? `${t("prospects.report.statusReplied")} (${classLabels[p.replyClass]})`
          : t("prospects.report.statusReplied")
        : p.unsubscribedAt
        ? t("prospects.report.statusUnsubscribed")
        : t("prospects.report.statusSent");
  const top = topMatchedSignals(repliedSignals.map((p) => p.signals));

  const stats = [
    { key: "found", label: t("prospects.report.found"), value: found },
    { key: "drafted", label: t("prospects.report.drafted"), value: drafted },
    { key: "sent", label: t("prospects.report.sent"), value: sent },
    { key: "replied", label: t("prospects.report.replied"), value: replied },
    { key: "unsubscribed", label: t("prospects.report.unsubscribed"), value: unsubscribed }
  ];

  return (
    <section className="space-y-8">
      {header}

      <p className="text-sm text-slate-600">
        {t("prospects.report.period", { from: formatDateMedium(since, locale), to: formatDateMedium(now, locale) })}
      </p>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {stats.map((stat) => (
          <div key={stat.key} className="rounded-3xl border border-line bg-white/90 p-5 shadow-panel">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">{stat.label}</p>
            <p className="mt-2 text-3xl font-semibold text-ink">{formatNumber(stat.value, locale)}</p>
          </div>
        ))}
      </div>

      <section className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
        <h2 className="text-xl font-semibold text-ink">{t("prospects.report.signalsTitle")}</h2>
        <p className="mt-1 text-sm text-slate-600">{t("prospects.report.signalsDescription")}</p>
        {top.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">{t("prospects.report.noSignals")}</p>
        ) : (
          <ul className="mt-4 divide-y divide-line text-sm">
            {top.map((item) => (
              <li key={item.signal} className="flex items-center justify-between gap-3 py-2">
                <span className="text-ink">{item.signal}</span>
                <span className="font-semibold text-slate-600">{formatNumber(item.count, locale)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
        <h2 className="mb-4 text-xl font-semibold text-ink">{t("prospects.report.chartTitle")}</h2>
        <ProspectsWeeklyChart
          weeks={weeks}
          locale={locale}
          labels={{
            ariaLabel: t("prospects.report.chartLabel"),
            sent: t("prospects.report.sent"),
            replied: t("prospects.report.replied"),
            unsubscribed: t("prospects.report.unsubscribed")
          }}
        />
      </section>

      <section className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
        <h2 className="text-xl font-semibold text-ink">{t("prospects.report.angleTitle")}</h2>
        <p className="mt-1 text-sm text-slate-600">{t("prospects.report.angleDescription")}</p>
        {cohorts.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">{t("prospects.report.noAngleData")}</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-[0.15em] text-slate-500">
                <tr>
                  <th className="py-2 pr-4">{t("prospects.report.colAngle")}</th>
                  <th className="py-2 pr-4">{t("prospects.report.colSent")}</th>
                  <th className="py-2 pr-4">{t("prospects.report.colReplied")}</th>
                  <th className="py-2 pr-4">{t("prospects.report.colInterested")}</th>
                  <th className="py-2 pr-4">{t("prospects.report.colBounced")}</th>
                  <th className="py-2 pr-4">{t("prospects.report.colUnsubscribed")}</th>
                  <th className="py-2">{t("prospects.report.colReplyRate")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {cohorts.map((c) => (
                  <tr key={c.angleId ?? "none"}>
                    <td className="py-2 pr-4 text-ink">{angleLabel(c.angleId)}</td>
                    <td className="py-2 pr-4">{formatNumber(c.sent, locale)}</td>
                    <td className="py-2 pr-4">{formatNumber(c.replied, locale)}</td>
                    <td className="py-2 pr-4">{formatNumber(c.interested, locale)}</td>
                    <td className="py-2 pr-4">{formatNumber(c.bounced, locale)}</td>
                    <td className="py-2 pr-4">{formatNumber(c.unsubscribed, locale)}</td>
                    <td className={c.fewData ? "py-2 text-slate-400" : "py-2 font-semibold text-ink"}>
                      {formatNumber(c.replyRate, locale, { style: "percent", maximumFractionDigits: 1 })}
                      {c.fewData ? <span className="ml-2 text-xs">({t("prospects.report.fewData")})</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
        <h2 className="text-xl font-semibold text-ink">{t("prospects.report.sentListTitle")}</h2>
        {sentRows.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">{t("prospects.report.noAngleData")}</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-[0.15em] text-slate-500">
                <tr>
                  <th className="py-2 pr-4">{t("prospects.report.colDate")}</th>
                  <th className="py-2 pr-4">{t("prospects.report.colBusiness")}</th>
                  <th className="py-2 pr-4">{t("prospects.report.colEmail")}</th>
                  <th className="py-2 pr-4">{t("prospects.report.colSubject")}</th>
                  <th className="py-2 pr-4">{t("prospects.report.colAngle")}</th>
                  <th className="py-2">{t("prospects.report.colStatus")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sentRows.map((p) => (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap py-2 pr-4">{p.sentAt ? formatDateMedium(p.sentAt, locale) : ""}</td>
                    <td className="py-2 pr-4 text-ink">{p.name}</td>
                    <td className="py-2 pr-4">{p.email}</td>
                    <td className="py-2 pr-4">{p.subject}</td>
                    <td className="py-2 pr-4">{angleLabel(p.angleId)}</td>
                    <td className="py-2">{rowStatus(p)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {hasNext ? (
          <Link
            href={`/${siteId}/prospects/report?page=${page + 1}`}
            className="mt-4 inline-block text-sm font-semibold text-accent"
          >
            {t("prospects.report.showMore")}
          </Link>
        ) : null}
      </section>
    </section>
  );
}
