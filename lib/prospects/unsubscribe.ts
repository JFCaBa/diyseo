// The public one-click unsubscribe endpoint (RFC 8058). Mail clients POST
// `List-Unsubscribe=One-Click`; the /u/[token] page's button POSTs with the
// same body. The body is never read, so empty bodies work too. Every
// well-formed or malformed token gets the same 200, so the endpoint never
// tells whether a token exists.

import { resolveBlogLocale, type BlogLocale } from "@/lib/public-blog-i18n";

export type UnsubscribeDeps = {
  addUnsubscribe: (token: string) => Promise<"done" | "not_found">;
  logError?: (event: string, data: Record<string, unknown>) => void;
};

const TOKEN = /^[A-Za-z0-9_-]{1,100}$/;
const HEADERS = { "cache-control": "no-store" };

export async function handleUnsubscribePost(token: string, deps: UnsubscribeDeps): Promise<Response> {
  if (TOKEN.test(token)) {
    try {
      await deps.addUnsubscribe(token);
    } catch (error) {
      (deps.logError ?? console.error)("prospect_unsubscribe_failed", { message: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
      return Response.json({ ok: false }, { status: 500, headers: HEADERS });
    }
  }
  return Response.json({ ok: true }, { status: 200, headers: HEADERS });
}

/** GET never unsubscribes (link scanners prefetch URLs). */
export function handleUnsubscribeGet(): Response {
  return new Response(null, { status: 405, headers: { ...HEADERS, allow: "POST" } });
}

/** The /u/[token] page language: the language the email was written in (prospecting profile), else the site's content language. */
export function unsubscribePageLocale(
  site: { prospectProfile?: { language: string | null } | null; brandProfile?: { contentLanguage: string | null } | null } | null | undefined
): BlogLocale {
  return resolveBlogLocale(site?.prospectProfile?.language || site?.brandProfile?.contentLanguage);
}
