import { isVerifiableHost } from "@/lib/install-methods/site-host";
import { fetchOnce } from "@/lib/net/safe-fetch";

export { isPublicAddress } from "@/lib/net/safe-fetch";

export type ProxyFailure =
  | "invalid_host"
  | "unreachable"
  | "not_found"
  | "redirect"
  | "bad_status"
  | "not_diyseo"
  | "wrong_site"
  | "forwarded_host_missing";

export type ProxyResult =
  | { ok: true; message: string }
  | { ok: false; reason: ProxyFailure; message: string; /** HTTP status, set for `bad_status` so the message can be localized. */ status?: number };

const DEADLINE_MS = 8_000;

type EvaluateInput = {
  status: number;
  body: string;
  host: string;
  siteId: string;
};

function metaContent(html: string, name: string) {
  const tag = html.match(new RegExp(`<meta[^>]*name=["']${name}["'][^>]*>`, "i"))?.[0];
  return tag?.match(/content=["']([^"']*)["']/i)?.[1] ?? null;
}

function canonicalHref(html: string) {
  const tag = html.match(/<link[^>]*rel=["']canonical["'][^>]*>/i)?.[0];
  return tag?.match(/href=["']([^"']*)["']/i)?.[1] ?? null;
}

/** Decides whether an HTML response is this site's blog served on the client host. */
export function evaluateBlogHtml({ body, host, siteId }: Omit<EvaluateInput, "status">): ProxyResult {
  const marker = metaContent(body, "diyseo-site");

  if (!marker) {
    return {
      ok: false,
      reason: "not_diyseo",
      message: `${host}/blog answers, but it is not a DIYSEO page. Another site or CMS may already own /blog, or the proxy is not attached yet.`
    };
  }

  if (marker !== siteId) {
    return {
      ok: false,
      reason: "wrong_site",
      message: "This domain serves a different DIYSEO site. Check the site ID in your proxy configuration."
    };
  }

  const canonical = canonicalHref(body);
  let canonicalHost = "";

  try {
    canonicalHost = canonical ? new URL(canonical).host.toLowerCase() : "";
  } catch {
    canonicalHost = "";
  }

  if (canonicalHost !== host.toLowerCase()) {
    return {
      ok: false,
      reason: "forwarded_host_missing",
      message:
        "The blog loads, but it still points to diyseo.online as its address. The proxy must send your domain in the X-Forwarded-Host header."
    };
  }

  return { ok: true, message: `${host}/blog is serving this site correctly.` };
}

export function evaluateProxyResponse({ status, body, host, siteId }: EvaluateInput & { location?: string | null }): ProxyResult {
  if (status === 404) {
    return {
      ok: false,
      reason: "not_found",
      message: `${host}/blog returned 404. The proxy rule is probably not attached to this path yet.`
    };
  }

  if (status >= 300 && status < 400) {
    return {
      ok: false,
      reason: "redirect",
      message: `${host}/blog redirects somewhere else. Serve the blog directly at /blog, without redirecting.`
    };
  }

  if (status !== 200) {
    return { ok: false, reason: "bad_status", message: `${host}/blog returned HTTP ${status}.`, status };
  }

  return evaluateBlogHtml({ body, host, siteId });
}

type VerifyDeps = { fetchOnce?: typeof fetchOnce };

export async function verifyProxy(host: string, siteId: string, deps: VerifyDeps = {}): Promise<ProxyResult> {
  if (!isVerifiableHost(host)) {
    return {
      ok: false,
      reason: "invalid_host",
      message: "The site domain must be a public domain name (for example client.com) to be verified."
    };
  }

  const get = deps.fetchOnce ?? fetchOnce;
  const deadline = Date.now() + DEADLINE_MS;

  try {
    let path = "/blog";
    let result = await get(host, path, deadline);

    // Allow one same-host https redirect (trailing slash or scheme normalization).
    if (result.status >= 300 && result.status < 400 && result.location) {
      try {
        const target = new URL(result.location, `https://${host}${path}`);

        if (target.protocol === "https:" && target.host.toLowerCase() === host.toLowerCase() && target.pathname.startsWith("/blog")) {
          path = `${target.pathname}${target.search}`;
          result = await get(host, path, deadline);
        }
      } catch {
        // fall through to the evaluation of the original response
      }
    }

    return evaluateProxyResponse({ status: result.status, location: result.location, body: result.body, host, siteId });
  } catch {
    return {
      ok: false,
      reason: "unreachable",
      message: `Could not reach https://${host}/blog. Check that the domain resolves, has a valid HTTPS certificate and is public.`
    };
  }
}
