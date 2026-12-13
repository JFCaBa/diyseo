// Reading the customer's own mailbox (replies to prospect emails) over IMAP,
// read-only. Free of server-only imports so tests can load it;
// lib/prospects/imap-transport.ts supplies the real DNS lookup and ImapFlow.
//
// The IMAP host is customer-supplied, so this is an SSRF boundary, with the
// same defences as sendMail (lib/prospects/smtp.ts): the host name must pass
// isVerifiableHost, every resolved address must be public, and the connection
// goes to a resolved IP (TLS still verifies the certificate against the host
// name). Only port 993 with direct TLS. Error messages are fixed strings:
// never the server reply, username or password.

import { en } from "@/lib/i18n/messages/en";
import { isVerifiableHost } from "@/lib/net/host";
import { isPublicAddress } from "@/lib/net/safe-fetch";

export const IMAP_PORT = 993;

export type ImapSettings = { host: string; port: 993; username: string; password: string };

export type ImapErrorCode = "invalid_host" | "blocked_address" | "auth" | "failed";

const MESSAGES: Record<ImapErrorCode, string> = {
  invalid_host: en.errors.imapInvalidHost,
  blocked_address: en.errors.imapBlockedAddress,
  auth: en.errors.imapAuth,
  failed: en.errors.imapFailed
};

export class ImapConnectError extends Error {
  readonly code: ImapErrorCode;

  constructor(code: ImapErrorCode) {
    super(MESSAGES[code]);
    this.name = "ImapConnectError";
    this.code = code;
  }
}

/** One message's headers as fetched (BODY.PEEK, so nothing is marked as read). */
export type RawHeaderItem = { uid: number; internalDate: Date; from: string | null; rawHeaders: Buffer };

/** The only headers ever fetched in the header pass. */
export const IMAP_HEADER_FIELDS = [
  "auto-submitted",
  "x-autoreply",
  "x-autorespond",
  "precedence",
  "content-type",
  "in-reply-to",
  "references",
  "message-id"
] as const;

/** INBOX opened read-only. Header lists are sorted by UID ascending and cut to `limit`. */
export type MailboxReader = {
  uidValidity: string;
  uidNext: number;
  headersAfterUid(uid: number, limit: number): Promise<RawHeaderItem[]>;
  headersSince(since: Date, limit: number): Promise<RawHeaderItem[]>;
  source(uid: number, maxBytes: number): Promise<Buffer>;
  close(): Promise<void>;
};

export type ImapConnectOptions = {
  ip: string;
  servername: string;
  port: 993;
  auth: { user: string; pass: string };
};

export type ImapDeps = {
  /** All addresses the host resolves to. */
  resolve: (host: string) => Promise<string[]>;
  /** Connects to the vetted IP and opens INBOX read-only. */
  connect: (opts: ImapConnectOptions) => Promise<MailboxReader>;
};

/** Maps a connect error to a fixed code: only an authentication failure is told apart. */
export function imapErrorCode(err: unknown): ImapErrorCode {
  if (err && typeof err === "object" && (err as { authenticationFailed?: unknown }).authenticationFailed === true) return "auth";
  return "failed";
}

/** Runs a reader call, replacing any error (which may carry server text) with the fixed `failed` one. */
async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch {
    // No `cause`: the original error may carry the server reply.
    throw new ImapConnectError("failed");
  }
}

export async function openInbox(settings: ImapSettings, deps: ImapDeps): Promise<MailboxReader> {
  const port: number = settings.port;
  if (port !== IMAP_PORT) throw new ImapConnectError("invalid_host");

  const host = settings.host.trim().toLowerCase();
  if (!isVerifiableHost(host)) throw new ImapConnectError("invalid_host");

  let addresses: string[];
  try {
    addresses = await deps.resolve(host);
  } catch {
    throw new ImapConnectError("failed");
  }
  if (addresses.length === 0) throw new ImapConnectError("failed");
  if (!addresses.every((ip) => isPublicAddress(ip))) throw new ImapConnectError("blocked_address");

  let reader: MailboxReader;
  try {
    reader = await deps.connect({
      ip: addresses[0],
      servername: host,
      port: IMAP_PORT,
      auth: { user: settings.username, pass: settings.password }
    });
  } catch (err) {
    // No `cause`: the original error may carry the server reply.
    throw new ImapConnectError(imapErrorCode(err));
  }

  return {
    uidValidity: reader.uidValidity,
    uidNext: reader.uidNext,
    headersAfterUid: (uid, limit) => guarded(() => reader.headersAfterUid(uid, limit)),
    headersSince: (since, limit) => guarded(() => reader.headersSince(since, limit)),
    source: (uid, maxBytes) => guarded(() => reader.source(uid, maxBytes)),
    close: async () => {
      try {
        await reader.close();
      } catch {
        // Closing is best effort.
      }
    }
  };
}

/** The connection fields that decide which mailbox is read and with which credentials. */
export type ImapCredentialFields = {
  host: string;
  username: string;
  passwordEncrypted: string;
  imapHost: string | null;
  imapUsername: string | null;
  imapPasswordEncrypted: string | null;
};

/** The IMAP values in effect: an unset IMAP field inherits the SMTP one. */
export function effectiveImap(fields: ImapCredentialFields) {
  return {
    host: fields.imapHost ?? fields.host,
    username: fields.imapUsername ?? fields.username,
    passwordEncrypted: fields.imapPasswordEncrypted ?? fields.passwordEncrypted
  };
}

/**
 * Whether a save changes the mailbox that is read or how it is read (effective
 * host, username or password, inherited SMTP values included). A new password
 * is a new ciphertext, so re-entering it always counts. When true, the saved
 * verification and read position are no longer valid.
 */
export function imapSettingsChanged(existing: ImapCredentialFields | null, next: ImapCredentialFields): boolean {
  if (!existing) return true;
  const before = effectiveImap(existing);
  const after = effectiveImap(next);
  return before.host !== after.host || before.username !== after.username || before.passwordEncrypted !== after.passwordEncrypted;
}
