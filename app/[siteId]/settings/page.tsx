import Link from "next/link";
import { notFound } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SiteAutoPublishForm } from "@/components/site-auto-publish-form";
import { SiteDeleteForm } from "@/components/site-delete-form";
import { SiteEditForm } from "@/components/site-edit-form";
import { SiteSearchLocaleForm } from "@/components/site-search-locale-form";
import { SiteSocialConnectionForm } from "@/components/site-social-connection-form";
import { SiteTranslationSettingsForm } from "@/components/site-translation-settings-form";
import { SiteTransferForm } from "@/components/site-transfer-form";
import { auth } from "@/lib/auth";
import { getT } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { requireSitePage } from "@/lib/workspace-context";

export const dynamic = "force-dynamic";

type SiteSettingsPageProps = {
  params: Promise<{ siteId: string }>;
};

function formatDisplayDomain(value: string) {
  try {
    return new URL(value).host.replace(/\/$/, "");
  } catch {
    return value.replace(/^https?:\/\//, "").replace(/\/$/, "");
  }
}

export default async function SiteSettingsPage({ params }: SiteSettingsPageProps) {
  const { siteId } = await params;
  const { role } = await requireSitePage(siteId);
  const t = await getT();
  const session = await auth();

  const workspaceId = session?.user?.workspaceId;

  if (!session?.user?.id || !workspaceId) {
    notFound();
  }

  const [currentSite, workspace] = await Promise.all([
    prisma.siteProject.findFirst({
      where: { id: siteId, workspaceId },
      select: {
        id: true,
        autoPublishEnabled: true,
        articlesPerWeek: true,
        requireReview: true,
        defaultSearchCountry: true,
        defaultSearchLanguage: true,
        translationsEnabled: true,
        translationLanguages: true,
        socialConnection: { select: { pageId: true, pageName: true, instagramUsername: true, tokenLast4: true } }
      }
    }),
    prisma.workspace.findUnique({
      where: { id: workspaceId },
      include: {
        sites: {
          orderBy: { createdAt: "asc" }
        }
      }
    })
  ]);

  if (!currentSite) {
    notFound();
  }

  const sites = workspace?.sites ?? [];

  return (
    <section className="space-y-8">
      <PageHeader
        title={t("settings.title")}
        description={t("settings.description")}
        action={
          <Link
            href="/new-site"
            className="inline-flex items-center justify-center rounded-2xl border border-line bg-white px-4 py-3 text-sm font-semibold text-ink transition hover:bg-mist"
          >
            {t("settings.addWebsite")}
          </Link>
        }
      />

      <section className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.24em] text-accent">{t("settings.workspaceEyebrow")}</p>
            <h2 className="mt-2 text-2xl font-semibold text-ink">{workspace?.name ?? t("settings.defaultWorkspaceName")}</h2>
            <p className="mt-2 text-sm text-slate-600">
              {t("settings.sitesIntro")}
            </p>
          </div>
          <Link
            href="/new-site"
            className="inline-flex items-center justify-center rounded-2xl border border-line bg-white px-4 py-3 text-sm font-semibold text-ink transition hover:bg-mist"
          >
            {t("settings.addWebsite")}
          </Link>
        </div>

        {sites.length === 0 ? (
          <div className="mt-6">
            <EmptyState
              title={t("settings.emptyTitle")}
              description={t("settings.emptyDescription")}
              action={
                <Link
                  href="/new-site"
                  className="inline-flex items-center justify-center rounded-2xl bg-ink px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800"
                >
                  {t("settings.addWebsite")}
                </Link>
              }
            />
          </div>
        ) : (
          <div className="mt-6 overflow-hidden rounded-[1.5rem] border border-line">
            <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] gap-3 bg-mist px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <p>{t("settings.colSite")}</p>
              <p>{t("settings.colDomain")}</p>
              <p className="text-right">{t("settings.colActions")}</p>
            </div>
            <div className="divide-y divide-line">
              {sites.map((site) => (
                <div key={site.id} className="px-4 py-4">
                  <div className="grid gap-4 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] md:items-center">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">{site.name}</p>
                    </div>
                    <p title={site.domain} className="min-w-0 truncate text-sm text-slate-600">
                      {formatDisplayDomain(site.domain)}
                    </p>
                    <div className="flex flex-wrap items-center justify-start gap-2 md:justify-end">
                      <Link
                        href={`/${site.id}`}
                        className="inline-flex items-center justify-center rounded-2xl border border-line px-4 py-2 text-sm font-medium text-accent transition hover:bg-mist"
                      >
                        {t("settings.openSite")}
                      </Link>
                      {role === "OWNER" ? (
                        <>
                          <SiteEditForm siteId={site.id} name={site.name} domain={site.domain} />
                          <SiteTransferForm siteId={site.id} />
                          <SiteDeleteForm siteId={site.id} siteName={site.name} />
                        </>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <SiteAutoPublishForm
        siteId={currentSite.id}
        initialAutoPublishEnabled={currentSite.autoPublishEnabled}
        initialArticlesPerWeek={currentSite.articlesPerWeek}
        initialRequireReview={currentSite.requireReview}
      />

      <SiteSearchLocaleForm
        siteId={currentSite.id}
        initialDefaultSearchCountry={currentSite.defaultSearchCountry}
        initialDefaultSearchLanguage={currentSite.defaultSearchLanguage}
      />

      <SiteTranslationSettingsForm
        siteId={currentSite.id}
        initialTranslationsEnabled={currentSite.translationsEnabled}
        initialTranslationLanguages={currentSite.translationLanguages}
      />

      <SiteSocialConnectionForm siteId={currentSite.id} isOwner={role === "OWNER"} connection={currentSite.socialConnection} />

      <section className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
        <div className="max-w-3xl">
          <p className="text-xs font-semibold uppercase tracking-[0.24em] text-accent">{t("settings.apiEyebrow")}</p>
          <h2 className="mt-2 text-2xl font-semibold text-ink">{t("settings.apiTitle")}</h2>
          <p className="mt-2 text-sm text-slate-600">
            {t("settings.apiDescription")}
          </p>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Link
            href={`/${siteId}/api`}
            className="inline-flex items-center justify-center rounded-2xl bg-ink px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800"
          >
            {t("settings.openApiPage")}
          </Link>
        </div>
      </section>
    </section>
  );
}
