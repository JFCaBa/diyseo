// Prospect emails sent from the customer's own mailbox. Free of server-only
// imports so tests can load it; lib/prospects/smtp-transport.ts supplies the
// real DNS lookup and nodemailer transport.
//
// The SMTP host is customer-supplied, so this is an SSRF boundary: the host
// name must pass isVerifiableHost, every resolved address must be public, and
// the connection goes to a resolved IP (TLS still verifies the host name).
// Error messages are fixed strings: never the server reply, username or password.

import { en } from "@/lib/i18n/messages/en";
import { isVerifiableHost } from "@/lib/install-methods/site-host";
import { isPublicAddress } from "@/lib/net/safe-fetch";

export type SmtpSettings = {
  host: string;
  port: 465 | 587;
  username: string;
  password: string;
  fromName: string;
  fromAddress: string;
  replyTo?: string | null;
};

export type OutgoingMail = { to: string; subject: string; text: string; headers?: Record<string, string> };

/**
 * `rejected`: the email was certainly not sent (failure before the connection,
 * or a 5xx reply to MAIL FROM / RCPT TO). `unknown`: it may have been sent
 * (timeout, socket error, anything during or after DATA); never retry it.
 */
export type SmtpErrorCode = "invalid_host" | "blocked_address" | "auth" | "rejected" | "unknown";

const MESSAGES: Record<SmtpErrorCode, string> = {
  invalid_host: en.errors.smtpInvalidHost,
  blocked_address: en.errors.smtpBlockedAddress,
  auth: en.errors.smtpAuth,
  rejected: en.errors.smtpRejected,
  unknown: en.errors.smtpUnknown
};

export class SmtpSendError extends Error {
  readonly code: SmtpErrorCode;

  constructor(code: SmtpErrorCode) {
    super(MESSAGES[code]);
    this.name = "SmtpSendError";
    this.code = code;
  }
}

export type SmtpTransportOptions = {
  ip: string;
  servername: string;
  port: number;
  secure: boolean;
  auth: { user: string; pass: string };
};

export type SmtpDeps = {
  /** All addresses the host resolves to. */
  resolve: (host: string) => Promise<string[]>;
  transport: (opts: SmtpTransportOptions, message: object) => Promise<{ accepted: string[] }>;
};

const PRE_CONNECTION_CODES = new Set(["ENOTFOUND", "ECONNREFUSED"]);
const ENVELOPE_COMMANDS = new Set(["MAIL FROM", "RCPT TO"]);

/** Maps a nodemailer error to whether the email certainly was not sent. */
export function smtpErrorCode(err: unknown): SmtpErrorCode {
  if (!err || typeof err !== "object") return "unknown";
  const { code, command, responseCode } = err as { code?: unknown; command?: unknown; responseCode?: unknown };

  if (command === "CONN" || (typeof code === "string" && PRE_CONNECTION_CODES.has(code))) return "rejected";
  if (code === "EAUTH") return "auth";
  if (code === "EENVELOPE") return "rejected";
  if (typeof responseCode === "number" && responseCode >= 500 && typeof command === "string" && ENVELOPE_COMMANDS.has(command)) {
    return "rejected";
  }
  return "unknown";
}

export async function sendMail(settings: SmtpSettings, mail: OutgoingMail, deps: SmtpDeps): Promise<void> {
  const port: number = settings.port;
  if (port !== 465 && port !== 587) throw new SmtpSendError("invalid_host");

  const host = settings.host.trim().toLowerCase();
  if (!isVerifiableHost(host)) throw new SmtpSendError("invalid_host");

  let addresses: string[];
  try {
    addresses = await deps.resolve(host);
  } catch {
    // DNS failed: nothing was sent.
    throw new SmtpSendError("rejected");
  }
  if (addresses.length === 0) throw new SmtpSendError("rejected");
  if (!addresses.every((ip) => isPublicAddress(ip))) throw new SmtpSendError("blocked_address");

  const message: Record<string, unknown> = {
    from: { name: settings.fromName, address: settings.fromAddress },
    to: mail.to,
    subject: mail.subject,
    text: mail.text
  };
  if (settings.replyTo) message.replyTo = settings.replyTo;
  if (mail.headers) message.headers = mail.headers;

  try {
    await deps.transport(
      {
        ip: addresses[0],
        servername: host,
        port,
        secure: port === 465,
        auth: { user: settings.username, pass: settings.password }
      },
      message
    );
  } catch (err) {
    // No `cause`: the original error carries the server reply.
    throw new SmtpSendError(smtpErrorCode(err));
  }
}
