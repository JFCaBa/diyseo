import "server-only";

import dns from "node:dns";

import type Mail from "nodemailer/lib/mailer";
import MailComposer from "nodemailer/lib/mail-composer";
import SMTPConnection from "nodemailer/lib/smtp-connection";

import { SmtpTransportFailure, runSmtpSession, smtpConnectionOptions, type SmtpConnectionLike, type SmtpDeps } from "@/lib/prospects/smtp";

/** Every address the SMTP host resolves to (sendMail requires all of them to be public). */
export const resolveSmtpHost: SmtpDeps["resolve"] = async (host) => {
  const results = await dns.promises.lookup(host, { all: true });
  return results.map((result) => result.address);
};

/**
 * Builds the raw message, then drives one SMTP session on the already vetted
 * IP (TLS still verifies the certificate against the host name; port 587 must
 * upgrade with STARTTLS). Rejects with an SmtpTransportFailure carrying the
 * phase the session reached.
 */
export const smtpTransport: SmtpDeps["transport"] = async (opts, message) => {
  let raw: Buffer;
  let envelope: { from: string; to: string[] };
  try {
    const node = new MailComposer(message as Mail.Options).compile();
    const built = node.getEnvelope();
    envelope = { from: built.from || "", to: built.to };
    raw = await node.build();
  } catch (err) {
    // Composing happens before any connection: nothing was sent.
    throw new SmtpTransportFailure("pre-body", (err as { code?: string } | null)?.code);
  }

  const conn = new SMTPConnection(smtpConnectionOptions(opts)) as unknown as SmtpConnectionLike;
  return runSmtpSession(conn, opts.auth, envelope, raw);
};

export const smtpDeps: SmtpDeps = { resolve: resolveSmtpHost, transport: smtpTransport };
