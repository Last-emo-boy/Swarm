import OpenAI from "openai";
import type { SwarmSettings } from "@swarm/config";
import { type GenerateTextInput, MAX_CACHE_DIAGNOSTIC_SOURCES, type NormalizedPromptBlock, type PreparedPrompt, PROMPT_CACHE_SECTIONS, promptCacheDiagnostics, type PromptCacheDiagnostics, type PromptCacheDiagnosticState, type PromptCacheMissReason, type PromptCacheOptions, promptCachePolicies, type PromptCachePolicy, type PromptCacheSection, type PromptInput, type ProviderCacheStats, type ProviderUsage, type ProviderUsageContext, type ResolvedModel } from "./types.js";
import { boundedMaxOutputTokens, defaultMaxOutputTokensForModel, estimateTokens, geminiExplicitCacheMinTokens, hashToolSchemaFromText, isTruthyEnv, stableHash, sumDefined } from "./usage-and-response.js";

export function maxOutputTokensForResolvedModel(resolved: ResolvedModel, settings: SwarmSettings, requestMaxOutputTokens?: number): number {
  return boundedMaxOutputTokens(
    requestMaxOutputTokens,
    process.env.SWARM_MAX_OUTPUT_TOKENS,
    settings.models.maxOutputTokens,
    defaultMaxOutputTokensForModel(resolved.model)
  );
}

export function preparePrompt(input: GenerateTextInput): PreparedPrompt {
  const arranged = arrangePromptBlocksForStablePrefix(
    normalizePromptBlocks(input.system, "system"),
    normalizePromptBlocks(input.user, "task")
  );
  const systemBlocks = arranged.systemBlocks;
  const userBlocks = arranged.userBlocks;
  const systemText = joinPromptBlocks(systemBlocks);
  const userText = joinPromptBlocks(userBlocks);
  const cacheableSystemText = joinPromptBlocks(systemBlocks.filter((block) => block.cache));
  const cacheableUserText = joinPromptBlocks(userBlocks.filter((block) => block.cache));
  const cacheablePrefixText = [cacheableSystemText, cacheableUserText].filter(Boolean).join("\n\n");
  const lastCacheableUserIndex = lastCacheableIndex(userBlocks);
  const dynamicUserText = lastCacheableUserIndex >= 0
    ? joinPromptBlocks(userBlocks.slice(lastCacheableUserIndex + 1))
    : userText;
  const explicitKey = input.cache?.key?.trim();
  const cacheKey = explicitKey || (cacheablePrefixText ? `swarm:${stableHash(cacheablePrefixText).slice(0, 24)}` : "");
  const toolSchemaHash = hashToolSchemaFromText(cacheableUserText || userText);
  const requestPrefixText = requestPrefixBeforeDynamic(systemBlocks, userBlocks, arranged.firstDynamicBlockIndex);
  const allBlocks = [...systemBlocks, ...userBlocks];
  return {
    systemBlocks,
    userBlocks,
    systemText,
    userText,
    cacheableSystemText,
    cacheableUserText,
    cacheablePrefixText,
    dynamicUserText,
    cacheKey,
    explicitCacheKey: explicitKey ?? "",
    diagnostics: {
      systemHash: stableHash(systemText),
      userHash: stableHash(userText),
      cacheablePrefixHash: stableHash(cacheablePrefixText),
      cacheableSystemHash: stableHash(cacheableSystemText),
      cacheableUserHash: stableHash(cacheableUserText),
      toolSchemaHash,
      dynamicUserHash: stableHash(dynamicUserText),
      requestPrefixHash1024: prefixHashForEstimatedTokens(requestPrefixText, 1024),
      requestPrefixHash4096: prefixHashForEstimatedTokens(requestPrefixText, 4096),
      firstDynamicBlockIndex: arranged.firstDynamicBlockIndex,
      sectionHashes: promptSectionHashes(allBlocks),
      cacheableSectionHashes: promptSectionHashes(allBlocks.filter((block) => block.cache))
    }
  };
}

function arrangePromptBlocksForStablePrefix(
  systemBlocks: NormalizedPromptBlock[],
  userBlocks: NormalizedPromptBlock[]
): { systemBlocks: NormalizedPromptBlock[]; userBlocks: NormalizedPromptBlock[]; firstDynamicBlockIndex: number | null } {
  const hasCacheableBlocks = [...systemBlocks, ...userBlocks].some((block) => block.cache);
  if (!hasCacheableBlocks) {
    return {
      systemBlocks,
      userBlocks,
      firstDynamicBlockIndex: firstDynamicBlockIndex(systemBlocks, userBlocks)
    };
  }

  const cacheableSystemBlocks = systemBlocks.filter((block) => block.cache);
  const dynamicSystemText = joinPromptBlocks(systemBlocks.filter((block) => !block.cache));
  const dynamicSystemBlocks: NormalizedPromptBlock[] = dynamicSystemText
    ? [{
        text: [
          "Additional non-cacheable system context:",
          dynamicSystemText
        ].join("\n"),
        cache: false,
        section: "context"
      }]
    : [];
  const arrangedSystemBlocks = cacheableSystemBlocks;
  const arrangedUserBlocks = [
    ...userBlocks.filter((block) => block.cache),
    ...dynamicSystemBlocks,
    ...userBlocks.filter((block) => !block.cache)
  ];
  return {
    systemBlocks: arrangedSystemBlocks,
    userBlocks: arrangedUserBlocks,
    firstDynamicBlockIndex: firstDynamicBlockIndex(arrangedSystemBlocks, arrangedUserBlocks)
  };
}

function normalizePromptBlocks(input: PromptInput, defaultSection: PromptCacheSection): NormalizedPromptBlock[] {
  if (typeof input === "string") {
    return input.trim() ? [{ text: input.trim(), cache: false, section: defaultSection }] : [];
  }
  return input
    .map((block) => ({
      text: block.text.trim(),
      cache: block.cache === true,
      section: block.section ?? defaultSection
    }))
    .filter((block) => block.text.length > 0);
}

function joinPromptBlocks(blocks: NormalizedPromptBlock[]): string {
  return blocks.map((block) => block.text).filter(Boolean).join("\n\n");
}

export function firstDynamicBlockIndex(systemBlocks: NormalizedPromptBlock[], userBlocks: NormalizedPromptBlock[]): number | null {
  const index = [...systemBlocks, ...userBlocks].findIndex((block) => !block.cache);
  return index >= 0 ? index : null;
}

function requestPrefixBeforeDynamic(
  systemBlocks: NormalizedPromptBlock[],
  userBlocks: NormalizedPromptBlock[],
  firstDynamicIndex: number | null
): string {
  const blocks = [...systemBlocks, ...userBlocks];
  return joinPromptBlocks(firstDynamicIndex === null ? blocks : blocks.slice(0, firstDynamicIndex));
}

function prefixHashForEstimatedTokens(text: string, tokens: number): string {
  return stableHash(text.slice(0, tokens * 4));
}

function promptSectionHashes(blocks: NormalizedPromptBlock[]): Partial<Record<PromptCacheSection, string>> {
  const hashes: Partial<Record<PromptCacheSection, string>> = {};
  for (const section of PROMPT_CACHE_SECTIONS) {
    const text = joinPromptBlocks(blocks.filter((block) => block.section === section));
    if (text) {
      hashes[section] = stableHash(text);
    }
  }
  return hashes;
}

function lastCacheableIndex(blocks: NormalizedPromptBlock[]): number {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (blocks[index]?.cache) {
      return index;
    }
  }
  return -1;
}

export function anthropicSystem(prompt: PreparedPrompt, enableCache: boolean, options?: PromptCacheOptions): string | Array<Record<string, unknown>> {
  const markerIndex = lastCacheableIndex(prompt.userBlocks) >= 0 ? -1 : lastCacheableIndex(prompt.systemBlocks);
  if (!enableCache || (markerIndex < 0 && !prompt.systemBlocks.some((block) => block.cache))) {
    return prompt.systemText;
  }
  return prompt.systemBlocks.map((block, index) => ({
    type: "text",
    text: block.text,
    ...(enableCache && index === markerIndex ? { cache_control: anthropicCacheControl(options) } : {})
  }));
}

export function anthropicContentBlocks(blocks: NormalizedPromptBlock[], enableCache: boolean, options?: PromptCacheOptions): Array<Record<string, unknown>> {
  const markerIndex = lastCacheableIndex(blocks);
  return blocks.map((block, index) => ({
    type: "text",
    text: block.text,
    ...(enableCache && index === markerIndex ? { cache_control: anthropicCacheControl(options) } : {})
  }));
}

function anthropicCacheControl(options?: PromptCacheOptions): Record<string, unknown> {
  return {
    type: "ephemeral",
    ...(promptCachePolicy({ options }).anthropicTtl === "1h" ? { ttl: "1h" } : {})
  };
}

function anthropicCacheTtl(options?: PromptCacheOptions): "5m" | "1h" {
  return promptCachePolicy({ options }).anthropicTtl;
}

function rawAnthropicCacheTtl(): "5m" | "1h" {
  return process.env.SWARM_PROMPT_CACHE_TTL === "1h" ? "1h" : "5m";
}

export function openAIPromptCacheParams(
  resolved: ResolvedModel,
  prompt: PreparedPrompt,
  options?: PromptCacheOptions
): Record<string, unknown> {
  if (!promptCacheEnabled() || options?.enabled === false || !isOfficialOpenAIProvider(resolved) || !prompt.cacheKey) {
    return {};
  }
  const retention = promptCachePolicy({ prompt, options }).retention;
  return {
    prompt_cache_key: prompt.cacheKey,
    ...(retention === "24h" ? { prompt_cache_retention: "24h" } : {})
  };
}

export function chatCompletionResponseFormatParams(
  resolved: ResolvedModel,
  input: GenerateTextInput
): Record<string, unknown> {
  if (input.responseFormat !== "json_object") {
    return {};
  }
  if (resolved.providerId === "deepseek") {
    return { response_format: { type: "json_object" } };
  }
  return { response_format: { type: "json_object" } };
}

export async function createChatCompletionWithResponseFormatFallback(
  client: OpenAI,
  requestBody: Record<string, unknown>,
  responseFormatParams: Record<string, unknown>
): Promise<unknown> {
  try {
    return await client.chat.completions.create(requestBody as never);
  } catch (error) {
    if (Object.keys(responseFormatParams).length === 0 || !isUnsupportedResponseFormatError(error)) {
      throw error;
    }
    const fallbackBody = { ...requestBody };
    delete fallbackBody.response_format;
    return client.chat.completions.create(fallbackBody as never);
  }
}

function isUnsupportedResponseFormatError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /response[_ ]format|response_format|json_object/i.test(message) &&
    /unsupported|unknown|invalid|not supported|unrecognized|extra fields not permitted/i.test(message);
}

function openAIPromptCacheRetention(options?: PromptCacheOptions): "in_memory" | "24h" {
  return promptCachePolicy({ options }).retention;
}

function rawOpenAIPromptCacheRetention(): "in_memory" | "24h" {
  return process.env.SWARM_PROMPT_CACHE_RETENTION === "24h" ? "24h" : "in_memory";
}

export function promptCachePolicy(input: { prompt?: PreparedPrompt; options?: PromptCacheOptions }): PromptCachePolicy {
  const scope = input.options?.key?.trim() || input.prompt?.cacheKey || "default";
  const existing = promptCachePolicies.get(scope);
  if (existing) {
    return existing;
  }
  const envTtl = Number(process.env.SWARM_GEMINI_CACHE_TTL_SECONDS);
  const ttlSeconds = Math.max(
    60,
    Math.min(Math.floor(input.options?.ttlSeconds ?? (Number.isFinite(envTtl) && envTtl > 0 ? envTtl : 3600)), 86_400)
  );
  const policy: PromptCachePolicy = {
    key: scope,
    retention: input.options?.retention ?? rawOpenAIPromptCacheRetention(),
    ttlSeconds,
    anthropicTtl: rawAnthropicCacheTtl()
  };
  promptCachePolicies.set(scope, policy);
  if (promptCachePolicies.size > MAX_CACHE_DIAGNOSTIC_SOURCES) {
    const oldest = promptCachePolicies.keys().next().value;
    if (typeof oldest === "string") {
      promptCachePolicies.delete(oldest);
    }
  }
  return policy;
}

export function promptCacheEnabled(): boolean {
  return !isTruthyEnv(process.env.SWARM_DISABLE_PROMPT_CACHING);
}

function isOfficialOpenAIProvider(resolved: ResolvedModel): boolean {
  return resolved.providerId === "openai" && /^https:\/\/api\.openai\.com\/v1\/?$/i.test(resolved.provider.baseURL);
}

export function isOfficialGeminiProvider(resolved: ResolvedModel): boolean {
  return resolved.providerId === "gemini" && /generativelanguage\.googleapis\.com/i.test(resolved.provider.baseURL);
}

export function providerCacheMode(resolved: ResolvedModel): string {
  if (resolved.provider.protocol === "anthropic-messages") {
    return "anthropic-cache-control";
  }
  if (isOfficialOpenAIProvider(resolved)) {
    return "openai-automatic";
  }
  if (isOfficialGeminiProvider(resolved)) {
    return "gemini-implicit";
  }
  if (resolved.provider.protocol === "openai-chat-completions") {
    return "prefix-structured";
  }
  return "none";
}

export function promptCacheScope(
  resolved: ResolvedModel,
  prompt: PreparedPrompt,
  context?: ProviderUsageContext
): string {
  void prompt;
  return [
    context?.sessionId ?? "nosession",
    context?.purpose ?? "generateText",
    resolved.providerId,
    resolved.model
  ].join(":");
}

export function trackPromptCacheDiagnostics(
  resolved: ResolvedModel,
  prompt: PreparedPrompt,
  context: ProviderUsageContext | undefined,
  usage: ProviderUsage,
  cacheStats: ProviderCacheStats
): PromptCacheDiagnostics {
  const policy = promptCachePolicy({ prompt });
  const scope = promptCacheScope(resolved, prompt, context);
  const minimumCacheableTokens = minimumCacheableTokensForProvider(resolved);
  const current: PromptCacheDiagnostics["current"] = {
    ...prompt.diagnostics,
    cacheKey: prompt.cacheKey,
    model: resolved.model,
    protocol: resolved.provider.protocol,
    retention: policy.retention,
    ttlSeconds: policy.ttlSeconds,
    anthropicTtl: policy.anthropicTtl
  };
  const previous = promptCacheDiagnostics.get(scope);
  const changed = previous ? changedPromptCacheFields(previous, current) : [];
  const changedSections = previous ? changedPromptCacheSections(previous, current) : [];
  const cacheableTokens = estimateTokens(prompt.cacheablePrefixText);
  const cachedInputTokens = usage.cachedInputTokens;
  const providerCacheExpected = providerSupportsPromptCache(resolved) && promptCacheEnabled();
  const status: PromptCacheDiagnostics["status"] = !previous
    ? "new_scope"
    : changed.length > 0
      ? "changed"
      : typeof cachedInputTokens === "number" && cachedInputTokens > 0
        ? "stable"
        : cacheableTokens < minimumCacheableTokens
          ? "expected_empty_cache"
          : (providerCacheExpected && typeof cachedInputTokens === "number" && cachedInputTokens <= 0 ? "cache_miss" : "stable");
  const missReason = promptCacheMissReason({
    status,
    previous: Boolean(previous),
    changedSections,
    changed,
    providerCacheExpected
  });
  promptCacheDiagnostics.set(scope, { ...current, seenAt: Date.now() });
  trimPromptCacheDiagnostics();
  return {
    scope,
    status,
    changed,
    changedSections,
    missReason,
    current,
    previous: previous ? { ...previous } : undefined,
    cachedInputTokens,
    cacheCreationInputTokens: usage.cacheCreationInputTokens,
    totalInputWithCacheTokens: cacheStats.totalInputWithCacheTokens,
    cacheHitRate: cacheStats.cacheHitRate,
    cacheWriteRate: cacheStats.cacheWriteRate,
    minimumCacheableTokens
  };
}

export function deriveProviderCacheStats(resolved: ResolvedModel, usage: ProviderUsage): ProviderCacheStats {
  const totalInputWithCacheTokens = totalInputTokensWithCache(resolved, usage);
  const cachedInputTokens = usage.cachedInputTokens;
  const cacheCreationInputTokens = usage.cacheCreationInputTokens;
  return {
    totalInputWithCacheTokens,
    uncachedInputTokens:
      typeof totalInputWithCacheTokens === "number" && typeof cachedInputTokens === "number"
        ? Math.max(0, totalInputWithCacheTokens - cachedInputTokens)
        : undefined,
    cacheHitRate:
      typeof totalInputWithCacheTokens === "number" && totalInputWithCacheTokens > 0 && typeof cachedInputTokens === "number"
        ? cachedInputTokens / totalInputWithCacheTokens
        : undefined,
    cacheWriteRate:
      typeof totalInputWithCacheTokens === "number" && totalInputWithCacheTokens > 0 && typeof cacheCreationInputTokens === "number"
        ? cacheCreationInputTokens / totalInputWithCacheTokens
        : undefined
  };
}

function totalInputTokensWithCache(resolved: ResolvedModel, usage: ProviderUsage): number | undefined {
  const inputTokens = usage.inputTokens;
  const cachedInputTokens = usage.cachedInputTokens;
  const cacheCreationInputTokens = usage.cacheCreationInputTokens;
  if (typeof cachedInputTokens === "number" && typeof usage.providerReportedMissInputTokens === "number") {
    return cachedInputTokens + usage.providerReportedMissInputTokens;
  }
  if (resolved.provider.protocol === "anthropic-messages") {
    return sumDefined(inputTokens, cachedInputTokens, cacheCreationInputTokens);
  }
  if (typeof inputTokens === "number") {
    return inputTokens;
  }
  return sumDefined(cachedInputTokens, cacheCreationInputTokens);
}

function providerSupportsPromptCache(resolved: ResolvedModel): boolean {
  return resolved.provider.protocol === "anthropic-messages" || isOfficialOpenAIProvider(resolved) || isOfficialGeminiProvider(resolved) || resolved.providerId === "deepseek";
}

function minimumCacheableTokensForProvider(resolved: ResolvedModel): number {
  if (isOfficialGeminiProvider(resolved)) {
    return geminiExplicitCacheMinTokens(resolved.model);
  }
  return 1024;
}

function changedPromptCacheFields(
  previous: PromptCacheDiagnosticState,
  current: PromptCacheDiagnostics["current"]
): string[] {
  const fields = [
    "cacheablePrefixHash",
    "cacheableSystemHash",
    "cacheableUserHash",
    "toolSchemaHash",
    "requestPrefixHash1024",
    "requestPrefixHash4096",
    "firstDynamicBlockIndex",
    "cacheKey",
    "model",
    "protocol",
    "retention",
    "ttlSeconds",
    "anthropicTtl"
  ] as const;
  return fields.filter((field) => previous[field] !== current[field]);
}

function changedPromptCacheSections(
  previous: PromptCacheDiagnosticState,
  current: PromptCacheDiagnostics["current"]
): PromptCacheSection[] {
  const previousHashes = previous.cacheableSectionHashes ?? {};
  const currentHashes = current.cacheableSectionHashes ?? {};
  return PROMPT_CACHE_SECTIONS.filter((section) => previousHashes[section] !== currentHashes[section]);
}

function promptCacheMissReason(input: {
  status: PromptCacheDiagnostics["status"];
  previous: boolean;
  changedSections: PromptCacheSection[];
  changed: string[];
  providerCacheExpected: boolean;
}): PromptCacheMissReason {
  if (!input.previous || input.status === "new_scope") {
    return "first_call";
  }
  for (const section of input.changedSections) {
    if (section === "system") return "changed_system";
    if (section === "tools") return "changed_tools";
    if (section === "workspace") return "changed_workspace";
    if (section === "task") return "changed_task";
    if (section === "context" || section === "volatile_footer") return "changed_context";
  }
  if (input.changed.includes("cacheableSystemHash") || input.changed.includes("systemHash")) {
    return "changed_system";
  }
  if (input.changed.includes("toolSchemaHash")) {
    return "changed_tools";
  }
  if (input.status === "cache_miss" && input.providerCacheExpected) {
    return "provider_no_cache";
  }
  return "unknown";
}

function trimPromptCacheDiagnostics(): void {
  if (promptCacheDiagnostics.size <= MAX_CACHE_DIAGNOSTIC_SOURCES) {
    return;
  }
  const oldest = [...promptCacheDiagnostics.entries()]
    .sort((a, b) => a[1].seenAt - b[1].seenAt)[0]?.[0];
  if (oldest) {
    promptCacheDiagnostics.delete(oldest);
  }
}

export function geminiCacheTtlSeconds(options?: PromptCacheOptions): number {
  return promptCachePolicy({ options }).ttlSeconds;
}
