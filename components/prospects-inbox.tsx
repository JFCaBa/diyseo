"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { useLocalizeMessage, useT } from "@/components/i18n-provider";
import { ProspectCard, type ManualSending, type ProspectSender, type ProspectView } from "@/components/prospect-card";
import { importProspectsCsvAction } from "@/lib/prospect-actions";
import type { InboxTab } from "@/lib/prospects/inbox";

type Props = {
  siteId: string;
  /** Prospects per tab, already sorted (and limited) by the page. */
  lists: Record<InboxTab, ProspectView[]>;
  /** Totals per tab (the lists may be shorter). */
  counts: Record<InboxTab, number>;
  queued: number;
  unknown: number;
  sender: ProspectSender;
  manual: ManualSending;
  /** The site's active angles (the rewrite selector). */
  angles: Array<{ id: string; name: string }>;
  /** Prospecting is set up and acknowledged for the site (the CSV import needs it). */
  ready: boolean;
  /** Only the owner can import a CSV list. */
  canImport: boolean;
  /** Search is on but has never run: the worker picks the site up within the hour. */
  firstSearchPending: boolean;
};

const btn = "inline-flex items-center justify-center rounded-2xl px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";
const secondary = `${btn} border border-line bg-white text-ink hover:bg-mist`;

function CsvImport({ siteId }: { siteId: string }) {
  const t = useT();
  const localizeMessage = useLocalizeMessage();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  return (
    <details className="rounded-3xl border border-line bg-white/90 p-5">
      <summary className="cursor-pointer text-sm font-semibold text-ink">{t("prospects.csv.title")}</summary>
      <p className="mt-2 text-sm text-slate-600">{t("prospects.csv.description")}</p>
      <form
        className="mt-3 flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const formEl = e.currentTarget;
          const fd = new FormData(formEl);
          fd.set("siteId", siteId);
          startTransition(async () => {
            const result = await importProspectsCsvAction(fd);
            if (result.ok) {
              formEl.reset();
              setMessage({ ok: true, text: t("prospects.csv.result", { queued: result.queued, skipped: result.skipped, invalid: result.invalid }) });
            } else {
              setMessage({ ok: false, text: localizeMessage(result.error) });
            }
          });
        }}
      >
        <input name="csv" type="file" accept=".csv,text/csv" required className="text-sm" />
        <button type="submit" className={secondary} disabled={pending}>
          {pending ? t("prospects.csv.importing") : t("prospects.csv.import")}
        </button>
      </form>
      {message ? <p className={`mt-2 text-sm ${message.ok ? "text-emerald-700" : "text-red-600"}`}>{message.text}</p> : null}
    </details>
  );
}

export function ProspectsInbox({ siteId, lists, counts, queued, unknown, sender, manual, angles, ready, canImport, firstSearchPending }: Props) {
  const t = useT();
  const router = useRouter();
  const [tab, setTab] = useState<InboxTab>("review");
  const sending = lists.review.some((p) => p.status === "SENDING");
  // While a send has not reported back, refresh now and then: after 5 minutes it turns into "Result unknown".
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(() => router.refresh(), 30_000);
    return () => clearInterval(timer);
  }, [sending, router]);

  const labels: Record<InboxTab, string> = {
    review: t("prospects.tabs.review"),
    sent: t("prospects.tabs.sent"),
    discarded: t("prospects.tabs.discarded"),
    noEmail: t("prospects.tabs.noEmail")
  };
  const tabs: InboxTab[] = ["review", "sent", "discarded"];
  const empty: Record<InboxTab, string> = {
    review: firstSearchPending ? t("prospects.empty.reviewFirstSearch") : t("prospects.empty.review"),
    sent: t("prospects.empty.sent"),
    discarded: t("prospects.empty.discarded"),
    noEmail: t("prospects.empty.noEmail")
  };
  const list = lists[tab];

  return (
    <div className="space-y-6">
      {unknown > 0 ? (
        <div className="rounded-3xl border border-amber-300 bg-amber-50 p-5 text-amber-900">
          <p className="font-semibold">{unknown === 1 ? t("prospects.unknownBanner.titleOne") : t("prospects.unknownBanner.titleOther", { count: unknown })}</p>
          <p className="mt-1 text-sm">{t("prospects.unknownBanner.body")}</p>
          {tab !== "review" ? (
            <button type="button" className={`${secondary} mt-3`} onClick={() => setTab("review")}>
              {t("prospects.unknownBanner.show")}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2" role="tablist">
        {tabs.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`rounded-2xl px-4 py-2 text-sm font-semibold transition ${tab === key ? "bg-ink text-white" : "border border-line bg-white text-ink hover:bg-mist"}`}
          >
            {t("prospects.tabs.withCount", { label: labels[key], count: counts[key] })}
          </button>
        ))}
      </div>

      {tab === "review" && queued > 0 ? <p className="text-sm text-slate-600">{t("prospects.queued", { count: queued })}</p> : null}

      {list.length === 0 ? (
        <p className="rounded-3xl border border-dashed border-line p-6 text-sm text-slate-500">{empty[tab]}</p>
      ) : (
        <div className="grid gap-4">
          {list.map((prospect) => (
            <ProspectCard key={prospect.id} siteId={siteId} prospect={prospect} sender={sender} manual={manual} angles={angles} />
          ))}
        </div>
      )}
      {list.length < counts[tab] ? <p className="text-xs text-slate-500">{t("prospects.showingLatest", { shown: list.length, total: counts[tab] })}</p> : null}

      <details className="rounded-3xl border border-line bg-white/90 p-5">
        <summary className="cursor-pointer text-sm font-semibold text-ink">{t("prospects.tabs.withCount", { label: labels.noEmail, count: counts.noEmail })}</summary>
        <p className="mt-2 text-sm text-slate-600">{t("prospects.noEmailDescription")}</p>
        {lists.noEmail.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">{empty.noEmail}</p>
        ) : (
          <ul className="mt-3 divide-y divide-line text-sm">
            {lists.noEmail.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="font-medium text-ink">{p.name}</span>
                <a href={p.websiteUrl} target="_blank" rel="noopener noreferrer nofollow" className="text-accent hover:underline">
                  {p.websiteUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                </a>
              </li>
            ))}
          </ul>
        )}
      </details>

      {ready && canImport ? <CsvImport siteId={siteId} /> : null}
    </div>
  );
}
