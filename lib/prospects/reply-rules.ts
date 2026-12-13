// Pure rules for reading replies and bounces from the site's mailbox.

export const REPLY_WINDOW_DAYS = 60;
export const FIRST_READ_MAX_DAYS = 60;
export const MAX_MESSAGES_PER_CALL = 200;
export const BODY_MAX_BYTES = 65536;
export const SNIPPET_MAX = 300;
export const CLASSIFY_TEXT_MAX = 2000;
export const CLASSIFY_DAILY_LIMIT = 100;
export const CLASSIFY_MAX_ATTEMPTS = 3;
export const SNIPPET_RETENTION_DAYS = 180;
export const IMAP_LEASE_MS = 5 * 60_000;
export const REPLIES_RUN_DEADLINE_MS = 90_000;
export const REPLIES_MIN_GAP_MS = 10 * 60_000;
/** One AI classification call made from the read run; a slower call counts as failed. */
export const CLASSIFY_CALL_TIMEOUT_MS = 20_000;

export function newMessageId(fromAddress: string, id: string): string {
  const at = fromAddress.lastIndexOf("@");
  const domain = at >= 0 ? fromAddress.slice(at + 1).trim().toLowerCase() : "";
  if (!domain) throw new Error("From address has no domain");
  return `<${id}@${domain}>`;
}

export function parseMessageIdList(value: string | string[] | null | undefined): string[] {
  if (!value) return [];
  const text = Array.isArray(value) ? value.join(" ") : value;
  const found = text.match(/<[^<>\s]+>/g) ?? [];
  return [...new Set(found.map((s) => s.toLowerCase()))];
}

export function isAutoReply(headers: Map<string, string>): boolean {
  const auto = headers.get("auto-submitted");
  if (auto !== undefined && auto.trim().toLowerCase() !== "no") return true;
  if (headers.has("x-autoreply") || headers.has("x-autorespond")) return true;
  const precedence = headers.get("precedence")?.trim().toLowerCase();
  return precedence === "auto_reply" || precedence === "bulk" || precedence === "junk";
}

const QUOTE_HEADER = [
  /^\s*On\b.*\bwrote:\s*$/i,
  /^\s*El\b.*\bescribi[óo]:\s*$/i,
  /^\s*Em\b.*\bescreveu:\s*$/i,
  /^\s*Le\b.*\ba écrit\s?:\s*$/i,
  /^\s*-{3,}\s*Original Message\s*-{3,}\s*$/i,
];
const FROM_LINE = /^\s*(De|From)\s?:\s/i;
const SENT_LINE = /^\s*(Sent|Enviad[oa]( el| em)?|Envoy[ée]|Date|Fecha|Data)\s?:/i;
// First line of a quote header that wraps; the next line ends with the verb.
const WRAP_START = /^\s*(On|El|Em|Le)\b/i;
const WRAP_END = /(wrote|escribi[óo]|escreveu|a écrit)\s?:\s*$/i;

export function replyBodyText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (QUOTE_HEADER.some((r) => r.test(line))) {
      end = i;
      break;
    }
    if (WRAP_START.test(line) && i + 1 < lines.length && WRAP_END.test(lines[i + 1])) {
      end = i;
      break;
    }
    if (FROM_LINE.test(line) && lines.slice(i + 1, i + 5).some((l) => SENT_LINE.test(l))) {
      end = i;
      break;
    }
  }
  const kept: string[] = [];
  for (const line of lines.slice(0, end)) {
    if (/^--\s?$/.test(line)) break;
    if (line.startsWith(">")) continue;
    kept.push(line);
  }
  return kept.join("\n").trim();
}

export function snippetOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= SNIPPET_MAX) return flat;
  const cut = flat.slice(0, SNIPPET_MAX);
  const space = cut.lastIndexOf(" ");
  return (space > SNIPPET_MAX / 2 ? cut.slice(0, space) : cut).trimEnd();
}
