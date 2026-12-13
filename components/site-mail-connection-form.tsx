"use client";

import { useState, useTransition } from "react";

import { useLocale, useLocalizeMessage, useT } from "@/components/i18n-provider";
import { formatDateMedium, formatNumber } from "@/lib/i18n/translate";
import {
  disconnectMailAction,
  saveMailConnectionAction,
  testImapConnectionAction,
  testMailConnectionAction,
  type ProspectActionResult
} from "@/lib/prospect-actions";

type Props = {
  siteId: string;
  isOwner: boolean;
  /** Who the emails come from; null when no mail server is connected. Members only ever get this. */
  sender: { fromName: string; fromAddress: string; verifiedAt: string | null } | null;
  /**
   * Server settings, for the owner only. The password itself never reaches the browser: only whether one is saved.
   * `updatedAt` keys the form, so it resets to the saved values after a save or a disconnect.
   */
  settings: {
    host: string;
    port: number;
    username: string;
    replyTo: string | null;
    hasPassword: boolean;
    updatedAt: string;
    /** Reading replies over IMAP. Null host or username means the SMTP one; the IMAP password itself never reaches the browser either. */
    imapEnabled: boolean;
    imapHost: string | null;
    imapUsername: string | null;
    hasImapPassword: boolean;
    imapVerifiedAt: string | null;
    imapLastRead: { unit: "minutes" | "hours"; value: number } | null;
    imapError: string | null;
  } | null;
  /** The plan has no prospecting: the owner can only disconnect the mail server (save and test need the plan). */
  disconnectOnly?: boolean;
};

const btn = "inline-flex items-center justify-center rounded-2xl px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";
const primary = `${btn} bg-ink text-white hover:bg-slate-800`;
const secondary = `${btn} border border-line bg-white text-ink hover:bg-mist`;
const danger = `${btn} border border-red-200 text-red-700 hover:bg-red-50`;
const input = "mt-1 w-full rounded-2xl border border-line px-4 py-2 text-sm font-normal";
const label = "text-sm font-medium text-ink";
const hint = "mt-1 block text-xs font-normal text-slate-500";

export function SiteMailConnectionForm({ siteId, isOwner, sender, settings, disconnectOnly = false }: Props) {
  const t = useT();
  const locale = useLocale();
  const localizeMessage = useLocalizeMessage();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const run = (action: (fd: FormData) => Promise<ProspectActionResult>, fd: FormData, done: string, onOk?: () => void) =>
    startTransition(async () => {
      setConfirmDisconnect(false);
      fd.set("siteId", siteId);
      const result = await action(fd);
      setMessage(result.ok ? { ok: true, text: done } : { ok: false, text: localizeMessage(result.error) });
      if (result.ok) onOk?.();
    });

  return (
    <section id="mail" className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
      <div className="max-w-3xl">
        <h2 className="text-2xl font-semibold text-ink">{t("prospects.mail.title")}</h2>
        <p className="mt-2 text-sm text-slate-600">{t("prospects.mail.description")}</p>
      </div>

      {sender ? (
        <div className="mt-5 space-y-1 text-sm text-ink">
          <p>{t("prospects.mail.senderLine", { name: sender.fromName, address: sender.fromAddress })}</p>
          <p className={sender.verifiedAt ? "text-emerald-700" : "text-amber-700"}>
            {sender.verifiedAt ? t("prospects.mail.verifiedOn", { date: formatDateMedium(sender.verifiedAt, locale) }) : t("prospects.mail.notVerified")}
          </p>
        </div>
      ) : (
        <p className="mt-5 text-sm text-slate-600">{t("prospects.mail.none")}</p>
      )}

      {isOwner ? (
        <>
          {sender && settings?.imapEnabled ? (
            <p className={`mt-1 text-sm ${settings.imapVerifiedAt ? "text-emerald-700" : "text-amber-700"}`}>
              {settings.imapVerifiedAt ? t("prospects.mail.imapVerified") : t("prospects.mail.imapNotVerified")}
            </p>
          ) : null}
          {sender && settings?.imapEnabled && settings.imapLastRead ? (
            <p className="mt-1 text-sm text-slate-600">
              {settings.imapLastRead.unit === "hours"
                ? t("prospects.mail.lastReadHours", { hours: formatNumber(settings.imapLastRead.value, locale) })
                : t("prospects.mail.lastReadMinutes", { minutes: formatNumber(settings.imapLastRead.value, locale) })}
            </p>
          ) : null}
          {sender && settings?.imapEnabled && settings.imapError ? (
            <p className="mt-1 text-sm text-red-600">{localizeMessage(settings.imapError)}</p>
          ) : null}
          {sender ? (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {disconnectOnly ? null : (
                <button type="button" className={secondary} disabled={pending} onClick={() => run(testMailConnectionAction, new FormData(), t("prospects.mail.testSent"))}>
                  {t("prospects.mail.test")}
                </button>
              )}
              {disconnectOnly || !settings?.imapEnabled ? null : (
                <button type="button" className={secondary} disabled={pending} onClick={() => run(testImapConnectionAction, new FormData(), t("prospects.mail.imapTested"))}>
                  {t("prospects.mail.imapTest")}
                </button>
              )}
              {confirmDisconnect ? (
                <>
                  <span className="text-sm text-ink">{t("prospects.mail.confirmDisconnect")}</span>
                  <button type="button" className={danger} disabled={pending} onClick={() => run(disconnectMailAction, new FormData(), t("prospects.mail.disconnected"))}>
                    {t("prospects.mail.yesDisconnect")}
                  </button>
                  <button type="button" className={secondary} onClick={() => setConfirmDisconnect(false)}>
                    {t("prospects.mail.cancel")}
                  </button>
                </>
              ) : (
                <button type="button" className={danger} onClick={() => setConfirmDisconnect(true)}>
                  {t("prospects.mail.disconnect")}
                </button>
              )}
            </div>
          ) : null}
          {disconnectOnly ? null : (
            <>
              <p className="mt-2 text-xs text-slate-500">{t("prospects.mail.testHint")}</p>

              <form
                key={settings?.updatedAt ?? "disconnected"}
                className="mt-6 grid max-w-3xl gap-3 md:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const formEl = e.currentTarget;
                  run(saveMailConnectionAction, new FormData(formEl), t("prospects.mail.saved"), () => {
                    for (const name of ["password", "imapPassword"]) {
                      const field = formEl.elements.namedItem(name);
                      if (field instanceof HTMLInputElement) field.value = "";
                    }
                  });
                }}
              >
                <label className={label}>
                  {t("prospects.mail.host")}
                  <input name="host" required defaultValue={settings?.host ?? ""} placeholder={t("prospects.mail.hostPlaceholder")} className={input} />
                </label>
                <label className={label}>
                  {t("prospects.mail.port")}
                  <select name="port" defaultValue={String(settings?.port ?? 465)} className={input}>
                    <option value="465">{t("prospects.mail.port465")}</option>
                    <option value="587">{t("prospects.mail.port587")}</option>
                  </select>
                </label>
                <label className={label}>
                  {t("prospects.mail.username")}
                  <input name="username" required autoComplete="off" defaultValue={settings?.username ?? ""} className={input} />
                </label>
                <label className={label}>
                  {t("prospects.mail.password")}
                  <input
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    required={!settings?.hasPassword}
                    placeholder={settings?.hasPassword ? t("prospects.mail.passwordKeep") : undefined}
                    className={input}
                  />
                </label>
                <label className={label}>
                  {t("prospects.mail.fromName")}
                  <input name="fromName" required defaultValue={sender?.fromName ?? ""} className={input} />
                </label>
                <label className={label}>
                  {t("prospects.mail.fromAddress")}
                  <input name="fromAddress" type="email" required defaultValue={sender?.fromAddress ?? ""} className={input} />
                </label>
                <label className={label}>
                  {t("prospects.mail.replyTo")}
                  <input name="replyTo" type="email" defaultValue={settings?.replyTo ?? ""} className={input} />
                </label>
                <div className="md:col-span-2 mt-2 border-t border-line pt-4">
                  <label className="flex items-center gap-2 text-sm font-medium text-ink">
                    <input name="imapEnabled" type="checkbox" defaultChecked={settings?.imapEnabled ?? false} />
                    {t("prospects.mail.imapEnabled")}
                  </label>
                  <p className="mt-1 text-xs text-slate-500">
                    {t("prospects.mail.imapReadOnlyHint")} {t("prospects.mail.imapPortNote")}
                  </p>
                </div>
                <label className={label}>
                  {t("prospects.mail.imapHost")}
                  <input name="imapHost" defaultValue={settings?.imapHost ?? ""} placeholder={t("prospects.mail.imapHostPlaceholder")} className={input} />
                  <span className={hint}>{t("prospects.mail.imapSameAsSending")}</span>
                </label>
                <label className={label}>
                  {t("prospects.mail.imapUsername")}
                  <input name="imapUsername" autoComplete="off" defaultValue={settings?.imapUsername ?? ""} className={input} />
                  <span className={hint}>{t("prospects.mail.imapSameAsSending")}</span>
                </label>
                <label className={label}>
                  {t("prospects.mail.imapPassword")}
                  <input
                    name="imapPassword"
                    type="password"
                    autoComplete="new-password"
                    placeholder={settings?.hasImapPassword ? t("prospects.mail.imapPasswordKeep") : t("prospects.mail.imapPasswordSame")}
                    className={input}
                  />
                </label>
                {settings?.hasImapPassword ? (
                  <label className="flex items-center gap-2 self-end pb-2 text-sm text-ink">
                    <input name="imapUseSmtpPassword" type="checkbox" />
                    {t("prospects.mail.imapUseSmtpPassword")}
                  </label>
                ) : (
                  <div />
                )}
                <div className="flex items-end">
                  <button type="submit" className={primary} disabled={pending}>
                    {pending ? t("prospects.mail.saving") : t("prospects.mail.save")}
                  </button>
                </div>
              </form>

              <div className="mt-6 max-w-3xl space-y-2 rounded-2xl bg-mist p-4 text-xs text-slate-600">
                <p className="font-semibold text-ink">{t("prospects.mail.helpTitle")}</p>
                <p>{t("prospects.mail.helpGmail")}</p>
                <p>{t("prospects.mail.helpOutlook")}</p>
                <p>{t("prospects.mail.helpOvh")}</p>
                <p>{t("prospects.mail.helpDomain")}</p>
              </div>
            </>
          )}
        </>
      ) : (
        <p className="mt-4 text-xs text-slate-500">{t("prospects.mail.ownerOnly")}</p>
      )}

      {message ? <p className={`mt-3 text-sm ${message.ok ? "text-emerald-700" : "text-red-600"}`}>{message.text}</p> : null}
    </section>
  );
}
