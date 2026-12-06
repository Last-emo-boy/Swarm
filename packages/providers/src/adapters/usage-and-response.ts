import { createHash } from "node:crypto";
import { MODEL_MAX_OUTPUT_TOKENS_DEFAULT, MODEL_MAX_OUTPUT_TOKENS_UPPER_LIMIT, type ProviderDefinition } from "@swarm/config";
import type { ToolResult, WebSearchAction } from "@swarm/protocol";
import type { GenerateTextInput, PromptCacheOptions, ProviderUsage, ResolvedModel, WebSearchLink } from "./types.js";
import { promptCachePolicy } from "./prompt-cache.js";

export function usageFromOpenAIResponse(response: unknown): ProviderUsage {
  const usage = isRecord(response) && isRecord(response.usage) ? response.usage : {};
  const promptTokens = numberField(usage, "prompt_tokens") ?? numberField(usage, "input_tokens");
  const completionTokens = numberField(usage, "completion_tokens") ?? numberField(usage, "output_tokens");
  const promptDetails = isRecord(usage.prompt_tokens_details)
    ? usage.prompt_tokens_details
    : isRecord(usage.input_tokens_details)
      ? usage.input_tokens_details
      : {};
  return {
    inputTokens: promptTokens,
    outputTokens: completionTokens,
    totalTokens: numberField(usage, "total_tokens") ?? sumDefined(promptTokens, completionTokens),
    cachedInputTokens: numberField(promptDetails, "cached_tokens") ?? numberField(usage, "prompt_cache_hit_tokens"),
    providerReportedMissInputTokens: numberField(usage, "prompt_cache_miss_tokens")
  };
}

export function usageFromAnthropic(response: { usage?: unknown }): ProviderUsage {
  const usage = isRecord(response.usage) ? response.usage : {};
  return {
    inputTokens: numberField(usage, "input_tokens"),
    outputTokens: numberField(usage, "output_tokens"),
    totalTokens: sumDefined(numberField(usage, "input_tokens"), numberField(usage, "output_tokens")),
    cachedInputTokens: numberField(usage, "cache_read_input_tokens"),
    cacheCreationInputTokens: numberField(usage, "cache_creation_input_tokens")
  };
}

export function usageFromGemini(response: { usageMetadata?: unknown }): ProviderUsage {
  const usage = isRecord(response.usageMetadata) ? response.usageMetadata : {};
  return {
    inputTokens: numberField(usage, "promptTokenCount"),
    outputTokens: numberField(usage, "candidatesTokenCount"),
    totalTokens: numberField(usage, "totalTokenCount"),
    cachedInputTokens: numberField(usage, "cachedContentTokenCount")
  };
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function sumDefined(...values: Array<number | undefined>): number | undefined {
  const defined = values.filter((value): value is number => typeof value === "number");
  return defined.length ? defined.reduce((sum, value) => sum + value, 0) : undefined;
}

export function stableHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hashToolSchemaFromText(value: string): string {
  const matches = value.match(/"tool_schemas"\s*:\s*(?:\{|\[)[\s\S]*?(?=\n\s*"available_agent_specs"|\n\s*"delegation_policy"|\n\s*"swarm_runtime_state"|\n\s*"live_user_messages"|$)/);
  return stableHash(matches?.[0] ?? "");
}

export function estimateTokens(value: string): number {
  return Math.ceil(value.length / 4);
}

export function geminiExplicitCacheMinTokens(model: string): number {
  return model.toLowerCase().includes("pro") ? 4096 : 1024;
}

export function geminiCacheTtlSeconds(options?: PromptCacheOptions): number {
  return promptCachePolicy({ options }).ttlSeconds;
}

export function geminiModelResource(model: string): string {
  return model.startsWith("models/") ? model : `models/${model}`;
}

export function isTruthyEnv(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true" || value?.toLowerCase() === "yes";
}

export function nonEmptyEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function boundedMaxOutputTokens(...candidates: Array<number | string | null | undefined>): number {
  for (const candidate of candidates) {
    const parsed = typeof candidate === "number" ? candidate : typeof candidate === "string" ? Number(candidate) : NaN;
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(Math.floor(parsed), MODEL_MAX_OUTPUT_TOKENS_UPPER_LIMIT);
    }
  }
  return MODEL_MAX_OUTPUT_TOKENS_DEFAULT;
}

export function defaultMaxOutputTokensForModel(model: string): number {
  const lower = model.toLowerCase();
  if (lower.includes("opus-4-6") || lower.includes("opus_4_6")) {
    return 64_000;
  }
  if (lower.includes("claude-3-opus") || lower.includes("claude-3-haiku")) {
    return 4_096;
  }
  if (
    lower.includes("claude-3-sonnet") ||
    lower.includes("3-5-sonnet") ||
    lower.includes("3-5-haiku")
  ) {
    return 8_192;
  }
  return MODEL_MAX_OUTPUT_TOKENS_DEFAULT;
}

export function webSearchSystemPrompt(action: WebSearchAction): string {
  const domainRule = action.allowed_domains?.length
    ? `Only include results from these domains when searching: ${action.allowed_domains.join(", ")}.`
    : action.blocked_domains?.length
      ? `Do not include results from these domains when searching: ${action.blocked_domains.join(", ")}.`
      : "No domain filter was requested.";
  return [
    "You are Swarm's provider-native web search tool.",
    "Search the web for current, factual information and return concise findings.",
    domainRule,
    "Always include a final Sources section with markdown links for every relevant source.",
    "Do not include prose outside the search answer and Sources section."
  ].join(" ");
}

export function makeServerWebSearchResult(
  action: WebSearchAction,
  resolved: ResolvedModel,
  protocol: ProviderDefinition["protocol"],
  text: string,
  links: WebSearchLink[],
  startedAt: number
): ToolResult {
  const trimmedText = text.trim();
  if (!trimmedText && links.length === 0) {
    throw new Error(`Provider "${resolved.providerId}" returned no web search content for "${action.query}".`);
  }
  const content = [
    `Web search results for "${action.query}" via ${resolved.providerId}/${resolved.model}`,
    trimmedText,
    "Sources:",
    ...links.map((link) => `- [${escapeMarkdownLinkText(link.title)}](${link.url})`),
    "",
    "REMINDER: Include relevant sources above in the final user response using markdown hyperlinks."
  ].filter((line) => line !== "").join("\n");
  return {
    action: "web.search",
    status: "success",
    summary: `web search returned ${links.length} source(s) using ${resolved.providerId}`,
    content,
    data: {
      query: action.query,
      provider: resolved.providerId,
      protocol,
      model: resolved.model,
      durationSeconds: (Date.now() - startedAt) / 1000,
      allowed_domains: action.allowed_domains ?? [],
      blocked_domains: action.blocked_domains ?? [],
      text: trimmedText,
      results: links
    }
  };
}

export function collectLinksFromUnknown(value: unknown, depth = 0): WebSearchLink[] {
  if (depth > 8) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectLinksFromUnknown(item, depth + 1));
  }
  if (!isRecord(value)) {
    return [];
  }

  const links: WebSearchLink[] = [];
  if (typeof value.url === "string" && isHttpUrl(value.url)) {
    const title = typeof value.title === "string"
      ? value.title
      : typeof value.page_title === "string"
        ? value.page_title
        : typeof value.name === "string"
          ? value.name
          : value.url;
    links.push({ title: title.trim() || value.url, url: value.url });
  }
  for (const nested of Object.values(value)) {
    links.push(...collectLinksFromUnknown(nested, depth + 1));
  }
  return links;
}

export function uniqueLinks(links: WebSearchLink[]): WebSearchLink[] {
  const seen = new Set<string>();
  const result: WebSearchLink[] = [];
  for (const link of links) {
    const key = link.url.replace(/#.*$/, "");
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push({
      title: link.title.replace(/\s+/g, " ").trim() || link.url,
      url: link.url
    });
  }
  return result.slice(0, 20);
}

export function requireText(text: string, resolved: ResolvedModel, diagnostics?: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    const suffix = diagnostics ? ` ${diagnostics}` : "";
    throw new Error(`Provider "${resolved.providerId}" returned an empty response for model "${resolved.model}".${suffix}`);
  }
  return trimmed;
}

export function authHeaders(provider: ProviderDefinition, apiKey: string): Record<string, string> {
  if (!apiKey || provider.auth === "none" || provider.auth === "query-key") {
    return {};
  }
  if (provider.auth === "x-api-key") {
    return { "x-api-key": apiKey };
  }
  return { authorization: `Bearer ${apiKey}` };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function escapeMarkdownLinkText(value: string): string {
  return value.replace(/[[\]]/g, "\\$&");
}

export function extractChatCompletionText(response: unknown): { text: string; diagnostics: string } {
  const choice = isRecord(response) && Array.isArray(response.choices) ? response.choices[0] : undefined;
  const message = isRecord(choice) && isRecord(choice.message) ? choice.message : {};
  const content = stringOrJoinedText(message.content);
  const reasoningContent = typeof message.reasoning_content === "string" ? message.reasoning_content : "";
  return {
    text: content,
    diagnostics: chatCompletionDiagnostics(choice, message, Boolean(reasoningContent.trim()))
  };
}

function stringOrJoinedText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (!Array.isArray(value)) {
    return "";
  }
  return value
    .map((part) => {
      if (typeof part === "string") {
        return part;
      }
      if (!isRecord(part)) {
        return "";
      }
      return typeof part.text === "string"
        ? part.text
        : typeof part.content === "string"
          ? part.content
          : "";
    })
    .filter(Boolean)
    .join("\n");
}

function chatCompletionDiagnostics(choice: unknown, message: Record<string, unknown>, hasReasoningContent: boolean): string {
  const finishReason = isRecord(choice) && typeof choice.finish_reason === "string" ? choice.finish_reason : "unknown";
  const messageKeys = Object.keys(message).sort().join(",") || "none";
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls.length : 0;
  const refusal = typeof message.refusal === "string" && message.refusal.trim() ? " refusal=true" : "";
  return `(finish_reason=${finishReason}; message_keys=${messageKeys}; tool_calls=${toolCalls}; reasoning_content=${hasReasoningContent ? "present" : "absent"};${refusal})`;
}

export function shouldRetryEmptyChatCompletion(resolved: ResolvedModel, input: GenerateTextInput, response: unknown): boolean {
  if (input.responseFormat !== "json_object" || resolved.providerId !== "deepseek") {
    return false;
  }
  const choice = isRecord(response) && Array.isArray(response.choices) ? response.choices[0] : undefined;
  const finishReason = isRecord(choice) && typeof choice.finish_reason === "string" ? choice.finish_reason : "";
  return finishReason === "stop" || finishReason === "length";
}

export function extractOutputText(response: unknown): string {
  const direct = response as { output_text?: unknown };
  if (typeof direct.output_text === "string") {
    return direct.output_text;
  }

  const output = (response as { output?: unknown }).output;
  if (!Array.isArray(output)) {
    return "";
  }

  const chunks: string[] = [];
  for (const item of output) {
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) {
      continue;
    }
    for (const part of content) {
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") {
        chunks.push(text);
      }
    }
  }
  return chunks.join("\n").trim();
}
