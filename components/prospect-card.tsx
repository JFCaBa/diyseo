"use client";

import { useEffect, useState, useTransition } from "react";

import { useLocale, useLocalizeMessage, useT } from "@/components/i18n-provider";
import { formatDateMedium } from "@/lib/i18n/translate";
import {
  discardProspectAction,
  markProspectRepliedAction,
  markProspectSentManuallyAction,
  regenerateProspectDraftAction,
  reopenProspectAction,
  resolveUnknownProspectAction,
  saveProspectDraftAction,
  sendProspectAction,
  setProspectReplyClassAction,
  suppressProspectReplyAction,
  type ProspectActionResult
} from "@/lib/prospect-actions";
import { DRAFT_MAX_CHARS, DRAFT_MAX_WORDS } from "@/lib/prospects/draft-limits";
import type { DisplayStatus, ReplyView } from "@/lib/prospects/inbox";
import type { FooterLang } from "@/lib/prospects/footer";
import { manualEmailClipboard, prospectMailto } from "@/lib/prospects/mailto";

export type ProspectView = {
  id: string;
  name: string;
  websiteUrl: string;
  email: string | null;
  fit: number | null;
  reason: string | null;
  size: string | null;
  status: DisplayStatus;
  subject: string;
  body: string;
  /** An en.errors text (a failed send); shown through localizeMessage. */
  error: string | null;
  sentAt: string | null;
  sentVia: string | null;
  canWriteAgain: boolean;
  /** The outreach angle the draft was written with (may be archived), or null. */
  angle: { id: string; name: string } | null;
  /** The reply found in the mailbox or marked by hand, or null. */
  reply: ReplyView | null;
  bouncedAt: string | null;
  /** Only set for drafts when the site has no verified mail connection: the footer link of a manual send. */
  unsubscribeUrl: string | null;
};

/** Verified SMTP sender, or null when the site sends manually. */
export type ProspectSender = { fromName: string; fromAddress: string } | null;
/** What a manual (`mailto:`) send appends to the draft, or null when manual sending is not possible. */
export type ManualSending = { signature: string; lang: FooterLang } | null;

type Props = {
  siteId: string;
  prospect: ProspectView;
  sender: ProspectSender;
  manual: ManualSending;
  /** The site's active angles. */
  angles: Array<{ id: string; name: string }>;
};

const btn = "inline-flex items-center justify-center rounded-2xl px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";
const primary = `${btn} bg-ink text-white hover:bg-slate-800`;
const secondary = `${btn} border border-line bg-white text-ink hover:bg-mist`;
const danger = `${btn} border border-red-200 text-red-700 hover:bg-red-50`;

function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}

const REPLY_CLASSES = ["INTERESTED", "INFO_REQUEST", "NOT_INTERESTED", "STOP", "OTHER"] as const;

function wordCount(text: string) {
  return text.split(/\s+/).filter(Boolean).length;
}

function StatusBadge({ status }: { status: DisplayStatus }) {
  const t = useT();
  const styles: Record<DisplayStatus, string> = {
    QUEUED: "bg-mist text-slate-600",
    NEW: "bg-sky-50 text-sky-700",
    SENDING: "bg-amber-50 text-amber-700",
    UNKNOWN: "bg-amber-100 text-amber-900",
    SENT: "bg-emerald-50 text-emerald-700",
    REPLIED: "bg-emerald-100 text-emerald-800",
    DISCARDED: "bg-mist text-slate-600",
    AUTO_DISCARDED: "bg-mist text-slate-600",
    NO_EMAIL: "bg-mist text-slate-600",
    SUPPRESSED: "bg-mist text-slate-600",
    FAILED: "bg-red-50 text-red-700",
    BOUNCED: "bg-red-50 text-red-700"
  };
  const text: Record<DisplayStatus, string> = {
    QUEUED: t("prospects.status.QUEUED"),
    NEW: t("prospects.status.NEW"),
    SENDING: t("prospects.status.SENDING"),
    UNKNOWN: t("prospects.status.UNKNOWN"),
    SENT: t("prospects.status.SENT"),
    REPLIED: t("prospects.status.REPLIED"),
    DISCARDED: t("prospects.status.DISCARDED"),
    AUTO_DISCARDED: t("prospects.status.AUTO_DISCARDED"),
    NO_EMAIL: t("prospects.status.NO_EMAIL"),
    SUPPRESSED: t("prospects.status.SUPPRESSED"),
    FAILED: t("prospects.status.FAILED"),
    BOUNCED: t("prospects.status.BOUNCED")
  };
  return <span className={`rounded-full px-3 py-1 text-xs font-semibold ${styles[status]}`}>{text[status]}</span>;
}

export function ProspectCard({ siteId, prospect, sender, manual, angles }: Props) {
  const t = useT();
  const locale = useLocale();
  const localizeMessage = useLocalizeMessage();
  const [subject, setSubject] = useState(prospect.subject);
  const [body, setBody] = useState(prospect.body);
  // A save, a rewrite or "Write again" brings new text from the server: show it.
  useEffect(() => setSubject(prospect.subject), [prospect.subject]);
  useEffect(() => setBody(prospect.body), [prospect.body]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState<null | "send" | "manual" | "rewrite" | "notSent">(null);
  const [pending, startTransition] = useTransition();
  const currentAngleId = angles.some((a) => a.id === prospect.angle?.id) ? (prospect.angle?.id ?? "") : (angles[0]?.id ?? "");
  const [angleId, setAngleId] = useState(currentAngleId);
  useEffect(() => setAngleId(currentAngleId), [currentAngleId]);

  const classText: Record<(typeof REPLY_CLASSES)[number], string> = {
    INTERESTED: t("prospects.card.classInterested"),
    INFO_REQUEST: t("prospects.card.classInfoRequest"),
    NOT_INTERESTED: t("prospects.card.classNotInterested"),
    STOP: t("prospects.card.classStop"),
    OTHER: t("prospects.card.classOther")
  };

  const editable = (prospect.status === "NEW" || prospect.status === "FAILED") && Boolean(prospect.email);
  const dirty = subject !== prospect.subject || body !== prospect.body;
  const words = wordCount(body);

  const run = (action: (fd: FormData) => Promise<ProspectActionResult>, values: Record<string, string>, done?: string) =>
    startTransition(async () => {
      setConfirming(null);
      const result = await action(form({ siteId, prospectId: prospect.id, ...values }));
      setMessage(result.ok ? (done ? { ok: true, text: done } : null) : { ok: false, text: localizeMessage(result.error) });
    });

  const manualMail =
    editable && !sender && manual && prospect.email && prospect.unsubscribeUrl
      ? { email: prospect.email, subject, body, signature: manual.signature, unsubscribeUrl: prospect.unsubscribeUrl, lang: manual.lang }
      : null;
  const mailto = manualMail ? prospectMailto(manualMail) : null;

  return (
    <article className="flex flex-col gap-3 rounded-3xl border border-line bg-white p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-lg font-semibold text-ink">{prospect.name}</h3>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-slate-600">
            <a href={prospect.websiteUrl} target="_blank" rel="noopener noreferrer nofollow" className="truncate font-medium text-accent hover:underline">
              {prospect.websiteUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}
            </a>
            {prospect.email ? <span>{prospect.email}</span> : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {prospect.fit !== null ? (
            <span className="rounded-full bg-mist px-3 py-1 text-xs font-semibold text-ink">{t("prospects.card.fit", { fit: prospect.fit })}</span>
          ) : null}
          {prospect.angle ? (
            <span className="rounded-full bg-mist px-3 py-1 text-xs font-semibold text-ink">{t("prospects.card.angle", { name: prospect.angle.name })}</span>
          ) : null}
          <StatusBadge status={prospect.status} />
        </div>
      </header>

      {prospect.reason ? <p className="text-sm text-slate-700">{prospect.reason}</p> : null}
      {prospect.size ? <p className="text-xs text-slate-500">{t("prospects.card.size", { size: prospect.size })}</p> : null}

      {prospect.status === "FAILED" && prospect.error ? <p className="text-sm text-red-600">{localizeMessage(prospect.error)}</p> : null}

      {editable ? (
        <div className="grid gap-2">
          <label className="text-sm font-medium text-ink">
            {t("prospects.card.subject")}
            <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={120} className="mt-1 w-full rounded-2xl border border-line px-4 py-2 text-sm" />
          </label>
          <label className="text-sm font-medium text-ink">
            {t("prospects.card.message")}
            <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={DRAFT_MAX_CHARS} rows={8} className="mt-1 w-full rounded-2xl border border-line px-4 py-3 text-sm" />
          </label>
          <div className="flex items-center justify-between text-xs">
            <span className={words > DRAFT_MAX_WORDS ? "font-semibold text-red-600" : "text-slate-500"}>{t("prospects.card.words", { count: words, max: DRAFT_MAX_WORDS })}</span>
            {dirty ? (
              <button type="button" className={secondary} disabled={pending} onClick={() => run(saveProspectDraftAction, { subject, body }, t("prospects.card.saved"))}>
                {t("prospects.card.save")}
              </button>
            ) : null}
          </div>
          <p className="text-xs text-slate-500">{t("prospects.card.appendedNote")}</p>
        </div>
      ) : prospect.subject || prospect.body ? (
        <div className="rounded-2xl bg-mist px-4 py-3 text-sm text-ink">
          {prospect.subject ? <p className="font-semibold">{prospect.subject}</p> : null}
          {prospect.body ? <p className="mt-2 whitespace-pre-line">{prospect.body}</p> : null}
        </div>
      ) : null}

      {prospect.status === "UNKNOWN" ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p>{t("prospects.card.unknownExplain")}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {confirming === "notSent" ? (
              <>
                <span>{t("prospects.card.notSentConfirm")}</span>
                <button type="button" className={primary} disabled={pending} onClick={() => run(resolveUnknownProspectAction, { outcome: "retry" })}>
                  {t("prospects.card.yesNotSent")}
                </button>
                <button type="button" className={secondary} onClick={() => setConfirming(null)}>
                  {t("prospects.card.cancel")}
                </button>
              </>
            ) : (
              <>
                <button type="button" className={secondary} disabled={pending} onClick={() => run(resolveUnknownProspectAction, { outcome: "sent" })}>
                  {t("prospects.card.itWasSent")}
                </button>
                <button type="button" className={secondary} disabled={pending} onClick={() => setConfirming("notSent")}>
                  {t("prospects.card.itWasNotSent")}
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      {prospect.status === "SENDING" ? <p className="text-sm text-amber-700">{t("prospects.card.sending")}</p> : null}

      {(prospect.status === "SENT" || prospect.status === "REPLIED") && prospect.sentAt ? (
        <p className="text-xs text-slate-500">
          {prospect.sentVia === "MANUAL"
            ? t("prospects.card.sentManuallyOn", { date: formatDateMedium(prospect.sentAt, locale) })
            : t("prospects.card.sentOn", { date: formatDateMedium(prospect.sentAt, locale) })}
        </p>
      ) : null}

      {prospect.reply ? (
        <div className="rounded-2xl border border-line px-4 py-3 text-sm text-ink">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold uppercase tracking-[0.15em] text-slate-500">{t("prospects.card.replyHeading")}</p>
            <select
              aria-label={t("prospects.card.classSelect")}
              value={prospect.reply.class ?? ""}
              disabled={pending}
              onChange={(e) => run(setProspectReplyClassAction, { replyClass: e.target.value })}
              className="rounded-2xl border border-line bg-white px-3 py-1 text-xs"
            >
              {prospect.reply.class === null ? <option value="">{t("prospects.card.classNone")}</option> : null}
              {REPLY_CLASSES.map((c) => (
                <option key={c} value={c}>
                  {classText[c]}
                </option>
              ))}
            </select>
          </div>
          {prospect.reply.subject ? <p className="mt-2 font-semibold">{prospect.reply.subject}</p> : null}
          {prospect.reply.snippet ? <p className="mt-1 whitespace-pre-line text-slate-700">{prospect.reply.snippet}</p> : null}
          {prospect.reply.weakStop ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-amber-900">
              <span>{t("prospects.card.weakStop")}</span>
              <button type="button" className={secondary} disabled={pending} onClick={() => run(suppressProspectReplyAction, {}, t("prospects.card.suppressed"))}>
                {t("prospects.card.suppress")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {editable && sender ? (
          confirming === "send" ? (
            <>
              <span className="text-sm text-ink">{t("prospects.card.confirmSend", { email: prospect.email ?? "", from: sender.fromAddress })}</span>
              <button type="button" className={primary} disabled={pending} onClick={() => run(sendProspectAction, { subject, body }, t("prospects.card.sent"))}>
                {pending ? t("prospects.card.sendingNow") : t("prospects.card.yesSend")}
              </button>
              <button type="button" className={secondary} onClick={() => setConfirming(null)}>
                {t("prospects.card.cancel")}
              </button>
            </>
          ) : (
            <button type="button" className={primary} disabled={pending} onClick={() => setConfirming("send")}>
              {t("prospects.card.send")}
            </button>
          )
        ) : null}

        {manualMail ? (
          <>
            {mailto ? (
              <a href={mailto} className={primary}>
                {t("prospects.card.openInEmail")}
              </a>
            ) : null}
            <button
              type="button"
              className={secondary}
              onClick={() => {
                const copied = navigator.clipboard ? navigator.clipboard.writeText(manualEmailClipboard(manualMail)) : Promise.reject(new Error("no clipboard"));
                copied.then(
                  () => setMessage({ ok: true, text: t("prospects.card.copied") }),
                  () => setMessage({ ok: false, text: t("prospects.card.copyFailed") })
                );
              }}
            >
              {t("prospects.card.copy")}
            </button>
            {confirming === "manual" ? (
              <>
                <span className="text-sm text-ink">{t("prospects.card.markSentConfirm")}</span>
                <button type="button" className={primary} disabled={pending} onClick={() => run(markProspectSentManuallyAction, { subject, body }, t("prospects.card.markedSent"))}>
                  {t("prospects.card.yesMarkSent")}
                </button>
                <button type="button" className={secondary} onClick={() => setConfirming(null)}>
                  {t("prospects.card.cancel")}
                </button>
              </>
            ) : (
              <button type="button" className={secondary} disabled={pending} onClick={() => setConfirming("manual")}>
                {t("prospects.card.markSent")}
              </button>
            )}
          </>
        ) : null}

        {editable ? (
          confirming === "rewrite" ? (
            <>
              <span className="text-sm text-ink">{t("prospects.card.rewriteConfirm")}</span>
              {angles.length > 0 && !prospect.sentAt ? (
                <select
                  aria-label={t("prospects.card.angleSelect")}
                  value={angleId}
                  onChange={(e) => setAngleId(e.target.value)}
                  className="rounded-2xl border border-line bg-white px-3 py-2 text-sm"
                >
                  {angles.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              ) : null}
              <button
                type="button"
                className={secondary}
                disabled={pending}
                onClick={() => run(regenerateProspectDraftAction, angles.length > 0 && !prospect.sentAt ? { angleId } : {}, t("prospects.card.rewritten"))}
              >
                {pending ? t("prospects.card.writing") : t("prospects.card.yesRewrite")}
              </button>
              <button type="button" className={secondary} onClick={() => setConfirming(null)}>
                {t("prospects.card.cancel")}
              </button>
            </>
          ) : (
            <button type="button" className={secondary} disabled={pending} onClick={() => setConfirming("rewrite")}>
              {t("prospects.card.rewrite")}
            </button>
          )
        ) : null}

        {editable ? (
          <button type="button" className={danger} disabled={pending} onClick={() => run(discardProspectAction, {}, t("prospects.card.discarded"))}>
            {t("prospects.card.discard")}
          </button>
        ) : null}

        {prospect.status === "SENT" ? (
          <button type="button" className={secondary} disabled={pending} onClick={() => run(markProspectRepliedAction, { replied: "true" })}>
            {t("prospects.card.markReplied")}
          </button>
        ) : null}
        {prospect.status === "REPLIED" ? (
          <button type="button" className={secondary} disabled={pending} onClick={() => run(markProspectRepliedAction, { replied: "false" })}>
            {t("prospects.card.undoReplied")}
          </button>
        ) : null}

        {prospect.canWriteAgain ? (
          <button type="button" className={secondary} disabled={pending} onClick={() => run(reopenProspectAction, {}, t("prospects.card.reopened"))}>
            {t("prospects.card.writeAgain")}
          </button>
        ) : null}
      </div>

      {manualMail && !mailto ? <p className="text-xs text-slate-500">{t("prospects.card.tooLongForMailto")}</p> : null}
      {message ? <p className={`text-xs ${message.ok ? "text-emerald-700" : "text-red-600"}`}>{message.text}</p> : null}
    </article>
  );
}
