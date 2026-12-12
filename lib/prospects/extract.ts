import { isFreeProvider, registrableDomain } from "./domain";
import { isRoleLocalPart, normalizeLocalPart } from "./roles";

export type FoundEmail = {
  email: string;
  local: string;
  domain: string;
  kind: "own-domain-role" | "free-provider-role" | "free-provider-other";
};

const FILE_TLDS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "ico", "bmp", "css", "js", "woff", "woff2",
]);

const AT = "\uE000";
const DOT = "\uE001";
const LOCAL_CHAR = /[a-z0-9._%+-]/;
const MAX_LOCAL = 64;
const MAX_DOMAIN = 255;

/**
 * Turns the published obfuscations into plain "@" and ".". Every regex here is
 * bounded or anchored on a literal, so untrusted input cannot make it quadratic.
 * Plain prose ("contact at ejemplo.es") is NOT turned into an address: the
 * " at " form needs a [dot]/(dot)/(punto) marker in the domain.
 */
function deobfuscate(html: string): string {
  return html
    .replace(/[\uE000\uE001]/g, " ")
    .replace(/&#0*64;|&#x0*40;|&commat;|%40/gi, "@")
    .replace(/&#0*46;|&#x0*2e;|&period;/gi, ".")
    .replace(/[\[(]\s*(?:at|arroba)\s*[\])]/gi, AT)
    .replace(/[\[(]\s*(?:dot|punto)\s*[\])]/gi, DOT)
    .replace(/\s{2,}/g, " ")
    .replace(/ ?\uE001 ?/g, DOT)
    .replace(
      /([a-z0-9._%+-]{1,64}) at ((?:[a-z0-9-]{1,63}[.\uE001]){0,4}[a-z0-9-]{1,63})/gi,
      (whole, local: string, domain: string) => (domain.includes(DOT) ? `${local}${AT}${domain}` : whole),
    )
    .replace(/ ?\uE000 ?/g, "@")
    .replace(/ ?\uE001 ?/g, ".");
}

export function extractEmails(html: string, candidateDomain: string): FoundEmail[] {
  const target = candidateDomain.trim().toLowerCase();
  const text = deobfuscate(html ?? "").toLowerCase();
  const seen = new Set<string>();
  const out: FoundEmail[] = [];
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    let start = at;
    while (start > 0 && at - start <= MAX_LOCAL && LOCAL_CHAR.test(text[start - 1])) start--;
    if (at - start > MAX_LOCAL) continue;
    const local = text.slice(start, at).replace(/^[._%+-]+/, "");
    if (!local) continue;
    const dm = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+/.exec(text.slice(at + 1, at + 1 + MAX_DOMAIN));
    if (!dm) continue;
    const domain = dm[0];
    const tld = domain.slice(domain.lastIndexOf(".") + 1);
    if (FILE_TLDS.has(tld) || tld.length < 2) continue;
    const email = `${local}@${domain}`;
    if (seen.has(email)) continue;
    const role = isRoleLocalPart(local);
    let kind: FoundEmail["kind"];
    if (isFreeProvider(domain)) {
      kind = role ? "free-provider-role" : "free-provider-other";
    } else if (registrableDomain(domain) === target) {
      if (!role) continue;
      kind = "own-domain-role";
    } else {
      continue;
    }
    seen.add(email);
    out.push({ email, local, domain, kind });
  }
  return out;
}

const KIND_RANK: Record<FoundEmail["kind"], number> = {
  "own-domain-role": 0,
  "free-provider-role": 1,
  "free-provider-other": 2,
};

function roleRank(local: string): number {
  const n = normalizeLocalPart(local);
  if (n.startsWith("info")) return 0;
  if (n.startsWith("contact")) return 1;
  if (n === "hola" || n === "hello") return 2;
  if (n === "soporte" || n === "support") return 4;
  return 3;
}

export function selectBestEmail(emails: FoundEmail[]): FoundEmail | null {
  const seen = new Set<string>();
  const unique: FoundEmail[] = [];
  for (const e of emails) {
    if (seen.has(e.email)) continue;
    seen.add(e.email);
    unique.push(e);
  }
  let best: FoundEmail | null = null;
  let bestKey: [number, number] | null = null;
  for (const e of unique) {
    const key: [number, number] = [KIND_RANK[e.kind], roleRank(e.local)];
    if (!bestKey || key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
      best = e;
      bestKey = key;
    }
  }
  return best;
}

const PREFERRED_PATHS = ["/contacto", "/contact", "/aviso-legal", "/legal", "/impressum", "/mentions-legales"];

function stripWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

export function contactLinks(html: string, baseUrl: string): string[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const baseHost = stripWww(base.hostname);
  const preferred: { rank: number; url: string }[] = [];
  const byText: string[] = [];
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of (html ?? "").matchAll(re)) {
    const href = (m[1] ?? m[2] ?? "").trim();
    if (!href || /^(mailto|tel|javascript):/i.test(href)) continue;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if ((u.protocol !== "http:" && u.protocol !== "https:") || stripWww(u.hostname) !== baseHost) continue;
    u.hash = "";
    const url = u.toString();
    const path = u.pathname.toLowerCase().replace(/\/+$/, "");
    const rank = PREFERRED_PATHS.findIndex((p) => path === p || path.startsWith(`${p}/`));
    if (rank >= 0) preferred.push({ rank, url });
    else if (/contact|contacto|contato/i.test(m[3].replace(/<[^>]*>/g, " "))) byText.push(url);
  }
  preferred.sort((a, b) => a.rank - b.rank);
  const result: string[] = [];
  for (const url of [...preferred.map((p) => p.url), ...byText]) {
    if (!result.includes(url)) result.push(url);
    if (result.length === 3) break;
  }
  return result;
}

const ENTITIES: Record<string, string> = {
  "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'",
};

const RAW_TEXT_TAGS = new Set(["script", "style", "noscript", "svg", "template"]);

function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/** Single linear pass: no regex backtracking over untrusted markup. */
export function pageText(html: string, maxChars = 6000): string {
  const src = html ?? "";
  const lower = asciiLower(src);
  let out = "";
  let pos = 0;
  while (pos < src.length) {
    const lt = src.indexOf("<", pos);
    if (lt === -1) {
      out += src.slice(pos);
      break;
    }
    out += src.slice(pos, lt);
    if (lower.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      if (end === -1) break;
      pos = end + 3;
      out += " ";
      continue;
    }
    const gt = src.indexOf(">", lt + 1);
    if (gt === -1) {
      out += src.slice(lt);
      break;
    }
    let n = lt + 1;
    while (n < src.length && n - lt <= 10 && /[a-z]/.test(lower[n])) n++;
    const name = lower.slice(lt + 1, n);
    pos = gt + 1;
    out += " ";
    if (RAW_TEXT_TAGS.has(name) && !/[a-z0-9]/.test(lower[n] ?? " ")) {
      const close = lower.indexOf(`</${name}`, pos);
      if (close === -1) break;
      const closeGt = src.indexOf(">", close);
      if (closeGt === -1) break;
      pos = closeGt + 1;
    }
  }
  return out
    .replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39);/gi, (e) => ENTITIES[e.toLowerCase()] ?? e)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}
