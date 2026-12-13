import { isPlaceholderDomain, siteOrigin } from "@/lib/site-domain";

/** Signature length the profile form accepts (ProspectProfileSchema). */
const SIGNATURE_MIN = 10;
const SIGNATURE_MAX = 600;

/**
 * Profile fields that come straight from the site, no AI: a link to the site's real home page and a
 * signature with the sender (or site) name and that link. Empty when there is nothing real to use.
 */
export function profileSiteDefaults(site: { name: string; domain: string; fromName: string | null }): { links: string[]; signature: string } {
  const origin = isPlaceholderDomain(site.domain) ? null : siteOrigin(site.domain);
  const name = (site.fromName?.trim() || site.name.trim()).slice(0, 200);
  const signature = [name, origin].filter(Boolean).join("\n").slice(0, SIGNATURE_MAX);
  return { links: origin ? [origin] : [], signature: signature.length >= SIGNATURE_MIN ? signature : "" };
}
