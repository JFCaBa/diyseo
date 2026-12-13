import { ProviderHttpError } from "@/lib/provider-error";
import {
  getSearchCountryLabel,
  getSearchLanguageLabel,
  normalizeSearchCountry,
  normalizeSearchLanguage
} from "@/lib/search-locale";

type SerperOrganicResult = {
  link?: string;
  position?: number;
};

type SerperSearchResponse = {
  organic?: SerperOrganicResult[];
};

export type LiveSerpCheckResult = {
  checkedAt: string;
  checkedDomain: string;
  countryCode: string;
  countryLabel: string;
  deepCheckEnabled: boolean;
  keyword: string;
  languageCode: string;
  languageLabel: string;
  pageNumber: number | null;
  position: number | null;
  rankingUrl: string | null;
  topDomains: string[];
};

function normalizeHost(value: string) {
  return value.toLowerCase().replace(/^www\./, "");
}

function getDomainHost(domain: string) {
  try {
    return normalizeHost(new URL(domain).hostname);
  } catch {
    return normalizeHost(domain.replace(/^https?:\/\//, "").split("/")[0] ?? "");
  }
}

function getResultHost(link: string) {
  try {
    return normalizeHost(new URL(link).hostname);
  } catch {
    return null;
  }
}

function matchesDomain(checkedHost: string, resultHost: string) {
  return resultHost === checkedHost || resultHost.endsWith(`.${checkedHost}`);
}

/** `timeoutMs`: aborts the request after this long (15 s by default); `null` waits as long as fetch does. */
export type SerperDeps = { fetch?: typeof fetch; apiKey?: string; timeoutMs?: number | null };

const SERPER_TIMEOUT_MS = 15_000;

export async function serperPost(
  endpoint: "search" | "places",
  body: Record<string, unknown>,
  deps: SerperDeps = {}
): Promise<unknown> {
  const apiKey = (deps.apiKey ?? process.env.SERPER_API_KEY)?.trim();

  if (!apiKey) {
    throw new Error("SERPER_API_KEY is not configured.");
  }

  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs === undefined ? SERPER_TIMEOUT_MS : deps.timeoutMs;
  const response = await doFetch(`https://google.serper.dev/${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-KEY": apiKey
    },
    body: JSON.stringify(body),
    cache: "no-store",
    ...(timeoutMs === null ? {} : { signal: AbortSignal.timeout(timeoutMs) })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new ProviderHttpError("serperSearch", response.status, errorText, `Serper search failed: ${response.status} ${errorText}`);
  }

  return response.json();
}

export async function runLiveSerpCheck(
  keyword: string,
  siteDomain: string,
  country: string,
  language: string,
  deepCheckEnabled = false
) {
  const apiKey = process.env.SERPER_API_KEY?.trim();

  if (!apiKey) {
    throw new Error("SERPER_API_KEY is not configured.");
  }

  const normalizedKeyword = keyword.trim();

  if (!normalizedKeyword) {
    return null;
  }

  const checkedHost = getDomainHost(siteDomain);

  if (!checkedHost) {
    throw new Error("The site domain is not valid for SERP matching.");
  }

  const normalizedCountry = normalizeSearchCountry(country);
  const normalizedLanguage = normalizeSearchLanguage(language);
  const maxPages = deepCheckEnabled ? 5 : 1;
  let matchedResult: SerperOrganicResult | null = null;
  let matchedPageNumber: number | null = null;
  let firstPageDomains: string[] = [];

  for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
    const requestBody = {
      q: normalizedKeyword,
      gl: normalizedCountry,
      hl: normalizedLanguage,
      num: 10,
      page: pageNumber
    } satisfies Record<string, unknown>;

    // The live SERP check keeps its original behaviour: no timeout of its own.
    const payload = (await serperPost("search", requestBody, { timeoutMs: null })) as SerperSearchResponse;
    const organic = (payload.organic ?? []).slice(0, 10);

    if (pageNumber === 1) {
      firstPageDomains = organic
        .map((result) => {
          if (!result.link) {
            return null;
          }

          return getResultHost(result.link);
        })
        .filter((value): value is string => Boolean(value));
    }

    matchedResult =
      organic.find((result) => {
        const link = result.link;

        if (!link) {
          return false;
        }

        const resultHost = getResultHost(link);
        return resultHost ? matchesDomain(checkedHost, resultHost) : false;
      }) ?? null;

    if (matchedResult) {
      matchedPageNumber = pageNumber;
      break;
    }

    if (organic.length < 10) {
      break;
    }
  }

  return {
    keyword: normalizedKeyword,
    checkedDomain: checkedHost,
    countryCode: normalizedCountry,
    countryLabel: getSearchCountryLabel(normalizedCountry),
    deepCheckEnabled,
    languageCode: normalizedLanguage,
    languageLabel: getSearchLanguageLabel(normalizedLanguage),
    position: matchedResult?.position ?? null,
    pageNumber: matchedPageNumber,
    rankingUrl: matchedResult?.link ?? null,
    topDomains: firstPageDomains,
    checkedAt: new Date().toISOString()
  } satisfies LiveSerpCheckResult;
}
