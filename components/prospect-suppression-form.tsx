"use client";

import { useState, useTransition } from "react";

import { useLocale, useLocalizeMessage, useT } from "@/components/i18n-provider";
import { formatDateMedium } from "@/lib/i18n/translate";
import { addSuppressionAction, importSuppressionsAction } from "@/lib/prospect-actions";

export type SuppressionView = { id: string; value: string; reason: "UNSUBSCRIBE" | "MANUAL" | "IMPORT" | "BOUNCE" | "REPLY_STOP"; createdAt: string };

type Props = {
  siteId: string;
  /** The workspace's own rows only (never the global unsubscribe list), latest first. */
  entries: SuppressionView[];
  total: number;
};

const btn = "inline-flex items-center justify-center rounded-2xl px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";
const primary = `${btn} bg-ink text-white hover:bg-slate-800`;
const secondary = `${btn} border border-line bg-white text-ink hover:bg-mist`;
const input = "mt-1 w-full rounded-2xl border border-line px-4 py-2 text-sm font-normal";

export function ProspectSuppressionForm({ siteId, entries, total }: Props) {
  const t = useT();
  const locale = useLocale();
  const localizeMessage = useLocalizeMessage();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const reasons: Record<SuppressionView["reason"], string> = {
    UNSUBSCRIBE: t("prospects.suppressions.reasonUnsubscribe"),
    MANUAL: t("prospects.suppressions.reasonManual"),
    IMPORT: t("prospects.suppressions.reasonImport"),
    BOUNCE: t("prospects.suppressions.reasonBounce"),
    REPLY_STOP: t("prospects.suppressions.reasonReplyStop")
  };

  return (
    <section id="suppressions" className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
      <div className="max-w-3xl">
        <h2 className="text-2xl font-semibold text-ink">{t("prospects.suppressions.title")}</h2>
        <p className="mt-2 text-sm text-slate-600">{t("prospects.suppressions.description")}</p>
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <form
          className="grid content-start gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const formEl = e.currentTarget;
            const fd = new FormData(formEl);
            fd.set("siteId", siteId);
            startTransition(async () => {
              const result = await addSuppressionAction(fd);
              setMessage(result.ok ? { ok: true, text: t("prospects.suppressions.added") } : { ok: false, text: localizeMessage(result.error) });
              if (result.ok) formEl.reset();
            });
          }}
        >
          <label className="text-sm font-medium text-ink">
            {t("prospects.suppressions.addLabel")}
            <input name="value" required placeholder={t("prospects.suppressions.addPlaceholder")} className={input} />
          </label>
          <div>
            <button type="submit" className={primary} disabled={pending}>
              {t("prospects.suppressions.add")}
            </button>
          </div>
        </form>

        <form
          className="grid content-start gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const formEl = e.currentTarget;
            const fd = new FormData(formEl);
            fd.set("siteId", siteId);
            startTransition(async () => {
              const result = await importSuppressionsAction(fd);
              if (result.ok) {
                formEl.reset();
                setMessage({ ok: true, text: t("prospects.suppressions.imported", { added: result.added, invalid: result.invalid }) });
              } else {
                setMessage({ ok: false, text: localizeMessage(result.error) });
              }
            });
          }}
        >
          <label className="text-sm font-medium text-ink">
            {t("prospects.suppressions.importLabel")}
            <textarea name="values" rows={4} required className={input} />
          </label>
          <div>
            <button type="submit" className={secondary} disabled={pending}>
              {t("prospects.suppressions.import")}
            </button>
          </div>
        </form>
      </div>

      {message ? <p className={`mt-3 text-sm ${message.ok ? "text-emerald-700" : "text-red-600"}`}>{message.text}</p> : null}

      <div className="mt-6">
        <p className="text-sm font-semibold text-ink">{t("prospects.suppressions.listTitle", { count: total })}</p>
        {entries.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">{t("prospects.suppressions.empty")}</p>
        ) : (
          <ul className="mt-2 divide-y divide-line text-sm">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="font-medium text-ink">{entry.value}</span>
                <span className="text-xs text-slate-500">
                  {reasons[entry.reason]} · {formatDateMedium(entry.createdAt, locale)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {entries.length < total ? <p className="mt-2 text-xs text-slate-500">{t("prospects.showingLatest", { shown: entries.length, total })}</p> : null}
      </div>
    </section>
  );
}
