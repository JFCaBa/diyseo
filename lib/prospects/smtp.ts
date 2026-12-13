// Prospect emails sent from the customer's own mailbox. Free of server-only
// imports so tests can load it; lib/prospects/smtp-transport.ts supplies the
// real DNS lookup and nodemailer transport.
//
// The SMTP host is customer-supplied, so this is an SSRF boundary: the host
// name must pass isVerifiableHost, every resolved address must be public, and
// the connection goes to a resolved IP (TLS still verifies the host name).
// Error messages are fixed strings: never the server reply, username or password.

import { Readable } from "node:stream";

import { en } from "@/lib/i18n/messages/en";
import { isVerifiableHost } from "@/lib/net/host";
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

export type OutgoingMail = { to: string; subject: string; text: string; headers?: Record<string, string>; messageId?: string };

/**
 * `rejected`: the email was certainly not sent (any failure before the message
 * body started: DNS, connect, TLS/STARTTLS, greeting, a refused MAIL FROM /
 * RCPT TO / DATA). `unknown`: it may have been sent (any failure once the body
 * started, including timeouts, resets and a missing final reply); never retry it.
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
  /** Rejects with an `SmtpTransportFailure` saying how far the session got. */
  transport: (opts: SmtpTransportOptions, message: object) => Promise<{ accepted: string[] }>;
};

/**
 * How far an SMTP session got when it failed, tracked by our own session
 * driver (never inferred from nodemailer's `err.command`, which tags post-DATA
 * timeouts and resets as "CONN"). `body` starts when the first byte of the
 * message body is handed to the connection.
 */
export type SmtpPhase = "pre-body" | "body";

/** What a transport rejects with: the phase plus the SMTP code, never the server text. */
export class SmtpTransportFailure extends Error {
  readonly phase: SmtpPhase;
  readonly code?: string;
  readonly responseCode?: number;

  constructor(phase: SmtpPhase, code?: string, responseCode?: number) {
    super("SMTP transport failure");
    this.name = "SmtpTransportFailure";
    this.phase = phase;
    this.code = code;
    this.responseCode = responseCode;
  }
}

/** Maps a transport failure to whether the email certainly was not sent. */
export function smtpErrorCode(err: unknown): SmtpErrorCode {
  if (!err || typeof err !== "object") return "unknown";
  const { phase, code } = err as { phase?: unknown; code?: unknown };
  if (phase !== "pre-body" && phase !== "body") return "unknown";
  if (code === "EAUTH") return "auth";
  return phase === "pre-body" ? "rejected" : "unknown";
}

/** Fixed EHLO name, so the server never learns the machine's host name. */
export const SMTP_EHLO_NAME = "diyseo.online";

/** Options for nodemailer's SMTPConnection: connect to the vetted IP, verify TLS against the host name. */
export function smtpConnectionOptions({ ip, servername, port, secure }: SmtpTransportOptions) {
  return {
    host: ip,
    port,
    secure,
    servername,
    name: SMTP_EHLO_NAME,
    tls: { servername },
    requireTLS: port === 587,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    logger: false,
    debug: false
  };
}

/** The part of nodemailer's SMTPConnection the session driver uses. */
export type SmtpConnectionLike = {
  on(event: "error", listener: (err: unknown) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  connect(callback: () => void): void;
  login(auth: { user: string; pass: string }, callback: (err?: unknown) => void): void;
  send(
    envelope: { from: string; to: string[] },
    message: Readable,
    callback: (err: unknown, info?: { accepted?: unknown[] }) => void
  ): void;
  quit(): void;
  close(): void;
};

function failureFrom(phase: SmtpPhase, err: unknown): SmtpTransportFailure {
  const { code, responseCode } = (err && typeof err === "object" ? err : {}) as { code?: unknown; responseCode?: unknown };
  return new SmtpTransportFailure(
    phase,
    typeof code === "string" ? code : undefined,
    typeof responseCode === "number" ? responseCode : undefined
  );
}

/**
 * Drives connect (greeting, EHLO, STARTTLS) → login → MAIL FROM/RCPT TO/DATA
 * → body on an SMTPConnection and records the phase itself. The body is a
 * stream that flips the phase to "body" the moment the connection first reads
 * from it: nodemailer pipes it only after DATA was accepted (on a refused
 * envelope it pipes it to a sink only after reporting the error, and stream
 * reads start on a later tick), so no body byte can reach the socket while
 * the phase still says "pre-body".
 */
export function runSmtpSession(
  conn: SmtpConnectionLike,
  auth: { user: string; pass: string },
  envelope: { from: string; to: string[] },
  raw: Buffer
): Promise<{ accepted: string[] }> {
  return new Promise((resolve, reject) => {
    let phase: SmtpPhase = "pre-body";
    let settled = false;

    const fail = (err?: unknown) => {
      if (settled) return;
      settled = true;
      reject(failureFrom(phase, err));
      conn.close();
    };

    // Socket errors, timeouts and unexpected closes arrive here, not in the
    // send callback; an "end" before success means the session died.
    conn.on("error", fail);
    conn.on("end", () => fail());

    const body = new Readable({
      read() {
        phase = "body";
        this.push(raw);
        this.push(null);
      }
    });

    conn.connect(() => {
      conn.login(auth, (loginErr) => {
        if (loginErr) return fail(loginErr);
        conn.send(envelope, body, (sendErr, info) => {
          if (sendErr) return fail(sendErr);
          if (settled) return;
          settled = true;
          resolve({ accepted: (info?.accepted ?? []).map(String) });
          conn.quit();
        });
      });
    });
  });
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
  if (mail.messageId) message.messageId = mail.messageId;

  let result: { accepted: string[] };
  try {
    result = await deps.transport(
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
    // No `cause`: the original error may carry the server reply.
    throw new SmtpSendError(smtpErrorCode(err));
  }
  if (result.accepted.length === 0) throw new SmtpSendError("rejected");
}
