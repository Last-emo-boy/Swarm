import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { normalizeToolAction } from "@swarm/tooling/tools";
import { validateLocalToolActionInputs } from "@swarm/tooling/tools";
import { OpenAIProvider, type PromptBlock } from "@swarm/providers";
import type { SandboxWritePolicy } from "@swarm/tooling/tools";
import { type CodingLoopModelResult, type CodingLoopReply, type CodingLoopToolCall, type CodingLoopToolResult, type CodingLoopTurnRequest, CONTINUE_WITHOUT_TOOL_CALLS_ERROR, CSS_TRANSACTION_EXTENSIONS, CSS_TRANSACTION_PROPERTIES, type CssRuleRecord, UNUSABLE_REPLY_INSTRUCTION, UNUSABLE_REPLY_PREVIEW_BYTES, type WorkspaceTransactionIssue } from "./types.js";
import { firstLine, isRecord, parseJsonObject, stableJsonStringify, truncateTextBytes, uniqueNonEmptyStrings } from "./helpers.js";
import { isDynamicCapabilityAction, isToolSearchAction } from "./tool-policy.js";

export async function parseCodingLoopModelResultWithRepair(
  text: string,
  request: CodingLoopTurnRequest,
  provider: OpenAIProvider
): Promise<CodingLoopReply> {
  const parsed = parseCodingLoopModelResult(text);
  const validationError = validateCodingLoopModelResult(parsed);
  if (validationError) {
    return repairCodingLoopModelResult(text, request, provider, validationError);
  }
  if (parsed.message !== text || parsed.tool_calls.length > 0 || parsed.status !== "continue") {
    return { result: parsed };
  }
  return repairCodingLoopModelResult(text, request, provider);
}

/**
 * Asks the turn's question again, with the reply the loop could not use and why. A repair that saw only the objective and
 * the reply knew neither the allowed tools nor the work so far: on OVH it invented tools and commands, or gave up for want
 * of a shell, and the turn failed with that. It answers with the turn's output budget, as a reply that writes a script needs,
 * and without reasoning first where the provider can turn it off: replayed so, DeepSeek's markup replies came back as JSON.
 */
async function repairCodingLoopModelResult(
  text: string,
  request: CodingLoopTurnRequest,
  provider: OpenAIProvider,
  validationError?: string
): Promise<CodingLoopReply> {
  const repaired = await provider.generateText({
    ...request,
    user: [...request.user, unusableReplyBlock(text, validationError)],
    usage: { ...request.usage, purpose: "coding_loop_json_repair" },
    reasoning: "off"
  });
  const parsed = parseCodingLoopModelResult(repaired);
  const repairedValidationError = validateCodingLoopModelResult(parsed);
  if (repairedValidationError) {
    const safeFallback = completedResultFromRepairedBareContinue(parsed, repaired, repairedValidationError);
    if (safeFallback) {
      return { result: safeFallback };
    }
    return { result: invalidCodingLoopModelResult(repairedValidationError, repaired), unusable: unusableReplyProblem(repaired, repairedValidationError) };
  }
  return { result: parsed };
}

/**
 * Why the loop could not use a reply. A reply cut off at the output limit is told apart from one that is no JSON at all: on
 * DeepSeek the reasoning shares that limit, and a reply that writes a long script ran out of it (a live trial).
 */
function unusableReplyProblem(text: string, validationError?: string): string {
  if (Object.keys(parseJsonObject(text)).length > 0) {
    return validationError ?? "The reply requested no tool and gave no final answer.";
  }
  return text.trim().startsWith("{") ? "The reply was cut off before its JSON object ended." : "The reply was not a JSON object.";
}

/** The end of a repair's prompt: why the loop could not use the reply, and the reply itself. */
function unusableReplyBlock(text: string, validationError?: string): PromptBlock {
  return {
    text: stableJsonStringify({
      unusable_reply: {
        problem: unusableReplyProblem(text, validationError),
        reply: truncateTextBytes(text, UNUSABLE_REPLY_PREVIEW_BYTES),
        instruction: UNUSABLE_REPLY_INSTRUCTION
      }
    }),
    cache: false,
    section: "volatile_footer"
  };
}

/** What the next turn reads after replies the loop could not use, even repaired: feedback, as a failed tool result is. */
export function unusableReplyResult(validationError: string): CodingLoopToolResult {
  return {
    id: `unusable_reply_${randomUUID()}`,
    action: "model.reply",
    status: "failed",
    summary: `Unusable model reply: ${validationError}`,
    content: UNUSABLE_REPLY_INSTRUCTION,
    errorCode: "UNUSABLE_MODEL_REPLY",
    recoverySuggestion: "Return one JSON object whose tool_calls hold the next step, with actions from the allowed tools."
  };
}

function parseCodingLoopModelResult(text: string): CodingLoopModelResult {
  const parsed = parseJsonObject(text);
  const message = typeof parsed.message === "string" && parsed.message.trim()
    ? parsed.message
    : typeof parsed.details === "string" && parsed.details.trim()
      ? parsed.details
      : text;
  const status = parsed.status === "failed" ? "failed" : parsed.status === "completed" ? "completed" : "continue";
  return {
    status,
    message,
    summary: typeof parsed.summary === "string" && parsed.summary.trim() ? parsed.summary.trim().slice(0, 240) : firstLine(message),
    tool_calls: parseToolCalls(parsed.tool_calls),
    files_touched: Array.isArray(parsed.files_touched) ? parsed.files_touched.map(String) : [],
    next_actions: Array.isArray(parsed.next_actions) ? parsed.next_actions.map(String) : [],
    ...(typeof parsed.human_action === "string" && parsed.human_action.trim() ? { human_action: parsed.human_action.trim().slice(0, 1000) } : {})
  };
}

function parseToolCalls(value: unknown): CodingLoopToolCall[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item): CodingLoopToolCall | undefined => {
      if (!isRecord(item)) {
        return undefined;
      }
      return {
        id: typeof item.id === "string" ? item.id : undefined,
        action: typeof item.action === "string" ? item.action : typeof item.type === "string" ? item.type : undefined,
        inputs: toolCallInputs(item),
        reason: typeof item.reason === "string" ? item.reason : undefined
      };
    })
    .filter((item): item is CodingLoopToolCall => item !== undefined);
}

function toolCallInputs(item: Record<string, unknown>): Record<string, unknown> {
  for (const key of ["inputs", "parameters", "arguments", "args"]) {
    if (isRecord(item[key])) {
      return item[key];
    }
  }
  return flatToolCallInputs(item);
}

function flatToolCallInputs(item: Record<string, unknown>): Record<string, unknown> {
  const inputs = { ...item };
  delete inputs.id;
  delete inputs.action;
  delete inputs.type;
  delete inputs.reason;
  delete inputs.inputs;
  delete inputs.parameters;
  delete inputs.arguments;
  delete inputs.args;
  return inputs;
}

export function workspaceCompletionGapResult(
  result: CodingLoopModelResult,
  changedFiles: Set<string>,
  options: { expectedSideEffects?: string; writePolicy?: SandboxWritePolicy } = {}
): CodingLoopToolResult | undefined {
  if (result.status !== "completed") {
    return undefined;
  }
  const claimedFiles = uniqueNonEmptyStrings(result.files_touched);
  const unverifiedClaims = claimedFiles.filter((file) => !changedFiles.has(file));
  if (expectsWorkspaceModification(options.expectedSideEffects) && options.writePolicy !== "read_only" && unverifiedClaims.length > 0) {
    return {
      id: `workspace_claim_unverified_${randomUUID()}`,
      action: "workspace.verify",
      status: "failed",
      summary: `Unverified workspace change claim: ${unverifiedClaims.slice(0, 6).join(", ")}`,
      content: [
        `The model claimed changed files, but no successful write/edit tool result recorded those paths: ${unverifiedClaims.join(", ")}.`,
        "Use file.write or file.edit to make the requested change before returning completed."
      ].join("\n"),
      errorCode: "UNVERIFIED_WORKSPACE_CHANGE",
      recoverySuggestion: "Make the requested workspace change through file.write or file.edit, then report only paths confirmed by tool results."
    };
  }
  if (expectsWorkspaceModification(options.expectedSideEffects) && changedFiles.size === 0) {
    return {
      id: `workspace_change_missing_${randomUUID()}`,
      action: "workspace.verify",
      status: "failed",
      summary: "Expected workspace modification, but no files changed",
      content: [
        "The execution route expects this task to modify the workspace, but no successful write/edit tool result was recorded.",
        "Do not claim the file was created or updated until a write/edit tool result proves it."
      ].join("\n"),
      errorCode: "WORKSPACE_CHANGE_MISSING",
      recoverySuggestion: "Use file.write or file.edit for the requested workspace change, or return failed with a concrete blocker."
    };
  }
  return undefined;
}

export function verificationCompletionGapResult(
  objective: string,
  result: CodingLoopModelResult,
  testsRun: Set<string>,
  toolResults: CodingLoopToolResult[]
): CodingLoopToolResult | undefined {
  if (result.status !== "completed" || testsRun.size > 0) {
    return undefined;
  }
  const finalText = `${result.summary}\n${result.message}\n${result.next_actions.join("\n")}`;
  if (!expectsVerificationCommand(objective, finalText)) {
    return undefined;
  }
  const hasVerificationToolAttempt = toolResults.some((toolResult) => isVerificationToolAction(toolResult.action));
  if (hasVerificationToolAttempt && !claimsVerificationPassed(finalText)) {
    return undefined;
  }
  return {
    id: `verification_claim_unverified_${randomUUID()}`,
    action: "verification.verify",
    status: "failed",
    summary: "Expected verification command evidence, but no check was recorded",
    content: [
      "The objective or final answer requires running verification, but no successful code.test/code.lint result was recorded.",
      "Do not claim tests, lint, build, or verification passed from reasoning alone.",
      "In read_only policy, use code.test or code.lint for verification commands. If no command is suitable, return a concrete verification gap instead of completed."
    ].join("\n"),
    errorCode: "UNVERIFIED_VERIFICATION_CLAIM",
    recoverySuggestion: "Run the required verification via code.test/code.lint, or return failed/blocked with the exact reason verification cannot be performed."
  };
}

function expectsVerificationCommand(objective: string, finalText: string): boolean {
  if (claimsVerificationPassed(finalText)) {
    return true;
  }
  return explicitlyRequestsVerificationCommand(objective);
}

function explicitlyRequestsVerificationCommand(text: string): boolean {
  const actionableText = stripHistoricalVerificationEvidence(text);
  const lowered = actionableText.toLowerCase();
  const verificationTargets = "(?:test suite|tests?|lint|linter|typecheck|type check|build|checks|check command)";
  const namedVerificationCommands = "(?:code\\.test|code\\.lint)|(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?(?:test|lint|build|check|typecheck)|(?:cargo|go|mvn|gradle)\\s+test|pytest";
  if (
    new RegExp(`\\b(run|execute|rerun|start|use)\\b[\\s\\S]{0,80}\\b${verificationTargets}\\b`).test(lowered)
    || new RegExp(`\\b(run|execute|rerun|start|use)\\b[\\s\\S]{0,80}\\b(?:${namedVerificationCommands})\\b`).test(lowered)
    || /\b(verification|verify)\s+command\b/.test(lowered)
  ) {
    return true;
  }
  return /(?:运行|执行|跑|重跑|重新运行)[\s\S]{0,40}(?:测试|单测|用例|验证|检查|构建|类型检查|lint|build|typecheck|npm test|npm run|pnpm|yarn)/.test(actionableText);
}

function stripHistoricalVerificationEvidence(text: string): string {
  return text
    .replace(/"tests_run"\s*:\s*\[[\s\S]*?\]/gi, "")
    .replace(/\btests_run\b\s*[:=][^\r\n]+/gi, "")
    .replace(/\bchecks_run\b\s*[:=][^\r\n]+/gi, "")
    .replace(/\btests run\b\s*[:=][^\r\n]+/gi, "")
    .replace(/\bchecks run\b\s*[:=][^\r\n]+/gi, "");
}

function claimsVerificationPassed(text: string): boolean {
  const lowered = text.toLowerCase();
  return /\b(tests?|lint|build|typecheck|checks?|verification)\s+(passed|succeeded|successful|green)\b/.test(lowered)
    || /(测试|验证|检查|构建).*(通过|成功)|通过.*(测试|验证|检查|构建)/.test(text);
}

function isVerificationToolAction(action: string): boolean {
  return ["code.test", "code.lint", "code.build", "shell.exec", "exec"].includes(action);
}

export async function workspaceTransactionConflictResult(
  workspace: string,
  changedFiles: Set<string>
): Promise<CodingLoopToolResult | undefined> {
  if (changedFiles.size === 0) {
    return undefined;
  }

  const issues: WorkspaceTransactionIssue[] = [];
  for (const file of changedFiles) {
    const absolutePath = resolveChangedWorkspacePath(workspace, file);
    if (!absolutePath || !CSS_TRANSACTION_EXTENSIONS.has(extname(absolutePath).toLowerCase())) {
      continue;
    }
    let content: string;
    try {
      content = await readFile(absolutePath, "utf8");
    } catch {
      continue;
    }
    const displayFile = file.replace(/\\/g, "/");
    issues.push(...inspectFormattingTransactionIssues(displayFile, absolutePath, content));
    issues.push(...inspectCssTransactionConflicts(file.replace(/\\/g, "/"), absolutePath, content));
    if (issues.length >= 3) {
      break;
    }
  }

  if (issues.length === 0) {
    return undefined;
  }

  const first = issues[0];
  const issueLines = issues.slice(0, 3).map((issue) => [
    `- ${issue.summary}`,
    `  ${issue.detail}`
  ].join("\n"));
  return {
    id: `workspace_transaction_${randomUUID()}`,
    action: "workspace.transaction",
    status: "failed",
    summary: first.kind === "formatting_risk"
      ? `Workspace formatting risk in ${first.file}`
      : `Potential semantic conflict in ${first.file}: ${first.selector}`,
    content: [
      "Swarm's workspace transaction inspector found a likely self-overwrite before accepting completion.",
      ...issueLines,
      "Repair the file, then return completed only after the duplicate rule is consolidated or split into distinct selectors."
    ].join("\n"),
    data: { issues },
    errorCode: first.kind === "formatting_risk" ? "TRANSACTION_FORMATTING_RISK" : "TRANSACTION_SEMANTIC_CONFLICT",
    recoverySuggestion: first.kind === "formatting_risk"
      ? "Rewrite generated HTML/CSS/JS with stable line breaks and indentation before completion so reviews, diffs, and follow-up edits are reliable."
      : "Consolidate duplicate global pseudo-element CSS rules, or use distinct elements/selectors so a later rule does not override the earlier visual layer."
  };
}

function resolveChangedWorkspacePath(workspace: string, file: string): string | undefined {
  const root = resolve(workspace);
  const absolutePath = isAbsolute(file) ? resolve(file) : resolve(root, file);
  const relativePath = relative(root, absolutePath);
  if (relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath))) {
    return absolutePath;
  }
  return undefined;
}

function inspectCssTransactionConflicts(file: string, absolutePath: string, content: string): WorkspaceTransactionIssue[] {
  const extension = extname(absolutePath).toLowerCase();
  const sources = extension === ".css"
    ? [{ name: file, css: content, startLine: 1 }]
    : extractInlineCssSources(file, content);
  return sources.flatMap((source) => inspectCssSourceForTransactionConflicts(file, source.name, source.css, source.startLine));
}

function inspectFormattingTransactionIssues(file: string, absolutePath: string, content: string): WorkspaceTransactionIssue[] {
  const extension = extname(absolutePath).toLowerCase();
  if (![".html", ".htm", ".css", ".js", ".ts", ".tsx", ".jsx"].includes(extension)) {
    return [];
  }
  const lines = content.split(/\r?\n/);
  const longestLine = lines.reduce((max, line) => Math.max(max, line.length), 0);
  if (content.length < 8_000 || lines.length > 5 || longestLine < 4_000) {
    return [];
  }
  return [{
    kind: "formatting_risk",
    file,
    source: file,
    selector: "file formatting",
    firstLine: 1,
    secondLine: 1,
    overlappingProperties: [],
    summary: `${file}:1 is a generated ${extension.slice(1)} file with ${content.length} bytes across ${lines.length} line(s)`,
    detail: "Large single-line generated files make diffs, reviews, transaction checks, and follow-up edits unreliable."
  }];
}

function extractInlineCssSources(file: string, content: string): Array<{ name: string; css: string; startLine: number }> {
  const sources: Array<{ name: string; css: string; startLine: number }> = [];
  const stylePattern = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = stylePattern.exec(content)) !== null) {
    const fullMatch = match[0];
    const css = match[1] ?? "";
    const openTagEnd = fullMatch.indexOf(">") + 1;
    const cssStart = match.index + Math.max(openTagEnd, 0);
    sources.push({
      name: `${file}<style#${sources.length + 1}>`,
      css,
      startLine: lineNumberAt(content, cssStart)
    });
  }
  return sources;
}

function inspectCssSourceForTransactionConflicts(
  file: string,
  source: string,
  css: string,
  startLine: number
): WorkspaceTransactionIssue[] {
  const rules = parseCssRuleRecords(source, css, startLine);
  const previousBySelector = new Map<string, CssRuleRecord[]>();
  const issues: WorkspaceTransactionIssue[] = [];
  for (const rule of rules) {
    const previousRules = previousBySelector.get(rule.normalizedSelector) ?? [];
    for (const previous of previousRules) {
      const overlappingProperties = [...rule.properties]
        .filter((property) => previous.properties.has(property) && CSS_TRANSACTION_PROPERTIES.has(property))
        .sort();
      if (isConflictingGlobalPseudoOverride(rule.normalizedSelector, overlappingProperties)) {
        issues.push({
          kind: "semantic_conflict",
          file,
          source,
          selector: rule.selector,
          firstLine: previous.line,
          secondLine: rule.line,
          overlappingProperties,
          summary: `${source}:${rule.line} redefines ${rule.selector} from line ${previous.line}`,
          detail: `Both rules set high-impact pseudo-element properties (${overlappingProperties.join(", ")}), so the later CSS rule can erase the earlier visual layer.`
        });
        break;
      }
    }
    previousRules.push(rule);
    previousBySelector.set(rule.normalizedSelector, previousRules);
  }
  return issues;
}

function parseCssRuleRecords(source: string, css: string, startLine: number): CssRuleRecord[] {
  const withoutComments = maskCssComments(css);
  const rules: CssRuleRecord[] = [];
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = rulePattern.exec(withoutComments)) !== null) {
    const selectorText = (match[1] ?? "").trim();
    if (!selectorText || selectorText.startsWith("@") || selectorText.includes("@keyframes")) {
      continue;
    }
    const properties = parseCssTransactionProperties(match[2] ?? "");
    if (properties.size === 0) {
      continue;
    }
    const line = startLine + lineNumberAt(withoutComments, match.index) - 1;
    for (const selector of selectorText.split(",").map((item) => item.trim()).filter(Boolean)) {
      rules.push({
        selector,
        normalizedSelector: normalizeCssSelector(selector),
        properties,
        source,
        line
      });
    }
  }
  return rules;
}

function parseCssTransactionProperties(body: string): Set<string> {
  const properties = new Set<string>();
  for (const declaration of body.split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 1) {
      continue;
    }
    const property = normalizeCssProperty(declaration.slice(0, separator));
    if (property && CSS_TRANSACTION_PROPERTIES.has(property)) {
      properties.add(property);
    }
  }
  return properties;
}

function normalizeCssSelector(selector: string): string {
  return selector.replace(/\s+/g, "").toLowerCase();
}

function normalizeCssProperty(property: string): string {
  const normalized = property.trim().toLowerCase();
  if (normalized === "background" || normalized.startsWith("background-")) {
    return "background";
  }
  if (normalized === "animation" || normalized.startsWith("animation-")) {
    return "animation";
  }
  if (normalized === "border-radius" || normalized.startsWith("border-") && normalized.endsWith("-radius")) {
    return "border-radius";
  }
  return normalized;
}

function isConflictingGlobalPseudoOverride(selector: string, overlappingProperties: string[]): boolean {
  if (!/^(?:body|html|:root)(?::before|::before|:after|::after)$/i.test(selector)) {
    return false;
  }
  return overlappingProperties.length >= 2
    || overlappingProperties.includes("content") && overlappingProperties.some((property) => property !== "content");
}

function maskCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\r\n]/g, " "));
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  const end = Math.min(Math.max(index, 0), text.length);
  for (let i = 0; i < end; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

export function expectsWorkspaceModification(expectedSideEffects: string | undefined): boolean {
  return expectedSideEffects === "modify_workspace";
}

function validateCodingLoopToolCalls(toolCalls: CodingLoopToolCall[]): string | undefined {
  const invalid = toolCalls.find((call) => typeof call.action !== "string" || !call.action.trim());
  if (invalid) {
    return "tool_calls contained an empty or missing action value.";
  }
  const malformed = toolCalls
    .map((call) => validateLocalToolCallInputs(call))
    .find((message): message is string => Boolean(message));
  if (malformed) {
    return malformed;
  }
  return undefined;
}

function validateCodingLoopModelResult(result: CodingLoopModelResult): string | undefined {
  if (result.status === "continue" && result.tool_calls.length === 0) {
    return CONTINUE_WITHOUT_TOOL_CALLS_ERROR;
  }
  return validateCodingLoopToolCalls(result.tool_calls);
}

function completedResultFromRepairedBareContinue(
  result: CodingLoopModelResult,
  repairedText: string,
  validationError: string
): CodingLoopModelResult | undefined {
  if (validationError !== CONTINUE_WITHOUT_TOOL_CALLS_ERROR) {
    return undefined;
  }
  const repaired = parseJsonObject(repairedText);
  const hasMessage = typeof repaired.message === "string" && repaired.message.trim().length > 0;
  const hasSummary = typeof repaired.summary === "string" && repaired.summary.trim().length > 0;
  if (repaired.status !== "continue" || !Array.isArray(repaired.tool_calls) || repaired.tool_calls.length > 0 || (!hasMessage && !hasSummary)) {
    return undefined;
  }
  return {
    ...result,
    status: "completed",
    tool_calls: []
  };
}

function validateLocalToolCallInputs(call: CodingLoopToolCall): string | undefined {
  if (isToolSearchAction(call.action) || isDynamicCapabilityAction(call.action)) {
    return undefined;
  }
  try {
    const action = normalizeToolAction({ ...(call.inputs ?? {}), action: call.action ?? call.inputs?.action });
    return validateLocalToolActionInputs(action);
  } catch (error) {
    return `tool_call ${call.id ?? call.action ?? "unknown"} has invalid inputs: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function invalidCodingLoopModelResult(validationError: string, text: string): CodingLoopModelResult {
  return {
    status: "failed",
    message: [
      `Swarm could not repair the model tool call JSON: ${validationError}`,
      `Model output preview: ${truncateTextBytes(text, 2_000)}`
    ].join("\n"),
    summary: `Invalid model tool call JSON: ${validationError}`,
    tool_calls: [],
    files_touched: [],
    next_actions: ["Retry the request or narrow it so the model emits valid tool_calls with explicit action names."]
  };
}
