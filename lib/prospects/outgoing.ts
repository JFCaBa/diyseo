import { composeEmail, unsubscribeHeaders, type FooterLang } from "@/lib/prospects/footer";
import type { OutgoingMail } from "@/lib/prospects/smtp";

/** The page a recipient opens from the footer link (GET only reads). */
export function unsubscribePageUrl(appOrigin: string, token: string): string {
  return `${appOrigin}/u/${encodeURIComponent(token)}`;
}

/** The one-click endpoint mail clients POST to (List-Unsubscribe). */
export function unsubscribePostUrl(appOrigin: string, token: string): string {
  return `${appOrigin}/api/public/unsubscribe/${encodeURIComponent(token)}`;
}

/** True when the app origin can be put in an email: an absolute http(s) URL. */
export function isAbsoluteAppOrigin(appOrigin: string): boolean {
  return /^https?:\/\/[^/]+/i.test(appOrigin);
}

/**
 * The email for a claimed prospect: the draft body, the profile's signature and the localized unsubscribe footer
 * (page link), plus the List-Unsubscribe headers (one-click POST endpoint).
 */
export function buildOutgoingMail(
  prospect: { email: string; subject: string; body: string; unsubscribeToken: string },
  profile: { signature: string },
  appOrigin: string,
  lang: FooterLang,
  messageId: string
): OutgoingMail {
  return {
    messageId,
    to: prospect.email,
    subject: prospect.subject,
    text: composeEmail({
      body: prospect.body,
      signature: profile.signature,
      unsubscribeUrl: unsubscribePageUrl(appOrigin, prospect.unsubscribeToken),
      lang
    }),
    headers: unsubscribeHeaders(unsubscribePostUrl(appOrigin, prospect.unsubscribeToken))
  };
}
