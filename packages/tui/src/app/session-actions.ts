import type { SwarmAppContext } from "./context.js";
import { addCustomProvider, loadSwarmSettings, setModelSelection, setProviderApiKey } from "@swarm/config";
import { refreshProviderModels } from "@swarm/providers";
import { OpenAIProvider } from "@swarm/providers";
import { assertToolActionAllowedBySandbox, sandboxDecisionFromUnknown } from "@swarm/tooling/tools";
import { normalizeToolAction, runLocalTool } from "@swarm/tooling/tools";
import { createToolApprovalRequest, decideToolPermission } from "@swarm/tooling/tools";
import type { ToolResult } from "@swarm/protocol";
import { parseSlashCommandLine } from "@swarm/tooling/extensions";
import type { StatusItemId } from "../status-line.js";
import { usageView } from "../usage-view.js";
import { answerFooter, formatExecutionResultDisplay } from "../result-display.js";
import { slashCommandTranscriptMessage, slashToolUseTranscriptMessage } from "../conversation-transcript.js";
import { resetConversationViewport } from "../conversation-layout.js";
import { renderPluginSlashCommandObjective, type PluginRecord } from "@swarm/tooling/extensions";
import { renderCustomCommandObjective, type CustomCommandRecord } from "@swarm/tooling/extensions";
import { customFieldOrder, fieldOrder, type SlashCommandResult } from "./types.js";
import { createOnboardState, detailPreview, isCustomProviderInput, parseCustomProviderInput, prepareSlashToolOutput, slashToolFailureResult, statusIcon, stripCommandDetailHint } from "./helpers.js";
import { formatApprovalRecord } from "./formatters.js";

export async function submitObjectiveImpl(ctx: SwarmAppContext, objective: string): Promise<void> {
  const { appendChatMessage, appendReadRootPreflightMessage, busy, chatSessionId, handleSlashCommand, pushError, recordAiDetail, runMode, runSandboxMode, runtime, setActionLogScrollOffset, setBusy, setConversationViewport, setLastSessionId, setLatestResultCard, setLoopActivityTimeline, setOnboard } = ctx;

    objective = objective.trim();
    if (!objective) {
      return;
    }
    setActionLogScrollOffset(0);
    setConversationViewport(resetConversationViewport());

    if (objective.startsWith("/")) {
      await handleSlashCommand(objective);
      return;
    }

    if (!runtime) {
      setOnboard(createOnboardState(true));
      return;
    }

    if (busy) {
      appendChatMessage({ role: "user", brief: objective });
      await runtime.sendUserMessage(objective).then((target) => {
        setLastSessionId(target.session_id);
      }).catch(pushError);
      return;
    }

    setBusy(true);
    setLoopActivityTimeline([]);
    setLatestResultCard(undefined);
    appendChatMessage({ role: "user", brief: objective });
    appendReadRootPreflightMessage(objective);
    try {
      const result = await runtime.run(objective, { mode: runMode, sandboxMode: runSandboxMode, tuiChatSessionId: chatSessionId.current });
      const display = formatExecutionResultDisplay(result, runtime);
      setLatestResultCard(result.result_card);
      recordAiDetail(display.detail);
      appendChatMessage({
        role: "assistant",
        brief: display.brief,
        detail: display.detail,
        preview: display.preview,
        footer: answerFooter(result.result_card)
      });
    } catch (error) {
      pushError(error);
    } finally {
      setBusy(false);
    }
  
}

export async function executePendingPlanImpl(ctx: SwarmAppContext): Promise<void> {
  const { appendChatMessage, pendingPlan, pushError, recordAiDetail, runtime, setBusy, setLatestResultCard, setLoopActivityTimeline, setPendingPlan, setTaskWorkState, setToolResults } = ctx;

    if (!runtime || !pendingPlan) {
      return;
    }
    const planned = pendingPlan;
    setPendingPlan(undefined);
    setBusy(true);
    setLoopActivityTimeline([]);
    setLatestResultCard(undefined);
    appendChatMessage({ role: "system", brief: "Executing approved swarm plan." });
    try {
      const result = await runtime.execute(planned);
      const display = formatExecutionResultDisplay(result, runtime);
      setLatestResultCard(result.result_card);
      recordAiDetail(display.detail);
      appendChatMessage({
        role: "assistant",
        brief: display.brief,
        detail: display.detail,
        preview: display.preview,
        footer: answerFooter(result.result_card)
      });
    } catch (error) {
      pushError(error);
    } finally {
      setBusy(false);
      setTaskWorkState({ taskStates: new Map(), taskTotal: 0, taskCompleted: 0 });
      setToolResults([]);
        setLoopActivityTimeline([]);
    }
  
}

export function advanceOnboardImpl(ctx: SwarmAppContext): void {
  const { createRuntime, onboard, refreshSettingsSurface, replaceChatTranscript, saveOnboarding, setOnboard, setRuntime } = ctx;

    const order = onboard.custom || isCustomProviderInput(onboard.values.provider) ? customFieldOrder : fieldOrder;
    const index = order.indexOf(onboard.field);
    if (index < order.length - 1) {
      setOnboard((state) => ({ ...state, field: order[index + 1], custom: isCustomProviderInput(state.values.provider) }));
      return;
    }

    try {
      void saveOnboarding().then((message) => {
        const nextRuntime = createRuntime();
        setRuntime(nextRuntime);
        refreshSettingsSurface(nextRuntime);
        replaceChatTranscript([{ role: "system", brief: message }]);
        setOnboard((state) => ({ ...state, enabled: false }));
      }).catch((error: unknown) => {
        setOnboard((state) => ({
          ...state,
          error: error instanceof Error ? error.message : String(error)
        }));
      });
    } catch (error) {
      setOnboard((state) => ({
        ...state,
        error: error instanceof Error ? error.message : String(error)
      }));
    }
  
}

export async function saveOnboardingImpl(ctx: SwarmAppContext): Promise<string> {
  const { onboard } = ctx;

    const values = onboard.values;
    const provider = values.provider.trim();
    if (!provider) {
      throw new Error("Provider is required.");
    }

    if (isCustomProviderInput(provider)) {
      const { id, protocol } = parseCustomProviderInput(provider);
      const model = values.customModel.trim();
      if (!id || !values.customBaseURL.trim() || !model) {
        throw new Error("Custom provider requires id, base URL, and model.");
      }
      addCustomProvider({
        id,
        name: values.customName.trim() || id,
        baseURL: values.customBaseURL.trim(),
        model,
        apiKey: values.apiKey.trim(),
        protocol,
        auth: protocol === "anthropic-messages" ? "x-api-key" : values.apiKey.trim() ? "bearer" : "none",
        apiKeyRequired: protocol === "anthropic-messages" ? true : undefined
      });
      const modelRef = `${id}/${model}`;
      const discovery = await refreshProviderModels(id);
      const discoveredModel = discovery.models[0] ? `${id}/${discovery.models[0]}` : modelRef;
      setModelSelection({
        defaultProvider: id,
        planner: values.planner.trim() || discoveredModel,
        worker: values.worker.trim() || discoveredModel,
        aggregator: values.aggregator.trim() || discoveredModel
      });
      return discovery.error
        ? `Provider configured. Model discovery failed: ${discovery.error}. Swarm chat ready with manual model.`
        : `Provider configured. Discovered ${discovery.models.length} models. Swarm chat ready.`;
    } else if (values.apiKey.trim()) {
      setProviderApiKey(provider, values.apiKey.trim());
    }

    if (!values.planner.trim() || !values.worker.trim() || !values.aggregator.trim()) {
      throw new Error("Planner, worker, and aggregator models are required.");
    }

    setModelSelection({
      defaultProvider: provider,
      planner: values.planner.trim(),
      worker: values.worker.trim(),
      aggregator: values.aggregator.trim()
    });
    return "Provider configured. Swarm chat ready. Enter an objective.";
  
}

export async function handleSlashCommandImpl(ctx: SwarmAppContext, commandLine: string): Promise<void> {
  const { appendChatMessage, appendChatTranscriptMessage, clearDetailState, pushError, recordAiDetail, recordCommandDetail, recordEventDetail, runSlashCommand } = ctx;

    try {
      const parsed = parseSlashCommandLine(commandLine);
      if (!parsed) {
        return;
      }
      appendChatTranscriptMessage(slashCommandTranscriptMessage(commandLine));
      const result = await runSlashCommand(parsed.command, parsed.args, parsed);
      if (result.detailSource === "ai") {
        recordAiDetail(result.detail ?? result.brief);
      } else if (result.detailSource === "event") {
        recordEventDetail(result.detail ?? result.brief);
      } else if (result.detail) {
        recordCommandDetail(result.detail);
      } else {
        clearDetailState();
      }
      const brief = result.detailSource === "ai" ? result.brief : stripCommandDetailHint(result.brief);
      appendChatMessage({
        role: "system",
        brief,
        detail: result.detail,
        preview: detailPreview(result.detail)
      });
    } catch (error) {
      pushError(error);
    }
  
}

export async function runPluginSlashCommandImpl(ctx: SwarmAppContext, command: {
      plugin: PluginRecord;
      contribution: PluginRecord["contributions"][number];
    }, rawArgs: string): Promise<SlashCommandResult> {
  const { runMode, runSandboxMode, runtime, setBusy, setLoopActivityTimeline } = ctx;

    if (!runtime) throw new Error("Runtime is not ready.");
    const objective = renderPluginSlashCommandObjective(command.plugin, command.contribution, rawArgs);
    setBusy(true);
    setLoopActivityTimeline([]);
    try {
      const result = await runtime.run(objective, { mode: runMode, sandboxMode: runSandboxMode });
      const display = formatExecutionResultDisplay(result, runtime);
      return {
        brief: `${display.brief} via /${command.contribution.id}.`,
        detail: display.detail,
        detailSource: "ai"
      };
    } finally {
      setBusy(false);
    }
  
}

export async function runCustomSlashCommandImpl(ctx: SwarmAppContext, command: CustomCommandRecord, rawArgs: string): Promise<SlashCommandResult> {
  const { runMode, runSandboxMode, runtime, setBusy, setLoopActivityTimeline } = ctx;

    if (!runtime) throw new Error("Runtime is not ready.");
    if (command.trust === "disabled" || command.trust === "untrusted") {
      throw new Error(`Custom command is not trusted in this workspace: /${command.name}`);
    }
    const objective = renderCustomCommandObjective(command, rawArgs);
    setBusy(true);
    setLoopActivityTimeline([]);
    try {
      const result = await runtime.run(objective, { mode: runMode, sandboxMode: runSandboxMode });
      const display = formatExecutionResultDisplay(result, runtime);
      return {
        brief: `${display.brief} via /${command.name}.`,
        detail: display.detail,
        detailSource: "ai"
      };
    } finally {
      setBusy(false);
    }
  
}

export async function executeSlashToolImpl(ctx: SwarmAppContext, inputs: Record<string, unknown>): Promise<SlashCommandResult> {
  const { appendChatTranscriptMessage, chatSessionId, requestToolApproval, runSandboxMode, runtime } = ctx;

    runtime?.ensureTuiChatSession(chatSessionId.current);
    const settings = loadSwarmSettings();
    const action = normalizeToolAction(inputs);
    appendChatTranscriptMessage(slashToolUseTranscriptMessage(action));
    const provider = new OpenAIProvider();
    const workspace = process.cwd();
    const result = await (async (): Promise<ToolResult> => {
      assertToolActionAllowedBySandbox(action, {
        writePolicy: runSandboxMode === "read-only" ? "read_only" : undefined,
        workspace
      });
      const permissionDecision = decideToolPermission(action, settings, { workspace });
      if (permissionDecision.decision === "deny") {
        throw new Error(`Tool action denied by ~/.swarm/settings.json permissions: ${action.type}`);
      }
      if (permissionDecision.decision === "ask") {
        const request = createToolApprovalRequest(action, permissionDecision);
        request.session_id = chatSessionId.current;
        request.task_id = `slash.${action.type}`;
        runtime?.events.emitEvent({ type: "approval", request, status: "pending" });
        const approved = await requestToolApproval(request);
        runtime?.events.emitEvent({ type: "approval", request, status: approved ? "approved" : "denied" });
        if (!approved) {
          throw new Error(`Tool action denied: ${action.type}`);
        }
      }
      return runLocalTool(action, {
        workspace,
        settings,
        sessionId: chatSessionId.current,
        taskId: `slash.${action.type}`,
        serverWebSearch: (searchAction) => provider.webSearch(searchAction)
      });
    })().catch((error: unknown) => slashToolFailureResult(action.type, error));
    const sandbox = sandboxDecisionFromUnknown(result.metadata?.sandbox ?? result.data);
    const prepared = await prepareSlashToolOutput(chatSessionId.current, `slash.${action.type}`, result);
    runtime?.events.emitEvent({
      type: "tool_result",
      session_id: chatSessionId.current,
      task_id: `slash.${action.type}`,
      title: "TUI slash tool",
      action: action.type,
      summary: result.summary,
      content: prepared.content,
      status: result.status,
      outputRef: prepared.outputRef,
      errorCode: result.errorCode,
      recoverySuggestion: result.recoverySuggestion,
      sandbox
    });
    return {
      brief: `${result.summary}${result.recoverySuggestion ? ` Recovery: ${result.recoverySuggestion}` : ""}${prepared.outputRef ? " (full output saved)" : ""}.`,
      detail: prepared.detail
    };
  
}

export function renderTaskDetailImpl(ctx: SwarmAppContext): string {
  const { taskCompleted, taskStates, taskTotal, toolResults } = ctx;

    const taskRows = [...taskStates.entries()].map(([id, state]) =>
      `${statusIcon(state.status)} ${id}${state.attempt ? ` #${state.attempt}` : ""}: ${state.title || "(untitled)"} [${state.status}]`
    );
    const toolRows = toolResults.map((result) =>
      [
        `${result.task_id}${result.attempt ? ` #${result.attempt}` : ""}`,
        `${result.action} [${result.status ?? "unknown"}${result.errorCode ? `/${result.errorCode}` : ""}]`,
        result.summary,
        result.outputRef ? `Full output: ${result.outputRef}` : undefined,
        result.recoverySuggestion ? `Recovery: ${result.recoverySuggestion}` : undefined
      ].filter(Boolean).join(" - ")
    );
    return [
      `Tasks ${taskCompleted}/${taskTotal}`,
      "",
      taskRows.length ? taskRows.join("\n") : "No task state yet.",
      "",
      "Tool Results",
      "",
      toolRows.length ? toolRows.join("\n") : "No tool output yet."
    ].join("\n");
  
}

export function openStatusItemImpl(ctx: SwarmAppContext, id: StatusItemId): void {
  const { lastSessionId, runtime, setDetailOpen, setDetailScroll, setLatestDetail, setLatestDetailSource, setMainPane, setTicketSelection } = ctx;

    if (id === "search") {
      return;
    }
    if (id === "tickets") {
      setTicketSelection(0);
      setMainPane("tickets");
      return;
    }
    let detail: string;
    if (id === "approvals") {
      const rows = runtime?.listRecentApprovalsForWorkspace(80) ?? [];
      detail = rows.length ? rows.map(formatApprovalRecord).join("\n\n") : "No approvals recorded.";
    } else if (runtime) {
      detail = usageView({ database: runtime.database.db, settings: loadSwarmSettings(runtime.workspaceRoot()), sessionId: lastSessionId }).detail;
    } else {
      detail = "Runtime is not ready.";
    }
    setLatestDetail(detail);
    setLatestDetailSource("event");
    setDetailScroll(0);
    setDetailOpen(true);
  
}
