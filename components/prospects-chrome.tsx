import Link from "next/link";

import { getT } from "@/lib/i18n/server";

/** Shown instead of any prospects screen when the plan in force has no prospecting (Starter, ended trial). */
export async function ProspectsUpgradeNotice() {
  const t = await getT();
  return (
    <section className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
      <h2 className="text-2xl font-semibold text-ink">{t("prospects.upgrade.title")}</h2>
      <p className="mt-2 max-w-2xl text-sm text-slate-600">{t("prospects.upgrade.body")}</p>
      <Link href="/billing" className="mt-5 inline-flex items-center justify-center rounded-2xl bg-ink px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800">
        {t("prospects.upgrade.cta")}
      </Link>
    </section>
  );
}
