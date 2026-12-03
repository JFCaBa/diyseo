/**
 * What a site's domain field means: its public origin, whether it is still the
 * sign-up placeholder, and what a domain change invalidates. Browser-safe: a
 * client component imports it, so no `node:*` imports here.
 */

export const PLACEHOLDER_DOMAIN_MESSAGE = "Use your website's real domain, not an example one.";
export const DOMAIN_REQUIRED_MESSAGE = "Set your website's domain in Settings before generating articles.";

const PLACEHOLDER_HOSTS = new Set(["example.com", "example.org", "example.net"]);

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** https origin for a site's domain field ("example.com" or "https://example.com/"), or null if it is not a public host. */
export function siteOrigin(domain: string): string | null {
  const raw = domain.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const isIp = /^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[");
  if (isIp || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || !host.includes(".")) {
    return null;
  }
  return `https://${host}`;
}

/** Lower-case host without `www.`, or null when the domain is not a public host. */
export function domainHostKey(domain: string): string | null {
  const origin = siteOrigin(domain);
  return origin ? bareHost(new URL(origin).hostname) : null;
}

/** True while the site still has the sign-up placeholder (or any non-public) domain. IANA reserves the subdomains too. */
export function isPlaceholderDomain(domain: string | null | undefined): boolean {
  const key = domainHostKey(domain ?? "");
  if (key === null) return true;
  return [...PLACEHOLDER_HOSTS].some((host) => key === host || key.endsWith(`.${host}`));
}

/**
 * Fields that stop being true when the site moves to another host. The proxy was
 * checked on the exact host (www and the apex are separate installs). A
 * Search Console domain property (sc-domain:) covers both; a URL-prefix one
 * covers only its own host.
 */
export function domainChangeResets(
  oldDomain: string,
  newDomain: string,
  searchConsolePropertyUrl?: string | null
): { proxyVerifiedAt?: null; searchConsolePropertyUrl?: null; searchConsoleConnectedAt?: null } {
  const before = siteOrigin(oldDomain);
  const sameHost = before !== null && before === siteOrigin(newDomain);
  const beforeKey = domainHostKey(oldDomain);
  const isPrefixProperty = Boolean(searchConsolePropertyUrl) && !searchConsolePropertyUrl!.startsWith("sc-domain:");
  const sameSite = beforeKey !== null && beforeKey === domainHostKey(newDomain) && (sameHost || !isPrefixProperty);
  return {
    ...(sameHost ? {} : { proxyVerifiedAt: null }),
    ...(sameSite ? {} : { searchConsolePropertyUrl: null, searchConsoleConnectedAt: null })
  };
}

export class DomainRequiredError extends Error {
  constructor() {
    super(DOMAIN_REQUIRED_MESSAGE);
    this.name = "DomainRequiredError";
  }
}

/** Article generation needs the site's real domain: the AI links to it. */
export function assertRealDomain(domain: string): void {
  if (isPlaceholderDomain(domain)) throw new DomainRequiredError();
}

export function withRealDomain<T extends { domain: string }>(sites: T[]): T[] {
  return sites.filter((site) => !isPlaceholderDomain(site.domain));
}
