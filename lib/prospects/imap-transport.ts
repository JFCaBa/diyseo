import "server-only";

import dns from "node:dns";

import { ImapFlow, type FetchMessageObject, type FetchQueryObject } from "imapflow";

import { IMAP_HEADER_FIELDS, type ImapDeps, type MailboxReader, type RawHeaderItem } from "@/lib/prospects/imap";

/** Every address the IMAP host resolves to (openInbox requires all of them to be public). */
export const resolveImapHost: ImapDeps["resolve"] = async (host) => {
  const results = await dns.promises.lookup(host, { all: true });
  return results.map((result) => result.address);
};

const HEADER_QUERY: FetchQueryObject = { uid: true, internalDate: true, envelope: true, headers: [...IMAP_HEADER_FIELDS] };

function headerItem(msg: FetchMessageObject): RawHeaderItem {
  return {
    uid: msg.uid,
    internalDate: msg.internalDate ? new Date(msg.internalDate) : new Date(0),
    from: msg.envelope?.from?.[0]?.address ?? null,
    rawHeaders: msg.headers ?? Buffer.alloc(0)
  };
}

/**
 * Connects to the already vetted IP over direct TLS on 993. `servername` (top
 * level and in `tls`) makes Node send it as SNI and verify the certificate
 * against the host name, not the IP; certificate checks keep Node's defaults
 * (rejectUnauthorized stays true). INBOX is opened read-only (EXAMINE) and
 * ImapFlow fetches bodies and headers with BODY.PEEK, so nothing is marked as
 * read, moved or deleted. Errors are passed through raw: openInbox maps them
 * to fixed codes and never shows them.
 */
export const connectImap: ImapDeps["connect"] = async ({ ip, servername, port, auth }) => {
  const client = new ImapFlow({
    host: ip,
    port,
    secure: true,
    servername,
    tls: { servername },
    auth,
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000
  });
  // Without a listener an "error" event (socket reset, timeout) would crash the process.
  client.on("error", () => {});

  let uidValidity: string;
  let uidNext: number;
  try {
    await client.connect();
    const mailbox = await client.mailboxOpen("INBOX", { readOnly: true });
    uidValidity = String(mailbox.uidValidity);
    uidNext = mailbox.uidNext;
  } catch (err) {
    client.close();
    throw err;
  }

  const fetchHeaders = async (uids: number[]): Promise<RawHeaderItem[]> => {
    if (uids.length === 0) return [];
    const items: RawHeaderItem[] = [];
    for await (const msg of client.fetch(uids.join(","), HEADER_QUERY, { uid: true })) items.push(headerItem(msg));
    return items.sort((a, b) => a.uid - b.uid);
  };

  const firstUids = (found: number[] | false | undefined, limit: number, after = 0) =>
    (found || [])
      .filter((uid) => uid > after)
      .sort((a, b) => a - b)
      .slice(0, Math.max(0, limit));

  const reader: MailboxReader = {
    uidValidity,
    uidNext,
    // "n:*" also matches the newest message when n is past it, hence the filter on uid.
    headersAfterUid: async (uid, limit) => fetchHeaders(firstUids(await client.search({ uid: `${uid + 1}:*` }, { uid: true }), limit, uid)),
    headersSince: async (since, limit) => fetchHeaders(firstUids(await client.search({ since }, { uid: true }), limit)),
    source: async (uid, maxBytes) => {
      const msg = await client.fetchOne(String(uid), { source: { start: 0, maxLength: maxBytes } }, { uid: true });
      // Gone meanwhile (expunged by the user's mail app): nothing to read.
      if (!msg || !msg.source) return Buffer.alloc(0);
      return msg.source.length > maxBytes ? msg.source.subarray(0, maxBytes) : msg.source;
    },
    close: async () => {
      try {
        await client.logout();
      } catch {
        client.close();
      }
    }
  };
  return reader;
};

export const imapDeps: ImapDeps = { resolve: resolveImapHost, connect: connectImap };
