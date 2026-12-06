import type { LocalToolContext, ToolAction, ToolResult } from "@swarm/protocol";
import { recoverySuggestionForToolFailure } from "./shell-process-tools.js";

type WebSearchHit = {
  title: string;
  url: string;
  snippet?: string;
};

export async function webSearch(action: Extract<ToolAction, { type: "web.search" }>, context: LocalToolContext): Promise<ToolResult> {
  const query = action.query.trim();
  const allowedDomains = normalizeDomains(action.allowed_domains);
  const blockedDomains = normalizeDomains(action.blocked_domains);
  if (!query) {
    return { action: "web.search", status: "success", summary: "web search returned 0 results", data: { query, results: [] } };
  }
  if (allowedDomains.length && blockedDomains.length) {
    return {
      action: "web.search",
      status: "failed",
      summary: "web search cannot use allowed_domains and blocked_domains together",
      errors: ["Specify allowed_domains or blocked_domains, not both."],
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: true,
      recoverySuggestion: recoverySuggestionForToolFailure(action.type, "INVALID_INPUT", "allowed_domains and blocked_domains were both set"),
      data: { query, allowed_domains: allowedDomains, blocked_domains: blockedDomains }
    };
  }

  const startedAt = Date.now();
  let fallbackReason: string | undefined;
  if (context.serverWebSearch) {
    try {
      return await context.serverWebSearch({ ...action, query, allowed_domains: allowedDomains, blocked_domains: blockedDomains });
    } catch (error) {
      fallbackReason = error instanceof Error ? error.message : String(error);
    }
  }

  const fallbackErrors: string[] = [];
  const instant = await searchDuckDuckGoInstant(query).catch((error: unknown) => {
    fallbackErrors.push(error instanceof Error ? error.message : String(error));
    return { abstract: "", abstractUrl: "", hits: [] };
  });
  const htmlHits = instant.hits.length >= 5
    ? []
    : await searchDuckDuckGoHtml(query).catch((error: unknown) => {
        fallbackErrors.push(error instanceof Error ? error.message : String(error));
        return [];
      });
  const bingHits = instant.hits.length + htmlHits.length >= 5
    ? []
    : await searchBingHtml(query).catch((error: unknown) => {
        fallbackErrors.push(error instanceof Error ? error.message : String(error));
        return [];
      });
  const hits = filterSearchHits(dedupeSearchHits([...instant.hits, ...htmlHits, ...bingHits]), allowedDomains, blockedDomains).slice(0, 10);
  const durationSeconds = (Date.now() - startedAt) / 1000;
  if (!instant.abstract && hits.length === 0 && fallbackErrors.length) {
    return {
      action: "web.search",
      status: "failed",
      summary: "web search failed before returning results",
      errors: fallbackReason ? [fallbackReason, ...fallbackErrors] : fallbackErrors,
      errorCode: "NETWORK_ERROR",
      retryable: true,
      recoverable: true,
      recoverySuggestion: recoverySuggestionForToolFailure(action.type, "NETWORK_ERROR", fallbackErrors.join("\n")),
      data: {
        query,
        provider: "local-search-fallback",
        durationSeconds,
        fallbackReason,
        fallbackErrors,
        allowed_domains: allowedDomains,
        blocked_domains: blockedDomains
      }
    };
  }
  const content = formatWebSearchContent({
    query,
    abstract: instant.abstract,
    abstractUrl: instant.abstractUrl,
    hits,
    fallbackReason
  });

  return {
    action: "web.search",
    status: "success",
    summary: `web search returned ${hits.length + (instant.abstract ? 1 : 0)} result(s)${fallbackReason ? " using fallback" : ""}`,
    content,
    data: {
      query,
      provider: "local-search-fallback",
      durationSeconds,
      fallbackReason,
      fallbackErrors,
      allowed_domains: allowedDomains,
      blocked_domains: blockedDomains,
      abstract: instant.abstract,
      abstract_url: instant.abstractUrl,
      results: hits
    }
  };
}

async function searchDuckDuckGoInstant(query: string): Promise<{ abstract: string; abstractUrl: string; hits: WebSearchHit[] }> {
  const url = new URL("https://api.duckduckgo.com/");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("no_html", "1");
  url.searchParams.set("skip_disambig", "1");
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Web search failed with HTTP ${response.status}`);
  }
  const json = (await response.json()) as {
    AbstractText?: string;
    AbstractURL?: string;
    RelatedTopics?: Array<{ Text?: string; FirstURL?: string; Topics?: { Text?: string; FirstURL?: string }[] }>;
  };
  const related = flattenDuckDuckGoRelated(json.RelatedTopics ?? [])
    .filter((item) => item.Text || item.FirstURL)
    .map((item) => ({
      title: cleanHtml(item.Text ?? item.FirstURL ?? "Untitled"),
      url: item.FirstURL ?? "",
      snippet: item.Text ? cleanHtml(item.Text) : undefined
    }))
    .filter((item) => isHttpUrl(item.url));
  return {
    abstract: json.AbstractText ?? "",
    abstractUrl: json.AbstractURL ?? "",
    hits: related
  };
}

async function searchDuckDuckGoHtml(query: string): Promise<WebSearchHit[]> {
  const url = new URL("https://duckduckgo.com/html/");
  url.searchParams.set("q", query);
  const response = await fetch(url, {
    headers: {
      "user-agent": "SwarmCLI/0.1 web.search"
    }
  });
  if (!response.ok) {
    throw new Error(`DuckDuckGo HTML search failed with HTTP ${response.status}`);
  }
  const html = await response.text();
  const hits: WebSearchHit[] = [];
  const anchorPattern = /<a\b[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(anchorPattern)) {
    const url = decodeDuckDuckGoUrl(decodeHtmlEntity(match[1] ?? ""));
    if (!isHttpUrl(url)) {
      continue;
    }
    hits.push({
      title: cleanHtml(match[2] ?? url),
      url
    });
  }
  return hits;
}

async function searchBingHtml(query: string): Promise<WebSearchHit[]> {
  const url = new URL("https://www.bing.com/search");
  url.searchParams.set("q", query);
  const response = await fetch(url, {
    headers: {
      "accept-language": "en-US,en;q=0.9",
      "user-agent": "Mozilla/5.0 SwarmCLI/0.1 web.search"
    }
  });
  if (!response.ok) {
    throw new Error(`Bing HTML search failed with HTTP ${response.status}`);
  }
  const html = await response.text();
  const hits: WebSearchHit[] = [];
  const itemPattern = /<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  for (const item of html.matchAll(itemPattern)) {
    const block = item[1] ?? "";
    const titleMatch = block.match(/<h2\b[^>]*>\s*<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>/i);
    if (!titleMatch) {
      continue;
    }
    const resultUrl = decodeBingUrl(decodeHtmlEntity(titleMatch[1] ?? ""));
    if (!isHttpUrl(resultUrl)) {
      continue;
    }
    const snippetMatch = block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    hits.push({
      title: cleanHtml(titleMatch[2] ?? resultUrl),
      url: resultUrl,
      snippet: snippetMatch ? cleanHtml(snippetMatch[1] ?? "") : undefined
    });
  }
  return hits;
}

function flattenDuckDuckGoRelated(
  topics: Array<{ Text?: string; FirstURL?: string; Topics?: { Text?: string; FirstURL?: string }[] }>
): { Text?: string; FirstURL?: string }[] {
  return topics.flatMap((topic) => topic.Topics?.length ? flattenDuckDuckGoRelated(topic.Topics) : [topic]);
}

function filterSearchHits(hits: WebSearchHit[], allowedDomains: string[], blockedDomains: string[]): WebSearchHit[] {
  return hits.filter((hit) => {
    const host = urlHost(hit.url);
    if (!host) {
      return false;
    }
    if (allowedDomains.length && !allowedDomains.some((domain) => domainMatches(host, domain))) {
      return false;
    }
    return !blockedDomains.some((domain) => domainMatches(host, domain));
  });
}

function dedupeSearchHits(hits: WebSearchHit[]): WebSearchHit[] {
  const seen = new Set<string>();
  const result: WebSearchHit[] = [];
  for (const hit of hits) {
    const key = hit.url.replace(/#.*$/, "");
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(hit);
  }
  return result;
}

function formatWebSearchContent(input: {
  query: string;
  abstract: string;
  abstractUrl: string;
  hits: WebSearchHit[];
  fallbackReason?: string;
}): string {
  const lines = [`Web search results for "${input.query}"`];
  if (input.fallbackReason) {
    lines.push("", `Provider-native web search was unavailable; used local fallback. Reason: ${input.fallbackReason}`);
  }
  if (input.abstract) {
    lines.push("", input.abstract);
    if (input.abstractUrl) {
      lines.push(`Source: ${input.abstractUrl}`);
    }
  }
  if (input.hits.length) {
    lines.push("", "Results:");
    for (const hit of input.hits) {
      lines.push(`- ${hit.title}: ${hit.url}${hit.snippet ? `\n  ${hit.snippet}` : ""}`);
    }
  }
  lines.push("", "Sources:");
  if (input.abstractUrl) {
    lines.push(`- [Abstract](${input.abstractUrl})`);
  }
  for (const hit of input.hits) {
    lines.push(`- [${escapeMarkdownLinkText(hit.title)}](${hit.url})`);
  }
  lines.push("", "REMINDER: Include relevant sources above in the final user response using markdown hyperlinks.");
  return lines.join("\n").trim();
}

function normalizeDomains(value: string[] | undefined): string[] {
  if (!value?.length) {
    return [];
  }
  return [...new Set(value.map(normalizeDomain).filter(Boolean))];
}

function normalizeDomain(value: string): string {
  const trimmed = value.trim().replace(/^domain:/i, "");
  if (!trimmed) {
    return "";
  }
  try {
    const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withProtocol).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return trimmed.split("/")[0].toLowerCase().replace(/^www\./, "");
  }
}

function domainMatches(host: string, domain: string): boolean {
  const normalizedHost = host.toLowerCase().replace(/^www\./, "");
  return normalizedHost === domain || normalizedHost.endsWith(`.${domain}`);
}

function urlHost(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

function decodeDuckDuckGoUrl(value: string): string {
  try {
    const url = new URL(value, "https://duckduckgo.com");
    const uddg = url.searchParams.get("uddg");
    return uddg ? decodeURIComponent(uddg) : url.href;
  } catch {
    return value;
  }
}

function decodeBingUrl(value: string): string {
  try {
    const url = new URL(value, "https://www.bing.com");
    if (!/(\.|^)bing\.com$/i.test(url.hostname)) {
      return url.href;
    }
    const encoded = url.searchParams.get("u");
    if (!encoded) {
      return url.href;
    }
    if (/^https?:\/\//i.test(encoded)) {
      return decodeURIComponent(encoded);
    }
    const base64 = encoded.startsWith("a1") ? encoded.slice(2) : encoded;
    const decoded = Buffer.from(base64.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return /^https?:\/\//i.test(decoded) ? decoded : url.href;
  } catch {
    return value;
  }
}

function cleanHtml(value: string): string {
  return decodeHtmlEntity(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function decodeHtmlEntity(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function escapeMarkdownLinkText(value: string): string {
  return value.replace(/[[\]]/g, "\\$&");
}

export function webFetchHttpFailureMetadata(status: number, statusText: string): Pick<ToolResult, "errors" | "errorCode" | "retryable" | "recoverable" | "recoverySuggestion"> {
  const errorCode = `HTTP_${status}`;
  return {
    errors: [`HTTP ${status} ${statusText}`],
    errorCode,
    retryable: status >= 500 || status === 429,
    recoverable: true,
    recoverySuggestion: recoverySuggestionForToolFailure("web.fetch", errorCode, `${status} ${statusText}`)
  };
}

export async function webFetch(action: Extract<ToolAction, { type: "web.fetch" }>): Promise<ToolResult> {
  if (!action.url.trim()) {
    throw new Error("web.fetch requires url");
  }
  const timeoutMs = Math.max(1000, action.timeoutMs ?? 30_000);
  const maxBytes = Math.max(1024, action.maxBytes ?? 500_000);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetch(action.url, { signal: controller.signal, redirect: "follow" });
  } catch (error) {
    clearTimeout(timer);
    const reason = error instanceof Error ? error.message : String(error);
    const isTimeout = error instanceof Error && error.name === "AbortError";
    return {
      action: "web.fetch",
      status: "failed",
      summary: `web.fetch failed: ${isTimeout ? "timeout" : reason}`,
      errors: [reason],
      errorCode: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
      retryable: true,
      recoverable: true,
      recoverySuggestion: recoverySuggestionForToolFailure(action.type, isTimeout ? "TIMEOUT" : "NETWORK_ERROR", reason),
      metadata: {
        url: action.url,
        error: reason,
        timedOut: isTimeout
      }
    };
  } finally {
    clearTimeout(timer);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const isText = contentType.includes("text/") || contentType.includes("application/json") || contentType.includes("application/xml") || contentType.includes("application/javascript");

  if (!isText) {
    const status = response.ok ? "success" : "failed";
    const failure = response.ok ? undefined : webFetchHttpFailureMetadata(response.status, response.statusText);
    return {
      action: "web.fetch",
      status,
      summary: `fetched ${action.url} — ${response.status} ${contentType} (${response.headers.get("content-length") ?? "?"} bytes, non-text, body not returned)`,
      ...failure,
      data: {
        url: action.url,
        status: response.status,
        contentType,
        contentLength: response.headers.get("content-length")
      }
    };
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const truncated = buffer.length > maxBytes;
  const content = truncated ? buffer.subarray(0, maxBytes).toString("utf8") : buffer.toString("utf8");

  return {
    action: "web.fetch",
    status: response.ok ? "success" : "failed",
    summary: `fetched ${action.url} — ${response.status} ${contentType}, ${buffer.length} bytes${truncated ? " (truncated)" : ""}`,
    content: action.prompt ? webFetchPromptedContent(content, action.prompt, action.url) : content,
    ...(response.ok ? undefined : webFetchHttpFailureMetadata(response.status, response.statusText)),
    data: {
      url: action.url,
      finalUrl: response.url !== action.url ? response.url : undefined,
      status: response.status,
      contentType,
      bytes: buffer.length,
      prompt: action.prompt,
      truncated
    }
  };
}

function webFetchPromptedContent(content: string, prompt: string, url: string): string {
  return [
    `URL: ${url}`,
    `Prompt: ${prompt}`,
    "",
    "Fetched content:",
    content
  ].join("\n");
}
