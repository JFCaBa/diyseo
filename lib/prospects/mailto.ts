import { composeEmail, type FooterLang } from "@/lib/prospects/footer";

/** Longer `mailto:` links are cut or refused by some mail apps, so the button is hidden past this. */
export const MAILTO_MAX_LENGTH = 1800;

export type ManualEmail = { email: string; subject: string; body: string; signature: string; unsubscribeUrl: string; lang: FooterLang };

/** The text the recipient gets: the draft, the signature and the unsubscribe footer, as the SMTP send builds it. */
export function manualEmailText(mail: ManualEmail): string {
  return composeEmail({ body: mail.body, signature: mail.signature, unsubscribeUrl: mail.unsubscribeUrl, lang: mail.lang });
}

/** What "Copy email text" copies: the subject line, then the full text. */
export function manualEmailClipboard(mail: ManualEmail): string {
  return `${mail.subject}\n\n${manualEmailText(mail)}`;
}

/** A `mailto:` link with the subject and the full text, or null when it would be longer than MAILTO_MAX_LENGTH. */
export function prospectMailto(mail: ManualEmail): string | null {
  const to = encodeURIComponent(mail.email).replace(/%40/g, "@");
  const href = `mailto:${to}?subject=${encodeURIComponent(mail.subject)}&body=${encodeURIComponent(manualEmailText(mail))}`;
  return href.length > MAILTO_MAX_LENGTH ? null : href;
}
