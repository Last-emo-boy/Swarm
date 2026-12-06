import type { RunMode, RunSandboxMode } from "../execution-router.js";
import type { ExecutionResult } from "../orchestrator.js";
import { declaredToolTaskFileScope, declaredToolTaskWritePolicy } from "@swarm/tooling/tools";
import type { CapturedRuntimeEvent, HeadlessMcpConfig, HeadlessOperation, HeadlessPermissionMode, HeadlessPromptCustomization, HeadlessRunBudget, HeadlessTelemetry, HeadlessToolPolicy, HeadlessTrajectory, HeadlessTrajectoryStep } from "./types.js";
import { buildToolCallId, findFirstModelName, sanitizePart, SWARM_VERSION, truncateText } from "./helpers.js";

export function buildHeadlessTrajectory(input: {
  objective: string;
  workspace: string;
  mode: RunMode;
  permissionMode?: HeadlessPermissionMode;
  sandboxMode?: RunSandboxMode;
  operation?: HeadlessOperation;
  resumeSessionId?: string;
  budget?: HeadlessRunBudget;
  toolPolicy?: HeadlessToolPolicy;
  additionalReadDirectories?: string[];
  promptCustomization?: HeadlessPromptCustomization;
  mcpConfig?: HeadlessMcpConfig;
  activatedSkills?: string[];
  startedAt: string;
  endedAt: string;
  durationMs: number;
  capturedEvents: CapturedRuntimeEvent[];
  result?: ExecutionResult;
  error?: Error;
}, telemetry: HeadlessTelemetry): HeadlessTrajectory {
  const steps: HeadlessTrajectoryStep[] = [];
  let stepId = 1;
  steps.push({
    step_id: stepId++,
    timestamp: input.startedAt,
    source: "user",
    message: input.objective
  });

  const firstModel = findFirstModelName(input.capturedEvents);
  for (const captured of input.capturedEvents) {
    const timestamp = captured.at;
    const event = captured.event;
    if (event.type === "controller") {
      steps.push({
        step_id: stepId++,
        timestamp,
        source: "system",
        message: `route ${event.action}: ${event.reason}`,
        extra: {
          confidence: event.confidence,
          instruction: event.instruction,
          details: event.details
        }
      });
      continue;
    }
    if (event.type === "agent_spawn_decision") {
      steps.push({
        step_id: stepId++,
        timestamp,
        source: "system",
        message: `spawn ${event.worker_id} -> ${event.decision.agent_spec_id}/${event.decision.invocation_mode}`,
        extra: {
          parent_session_id: event.parent_session_id,
          confidence: event.decision.confidence,
          reason: event.decision.reason,
          display_name: event.decision.display_name,
          role_title: event.decision.role_title,
          objective: event.task_packet.objective,
          write_policy: event.task_packet.write_policy,
          file_scope: event.task_packet.file_scope,
          allowed_tools: event.task_packet.allowed_tools
        }
      });
      continue;
    }
    if (event.type === "plan") {
      steps.push({
        step_id: stepId++,
        timestamp,
        source: "system",
        message: `plan ${event.session_id}: ${event.plan.summary}`,
        extra: {
          objective: event.plan.objective,
          intent: event.plan.intent,
          tasks: event.plan.tasks.map((task) => {
            const inputs = task.inputs && typeof task.inputs === "object" ? task.inputs : {};
            return {
              task_id: task.task_id,
              title: task.title,
              status: task.status,
              required_capabilities: task.required_capabilities,
              action: typeof inputs.action === "string" ? inputs.action : undefined,
              write_policy: declaredToolTaskWritePolicy(inputs),
              file_scope: declaredToolTaskFileScope(inputs)
            };
          }),
          final_artifact: event.plan.final_artifact
        }
      });
      continue;
    }
    if (event.type === "review_completed") {
      steps.push({
        step_id: stepId++,
        timestamp,
        source: "system",
        message: `review ${event.result.verdict} (${event.result.score}) ${event.result.summary}`,
        extra: {
          review: event.result
        }
      });
      continue;
    }
    if (event.type === "verification_completed") {
      steps.push({
        step_id: stepId++,
        timestamp,
        source: "system",
        message: `verify ${event.result.status}: ${event.result.summary}`,
        extra: {
          verification: event.result
        }
      });
      continue;
    }
    if (event.type === "tool_result") {
      const toolCallId = buildToolCallId(event);
      steps.push({
        step_id: stepId++,
        timestamp,
        source: "agent",
        model_name: firstModel,
        message: event.summary || event.action,
        tool_calls: [{
          tool_call_id: toolCallId,
          function_name: event.action,
          arguments: {
            task_id: event.task_id,
            title: event.title,
            status: event.status,
            attempt: event.attempt,
            capability: event.capability,
            write_policy: event.write_policy,
            file_scope: event.file_scope
          },
          extra: {
            errorCode: event.errorCode,
            recoverySuggestion: event.recoverySuggestion,
            recovery: event.recovery,
            outputRef: event.outputRef,
            write_policy: event.write_policy,
            file_scope: event.file_scope
          }
        }],
        observation: {
          results: [{
            source_call_id: toolCallId,
            content: truncateText(event.content ?? event.summary, 20_000),
            extra: {
              status: event.status,
              errorCode: event.errorCode,
              recoverySuggestion: event.recoverySuggestion,
              recovery: event.recovery,
              outputRef: event.outputRef,
              write_policy: event.write_policy,
              file_scope: event.file_scope
            }
          }]
        },
        extra: {
          action: event.action,
          title: event.title,
          task_id: event.task_id,
          status: event.status,
          capability: event.capability,
          recovery: event.recovery,
          write_policy: event.write_policy,
          file_scope: event.file_scope
        }
      });
      continue;
    }
    if (event.type === "final") {
      steps.push({
        step_id: stepId++,
        timestamp,
        source: "agent",
        model_name: firstModel,
        message: event.content,
        extra: {
          status: event.status ?? "completed",
          artifact_path: event.artifact_path,
          outcome: event.outcome
        }
      });
    }
  }

  if (input.error) {
    steps.push({
      step_id: stepId++,
      timestamp: input.endedAt,
      source: "system",
      message: `error: ${input.error.message}`
    });
  }

  const result = input.result;
  const usage = telemetry.llm;
  const outcome = result?.outcome;
  const totalCompletionTokens = usage.output_tokens || undefined;
  const totalPromptTokens = usage.input_tokens || undefined;
  const totalCachedTokens = usage.cached_input_tokens || undefined;

  return {
    schema_version: "ATIF-v1.7",
    session_id: result?.session_id ?? telemetry.session_id,
    trajectory_id: result?.session_id ?? telemetry.session_id ?? `swarm-${sanitizePart(input.objective).slice(0, 32)}-${Date.now()}`,
    agent: {
      name: "swarm",
      version: SWARM_VERSION,
      model_name: firstModel,
      extra: {
        mode: input.mode,
        permission_mode: input.permissionMode,
        sandbox_mode: input.sandboxMode,
        operation: input.operation,
        resume_session_id: input.resumeSessionId,
        budget: input.budget,
        tool_policy: input.toolPolicy,
        additional_read_directories: input.additionalReadDirectories,
        prompt_customization: input.promptCustomization,
        mcp_config: input.mcpConfig,
        activated_skills: input.activatedSkills,
        workspace: input.workspace,
        swarm_version: SWARM_VERSION
      }
    },
    steps,
    notes: "Generated from Swarm CLI headless runtime events.",
    final_metrics: {
      total_prompt_tokens: totalPromptTokens,
      total_completion_tokens: totalCompletionTokens,
      total_cached_tokens: totalCachedTokens,
      total_steps: steps.length,
      extra: {
        tool_results: telemetry.tool_results,
        approvals: telemetry.approvals,
        workers: telemetry.workers,
        event_counts: telemetry.event_counts,
        result_status: result?.status ?? (input.error ? "failed" : "completed"),
        outcome
      }
    },
    extra: {
      mode: input.mode,
      permission_mode: input.permissionMode,
      sandbox_mode: input.sandboxMode,
      operation: input.operation,
      resume_session_id: input.resumeSessionId,
      budget: input.budget,
      tool_policy: input.toolPolicy,
      additional_read_directories: input.additionalReadDirectories,
      prompt_customization: input.promptCustomization,
      mcp_config: input.mcpConfig,
      activated_skills: input.activatedSkills,
      objective: input.objective,
      workspace: input.workspace,
      started_at: input.startedAt,
      ended_at: input.endedAt,
      duration_ms: input.durationMs
    }
  };
}
