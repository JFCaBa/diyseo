const TWO_LEVEL_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "com.es", "org.es", "com.pt", "com.br",
  "com.mx", "com.ar", "co.nz", "com.au", "co.za", "gouv.fr",
]);

export const FREE_PROVIDERS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.es", "outlook.com", "outlook.es",
  "live.com", "yahoo.com", "yahoo.es", "icloud.com", "me.com", "protonmail.com", "proton.me",
  "gmx.com", "gmx.es", "aol.com", "sapo.pt", "orange.fr", "free.fr", "laposte.net",
  "wanadoo.fr", "terra.com.br", "uol.com.br",
]);

export function isFreeProvider(domain: string): boolean {
  return FREE_PROVIDERS.has(domain.trim().toLowerCase());
}

/** Registrable domain of a host or URL, lowercased, without `www.`; null for IPs or invalid input. */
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
  const lastTwo = labels.slice(-2).join(".");
  if (TWO_LEVEL_SUFFIXES.has(lastTwo)) {
    return labels.length >= 3 ? labels.slice(-3).join(".") : null;
  }
  return lastTwo;
}
