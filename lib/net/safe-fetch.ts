import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

import { isVerifiableHost } from "@/lib/install-methods/site-host";

/**
 * Outbound HTTP(S) to hosts the server does not control (proxy verification,
 * prospect page visits). Callers validate the host name first
 * (`isVerifiableHost`); this module is the second SSRF layer: every connection
 * resolves through a lookup that refuses any non-public address.
 */

const MAX_BODY_BYTES = 1_000_000;

function ipv4ToInt(ip: string) {
  return ip.split(".").reduce((acc, part) => acc * 256 + Number(part), 0);
}

const BLOCKED_V4: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3]
];

function isBlockedV4(ip: string) {
  const value = ipv4ToInt(ip);

  return BLOCKED_V4.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    const start = Math.floor(ipv4ToInt(base) / size) * size;
    return value >= start && value < start + size;
  });
}

/** True only for a globally routable unicast address. Everything else is refused. */
export function isPublicAddress(ip: string): boolean {
  const version = net.isIP(ip);

  if (version === 4) {
    return !isBlockedV4(ip);
  }

  if (version === 6) {
    const lower = ip.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);

    if (mapped) {
      return !isBlockedV4(mapped[1]);
    }

    if (lower === "::" || lower === "::1" || lower.startsWith("::ffff:")) {
      return false;
    }

    const firstGroup = parseInt(lower.split(":")[0] || "0", 16);

    // fc00::/7 unique local, fe80::/10 link local, ff00::/8 multicast, 2001:db8::/32 docs
    if ((firstGroup & 0xfe00) === 0xfc00 || (firstGroup & 0xffc0) === 0xfe80 || (firstGroup & 0xff00) === 0xff00) {
      return false;
    }

    if (lower.startsWith("2001:db8:") || lower.startsWith("2001:0db8:")) {
      return false;
    }

    // Only 2000::/3 is global unicast today.
    return (firstGroup & 0xe000) === 0x2000;
  }

  return false;
}

export type FetchOnceOptions = {
  /** Defaults to https (port 443); http uses port 80. */
  protocol?: "https" | "http";
  accept?: string;
  userAgent?: string;
};

export type FetchOnceResult = { status: number; location: string | null; body: string };

/** One GET, no redirects followed, body capped at 1 MB, all before an absolute deadline (ms epoch). */
export function fetchOnce(host: string, path: string, deadline: number, opts: FetchOnceOptions = {}): Promise<FetchOnceResult> {
  return new Promise((resolve, reject) => {
    // Node skips the custom lookup for IP literals, so refuse them (and any
    // other unverifiable host name) here even when the caller checked first.
    if (net.isIP(host) !== 0 || !isVerifiableHost(host)) {
      reject(new Error("invalid host"));
      return;
    }

    const remaining = deadline - Date.now();

    if (remaining <= 0) {
      reject(new Error("timeout"));
      return;
    }

    const transport = opts.protocol === "http" ? http : https;
    const request = transport.request(
      {
        host,
        port: opts.protocol === "http" ? 80 : 443,
        path,
        method: "GET",
        headers: { "user-agent": opts.userAgent ?? "DIYSEO-Verify/1.0", accept: opts.accept ?? "text/html" },
        // Validated at connect time, so a DNS answer that changes between a
        // pre-check and the connection cannot reach a private address.
        lookup: (hostname, options, callback) => {
          dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
            const list = Array.isArray(addresses) ? addresses : [];

            if (error || list.length === 0) {
              callback(error ?? new Error("no address"), "", 4);
              return;
            }

            if (!list.every((entry) => isPublicAddress(entry.address))) {
              callback(new Error("blocked address"), "", 4);
              return;
            }

            if (options.all) {
              (callback as unknown as (e: null, a: typeof list) => void)(null, list);
              return;
            }

            callback(null, list[0].address, list[0].family);
          });
        }
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;

        response.on("data", (chunk: Buffer) => {
          size += chunk.length;

          if (size > MAX_BODY_BYTES) {
            request.destroy(new Error("too large"));
            return;
          }

          chunks.push(chunk);
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            location: typeof response.headers.location === "string" ? response.headers.location : null,
            body: Buffer.concat(chunks).toString("utf8")
          })
        );
        response.on("error", reject);
      }
    );

    // One absolute deadline for DNS + connect + body, not an idle timeout.
    const timer = setTimeout(() => request.destroy(new Error("timeout")), remaining);

    request.on("close", () => clearTimeout(timer));
    request.on("error", reject);
    request.end();
  });
}
