import { resolve as resolvePath } from "node:path";
import { buildHeadlessResumeHint, buildHeadlessRunArtifacts, resolveHeadlessSessionId, writeJsonArtifact, type CapturedRuntimeEvent, type HeadlessResumePreflight, type HeadlessRunBudget, type HeadlessOperation, type HeadlessPermissionMode, type HeadlessToolPolicy } from "@swarm/runtime";
import { installHeadlessStdoutGuard, type HeadlessStreamRecordInput } from "@swarm/runtime";
import type { RunSandboxMode } from "@swarm/runtime";
import type { GeneratedPlan } from "@swarm/protocol";
import { restoreSessionFromRow } from "@swarm/gateway/sessions";
import type { SessionRow } from "@swarm/storage";
import { decideResumeExecution } from "@swarm/tui";
import { type HeadlessApprovalMode, normalizeHeadlessPermissionMode, normalizeOptionalPath, normalizeOptionalValue, parseBooleanOption, type ParsedHeadlessMcpConfigOptions, type ParsedHeadlessPromptOptions, parseHeadlessAdditionalReadDirectories, parseHeadlessApprovalMode, parseHeadlessBudgetOptions, parseHeadlessMcpConfigOptions, parseHeadlessOutputFormat, parseHeadlessPermissionModeOption, parseHeadlessPromptOptions, parseHeadlessSandboxModeOption, parseHeadlessSkillOptions, parseHeadlessToolPolicyOptions, parsePositiveIntegerOption, parseRunArgs, parseRunMode } from "./args.js";

export async function runHeadless(values: string[]): Promise<void> {
  let parsed: { options: Record<string, string>; objective: string };
  try {
    parsed = parseRunArgs(values);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  const { options, objective } = parsed;
  const requestedResumeSessionId = normalizeOptionalValue(options.resume);
  const continueRequested = parseBooleanOption(options["continue"]);
  if (requestedResumeSessionId && continueRequested) {
    console.error("Use either --resume <session_id> or --continue, not both.");
    process.exitCode = 1;
    return;
  }
  const resumeRequested = Boolean(requestedResumeSessionId || continueRequested);
  if (!objective && !resumeRequested) {
    console.error("Usage: swarm run [--mode auto|chat|coding_loop|full_swarm] [--resume <session_id>|--continue] [--max-turns N] [--max-tool-calls N] [--allowed-tools A,B] [--disallowed-tools A,B] [--add-dir DIR] [--skill NAME] [--skills A,B] [--mcp-config JSON_OR_FILE] [--strict-mcp-config] [--system-prompt TEXT|--system-prompt-file FILE] [--append-system-prompt TEXT|--append-system-prompt-file FILE] [--permission-mode ask|auto-edit|full-auto|yolo] [--approval-mode fail|wait] [--approval-timeout-ms N] [--sandbox workspace-write|read-only] [--read-only] [--workspace <path>] [--json|--stream-json|--output-format text|json|stream-json] [--report <path>] [--telemetry <path>] [--trajectory <path>] <objective>");
    process.exitCode = 1;
    return;
  }

  const requestedMode = parseRunMode(options.mode);
  const mode = resumeRequested ? "coding_loop" : requestedMode;
  let outputFormat: "text" | "json" | "stream-json";
  let requestedPermissionMode: HeadlessPermissionMode | undefined;
  let approvalMode: HeadlessApprovalMode;
  let approvalTimeoutMs: number | undefined;
  let sandboxMode: RunSandboxMode;
  let budget: HeadlessRunBudget | undefined;
  let toolPolicy: HeadlessToolPolicy | undefined;
  let additionalReadDirectories: string[] | undefined;
  let promptOptions: ParsedHeadlessPromptOptions | undefined;
  let mcpOptions: ParsedHeadlessMcpConfigOptions | undefined;
  let activatedSkills: string[] | undefined;
  try {
    outputFormat = parseHeadlessOutputFormat(options["output-format"]);
    requestedPermissionMode = parseHeadlessPermissionModeOption(options["permission-mode"]);
    approvalMode = parseHeadlessApprovalMode(options["approval-mode"]);
    approvalTimeoutMs = parsePositiveIntegerOption(options, "approval-timeout-ms");
    sandboxMode = parseHeadlessSandboxModeOption(options.sandbox, parseBooleanOption(options["read-only"]));
    budget = parseHeadlessBudgetOptions(options);
    toolPolicy = parseHeadlessToolPolicyOptions(options);
    additionalReadDirectories = parseHeadlessAdditionalReadDirectories(options);
    promptOptions = parseHeadlessPromptOptions(options);
    activatedSkills = parseHeadlessSkillOptions(options);
    const { loadRuntimeMcpConfigSources } = await import("@swarm/tooling/extensions");
    mcpOptions = parseHeadlessMcpConfigOptions(options, loadRuntimeMcpConfigSources);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  if (parseBooleanOption(options.yolo)) {
    if (requestedPermissionMode && requestedPermissionMode !== "yolo") {
      console.error("Use either --yolo or --permission-mode, not both.");
      process.exitCode = 1;
      return;
    }
    requestedPermissionMode = "yolo";
  }
  if (requestedPermissionMode) {
    process.env.SWARM_PERMISSION_MODE = requestedPermissionMode;
  }

  const [{ formatModelReadinessProblems }, { OpenAIProvider }] = await Promise.all([
    import("@swarm/config"),
    import("@swarm/providers")
  ]);
  const providerPreflight = new OpenAIProvider();
  if (!providerPreflight.enabled) {
    console.error("No usable model provider is configured.");
    for (const line of formatModelReadinessProblems(providerPreflight.readiness())) {
      console.error(`- ${line}`);
    }
    console.error('Run "swarm onboard" or fix ~/.swarm/settings.json and ~/.swarm/config.json.');
    process.exitCode = 1;
    return;
  }

  const { SwarmRuntime } = await import("@swarm/runtime");
  const { createHeadlessApprovalHandler } = await import("@swarm/gateway/approvals");
  const { formatHeadlessProgress } = await import("@swarm/runtime");
  const jsonOutput = parseBooleanOption(options.json) || outputFormat === "json";
  const streamJsonOutput = parseBooleanOption(options["stream-json"]) || outputFormat === "stream-json";
  if (jsonOutput && streamJsonOutput) {
    console.error("Use either --json or --stream-json, not both.");
    process.exitCode = 1;
    return;
  }
  const reportPath = normalizeOptionalPath(options.report);
  const telemetryPath = normalizeOptionalPath(options.telemetry);
  const trajectoryPath = normalizeOptionalPath(options.trajectory);
  const absoluteReportPath = reportPath ? resolvePath(reportPath) : undefined;
  const absoluteTelemetryPath = telemetryPath ? resolvePath(telemetryPath) : undefined;
  const absoluteTrajectoryPath = trajectoryPath ? resolvePath(trajectoryPath) : undefined;
  const capturedEvents: CapturedRuntimeEvent[] = [];
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  let stdoutBrokenPipe = false;
  let runtimeForBrokenPipe: { requestStopActiveWork(reason?: string): boolean; interrupt(reason: string): void } | undefined;
  const stdoutGuard = installHeadlessStdoutGuard({
    enabled: jsonOutput || streamJsonOutput,
    onBrokenPipe: () => {
      stdoutBrokenPipe = true;
      const message = "stdout pipe closed; stopping active Swarm work.";
      const stopRequested = runtimeForBrokenPipe?.requestStopActiveWork(message);
      if (runtimeForBrokenPipe && !stopRequested) {
        runtimeForBrokenPipe.interrupt(message);
      }
    }
  });
  let runtimeForApproval: InstanceType<typeof SwarmRuntime> | undefined;
  const runtime = new SwarmRuntime({
    workspace: options.workspace,
    mcpConfig: mcpOptions?.runtime,
    approvalHandler: (request) => {
      if (!runtimeForApproval) {
        throw new Error("Headless approval runtime is not ready.");
      }
      return createHeadlessApprovalHandler({
        runtime: runtimeForApproval,
        mode: approvalMode,
        workspace: options.workspace,
        timeoutMs: approvalTimeoutMs,
        streamJsonOutput
      })(request);
    }
  });
  runtimeForApproval = runtime;
  runtimeForBrokenPipe = runtime;
  const permissionMode = normalizeHeadlessPermissionMode(runtime.settings.permissions.defaultMode);
  let operation: HeadlessOperation = "run";
  let resumeSessionId: string | undefined;
  let resumeRow: SessionRow | undefined;
  let resumePreflight: HeadlessResumePreflight | undefined;
  let artifactObjective = objective;
  if (resumeRequested) {
    operation = continueRequested ? "continue" : "resume";
    resumeSessionId = requestedResumeSessionId ?? runtime.listRecentSessionsForWorkspace(1)[0]?.session_id;
    if (!resumeSessionId) {
      console.error(continueRequested ? "No recent session found for --continue." : "Missing --resume session id.");
      runtime.dispose();
      stdoutGuard.restore();
      process.exitCode = 1;
      return;
    }
    resumeRow = runtime.sessionStore.get(resumeSessionId);
    if (!resumeRow) {
      console.error(`Unknown session: ${resumeSessionId}`);
      runtime.dispose();
      stdoutGuard.restore();
      process.exitCode = 1;
      return;
    }
    try {
      const execution = decideResumeExecution({
        command: operation,
        sessionId: resumeSessionId,
        hasStoredPlan: Boolean(resumeRow.plan_json),
        instruction: objective
      });
      resumePreflight = {
        command: operation,
        route: execution.route,
        instruction: execution.instruction,
        detail: runtime.renderResumePreflight({
          sessionId: resumeSessionId,
          instruction: execution.instruction,
          sandboxMode,
          command: operation,
          route: execution.route
        })
      };
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      runtime.dispose();
      stdoutGuard.restore();
      process.exitCode = 1;
      return;
    }
    if (!jsonOutput && !streamJsonOutput && resumePreflight) {
      console.error(resumePreflight.detail);
      console.error("");
    }
    const operationLabel = operation === "continue" ? "Continue" : "Resume";
    artifactObjective = resumePreflight.instruction
      ? `${operationLabel} ${resumeSessionId}: ${resumePreflight.instruction}`
      : `${operationLabel} ${resumeSessionId}: ${resumeRow.objective}`;
  }
  const writeStreamRecord = (record: HeadlessStreamRecordInput) => {
    return stdoutGuard.writeRecord(record);
  };
  if (streamJsonOutput) {
    writeStreamRecord({
      type: "run_start",
      at: startedAt,
      objective: artifactObjective,
      workspace: runtime.workspaceRoot(),
      mode,
      permission_mode: permissionMode,
      sandbox_mode: sandboxMode,
      operation,
      resume_session_id: resumeSessionId,
      resume_preflight: resumePreflight,
      budget,
      tool_policy: toolPolicy,
      additional_read_directories: additionalReadDirectories,
      prompt_customization: promptOptions?.customization,
      mcp_config: mcpOptions?.metadata,
      activated_skills: activatedSkills
    });
  }
  let result: Awaited<ReturnType<typeof runtime.run>> | undefined;
  let runError: Error | undefined;
  let receivedSignal: NodeJS.Signals | undefined;
  let signalCount = 0;
  let cleanedUp = false;
  let unsubscribe: () => void = () => undefined;
  const cleanupRuntime = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    unsubscribe();
    runtime.dispose();
  };
  const handleSignal = (signal: NodeJS.Signals) => {
    signalCount += 1;
    receivedSignal = signal;
    process.exitCode = signal === "SIGINT" ? 130 : 143;
    const sessionId = resolveHeadlessSessionId({ capturedEvents, result });
    const resumeHint = buildHeadlessResumeHint(sessionId);
    const message = `Received ${signal}; stopping active Swarm work at the next safe boundary.`;
    if (streamJsonOutput) {
      writeStreamRecord({
        type: "run_signal",
        at: new Date().toISOString(),
        signal,
        message,
        session_id: sessionId,
        resume_hint: resumeHint
      });
    } else {
      console.error(message);
      if (resumeHint) {
        console.error(resumeHint);
      }
      console.error("Press Ctrl+C again to exit immediately.");
    }
    const stopRequested = runtime.requestStopActiveWork(message);
    if (!stopRequested) {
      runtime.interrupt(message);
    }
    if (signalCount > 1) {
      cleanupRuntime();
      process.exit(process.exitCode ?? 1);
    }
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);
  unsubscribe = runtime.events.onEvent((event) => {
    const captured = { at: new Date().toISOString(), event };
    capturedEvents.push(captured);
    if (streamJsonOutput) {
      writeStreamRecord({
        type: "runtime_event",
        at: captured.at,
        event
      });
      return;
    }
    const progress = formatHeadlessProgress(event);
    if (progress) {
      console.error(progress);
    }
  });

  try {
    result = resumeSessionId
      ? resumePreflight?.route === "stored_plan"
        ? await runtime.execute({
            session: restoreSessionFromRow(resumeRow!),
            plan: JSON.parse(resumeRow!.plan_json!) as GeneratedPlan
          })
        : await runtime.executeWorkSession({
            session_id: resumeSessionId,
            prompt: runtime.buildResumePrompt(resumeSessionId, resumePreflight?.instruction ?? objective),
            maxTurns: budget?.max_turns,
            maxToolCalls: budget?.max_tool_calls,
            sandboxMode,
            allowedTools: toolPolicy?.allowed_tools,
            disallowedTools: toolPolicy?.disallowed_tools,
            additionalReadDirectories,
            systemPrompt: promptOptions?.systemPrompt,
            appendSystemPrompt: promptOptions?.appendSystemPrompt,
            skills: activatedSkills
          })
      : await runtime.run(objective, {
          mode,
          maxTurns: budget?.max_turns,
          maxToolCalls: budget?.max_tool_calls,
          sandboxMode,
          allowedTools: toolPolicy?.allowed_tools,
          disallowedTools: toolPolicy?.disallowed_tools,
          additionalReadDirectories,
          systemPrompt: promptOptions?.systemPrompt,
          appendSystemPrompt: promptOptions?.appendSystemPrompt,
          skills: activatedSkills
        });
  } catch (error) {
    runError = error instanceof Error ? error : new Error(String(error));
    if (!receivedSignal && !stdoutBrokenPipe) {
      process.exitCode = 1;
    }
  } finally {
    const endedAtMs = Date.now();
    const endedAt = new Date(endedAtMs).toISOString();
    const artifacts = buildHeadlessRunArtifacts({
      objective: artifactObjective,
      workspace: runtime.workspaceRoot(),
      mode,
      permissionMode,
      sandboxMode,
      operation,
      resumeSessionId,
      resumePreflight,
      budget,
      toolPolicy,
      additionalReadDirectories,
      promptCustomization: promptOptions?.customization,
      mcpConfig: mcpOptions?.metadata,
      activatedSkills,
      startedAt,
      endedAt,
      durationMs: endedAtMs - startedAtMs,
      capturedEvents,
      result,
      error: runError,
      reportPath: absoluteReportPath,
      telemetryPath: absoluteTelemetryPath,
      trajectoryPath: absoluteTrajectoryPath,
      debugLogPath: runtime.debug?.logPath
    });
    if (absoluteReportPath) {
      writeJsonArtifact(absoluteReportPath, artifacts.report);
    }
    if (absoluteTelemetryPath) {
      writeJsonArtifact(absoluteTelemetryPath, artifacts.telemetry);
    }
    if (absoluteTrajectoryPath) {
      writeJsonArtifact(absoluteTrajectoryPath, artifacts.trajectory);
    }

    const sessionId = resolveHeadlessSessionId({ capturedEvents, result });
    const resumeHint = buildHeadlessResumeHint(sessionId);
    if (stdoutGuard.brokenPipe()) {
      // Downstream has closed stdout; avoid emitting fallback text into stderr from guarded console methods.
    } else if (streamJsonOutput) {
      writeStreamRecord({
        type: "run_end",
        at: endedAt,
        status: artifacts.report.status,
        session_id: sessionId,
        duration_ms: endedAtMs - startedAtMs,
        report: artifacts.report,
        resume_hint: receivedSignal || runError ? resumeHint : undefined
      });
    } else if (jsonOutput) {
      stdoutGuard.writeLine(JSON.stringify(artifacts.report, null, 2));
    } else if (result) {
      console.log(result.content);
      if (result.outcome) {
        console.log("");
        console.log("Outcome:");
        console.log(`  changed_files: ${result.outcome.changed_files.length ? result.outcome.changed_files.join(", ") : "none"}`);
        console.log(`  checks: ${result.outcome.tests_run.length ? result.outcome.tests_run.join(", ") : "none"}`);
        if (result.outcome.intermediate_artifacts.length) {
          console.log(`  artifacts: ${result.outcome.intermediate_artifacts.join(", ")}`);
        }
      }
    } else if (runError) {
      console.error(runError.message);
      if (resumeHint) {
        console.error(resumeHint);
      }
    }
    cleanupRuntime();
    stdoutGuard.restore();
  }
}

export async function launchChat(options: { forceOnboarding?: boolean } = {}): Promise<void> {
  const [{ render }, React, { SwarmChatApp }] = await Promise.all([
    import("@swarm/tui-renderer"),
    import("react"),
    import("@swarm/tui")
  ]);
  await render(React.default.createElement(SwarmChatApp, options)).waitUntilExit();
}
