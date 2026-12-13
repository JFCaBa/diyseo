"use client";

import { useRef, useState, useTransition } from "react";

import { useLocale, useLocalizeMessage, useT } from "@/components/i18n-provider";
import { formatDateMedium } from "@/lib/i18n/translate";
import { saveProspectProfileAction, suggestProspectProfileAction } from "@/lib/prospect-actions";

export type ProspectProfileValues = {
  offer: string;
  target: string;
  fitSignals: string;
  exclusionSignals: string;
  messageGuidance: string;
  painPoints: string;
  objection: string;
  angles: Array<{ id?: string; clientKey?: string; name: string; guidance: string }>;
  /** Lists are edited one entry per line. */
  locations: string;
  links: string;
  queries: string;
  excludedDomains: string;
  dailyLimit: string;
  language: string;
  country: string;
  signature: string;
  enabled: boolean;
};

type Props = {
  siteId: string;
  initial: ProspectProfileValues;
  /** When the owner accepted the legal notice (ISO), or null: the checkbox shows until then. */
  acknowledgedAt: string | null;
};

const btn = "inline-flex items-center justify-center rounded-2xl px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";
const primary = `${btn} bg-ink text-white hover:bg-slate-800`;
const secondary = `${btn} border border-line bg-white text-ink hover:bg-mist`;
const input = "mt-1 w-full rounded-2xl border border-line px-4 py-2 text-sm font-normal";
const label = "text-sm font-medium text-ink";
const hint = "mt-1 block text-xs font-normal text-slate-500";

type TextField = Exclude<keyof ProspectProfileValues, "enabled" | "angles">;
const MAX_ANGLES = 3;

export function ProspectProfileForm({ siteId, initial, acknowledgedAt }: Props) {
  const t = useT();
  const locale = useLocale();
  const localizeMessage = useLocalizeMessage();
  const [values, setValues] = useState(initial);
  const [acknowledge, setAcknowledge] = useState(false);
  const nextKey = useRef(0);
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const set = (field: TextField) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [field]: e.target.value }));

  const setAngle = (index: number, patch: { name?: string; guidance?: string }) =>
    setValues((v) => ({ ...v, angles: v.angles.map((angle, i) => (i === index ? { ...angle, ...patch } : angle)) }));
  const removeAngle = (index: number) => setValues((v) => ({ ...v, angles: v.angles.filter((_, i) => i !== index) }));
  const addAngle = () =>
    setValues((v) => (v.angles.length >= MAX_ANGLES ? v : { ...v, angles: [...v.angles, { clientKey: `new-${nextKey.current++}`, name: "", guidance: "" }] }));

  const fillFromBrandDna = () =>
    startTransition(async () => {
      const fd = new FormData();
      fd.set("siteId", siteId);
      fd.set("offer", values.offer);
      fd.set("target", values.target);
      fd.set("locations", values.locations);
      fd.set("language", values.language);
      const result = await suggestProspectProfileAction(fd);
      if (!result.ok) {
        setMessage({ ok: false, text: localizeMessage(result.error) });
        return;
      }
      const { suggestion } = result;
      // Offer, target, locations and queries are regenerated; the other fields are only filled while empty.
      const keep = (current: string, suggested: string) => (current.trim() ? current : suggested);
      setValues((v) => ({
        ...v,
        offer: suggestion.offer,
        target: suggestion.target,
        locations: suggestion.locations.join("\n"),
        language: suggestion.language,
        queries: suggestion.queries.join("\n"),
        fitSignals: keep(v.fitSignals, suggestion.fitSignals),
        exclusionSignals: keep(v.exclusionSignals, suggestion.exclusionSignals),
        messageGuidance: keep(v.messageGuidance, suggestion.messageGuidance),
        painPoints: keep(v.painPoints, suggestion.painPoints),
        objection: keep(v.objection, suggestion.objection),
        links: keep(v.links, suggestion.links.join("\n")),
        signature: keep(v.signature, suggestion.signature),
        // Angles are only suggested while the form has none, so the user's own are never replaced.
        angles:
          v.angles.length === 0
            ? suggestion.angles.slice(0, MAX_ANGLES).map((angle) => ({ clientKey: `new-${nextKey.current++}`, name: angle.name, guidance: angle.guidance }))
            : v.angles
      }));
      setMessage({ ok: true, text: t("prospects.profile.filled") });
    });

  const save = () =>
    startTransition(async () => {
      const fd = new FormData();
      fd.set("siteId", siteId);
      for (const [key, value] of Object.entries(values)) {
        if (key === "enabled") continue;
        fd.set(key, key === "angles" ? JSON.stringify(values.angles.map(({ id, name, guidance }) => ({ id, name, guidance }))) : String(value));
      }
      if (values.enabled) fd.set("enabled", "on");
      if (acknowledge) fd.set("acknowledge", "on");
      const result = await saveProspectProfileAction(fd);
      if (result.ok) {
        // Keep the saved ids, so the next save updates these angles instead of creating new ones.
        setValues((v) => ({ ...v, angles: result.angles }));
        setMessage({ ok: true, text: t("prospects.profile.saved") });
      } else {
        setMessage({ ok: false, text: localizeMessage(result.error) });
      }
    });

  return (
    <section id="profile" className="rounded-3xl border border-line bg-white/90 p-6 shadow-panel">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="max-w-2xl">
          <h2 className="text-2xl font-semibold text-ink">{t("prospects.profile.title")}</h2>
          <p className="mt-2 text-sm text-slate-600">{t("prospects.profile.description")}</p>
        </div>
        <button type="button" className={secondary} disabled={pending} onClick={fillFromBrandDna}>
          {pending ? t("prospects.profile.working") : t("prospects.profile.fillFromBrandDna")}
        </button>
      </div>

      <form
        className="mt-6 grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <label className={label}>
            {t("prospects.profile.offer")}
            <textarea value={values.offer} onChange={set("offer")} rows={3} required className={input} />
          </label>
          <label className={label}>
            {t("prospects.profile.target")}
            <textarea value={values.target} onChange={set("target")} rows={3} required className={input} />
          </label>
          <label className={label}>
            {t("prospects.profile.locations")}
            <textarea value={values.locations} onChange={set("locations")} rows={3} className={input} />
            <span className={hint}>{t("prospects.profile.onePerLine")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.queries")}
            <textarea value={values.queries} onChange={set("queries")} rows={3} className={input} />
            <span className={hint}>{t("prospects.profile.queriesHint")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.fitSignals")}
            <textarea value={values.fitSignals} onChange={set("fitSignals")} rows={3} className={input} />
            <span className={hint}>{t("prospects.profile.fitSignalsHint")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.exclusionSignals")}
            <textarea value={values.exclusionSignals} onChange={set("exclusionSignals")} rows={3} className={input} />
            <span className={hint}>{t("prospects.profile.exclusionSignalsHint")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.messageGuidance")}
            <textarea value={values.messageGuidance} onChange={set("messageGuidance")} rows={3} className={input} />
            <span className={hint}>{t("prospects.profile.messageGuidanceHint")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.painPoints")}
            <textarea value={values.painPoints} onChange={set("painPoints")} rows={4} className={input} />
            <span className={hint}>{t("prospects.profile.painPointsHint")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.objection")}
            <textarea value={values.objection} onChange={set("objection")} rows={3} className={input} />
            <span className={hint}>{t("prospects.profile.objectionHint")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.links")}
            <textarea value={values.links} onChange={set("links")} rows={3} className={input} />
            <span className={hint}>{t("prospects.profile.linksHint")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.signature")}
            <textarea value={values.signature} onChange={set("signature")} rows={3} required className={input} />
            <span className={hint}>{t("prospects.profile.signatureHint")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.excludedDomains")}
            <textarea value={values.excludedDomains} onChange={set("excludedDomains")} rows={3} className={input} />
            <span className={hint}>{t("prospects.profile.excludedDomainsHint")}</span>
          </label>
        </div>

        <div className="rounded-2xl border border-line p-4">
          <p className={label}>{t("prospects.profile.anglesTitle")}</p>
          <p className="mt-1 text-xs text-slate-500">{t("prospects.profile.anglesDescription")}</p>
          <div className="mt-3 grid gap-3">
            {values.angles.map((angle, index) => (
              <div key={angle.id ?? angle.clientKey ?? `new-${index}`} className="grid gap-2 rounded-2xl border border-line p-3 md:grid-cols-[1fr_2fr_auto] md:items-start">
                <input
                  value={angle.name}
                  onChange={(e) => setAngle(index, { name: e.target.value })}
                  maxLength={60}
                  required
                  aria-label={t("prospects.profile.angleName")}
                  placeholder={t("prospects.profile.angleName")}
                  className={input}
                />
                <textarea
                  value={angle.guidance}
                  onChange={(e) => setAngle(index, { guidance: e.target.value })}
                  maxLength={600}
                  rows={2}
                  required
                  aria-label={t("prospects.profile.angleGuidance")}
                  placeholder={t("prospects.profile.angleGuidance")}
                  className={input}
                />
                <button type="button" className={secondary} onClick={() => removeAngle(index)}>
                  {t("prospects.profile.angleRemove")}
                </button>
              </div>
            ))}
          </div>
          {values.angles.length < MAX_ANGLES ? (
            <button type="button" className={`${secondary} mt-3`} onClick={addAngle}>
              {t("prospects.profile.angleAdd")}
            </button>
          ) : null}
          <p className={hint}>{t("prospects.profile.anglesHint")}</p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <label className={label}>
            {t("prospects.profile.language")}
            <select value={values.language} onChange={set("language")} className={input}>
              <option value="en">{t("localeSwitcher.en")}</option>
              <option value="es">{t("localeSwitcher.es")}</option>
              <option value="pt">{t("localeSwitcher.pt")}</option>
              <option value="fr">{t("localeSwitcher.fr")}</option>
            </select>
          </label>
          <label className={label}>
            {t("prospects.profile.country")}
            <input value={values.country} onChange={set("country")} maxLength={2} required className={input} />
            <span className={hint}>{t("prospects.profile.countryHint")}</span>
          </label>
          <label className={label}>
            {t("prospects.profile.dailyLimit")}
            <input type="number" min={1} max={30} value={values.dailyLimit} onChange={set("dailyLimit")} required className={input} />
            <span className={hint}>{t("prospects.profile.dailyLimitHint")}</span>
          </label>
        </div>

        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-semibold">{t("prospects.legal.title")}</p>
          <p className="mt-1">{t("prospects.legal.notice")}</p>
          {acknowledgedAt ? (
            <p className="mt-2 text-xs">{t("prospects.legal.acknowledgedOn", { date: formatDateMedium(acknowledgedAt, locale) })}</p>
          ) : (
            <label className="mt-3 flex items-start gap-2 font-medium">
              <input type="checkbox" checked={acknowledge} onChange={(e) => setAcknowledge(e.target.checked)} className="mt-1" />
              <span>{t("prospects.legal.acknowledge")}</span>
            </label>
          )}
        </div>

        <label className="flex items-start gap-2 text-sm font-medium text-ink">
          <input type="checkbox" checked={values.enabled} onChange={(e) => setValues((v) => ({ ...v, enabled: e.target.checked }))} className="mt-1" />
          <span>
            {t("prospects.profile.enabled")}
            <span className={hint}>{t("prospects.profile.enabledHint")}</span>
          </span>
        </label>

        <div>
          <button type="submit" className={primary} disabled={pending}>
            {pending ? t("prospects.profile.saving") : t("prospects.profile.save")}
          </button>
        </div>
      </form>

      {message ? <p className={`mt-3 text-sm ${message.ok ? "text-emerald-700" : "text-red-600"}`}>{message.text}</p> : null}
    </section>
  );
}
