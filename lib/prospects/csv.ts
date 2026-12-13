import type { PrismaClient } from "@prisma/client";

import { registrableDomain } from "@/lib/prospects/domain";
import { newUnsubscribeToken } from "@/lib/prospects/rules";

export type CsvProspectRow = { website: string; name?: string };

const NAME_MAX = 120;

/** RFC 4180 records: quoted fields may hold the separator, newlines and doubled quotes. */
function records(text: string, separator: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === separator) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      out.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    out.push(row);
  }
  return out;
}

/** `;` when the header line (outside quotes) has more semicolons than commas, else `,`. */
function detectSeparator(text: string): string {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && ch === ",") commas++;
    else if (!quoted && ch === ";") semicolons++;
  }
  return semicolons > commas ? ";" : ",";
}

/** An http(s) URL with a registrable domain, scheme added when missing; null otherwise. */
function normalizeWebsite(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  let url: URL;
  try {
    url = new URL(hasScheme ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!registrableDomain(url.hostname)) return null;
  return url.href;
}

const isBlank = (record: string[]) => record.every((cell) => cell.trim() === "");

/**
 * Parses the customer's own list: a header row with a `website` column (any case) and an optional `name`
 * column, separated by `,` or `;`. Rows whose website is missing or not a usable http(s) site count as errors.
 */
export function parseProspectCsv(text: string): { rows: CsvProspectRow[]; errors: number } {
  const clean = text.replace(/^\uFEFF/, "");
  const all = records(clean, detectSeparator(clean)).filter((record) => !isBlank(record));
  if (all.length === 0) return { rows: [], errors: 0 };

  const header = all[0].map((cell) => cell.trim().toLowerCase());
  const data = all.slice(1);
  const websiteAt = header.indexOf("website");
  const nameAt = header.indexOf("name");
  if (websiteAt < 0) return { rows: [], errors: data.length };

  const rows: CsvProspectRow[] = [];
  let errors = 0;
  for (const record of data) {
    const website = normalizeWebsite(record[websiteAt] ?? "");
    if (!website) {
      errors++;
      continue;
    }
    const name = nameAt >= 0 ? (record[nameAt] ?? "").trim() : "";
    rows.push(name ? { website, name } : { website });
  }
  return { rows, errors };
}

/**
 * Inserts imported rows as QUEUED CSV prospects of the site, for the worker to process. A domain the site
 * already has (in any status), or that appears twice in the file, is skipped. No fetching, no AI.
 */
export async function queueCsvRows(
  siteId: string,
  workspaceId: string,
  rows: CsvProspectRow[],
  db: Pick<PrismaClient, "prospect">
): Promise<{ queued: number; skipped: number }> {
  const byDomain = new Map<string, CsvProspectRow>();
  for (const row of rows) {
    const domain = registrableDomain(row.website);
    if (domain && !byDomain.has(domain)) byDomain.set(domain, row);
  }
  if (byDomain.size === 0) return { queued: 0, skipped: rows.length };

  const existing = await db.prospect.findMany({
    where: { siteProjectId: siteId, domain: { in: [...byDomain.keys()] } },
    select: { domain: true }
  });
  for (const { domain } of existing) byDomain.delete(domain);

  // skipDuplicates covers a row created for the same domain since the read above.
  const { count } = await db.prospect.createMany({
    data: [...byDomain].map(([domain, row]) => ({
      workspaceId,
      siteProjectId: siteId,
      domain,
      websiteUrl: row.website,
      name: row.name?.trim().slice(0, NAME_MAX) || domain,
      source: "CSV" as const,
      status: "QUEUED" as const,
      unsubscribeToken: newUnsubscribeToken()
    })),
    skipDuplicates: true
  });
  return { queued: count, skipped: rows.length - count };
}
