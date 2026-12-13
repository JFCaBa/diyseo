/** Host (no scheme, path or trailing slash) of a site's configured domain. The fallback is a UI placeholder; server code passes "". */
export function formatSiteHost(value?: string | null, fallback = "clientdomain.com"): string {
  if (!value) {
    return fallback;
  }

  try {
    return new URL(value).host.replace(/\/$/, "");
  } catch {
    return value.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  }
}

// Kept here so existing imports keep working; the SSRF host check lives in lib/net.
export { isVerifiableHost } from "@/lib/net/host";
