import { registrableDomain } from "@/lib/prospects/domain";
import { normalizeSearchCountry, normalizeSearchLanguage } from "@/lib/search-locale";
import { serperPost, type SerperDeps } from "@/lib/serper";

export type SearchHit = { name: string; url: string; source: "web" | "maps"; query: string };

const BLOCKED_DOMAINS = new Set([
  "facebook.com", "instagram.com", "linkedin.com", "youtube.com", "twitter.com", "x.com",
  "tiktok.com", "wikipedia.org", "paginasamarillas.es", "emagister.com", "infojobs.net",
]);
// Blocked under any TLD (yelp.com, google.co.uk, ...).
const BLOCKED_NAMES = new Set(["yelp", "tripadvisor", "google", "amazon", "indeed"]);

function isBlocked(domain: string): boolean {
  return BLOCKED_DOMAINS.has(domain) || BLOCKED_NAMES.has(domain.split(".")[0] ?? "");
}

export async function searchCandidates(
  query: string,
  opts: { location: string; country: string; language: string; page: number },
  deps: SerperDeps = {}
): Promise<SearchHit[]> {
  const q = [query.trim(), opts.location.trim()].filter(Boolean).join(" ");
  const base = {
    q,
    gl: normalizeSearchCountry(opts.country),
    hl: normalizeSearchLanguage(opts.language),
    page: opts.page,
  };

  const web = (await serperPost("search", { ...base, num: 10 }, deps)) as {
    organic?: { title?: string; link?: string }[];
  };
  const maps = (await serperPost("places", base, deps)) as {
    places?: { title?: string; website?: string }[];
  };

  const raw: SearchHit[] = [
    ...(web.organic ?? []).map((r) => ({ name: r.title ?? "", url: r.link ?? "", source: "web" as const, query: q })),
    ...(maps.places ?? []).map((r) => ({ name: r.title ?? "", url: r.website ?? "", source: "maps" as const, query: q })),
  ];

  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  for (const hit of raw) {
    if (!hit.url) continue;
    const domain = registrableDomain(hit.url);
    if (!domain || isBlocked(domain) || seen.has(domain)) continue;
    seen.add(domain);
    hits.push(hit);
  }
  return hits;
}
