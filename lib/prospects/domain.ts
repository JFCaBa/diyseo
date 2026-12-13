/**
 * Second-level labels that ccTLDs commonly use as public suffixes (`com.co`, `org.br`,
 * `co.uk`). Under a 2-letter TLD, a host ending in one of these takes three labels.
 */
const CC_SECOND_LEVEL_LABELS = new Set([
  "com", "net", "org", "gov", "gob", "edu", "ac", "co", "ltd", "plc", "adv", "nom",
  "info", "biz", "me",
]);

/** Two-label public suffixes the generic ccTLD rule does not cover. */
const EXTRA_TWO_LEVEL_SUFFIXES = new Set(["gouv.fr"]);

function isTwoLevelSuffix(secondLevel: string, tld: string): boolean {
  if (EXTRA_TWO_LEVEL_SUFFIXES.has(`${secondLevel}.${tld}`)) return true;
  return /^[a-z]{2}$/.test(tld) && CC_SECOND_LEVEL_LABELS.has(secondLevel);
}

export const FREE_PROVIDERS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.es", "outlook.com", "outlook.es",
  "live.com", "yahoo.com", "yahoo.es", "icloud.com", "me.com", "protonmail.com", "proton.me",
  "gmx.com", "gmx.es", "aol.com", "sapo.pt", "orange.fr", "free.fr", "laposte.net",
  "wanadoo.fr", "terra.com.br", "uol.com.br",
]);

export function isFreeProvider(domain: string): boolean {
  return FREE_PROVIDERS.has(domain.trim().toLowerCase());
}

/**
 * Registrable domain of a host or URL, lowercased, without `www.`; null for IPs, invalid
 * input or a host that is only a public suffix (`com.co`).
 */
export function registrableDomain(hostOrUrl: string): string | null {
  const raw = (hostOrUrl ?? "").trim();
  if (!raw) return null;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`).hostname;
  } catch {
    return null;
  }
  host = host.toLowerCase().replace(/\.$/, "");
  if (!host || host.includes(":") || host.startsWith("[")) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  host = host.replace(/^www\./, "");
  const labels = host.split(".");
  if (labels.length < 2 || labels.some((l) => !l)) return null;
  if (!/^[a-z0-9.-]+$/.test(host) && !host.includes("xn--")) return null;
  const tld = labels[labels.length - 1];
  const secondLevel = labels[labels.length - 2];
  if (isTwoLevelSuffix(secondLevel, tld)) {
    // Never return a bare public suffix such as `com.co`.
    return labels.length >= 3 ? labels.slice(-3).join(".") : null;
  }
  return labels.slice(-2).join(".");
}
