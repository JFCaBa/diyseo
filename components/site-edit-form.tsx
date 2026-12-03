"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";

import { useLocalizeMessage, useT } from "@/components/i18n-provider";
import { updateSite, type ActionState } from "@/lib/actions";

const initialState: ActionState = {};

function SubmitButton() {
  const { pending } = useFormStatus();
  const t = useT();

  return (
    <button
      type="submit"
      disabled={pending}
      className="inline-flex items-center justify-center rounded-2xl bg-ink px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-70"
    >
      {pending ? t("settings.edit.saving") : t("settings.edit.save")}
    </button>
  );
}

type SiteEditFormProps = {
  siteId: string;
  name: string;
  domain: string;
};

export function SiteEditForm({ siteId, name, domain }: SiteEditFormProps) {
  const t = useT();
  const [isOpen, setIsOpen] = useState(false);

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="inline-flex items-center justify-center rounded-2xl border border-line px-4 py-2 text-sm font-medium text-ink transition hover:bg-mist"
      >
        {t("settings.edit.open")}
      </button>
    );
  }

  return <OpenSiteEditForm siteId={siteId} name={name} domain={domain} onCancel={() => setIsOpen(false)} />;
}

/** Mounted only while open, so a reopened form starts without the previous result. */
function OpenSiteEditForm({ siteId, name, domain, onCancel }: SiteEditFormProps & { onCancel: () => void }) {
  const t = useT();
  const localizeMessage = useLocalizeMessage();
  const updateCurrentSite = updateSite.bind(null, siteId);
  const [state, formAction] = useActionState(updateCurrentSite, initialState);
  // Controlled: React resets uncontrolled fields after every submit, which would wipe a rejected domain.
  const [nameValue, setNameValue] = useState(name);
  const [domainValue, setDomainValue] = useState(domain);

  return (
    <form action={formAction} className="grid gap-3 rounded-2xl border border-line bg-white/70 p-4">
      <div>
        <p className="text-sm font-semibold text-ink">{t("settings.edit.title")}</p>
        <p className="mt-1 text-xs text-slate-500">{t("settings.edit.description")}</p>
      </div>

      <div className="grid gap-2">
        <label htmlFor={`edit-name-${siteId}`} className="text-sm font-medium text-ink">
          {t("settings.edit.nameLabel")}
        </label>
        <input
          id={`edit-name-${siteId}`}
          name="name"
          type="text"
          value={nameValue}
          onChange={(event) => setNameValue(event.target.value)}
          className="rounded-2xl border border-line px-4 py-3 outline-none transition focus:border-accent"
          required
        />
      </div>

      <div className="grid gap-2">
        <label htmlFor={`edit-domain-${siteId}`} className="text-sm font-medium text-ink">
          {t("settings.edit.domainLabel")}
        </label>
        <input
          id={`edit-domain-${siteId}`}
          name="domain"
          type="text"
          value={domainValue}
          onChange={(event) => setDomainValue(event.target.value)}
          placeholder={t("settings.edit.domainPlaceholder")}
          className="rounded-2xl border border-line px-4 py-3 outline-none transition focus:border-accent"
          required
        />
        <p className="text-xs text-slate-500">{t("settings.edit.domainChangeNote")}</p>
      </div>

      {state.error ? <p className="text-sm text-red-600">{localizeMessage(state.error)}</p> : null}
      {state.success ? <p className="text-sm text-accent">{localizeMessage(state.success)}</p> : null}

      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center justify-center rounded-2xl border border-line px-4 py-3 text-sm font-semibold text-ink transition hover:bg-mist"
        >
          {t("settings.edit.cancel")}
        </button>
        <SubmitButton />
      </div>
    </form>
  );
}
