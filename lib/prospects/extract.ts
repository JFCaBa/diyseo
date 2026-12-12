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

function deobfuscate(html: string): string {
  return html
    .replace(/&#0*64;|&#x0*40;|&commat;|%40/gi, "@")
    .replace(/&#0*46;|&#x0*2e;|&period;/gi, ".")
    .replace(/\s*[\[(]\s*(?:at|arroba)\s*[\])]\s*/gi, "@")
    .replace(/\s*[\[(]\s*(?:dot|punto)\s*[\])]\s*/gi, ".")
    .replace(
      /([a-z0-9._%+-]+)\s+at\s+([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})(?![a-z0-9-])/gi,
      "$1@$2",
    );
}

export function extractEmails(html: string, candidateDomain: string): FoundEmail[] {
  const target = candidateDomain.trim().toLowerCase();
  const text = deobfuscate(html ?? "");
  const re = /([a-z0-9._%+-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
  const seen = new Set<string>();
  const out: FoundEmail[] = [];
  for (const m of text.matchAll(re)) {
    const local = m[1].toLowerCase().replace(/^[._%+-]+/, "");
    const domain = m[2].toLowerCase();
    if (!local || local.length > 64) continue;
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

export function pageText(html: string, maxChars = 6000): string {
  return (html ?? "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39);/gi, (e) => ENTITIES[e.toLowerCase()] ?? e)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}
