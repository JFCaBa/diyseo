// Parsing of messages read from the site's mailbox: header summaries, replies and bounces.
// Never log a body, subject or address from here.
import { simpleParser } from "mailparser";
import type { RawHeaderItem } from "./imap";
import { CLASSIFY_TEXT_MAX, isAutoReply, parseMessageIdList, replyBodyText } from "./reply-rules";

export type HeaderSummary = {
  uid: number;
  arrivedAt: Date;
  fromAddress: string | null;
  references: string[];
  autoReply: boolean;
  maybeBounce: boolean;
};

export type BounceInfo = {
  permanent: boolean;
  originalMessageIds: string[];
  finalRecipient: string | null;
  recipients: string[];
};

/** RFC 5322 header block into a map of lowercased names; folded lines are unfolded, repeats joined. */
export function parseHeaderBlock(raw: Buffer | string): Map<string, string> {
  const text = (typeof raw === "string" ? raw : raw.toString("utf8")).replace(/\r\n?/g, "\n");
  const headerPart = text.split("\n\n")[0];
  const unfolded = headerPart.replace(/\n[ \t]+/g, " ");
  const map = new Map<string, string>();
  for (const line of unfolded.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!name || /\s/.test(name)) continue;
    const value = line.slice(colon + 1).trim();
    const prev = map.get(name);
    map.set(name, prev === undefined ? value : `${prev} ${value}`);
  }
  return map;
}

/** `delivery-status`, or `global-delivery-status` for an SMTPUTF8 DSN (RFC 6533). */
const REPORT_TYPE = /report-type\s*=\s*"?(?:global-)?delivery-status/i;
const STATUS_PART_TYPES = ["message/delivery-status", "message/global-delivery-status"];
const ORIGINAL_PART_TYPES = ["message/rfc822", "text/rfc822-headers", "message/global", "message/global-headers"];

export function summarizeHeaders(item: RawHeaderItem): HeaderSummary {
  const headers = parseHeaderBlock(item.rawHeaders);
  const fromAddress = item.from ? item.from.trim().toLowerCase() || null : null;
  const references = parseMessageIdList([headers.get("in-reply-to") ?? "", headers.get("references") ?? ""]);
  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  const reportBounce =
    contentType.includes("multipart/report") && REPORT_TYPE.test(contentType);
  const local = fromAddress?.split("@")[0] ?? "";
  return {
    uid: item.uid,
    arrivedAt: item.internalDate,
    fromAddress,
    references,
    autoReply: isAutoReply(headers),
    maybeBounce: reportBounce || local === "mailer-daemon" || local === "postmaster",
  };
}

export async function parseReply(source: Buffer): Promise<{ subject: string; text: string }> {
  if (source.length === 0) return { subject: "", text: "" };
  try {
    const parsed = await simpleParser(source);
    const text = replyBodyText(parsed.text ?? "").slice(0, CLASSIFY_TEXT_MAX);
    return { subject: parsed.subject ?? "", text };
  } catch {
    return { subject: "", text: "" };
  }
}

const STATUS_LINE = /^\s*Status:\s*([0-9])\.\d{1,3}\.\d{1,3}/im;
const RECIPIENT_LINE = /^\s*(?:Final|Original)-Recipient:\s*(?:[^;\n]*;)?\s*<?([^\s<>;]+)>?/gim;
const EMAIL = /[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/** The body of the message/(global-)delivery-status part of a multipart/report, read from the raw source. */
function deliveryStatusPart(source: Buffer, contentType: string): string | null {
  const boundary = contentType.match(/boundary\s*=\s*(?:"([^"]+)"|([^\s;]+))/i);
  const b = boundary?.[1] ?? boundary?.[2];
  if (!b) return null;
  const text = source.toString("utf8").replace(/\r\n?/g, "\n");
  for (const part of text.split(`--${b}`)) {
    const sep = part.indexOf("\n\n");
    if (sep < 0) continue;
    const headers = parseHeaderBlock(part.slice(0, sep).replace(/^\n/, ""));
    const type = (headers.get("content-type") ?? "").toLowerCase();
    if (STATUS_PART_TYPES.some((t) => type.startsWith(t))) {
      return part.slice(sep + 2);
    }
  }
  return null;
}

function recipientsOf(block: string): string[] {
  return [...new Set([...block.matchAll(RECIPIENT_LINE)].map((m) => m[1].toLowerCase()))];
}

export async function parseBounce(source: Buffer): Promise<BounceInfo | null> {
  if (source.length === 0) return null;
  try {
    const parsed = await simpleParser(source);
    const text = parsed.text ?? "";
    const rawType = parseHeaderBlock(source.subarray(0, 8192)).get("content-type") ?? "";
    const isReport = /multipart\/report/i.test(rawType) && REPORT_TYPE.test(rawType);
    const local = (parsed.from?.value?.[0]?.address?.toLowerCase() ?? "").split("@")[0];
    const isDaemon = local === "mailer-daemon" || local === "postmaster";

    let statusClass: string | null = null;
    let recipients: string[] = [];
    let ids: string[] = [];

    if (isReport) {
      const dsn = deliveryStatusPart(source, rawType);
      if (!dsn) return null;
      statusClass = dsn.match(STATUS_LINE)?.[1] ?? null;
      recipients = recipientsOf(dsn);
      for (const att of parsed.attachments ?? []) {
        const type = att.contentType.toLowerCase();
        if (!ORIGINAL_PART_TYPES.includes(type)) continue;
        ids.push(...parseMessageIdList(parseHeaderBlock(att.content).get("message-id") ?? ""));
      }
    } else if (isDaemon) {
      statusClass = /\b5\.\d{1,3}\.\d{1,3}\b/.test(text) ? "5" : null;
      recipients = [...new Set((text.match(EMAIL) ?? []).map((a) => a.toLowerCase()))];
      ids = parseMessageIdList(text.match(/<[^<>\s]+@[^<>\s]+>/g) ?? []);
    } else {
      return null;
    }

    if (statusClass !== "4" && statusClass !== "5") return null;
    return {
      permanent: statusClass === "5",
      originalMessageIds: [...new Set(ids)],
      finalRecipient: recipients[0] ?? null,
      recipients,
    };
  } catch {
    return null;
  }
}
