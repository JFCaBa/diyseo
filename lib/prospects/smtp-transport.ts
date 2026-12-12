import "server-only";

import dns from "node:dns";

import nodemailer from "nodemailer";

import type { SmtpDeps } from "@/lib/prospects/smtp";

/** Every address the SMTP host resolves to (sendMail requires all of them to be public). */
export const resolveSmtpHost: SmtpDeps["resolve"] = async (host) => {
  const results = await dns.promises.lookup(host, { all: true });
  return results.map((result) => result.address);
};

/**
 * Connects to the already vetted IP; TLS still verifies the certificate against
 * the host name (`servername`). Port 587 must upgrade with STARTTLS.
 */
export const smtpTransport: SmtpDeps["transport"] = async ({ ip, servername, port, secure, auth }, message) => {
  const transport = nodemailer.createTransport({
    host: ip,
    port,
    secure,
    auth,
    tls: { servername },
    requireTLS: port === 587,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000
  });
  try {
    const info = await transport.sendMail(message);
    return { accepted: info.accepted.map((entry) => (typeof entry === "string" ? entry : entry.address)) };
  } finally {
    transport.close();
  }
};

export const smtpDeps: SmtpDeps = { resolve: resolveSmtpHost, transport: smtpTransport };
