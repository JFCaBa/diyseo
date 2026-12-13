import { PageHeader } from "@/components/page-header";
import { ProspectsNav, ProspectsUpgradeNotice } from "@/components/prospects-chrome";
import { getT, getUiLocale } from "@/lib/i18n/server";
import { formatDateMedium, formatNumber } from "@/lib/i18n/translate";
import { prisma } from "@/lib/prisma";
import { reportSince, topMatchedSignals } from "@/lib/prospects/inbox";
import { prospectAllowance } from "@/lib/prospects/quota";
import { requireSitePage } from "@/lib/workspace-context";

export const dynamic = "force-dynamic";

type ProspectsReportPageProps = { params: Promise<{ siteId: string }> };

export default async function ProspectsReportPage({ params }: ProspectsReportPageProps) {
  const { siteId } = await params;
  const { workspaceId } = await requireSitePage(siteId);
  const t = await getT();
  const locale = await getUiLocale();
  const allowance = await prospectAllowance(workspaceId);

  const header = (
    <PageHeader title={t("prospects.report.title")} description={t("prospects.report.description")} action={<ProspectsNav siteId={siteId} active="report" />} />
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
  const [found, drafted, sent, replied, unsubscribed, repliedSignals] = await Promise.all([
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
    })
  ]);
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
    </section>
  );
}
