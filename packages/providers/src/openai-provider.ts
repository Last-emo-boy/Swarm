import OpenAI from "openai";
import { formatUnknownModelReason, getProviderApiKey, getModelReadiness, loadSwarmConfig, loadSwarmSettings, providerKnowsModel, resolveModelRef, type ProviderReadiness, type SwarmConfig, type SwarmSettings } from "@swarm/config";
import type { ToolResult, WebSearchAction } from "@swarm/protocol";
import { assertBudget } from "@swarm/usage";
import { type GeminiExplicitCache, type GenerateTextInput, type PreparedPrompt, promptCacheDiagnostics, type PromptCacheOptions, type ProviderUsage, type ProviderUsageContext, type ProviderUsageHandler, type ResolvedModel, WEB_SEARCH_MAX_OUTPUT_TOKENS } from "./adapters/types.js";
import { authHeaders, collectLinksFromUnknown, estimateTokens, extractChatCompletionText, extractOutputText, geminiExplicitCacheMinTokens, geminiModelResource, isRecord, makeServerWebSearchResult, nonEmptyEnv, requireText, shouldRetryEmptyChatCompletion, stableHash, uniqueLinks, usageFromAnthropic, usageFromGemini, usageFromOpenAIResponse, webSearchSystemPrompt } from "./adapters/usage-and-response.js";
import { anthropicContentBlocks, anthropicSystem, chatCompletionResponseFormatParams, createChatCompletionWithResponseFormatFallback, deriveProviderCacheStats, geminiCacheTtlSeconds, isOfficialGeminiProvider, maxOutputTokensForResolvedModel, openAIPromptCacheParams, preparePrompt, promptCacheEnabled, promptCacheScope, providerCacheMode, trackPromptCacheDiagnostics } from "./adapters/prompt-cache.js";

export type { PromptBlock, PromptInput, PromptCacheSection, PromptCacheOptions, ProviderUsageContext, ProviderUsageReport, ProviderUsageHandler, PromptCacheDiagnostics, PromptCacheMissReason, ProviderUsage } from "./adapters/types.js";
export { usageFromOpenAIResponse, usageFromAnthropic, usageFromGemini } from "./adapters/usage-and-response.js";

export class OpenAIProvider {
  model: string;
  workerModel: string;
  aggregatorModel: string;
  private settings: SwarmSettings;
  private config: SwarmConfig;
  private readonly onUsage?: ProviderUsageHandler;
  private readonly geminiExplicitCaches = new Map<string, GeminiExplicitCache>();
  private workspace: string;

  constructor(options: { onUsage?: ProviderUsageHandler; workspace?: string } = {}) {
    this.onUsage = options.onUsage;
    this.workspace = options.workspace ?? process.cwd();
    this.settings = loadSwarmSettings(this.workspace);
    this.config = loadSwarmConfig();
    this.model = "";
    this.workerModel = "";
    this.aggregatorModel = "";
    this.reload(this.workspace);
  }

  reload(workspace = this.workspace): void {
    this.workspace = workspace;
    this.settings = loadSwarmSettings(workspace);
    this.config = loadSwarmConfig();
    const envModel = nonEmptyEnv("SWARM_MODEL");
    this.model = envModel ?? this.settings.models.planner;
    this.workerModel = nonEmptyEnv("SWARM_WORKER_MODEL") ?? envModel ?? this.settings.models.worker;
    this.aggregatorModel = nonEmptyEnv("SWARM_AGGREGATOR_MODEL") ?? envModel ?? this.settings.models.aggregator;
  }

  get enabled(): boolean {
    return this.readiness().every((readiness) => readiness.configured);
  }

  readiness(): ProviderReadiness[] {
    return ([
      ["planner", this.model],
      ["worker", this.workerModel],
      ["aggregator", this.aggregatorModel]
    ] as const).map(([role, modelRef]) => ({
      ...getModelReadiness(modelRef, this.settings, this.config),
      role
    }));
  }

  async generateText(input: GenerateTextInput): Promise<string> {
    const resolved = this.resolveModel(input.model ?? this.model);
    if (resolved.provider.apiKeyRequired && !resolved.apiKey) {
      throw new Error(
        `Missing API key for provider "${resolved.providerId}". Run "swarm onboard" or "swarm auth set-key ${resolved.providerId} <api-key>".`
      );
    }
    // A provider whose budget (usage.budgets in the settings) is reached takes no new calls.
    assertBudget({ provider: resolved.providerId }, this.workspace);

    if (resolved.provider.protocol === "openai-responses") {
      return this.generateWithResponses(resolved, input);
    }

    if (resolved.provider.protocol === "openai-chat-completions") {
      return this.generateWithChatCompletions(resolved, input);
    }

    if (resolved.provider.protocol === "anthropic-messages") {
      return this.generateWithAnthropic(resolved, input);
    }

    return this.generateWithGemini(resolved, input);
  }

  async webSearch(action: WebSearchAction): Promise<ToolResult> {
    const resolved = this.resolveModel(this.workerModel);
    if (resolved.provider.apiKeyRequired && !resolved.apiKey) {
      throw new Error(
        `Missing API key for provider "${resolved.providerId}". Run "swarm onboard" or "swarm auth set-key ${resolved.providerId} <api-key>".`
      );
    }
    assertBudget({ provider: resolved.providerId }, this.workspace);

    if (resolved.provider.protocol === "openai-responses") {
      return this.webSearchWithResponses(resolved, action);
    }

    if (resolved.provider.protocol === "anthropic-messages") {
      return this.webSearchWithAnthropic(resolved, action);
    }

    throw new Error(`Provider protocol "${resolved.provider.protocol}" does not support server-side web search`);
  }

  private async generateWithResponses(
    resolved: ResolvedModel,
    input: GenerateTextInput
  ): Promise<string> {
    const prompt = preparePrompt(input);
    const client = new OpenAI({
      apiKey: resolved.apiKey || "local",
      baseURL: resolved.provider.baseURL,
      defaultHeaders: resolved.provider.headers
    });
    const startedAt = Date.now();
    const response = await client.responses.create({
      model: resolved.model,
      max_output_tokens: maxOutputTokensForResolvedModel(resolved, this.settings, input.maxOutputTokens),
      ...openAIPromptCacheParams(resolved, prompt, input.cache),
      input: [
        { role: "system", content: prompt.systemText },
        { role: "user", content: prompt.userText }
      ]
    } as never);
    this.emitUsage(resolved, "generateText", input.usage, usageFromOpenAIResponse(response), prompt, startedAt);
    return requireText(extractOutputText(response), resolved);
  }

  private async generateWithChatCompletions(
    resolved: ResolvedModel,
    input: GenerateTextInput
  ): Promise<string> {
    const prompt = preparePrompt(input);
    const client = new OpenAI({
      apiKey: resolved.apiKey || "local",
      baseURL: resolved.provider.baseURL,
      defaultHeaders: resolved.provider.headers
    });
    const startedAt = Date.now();
    const messages = [
      { role: "system", content: prompt.systemText },
      { role: "user", content: prompt.userText }
    ];
    const responseFormatParams = chatCompletionResponseFormatParams(resolved, input);
    const requestBody: Record<string, unknown> = {
      model: resolved.model,
      max_tokens: maxOutputTokensForResolvedModel(resolved, this.settings, input.maxOutputTokens),
      ...openAIPromptCacheParams(resolved, prompt, input.cache),
      ...responseFormatParams,
      ...(input.reasoning === "off" && resolved.providerId === "deepseek" ? { thinking: { type: "disabled" } } : {}),
      messages
    };
    const response = await createChatCompletionWithResponseFormatFallback(
      client,
      requestBody,
      responseFormatParams
    );
    this.emitUsage(resolved, "generateText", input.usage, usageFromOpenAIResponse(response), prompt, startedAt);
    const extracted = extractChatCompletionText(response);
    if (!extracted.text.trim() && shouldRetryEmptyChatCompletion(resolved, input, response)) {
      // DeepSeek's thinking mode (on by default) now and then ends with all of its answer in reasoning_content and none in
      // content; asked again without thinking, it answers in content.
      const retryResponse = await createChatCompletionWithResponseFormatFallback(
        client,
        {
          ...requestBody,
          thinking: { type: "disabled" },
          messages: [
            ...messages,
            {
              role: "user",
              content: "Return the required JSON object now. Do not output whitespace, Markdown fences, or prose."
            }
          ]
        },
        responseFormatParams
      );
      this.emitUsage(resolved, "generateText", input.usage, usageFromOpenAIResponse(retryResponse), prompt, startedAt);
      const retryExtracted = extractChatCompletionText(retryResponse);
      return requireText(retryExtracted.text, resolved, retryExtracted.diagnostics);
    }
    return requireText(extracted.text, resolved, extracted.diagnostics);
  }

  private async generateWithAnthropic(
    resolved: ResolvedModel,
    input: GenerateTextInput
  ): Promise<string> {
    const prompt = preparePrompt(input);
    const enableCache = promptCacheEnabled() && input.cache?.enabled !== false;
    const startedAt = Date.now();
    const response = await fetch(resolved.provider.baseURL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...resolved.provider.headers,
        ...authHeaders(resolved.provider, resolved.apiKey)
      },
      body: JSON.stringify({
        model: resolved.model,
        max_tokens: maxOutputTokensForResolvedModel(resolved, this.settings, input.maxOutputTokens),
        system: anthropicSystem(prompt, enableCache, input.cache),
        messages: [{ role: "user", content: anthropicContentBlocks(prompt.userBlocks, enableCache, input.cache) }]
      })
    });
    if (!response.ok) {
      throw new Error(`Anthropic provider failed with HTTP ${response.status}: ${await response.text()}`);
    }
    const json = (await response.json()) as { content?: { type?: string; text?: string }[]; usage?: unknown };
    this.emitUsage(resolved, "generateText", input.usage, usageFromAnthropic(json), prompt, startedAt);
    return requireText(json.content?.map((part) => part.text).filter(Boolean).join("\n") ?? "", resolved);
  }

  private async webSearchWithResponses(resolved: ResolvedModel, action: WebSearchAction): Promise<ToolResult> {
    const startedAt = Date.now();
    const client = new OpenAI({
      apiKey: resolved.apiKey || "local",
      baseURL: resolved.provider.baseURL,
      defaultHeaders: resolved.provider.headers
    });
    const prompt = preparePrompt({ system: webSearchSystemPrompt(action), user: `Search the web for: ${action.query}` });
    const response = await client.responses.create({
      model: resolved.model,
      max_output_tokens: maxOutputTokensForResolvedModel(resolved, this.settings, WEB_SEARCH_MAX_OUTPUT_TOKENS),
      tools: [{ type: "web_search_preview" }],
      input: [
        { role: "system", content: prompt.systemText },
        { role: "user", content: prompt.userText }
      ]
    } as never);
    this.emitWebSearchUsage(resolved, response, prompt, startedAt);
    const text = extractOutputText(response);
    const links = uniqueLinks(collectLinksFromUnknown(response));
    return makeServerWebSearchResult(action, resolved, "openai-responses", text, links, startedAt);
  }

  private async webSearchWithAnthropic(resolved: ResolvedModel, action: WebSearchAction): Promise<ToolResult> {
    const startedAt = Date.now();
    const prompt = preparePrompt({ system: webSearchSystemPrompt(action), user: `Perform a web search for the query: ${action.query}` });
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...resolved.provider.headers,
      ...authHeaders(resolved.provider, resolved.apiKey)
    };
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "anthropic-beta")) {
      headers["anthropic-beta"] = "web-search-2025-03-05";
    }
    const tool: Record<string, unknown> = {
      type: "web_search_20250305",
      name: "web_search",
      max_uses: Math.max(1, Math.min(10, action.maxUses ?? 8))
    };
    if (action.allowed_domains?.length) {
      tool.allowed_domains = action.allowed_domains;
    }
    if (action.blocked_domains?.length) {
      tool.blocked_domains = action.blocked_domains;
    }
    const response = await fetch(resolved.provider.baseURL, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: resolved.model,
        max_tokens: maxOutputTokensForResolvedModel(resolved, this.settings, WEB_SEARCH_MAX_OUTPUT_TOKENS),
        system: prompt.systemText,
        messages: [{ role: "user", content: prompt.userText }],
        tools: [tool]
      })
    });
    if (!response.ok) {
      throw new Error(`Anthropic web search failed with HTTP ${response.status}: ${await response.text()}`);
    }
    const json = await response.json();
    this.emitWebSearchUsage(resolved, json, prompt, startedAt);
    const contentBlocks = isRecord(json) && Array.isArray(json.content) ? json.content : [];
    const text = contentBlocks
      .map((part) => isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : "")
      .filter(Boolean)
      .join("\n")
      .trim();
    const links = uniqueLinks(collectLinksFromUnknown(json));
    return makeServerWebSearchResult(action, resolved, "anthropic-messages", text, links, startedAt);
  }

  private async generateWithGemini(
    resolved: ResolvedModel,
    input: GenerateTextInput
  ): Promise<string> {
    const prompt = preparePrompt(input);
    const cache = await this.getGeminiExplicitCache(resolved, prompt, input.cache);
    const url = new URL(`${resolved.provider.baseURL.replace(/\/$/, "")}/models/${resolved.model}:generateContent`);
    url.searchParams.set("key", resolved.apiKey);
    const startedAt = Date.now();
    const body: Record<string, unknown> = {
      contents: [{ role: "user", parts: [{ text: cache ? prompt.dynamicUserText || prompt.userText : prompt.userText }] }],
      generationConfig: {
        maxOutputTokens: maxOutputTokensForResolvedModel(resolved, this.settings, input.maxOutputTokens)
      }
    };
    if (cache) {
      body.cachedContent = cache.name;
    } else {
      body.systemInstruction = { parts: [{ text: prompt.systemText }] };
    }
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...resolved.provider.headers },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      throw new Error(`Gemini provider failed with HTTP ${response.status}: ${await response.text()}`);
    }
    const json = (await response.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      usageMetadata?: unknown;
    };
    this.emitUsage(resolved, "generateText", input.usage, usageFromGemini(json), prompt, startedAt, cache ? "gemini-explicit" : "gemini-implicit");
    return requireText(
      json.candidates?.[0]?.content?.parts
        ?.map((part) => part.text)
        .filter(Boolean)
        .join("\n") ?? "",
      resolved
    );
  }

  private resolveModel(ref: string): ResolvedModel {
    if (!ref.trim()) {
      throw new Error('No model selected. Run "swarm onboard" or set models with "swarm models set".');
    }
    const { providerId, model, provider } = resolveModelRef(ref, this.settings);
    if (!providerId) {
      throw new Error(`No provider selected for model reference "${ref}". Run "swarm onboard".`);
    }
    if (!model) {
      throw new Error(`No model name found in model reference "${ref}".`);
    }
    if (!provider) {
      throw new Error(`Unknown provider "${providerId}" in model reference "${ref}"`);
    }
    if (!providerKnowsModel(provider, model)) {
      throw new Error(formatUnknownModelReason(provider, model));
    }
    const apiKey = getProviderApiKey(provider, this.config);
    return { provider, providerId, model, apiKey };
  }

  private emitUsage(
    resolved: ResolvedModel,
    purpose: string,
    context: ProviderUsageContext | undefined,
    usage: ProviderUsage,
    prompt: PreparedPrompt,
    startedAt: number,
    cacheMode = providerCacheMode(resolved)
  ): void {
    const cacheStats = deriveProviderCacheStats(resolved, usage);
    this.onUsage?.({
      providerId: resolved.providerId,
      protocol: resolved.provider.protocol,
      model: resolved.model,
      purpose: context?.purpose ?? purpose,
      sessionId: context?.sessionId,
      taskId: context?.taskId,
      ...(context?.chatId ? { chatId: context.chatId } : {}),
      ...(context?.triggerId ? { triggerId: context.triggerId } : {}),
      ...(context?.ticketId ? { ticketId: context.ticketId } : {}),
      cacheMode,
      promptCacheKey: prompt.cacheKey,
      promptCacheScope: promptCacheScope(resolved, prompt, context),
      promptCacheDiagnostics: trackPromptCacheDiagnostics(resolved, prompt, context, usage, cacheStats),
      cacheablePrefixTokensEstimate: estimateTokens(prompt.cacheablePrefixText),
      durationMs: Date.now() - startedAt,
      ...usage,
      ...cacheStats
    });
  }

  /**
   * A provider-native search is billed like any other call, so it writes one usage row with the purpose `web_search`.
   * A response whose usage object is missing or carries no token counts records nothing: a row of zeros would hide the
   * search from token caps without proving it cost nothing.
   */
  private emitWebSearchUsage(resolved: ResolvedModel, response: unknown, prompt: PreparedPrompt, startedAt: number): void {
    if (!isRecord(response) || !isRecord(response.usage)) {
      return;
    }
    const usage = resolved.provider.protocol === "anthropic-messages"
      ? usageFromAnthropic(response)
      : usageFromOpenAIResponse(response);
    // A usage object that carries only zeros is no proof the search cost nothing: it comes back on refused tool calls, and
    // a row of zeros would hide the search from token caps exactly as a missing row would.
    if ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) + (usage.totalTokens ?? 0) === 0) {
      return;
    }
    this.emitUsage(resolved, "web_search", undefined, usage, prompt, startedAt);
  }

  private async getGeminiExplicitCache(
    resolved: ResolvedModel,
    prompt: PreparedPrompt,
    options?: PromptCacheOptions
  ): Promise<GeminiExplicitCache | undefined> {
    if (!promptCacheEnabled() || !isOfficialGeminiProvider(resolved) || options?.enabled === false) {
      return undefined;
    }
    const cacheableText = prompt.cacheablePrefixText.trim();
    if (!cacheableText) {
      return undefined;
    }
    const minTokens = geminiExplicitCacheMinTokens(resolved.model);
    if (estimateTokens(cacheableText) < minTokens) {
      return undefined;
    }
    const ttlSeconds = geminiCacheTtlSeconds(options);
    const key = `${resolved.providerId}:${resolved.model}:${ttlSeconds}:${stableHash(cacheableText)}`;
    const existing = this.geminiExplicitCaches.get(key);
    if (existing && existing.expiresAt > Date.now() + 30_000) {
      return existing;
    }
    try {
      const created = await this.createGeminiExplicitCache(resolved, prompt, ttlSeconds);
      this.geminiExplicitCaches.set(key, created);
      return created;
    } catch {
      return undefined;
    }
  }

  private async createGeminiExplicitCache(
    resolved: ResolvedModel,
    prompt: PreparedPrompt,
    ttlSeconds: number
  ): Promise<GeminiExplicitCache> {
    const url = new URL(`${resolved.provider.baseURL.replace(/\/$/, "")}/cachedContents`);
    url.searchParams.set("key", resolved.apiKey);
    const body: Record<string, unknown> = {
      model: geminiModelResource(resolved.model),
      ttl: `${ttlSeconds}s`
    };
    if (prompt.cacheableSystemText.trim()) {
      body.systemInstruction = { parts: [{ text: prompt.cacheableSystemText }] };
    }
    if (prompt.cacheableUserText.trim()) {
      body.contents = [{ role: "user", parts: [{ text: prompt.cacheableUserText }] }];
    }
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...resolved.provider.headers },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      throw new Error(`Gemini cache create failed with HTTP ${response.status}: ${await response.text()}`);
    }
    const json = await response.json();
    const name = isRecord(json) && typeof json.name === "string" ? json.name : "";
    if (!name) {
      throw new Error("Gemini cache create response did not include a cache name");
    }
    return { name, expiresAt: Date.now() + ttlSeconds * 1000 };
  }
}
