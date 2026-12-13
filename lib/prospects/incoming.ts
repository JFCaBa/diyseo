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

export function summarizeHeaders(item: RawHeaderItem): HeaderSummary {
  const headers = parseHeaderBlock(item.rawHeaders);
  const fromAddress = item.from ? item.from.trim().toLowerCase() || null : null;
  const references = parseMessageIdList([headers.get("in-reply-to") ?? "", headers.get("references") ?? ""]);
  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  const reportBounce =
    contentType.includes("multipart/report") && /report-type\s*=\s*"?delivery-status/.test(contentType);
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

const STATUS_LINE = /^\s*Status:\s*([245])\.\d{1,3}\.\d{1,3}/im;
const FINAL_RECIPIENT = /^\s*Final-Recipient:\s*[^;\n]*;\s*<?([^\s<>]+)>?/im;

export async function parseBounce(source: Buffer): Promise<BounceInfo | null> {
  if (source.length === 0) return null;
  try {
    const parsed = await simpleParser(source);
    const text = parsed.text ?? "";
    const fromAddr = parsed.from?.value?.[0]?.address?.toLowerCase() ?? "";
    const local = fromAddr.split("@")[0];
    const isDaemon = local === "mailer-daemon" || local === "postmaster";

    const originalIds: string[] = [];
    for (const att of parsed.attachments ?? []) {
      const type = att.contentType.toLowerCase();
      if (type !== "message/rfc822" && type !== "text/rfc822-headers") continue;
      const headers = parseHeaderBlock(att.content);
      originalIds.push(
        ...parseMessageIdList([
          headers.get("message-id") ?? "",
          headers.get("in-reply-to") ?? "",
          headers.get("references") ?? "",
        ]),
      );
    }

    let permanent: boolean | null = null;
    const status = text.match(STATUS_LINE);
    if (status) {
      permanent = status[1] === "5";
    } else if (isDaemon) {
      permanent = /\b5\.\d{1,3}\.\d{1,3}\b/.test(text) ? true : null;
    }
    if (permanent === null) return null;

    const ids = originalIds.length > 0 ? originalIds : isDaemon || status ? parseMessageIdList(text.match(/<[^<>\s]+@[^<>\s]+>/g) ?? []) : [];
    return {
      permanent,
      originalMessageIds: [...new Set(ids)],
      finalRecipient: text.match(FINAL_RECIPIENT)?.[1]?.toLowerCase() ?? null,
    };
  } catch {
    return null;
  }
}
