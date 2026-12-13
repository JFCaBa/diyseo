import { isVerifiableHost } from "@/lib/install-methods/site-host";
import { fetchOnce } from "@/lib/net/safe-fetch";
import { registrableDomain } from "@/lib/prospects/domain";
import { contactLinks } from "@/lib/prospects/extract";

export type VisitResult =
  | { ok: true; finalHost: string; pages: Array<{ url: string; html: string }> }
  | { ok: false; reason: "invalid_host" | "unreachable" | "robots" | "cross_host_redirect" | "bad_status" };

type VisitDeps = { fetchOnce?: typeof fetchOnce; now?: () => number };

const DEADLINE_MS = 8_000;
const MAX_REDIRECTS = 3;
const USER_AGENT = "DIYSEO-Prospect/1.0 (+https://diyseo.online/bot)";
const ROBOTS_AGENTS = new Set(["*", "diyseo-prospect"]);

/**
 * Disallow prefixes that apply to us: the union of the `User-agent: *` and
 * `User-agent: DIYSEO-Prospect` groups. Deliberately minimal: `Allow` lines
 * are ignored (stricter than the standard) and `*` / `$` are not expanded
 * (a rule containing them only matches literally).
 */
export function parseRobots(text: string): string[] {
  const disallow = new Set<string>();
  // Whether the current group names us, decided as User-agent lines are read,
  // so every line costs O(1) even on hostile input.
  let groupApplies = false;
  let inRules = false;

  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (field === "user-agent") {
      // A user-agent line after rules starts a new group.
      if (inRules) {
        groupApplies = false;
        inRules = false;
      }
      if (ROBOTS_AGENTS.has(value.toLowerCase())) groupApplies = true;
      continue;
    }

    if (field === "disallow" || field === "allow") {
      inRules = true;
      if (field === "disallow" && value && groupApplies) {
        disallow.add(value);
      }
    }
  }

  return [...disallow];
}

function pathOf(url: URL) {
  return `${url.pathname}${url.search}`;
}

type Followed =
  | { kind: "response"; url: URL; status: number; body: string }
  | { kind: "cross_host" }
  | { kind: "too_many" }
  | { kind: "blocked" };

/**
 * GET `start`, following up to 3 redirects that stay on `domain` (same
 * registrable domain, http/https, default port, verifiable host name, no
 * https-to-http downgrade). A hop
 * to anything else is refused before it is fetched. `allowed` is checked
 * before every fetch. Network errors propagate.
 */
async function getFollowing(
  get: typeof fetchOnce,
  start: URL,
  domain: string,
  deadline: number,
  accept: string,
  allowed: (url: URL) => boolean = () => true
): Promise<Followed> {
  let current = start;

  for (let hop = 0; ; hop += 1) {
    if (!allowed(current)) return { kind: "blocked" };

    const protocol = current.protocol === "http:" ? "http" : "https";
    const result = await get(current.hostname, pathOf(current), deadline, { protocol, accept, userAgent: USER_AGENT });

    if (result.status < 300 || result.status >= 400 || !result.location) {
      return { kind: "response", url: current, status: result.status, body: result.body };
    }

    if (hop === MAX_REDIRECTS) return { kind: "too_many" };

    let target: URL;
    try {
      target = new URL(result.location, current);
    } catch {
      return { kind: "cross_host" };
    }

    if (!isSameDomainTarget(target, domain)) return { kind: "cross_host" };
    // Once the chain has reached https it never goes back to plain http.
    if (current.protocol === "https:" && target.protocol === "http:") return { kind: "cross_host" };

    target.hash = "";
    target.username = "";
    target.password = "";
    current = target;
  }
}

function isSameDomainTarget(url: URL, domain: string) {
  // `url.host` keeps a non-default port, which isVerifiableHost refuses.
  return (url.protocol === "https:" || url.protocol === "http:") && isVerifiableHost(url.host) && registrableDomain(url.hostname) === domain;
}

function parseStart(input: string): URL | null {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
}

const isOk = (status: number) => status >= 200 && status < 300;

type Robots = { host: string; disallow: string[] };

/**
 * The Disallow rules of `base`'s host (its robots.txt, following same-domain
 * redirects), and the host they were read from. Missing or unreachable
 * robots.txt allows everything.
 */
async function readRobots(get: typeof fetchOnce, base: URL, domain: string, deadline: number): Promise<Robots> {
  try {
    const robots = await getFollowing(get, new URL(`${base.protocol}//${base.hostname}/robots.txt`), domain, deadline, "text/plain");
    if (robots.kind === "response") {
      return { host: robots.url.hostname, disallow: isOk(robots.status) ? parseRobots(robots.body) : [] };
    }
  } catch {
    // Unreachable robots.txt allows the visit.
  }
  return { host: base.hostname, disallow: [] };
}

/**
 * Visits a candidate business site: its robots.txt, home, then up to 3
 * contact pages, all under one 8 s deadline. Every hop stays on the
 * candidate's registrable domain, and every connection goes through the
 * public-address check in `fetchOnce`.
 */
export async function visitCandidate(url: string, deps: VisitDeps = {}): Promise<VisitResult> {
  const start = parseStart(url);
  const domain = start ? registrableDomain(start.hostname) : null;

  if (!start || !domain || !isSameDomainTarget(start, domain)) {
    return { ok: false, reason: "invalid_host" };
  }

  const get = deps.fetchOnce ?? fetchOnce;
  const now = deps.now ?? Date.now;
  const deadline = now() + DEADLINE_MS;

  // robots.txt is read before anything else: when it disallows `/`, nothing else is fetched.
  let robots = await readRobots(get, start, domain, deadline);
  // Robots of a host govern its paths; hops on a sibling host (apex vs www)
  // are checked against the same rules.
  const allowed = (target: URL) => !robots.disallow.some((prefix) => pathOf(target).startsWith(prefix));
  if (!allowed(new URL("/", start))) return { ok: false, reason: "robots" };

  let home: Followed;
  try {
    home = await getFollowing(get, new URL(`${start.protocol}//${start.hostname}/`), domain, deadline, "text/html", allowed);
  } catch {
    return { ok: false, reason: "unreachable" };
  }

  if (home.kind === "blocked") return { ok: false, reason: "robots" };
  if (home.kind === "cross_host") return { ok: false, reason: "cross_host_redirect" };
  if (home.kind !== "response") return { ok: false, reason: "unreachable" };
  if (!isOk(home.status)) return { ok: false, reason: "bad_status" };

  const finalUrl = home.url;
  const finalHost = finalUrl.hostname;

  // The home page settled on another host (e.g. www): its own robots.txt governs from here on.
  if (finalHost !== robots.host && now() < deadline) {
    robots = await readRobots(get, finalUrl, domain, deadline);
  }
  if (!allowed(new URL("/", finalUrl)) || !allowed(finalUrl)) {
    return { ok: false, reason: "robots" };
  }

  const pages = [{ url: finalUrl.toString(), html: home.body }];

  for (const link of contactLinks(home.body, finalUrl.toString())) {
    if (now() >= deadline) break;

    let target: URL;
    try {
      target = new URL(link);
    } catch {
      continue;
    }
    if (!isSameDomainTarget(target, domain)) continue;

    try {
      const page = await getFollowing(get, target, domain, deadline, "text/html", allowed);
      if (page.kind !== "response" || !isOk(page.status)) continue;
      const pageUrl = page.url.toString();
      if (!pages.some((existing) => existing.url === pageUrl)) pages.push({ url: pageUrl, html: page.body });
    } catch {
      // A contact page that fails is skipped; the home page is enough to go on.
    }
  }

  return { ok: true, finalHost, pages };
}
