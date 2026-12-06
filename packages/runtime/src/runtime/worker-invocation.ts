import type { RuntimeHost } from "./types.js";
import { randomUUID } from "node:crypto";
import { emitLegacyDirectInvokeAdapterTelemetry } from "../legacy-direct-invoke-telemetry.js";
import { CodingAgentLoop } from "../coding-agent-loop.js";
import { harnessWorker } from "../harness-worker.js";
import type { AgentInvocationRequest } from "@swarm/tooling/extensions";
import type { ToolResult } from "@swarm/protocol";
import type { HandoffSessionRecord } from "@swarm/storage";
import { delegatedToolStatus, workerStatusFromExecutionStatus } from "../execution-status.js";
import { firstLine } from "../common-utilities.js";
import { evaluateDelegationRoi, buildAgentTaskPacket, renderAgentRuntimeInstructions, renderAgentTaskPrompt, snapshotAgentPermissionContext, settingsForAgentTask } from "../agent-task-construction.js";
import { withWorkerIdentityFallback, stripEphemeralAgentDecision, stripEphemeralAgentPersona } from "../worker-identity.js";
import { HANDOFF_LEASE_TTL_MS } from "./types.js";

  export async function invokeAgentImpl(host: RuntimeHost, request: AgentInvocationRequest): Promise<ToolResult> {
    const roiDecision = evaluateDelegationRoi(request);
    if (!roiDecision.allow) {
      host.events.emitEvent({
        type: "controller",
        id: `delegate_roi_${randomUUID()}`,
        action: "delegate_roi_gate",
        reason: roiDecision.reason,
        instruction: request.task
      });
      return {
        action: "agent.delegate",
        status: "failed",
        summary: `Delegation skipped by ROI gate: ${roiDecision.reason}`,
        content: roiDecision.reason,
        errorCode: "DELEGATION_ROI_GATE",
        retryable: false,
        recoverable: true,
        recoverySuggestion: "Keep this work in the main coding loop or provide a broader file scope / explicit parallel workstream.",
        metadata: {
          roi_gate: roiDecision,
          request: {
            capability: request.capability,
            file_scope: request.file_scope ?? [],
            preferred_agent_spec_id: request.preferred_agent_spec_id,
            preferred_mode: request.preferred_mode
          }
        }
      };
    }
    host.checkWorkerBudget(request.parent_session_id);
    const workerLimits = host.workerLimits(request.parent_session_id);
    const maxParallelTasks = Math.max(1, Math.min(workerLimits.maxAgents, workerLimits.maxParallelTasks));
    const permissionSnapshot = request.permission_snapshot ?? snapshotAgentPermissionContext(host.settings);
    const workerId = `worker_${randomUUID()}`;
    const decision = await host.decideAgentSpawn(request);
    const spec = host.getAgentSpec(decision.agent_spec_id) ?? host.getAgentSpec("researcher");
    if (!spec) {
      throw new Error("No agent specs are available.");
    }
    const workerDecision = withWorkerIdentityFallback(decision, workerId, request, spec);
    const taskPacket = buildAgentTaskPacket(request, spec, workerDecision, permissionSnapshot);
    taskPacket.relevant_context = [
      host.renderWorkspaceFreshnessContract({
        sessionId: request.parent_session_id,
        fileScope: taskPacket.file_scope,
        reason: "starting an internal worker from parent session context"
      }),
      taskPacket.relevant_context
    ].filter(Boolean).join("\n\n");
    const durableTaskPacket = stripEphemeralAgentPersona(taskPacket);
    const durableDecision = stripEphemeralAgentDecision(workerDecision);
    const handoffId = workerDecision.invocation_mode === "handoff" ? `handoff_${randomUUID()}` : undefined;
    const activeWorkers = host.listActiveWorkers(request.parent_session_id);
    const runningWorkers = activeWorkers.filter((item) => item.status === "running").length;
    const pendingWorkers = activeWorkers.filter((item) => item.status === "pending").length;
    const queuedForSlot = pendingWorkers > 0 || runningWorkers >= maxParallelTasks;
    const initialBlockedReason = queuedForSlot
      ? host.workerSlotBlockedReason(runningWorkers, maxParallelTasks, pendingWorkers + 1)
      : undefined;
    const worker = host.workerStateStore.create({
      worker_id: workerId,
      display_name: workerDecision.display_name,
      role_title: workerDecision.role_title,
      parent_session_id: request.parent_session_id,
      capability: request.capability,
      objective: request.task,
      status: queuedForSlot ? "pending" : "running",
      agent_spec_id: spec.id,
      invocation_mode: workerDecision.invocation_mode,
      handoff_id: handoffId,
      file_scope: taskPacket.file_scope,
      tool_budget: taskPacket.budget,
      persona_snapshot: durableTaskPacket.persona_snapshot,
      task_packet: durableTaskPacket,
      output_contract: taskPacket.expected_output,
      spawn_reason: workerDecision.reason || request.spawn_reason,
      requested_by: request.requested_by,
      blocked_reason: initialBlockedReason
    });
    host.events.emitEvent({
      type: "agent_spawn_decision",
      worker_id: workerId,
      parent_session_id: request.parent_session_id,
      decision: durableDecision,
      task_packet: durableTaskPacket
    });
    host.writeBlackboardEvidence(request.parent_session_id, {
      key: `decision.spawn.${workerId}`,
      type: "decision",
      value: { worker_id: workerId, decision: durableDecision, task_packet: durableTaskPacket },
      tags: ["decision", "spawn", spec.id, workerDecision.invocation_mode],
      created_by: { agent_id: "main_swarm", role: "controller" }
    });
    const ownership = await host.dispatchWorkerOwnershipAssignment({
      worker,
      spec,
      request,
      decision: durableDecision,
      taskPacket: durableTaskPacket,
      handoffId
    });
    if (!ownership.assignment_delivered) {
      const message = `Worker assignment was not delivered to ${ownership.worker_actor_id}.`;
      const failedWorker = host.workerStateStore.setResult({
        worker_id: workerId,
        status: "failed",
        last_result: message
      });
      host.emitWorkerProtocolEnvelope(ownership, "task.reject", "worker.assignment.rejected", {
        status: "rejected",
        worker_status: failedWorker.status,
        message,
        reason: "assignment_not_delivered",
        recoverable: true
      });
      host.events.emitEvent({ type: "worker", worker: failedWorker, status: failedWorker.status, message });
      return {
        action: "agent.delegate",
        status: "failed",
        summary: `${spec.name} rejected assignment: ${message}`,
        content: message,
        errorCode: "TASK_OWNERSHIP_REJECTED",
        recoverable: true,
        recoverySuggestion: "Retry the delegation after the worker actor mailbox is available.",
        data: {
          worker_id: workerId,
          agent_spec_id: spec.id,
          invocation_mode: workerDecision.invocation_mode,
          handoff_id: handoffId,
          capability: request.capability,
          worker_status: failedWorker.status,
          assignment_envelope_id: ownership.assignment.id
        }
      };
    }
    const runInBackground = workerDecision.invocation_mode === "parallel";
    emitLegacyDirectInvokeAdapterTelemetry(host.events, {
      worker_id: workerId,
      worker_actor_id: ownership.worker_actor_id,
      parent_session_id: request.parent_session_id,
      agent_spec_id: spec.id,
      invocation_mode: workerDecision.invocation_mode,
      assignment_envelope_id: ownership.assignment.id
    });
    const executeWorker = async (): Promise<ToolResult> => {
      let handoff: HandoffSessionRecord | undefined;
      if (handoffId) {
        const requestEnvelope = await host.dispatchHandoffProtocolEnvelope(
          ownership,
          "handoff.request",
          "handoff.ownership.requested",
          {
            status: "requested",
            requester_agent_id: request.requested_by,
            requested_by: request.requested_by,
            source_agent: request.requested_by,
            target_agent_id: ownership.worker_actor_id,
            scope: durableTaskPacket.file_scope,
            lease_ttl_ms: HANDOFF_LEASE_TTL_MS,
            lease_expires_at: new Date(Date.now() + HANDOFF_LEASE_TTL_MS).toISOString(),
            reason: workerDecision.reason,
            objective: request.task,
            task_packet: durableTaskPacket
          },
          {
            idempotencyKey: `${ownership.assignment.swarm_id}:${request.parent_session_id}:${handoffId}:handoff.request`
          }
        );
        handoff = host.handoffStore.create({
          handoff_id: handoffId,
          worker_id: workerId,
          parent_session_id: request.parent_session_id,
          source_agent: request.requested_by,
          target_agent_spec_id: spec.id,
          reason: workerDecision.reason,
          task_packet: durableTaskPacket,
          requester_agent_id: request.requested_by,
          scope: durableTaskPacket.file_scope,
          lease_ttl_ms: HANDOFF_LEASE_TTL_MS,
          request_envelope_id: requestEnvelope.id
        });
        host.events.emitEvent({ type: "handoff_started", handoff });
      }
      host.emitWorkerProtocolEnvelope(ownership, "task.accept", "worker.assignment.accepted", {
        status: "accepted",
        summary: `${spec.name} accepted ${workerDecision.invocation_mode} assignment.`,
        worker_status: worker.status
      });
      if (handoff) {
        const acceptEnvelope = host.receiveHandoffProtocolEnvelope(
          ownership,
          "handoff.accept",
          "handoff.ownership.accepted",
          {
            status: "accepted",
            summary: `${spec.name} accepted handoff ownership.`,
            owner_agent_id: ownership.worker_actor_id,
            requester_agent_id: handoff.requester_agent_id,
            lease_ttl_ms: HANDOFF_LEASE_TTL_MS
          },
          {
            replyTo: handoff.request_envelope_id
          }
        );
        handoff = host.handoffStore.markAccepted({
          handoff_id: handoff.handoff_id,
          owner_agent_id: ownership.worker_actor_id,
          envelope_id: acceptEnvelope.id,
          lease_ttl_ms: HANDOFF_LEASE_TTL_MS
        });
      }
      let runningWorker = worker;
      if (queuedForSlot) {
        host.emitWorkerProtocolEnvelope(ownership, "task.progress", "worker.assignment.queued", {
          status: "pending",
          summary: initialBlockedReason ?? "Worker is waiting for a worker slot.",
          worker_status: "pending"
        });
        host.events.emitEvent({
          type: "queue",
          queue: "worker_slots",
          operation: "enqueue",
          id: workerId,
          size: pendingWorkers + 1,
          session_id: request.parent_session_id,
          message: initialBlockedReason
        });
        host.events.emitEvent({
          type: "worker",
          worker,
          status: worker.status,
          message: worker.blocked_reason ?? `${spec.id}/${workerDecision.invocation_mode}: waiting for a worker slot`
        });
        const admittedWorker = await host.waitForWorkerSlot(request.parent_session_id, workerId, maxParallelTasks);
        if (!admittedWorker || admittedWorker.status !== "running") {
          const latestWorker = admittedWorker ?? host.workerStateStore.get(workerId) ?? worker;
          const stopMessage = latestWorker.last_result
            ?? latestWorker.blocked_reason
            ?? "Worker stopped before it could start.";
          host.emitWorkerProtocolEnvelope(
            ownership,
            latestWorker.status === "failed" ? "task.fail" : "task.cancel",
            latestWorker.status === "failed" ? "worker.assignment.failed_before_start" : "worker.assignment.cancelled_before_start",
            {
              status: latestWorker.status,
              summary: stopMessage,
              message: stopMessage,
              worker_status: latestWorker.status,
              recoverable: latestWorker.status !== "failed"
            }
          );
          const latestHandoff = handoff ? host.handoffStore.get(handoff.handoff_id) : undefined;
          if (handoff && latestHandoff?.status !== "taken_back") {
            const returnContract = {
              output_contract: durableTaskPacket.expected_output,
              checkpoint: latestHandoff?.last_checkpoint,
              result: {
                status: latestWorker.status,
                summary: stopMessage,
                content: stopMessage
              },
              worker_session_id: latestWorker.worker_session_id,
              worker_status: latestWorker.status
            };
            const returnEnvelope = host.receiveHandoffProtocolEnvelope(
              ownership,
              "handoff.return",
              "handoff.ownership.returned_before_start",
              {
                status: "failed",
                summary: stopMessage,
                result: stopMessage,
                return_contract: returnContract,
                checkpoint: returnContract.checkpoint,
                worker_status: latestWorker.status,
                worker_session_id: latestWorker.worker_session_id,
                recoverable: latestWorker.status !== "failed"
              },
              {
                replyTo: latestHandoff?.request_envelope_id
              }
            );
            const failedHandoff = host.handoffStore.finish({
              handoff_id: handoff.handoff_id,
              status: "failed",
              result: stopMessage,
              envelope_id: returnEnvelope.id,
              return_contract: returnContract
            });
            host.events.emitEvent({ type: "handoff_returned", handoff: failedHandoff, result: stopMessage });
          }
          return {
            action: "agent.delegate",
            status: latestWorker.status === "failed" ? "failed" : "partial",
            summary: `${spec.name} ${latestWorker.status}: ${stopMessage}`,
            content: stopMessage,
            errorCode: latestWorker.status === "failed" ? "AGENT_RUN_FAILED" : "AGENT_RUN_STOPPED",
            recoverable: latestWorker.status !== "failed",
            data: {
              worker_id: workerId,
              agent_spec_id: spec.id,
              invocation_mode: workerDecision.invocation_mode,
              handoff_id: handoffId,
              capability: request.capability,
              worker_status: latestWorker.status
            }
          };
        }
        runningWorker = admittedWorker;
      }

      host.emitWorkerProtocolEnvelope(ownership, "task.start", "worker.execution.started", {
        status: "running",
        summary: `${spec.name} started ${workerDecision.invocation_mode} worker execution.`,
        worker_status: runningWorker.status
      });
      host.events.emitEvent({ type: "agent_run_started", worker: runningWorker, task_packet: durableTaskPacket });
      host.events.emitEvent({
        type: "worker",
        worker: runningWorker,
        status: runningWorker.status,
        message: `${spec.id}/${workerDecision.invocation_mode}: ${request.task}`
      });

      const workerSettings = settingsForAgentTask(host.settings, taskPacket);
      const loopOptions: ConstructorParameters<typeof CodingAgentLoop>[0] = {
        workspace: host.workspaceForSession(request.parent_session_id),
        settings: workerSettings,
        provider: host.provider,
        events: host.events,
        approvalHandler: host.approvalHandler,
        role: "worker",
        parentSessionId: request.parent_session_id,
        workerId,
      workerStore: host.workerStateStore,
      toolReplacementStore: host.toolContentReplacementStore,
      delegateDepth: 0,
        maxTurns: taskPacket.budget.max_turns,
        maxToolCalls: taskPacket.budget.max_tool_calls,
        sessionObjective: request.task,
      emitFinal: false,
      emitProgress: false,
      listModelCapabilities: () => host.listCapabilities({ modelVisible: true }),
      invokeCapability: (capabilityId, args, sessionId, options) => host.invokeCapability(capabilityId, args, sessionId, options),
      agentControl: host.createRuntimeAgentControlTools(),
      durableContext: () => host.renderAgentDurableContext(request.parent_session_id, request.prior_worker_session_id),
      agentMemoryContext: () => host.renderAgentMemoryForActor(ownership.worker_actor_id),
        agentInstructions: renderAgentRuntimeInstructions(spec, workerDecision, taskPacket),
        allowedTools: taskPacket.allowed_tools,
        writePolicy: taskPacket.write_policy,
        fileScope: taskPacket.file_scope,
        onSessionStart: (sessionId, loopObjective) => {
          if (!runInBackground) {
            host.activeCodingLoopSessionId = sessionId;
          }
          host.ensureLoopSession(sessionId, loopObjective, request.parent_session_id);
          const sessionLinkedWorker = host.workerStateStore.setResult({
            worker_id: workerId,
            status: "running",
            worker_session_id: sessionId
          });
          host.events.emitEvent({
            type: "worker",
            worker: sessionLinkedWorker,
            status: sessionLinkedWorker.status,
            message: `Worker session ${sessionId} started.`
          });
          host.emitWorkerProtocolEnvelope(ownership, "task.checkpoint", "worker.session.started", {
            kind: "checkpoint",
            checkpoint: true,
            status: "running",
            summary: `Worker session ${sessionId} started.`,
            worker_status: sessionLinkedWorker.status,
            worker_session_id: sessionId
          });
          if (handoff) {
            const checkpoint = {
              kind: "worker_session_started",
              summary: `Worker session ${sessionId} started.`,
              worker_session_id: sessionId,
              worker_status: sessionLinkedWorker.status
            };
            const checkpointEnvelope = host.receiveHandoffProtocolEnvelope(
              ownership,
              "handoff.checkpoint",
              "handoff.ownership.checkpointed",
              {
                status: "running",
                checkpoint,
                summary: checkpoint.summary,
                worker_session_id: sessionId,
                worker_status: sessionLinkedWorker.status,
                lease_ttl_ms: HANDOFF_LEASE_TTL_MS
              },
              {
                replyTo: handoff.accept_envelope_id ?? handoff.request_envelope_id
              }
            );
            handoff = host.handoffStore.checkpoint({
              handoff_id: handoff.handoff_id,
              checkpoint,
              owner_agent_id: ownership.worker_actor_id,
              envelope_id: checkpointEnvelope.id,
              lease_ttl_ms: HANDOFF_LEASE_TTL_MS
            });
          }
        },
        onWorkspaceChange: (change) => host.recordWorkspaceChange(change.sessionId ?? request.parent_session_id, change),
        onFileLock: (event) => host.recordFileLock(event)
      };
      // A spec or the delegating call can name an agent harness, which then runs the worker instead of Swarm's coding loop.
      const harnessId = request.harness ?? spec.harness;
      const workerLoop = harnessId ? harnessWorker({
        harness: harnessId,
        workspace: loopOptions.workspace,
        spec,
        instructions: renderAgentRuntimeInstructions(spec, workerDecision, taskPacket),
        objective: request.task,
        fileScope: taskPacket.file_scope,
        budget: taskPacket.budget,
        permissionMode: workerSettings.permissions.defaultMode,
        approve: async (approval) => {
          host.events.emitEvent({ type: "approval", request: approval, status: "pending" });
          const approved = host.approvalHandler ? await host.approvalHandler(approval) : false;
          host.events.emitEvent({ type: "approval", request: approval, status: approved ? "approved" : "denied" });
          return approved;
        },
        stopped: () => host.workerStateStore.get(workerId)?.status === "stopped",
        onSessionStart: loopOptions.onSessionStart!,
        recordUsage: (sessionId, rows) => {
          for (const row of rows) host.usageStore.append({ session_id: sessionId, task_id: workerId, ...row });
        }
      }) : new CodingAgentLoop(loopOptions);

      try {
        const result = await workerLoop.run(renderAgentTaskPrompt(taskPacket, workerDecision));
        const latestWorker = host.workerStateStore.get(workerId);
        const latestHandoff = handoff ? host.handoffStore.get(handoff.handoff_id) : undefined;
        const stopped = latestWorker?.status === "stopped" || latestHandoff?.status === "taken_back";
        const status = workerStatusFromExecutionStatus(result.status, stopped);

        const compactedResult = await host.compactWorkerResultForParent({
          parentSessionId: request.parent_session_id,
          workerId,
          workerSessionId: result.session_id,
          specId: spec.id,
          status,
          content: result.content,
          outcome: result.outcome
        });
        let finalHandoff = latestHandoff;
        if (handoff && latestHandoff?.status !== "taken_back") {
          const returnContract = {
            output_contract: durableTaskPacket.expected_output,
            checkpoint: latestHandoff?.last_checkpoint,
            result: {
              status,
              summary: compactedResult.summary,
              content: result.content,
              output_ref: compactedResult.outputRef,
              outcome: result.outcome
            },
            worker_session_id: result.session_id,
            worker_status: status
          };
          const returnEnvelope = host.receiveHandoffProtocolEnvelope(
            ownership,
            "handoff.return",
            status === "failed" ? "handoff.ownership.failed" : "handoff.ownership.returned",
            {
              status: status === "failed" ? "failed" : "returned",
              summary: compactedResult.summary,
              result: result.content,
              content: result.content,
              outputRef: compactedResult.outputRef,
              return_contract: returnContract,
              checkpoint: returnContract.checkpoint,
              worker_session_id: result.session_id,
              worker_status: status,
              outcome: result.outcome,
              recoverable: status !== "failed"
            },
            {
              replyTo: latestHandoff?.accept_envelope_id ?? latestHandoff?.request_envelope_id
            }
          );
          finalHandoff = host.handoffStore.finish({
            handoff_id: handoff.handoff_id,
            status: status === "failed" ? "failed" : "returned",
            result: result.content,
            envelope_id: returnEnvelope.id,
            return_contract: returnContract
          });
          host.events.emitEvent({ type: "handoff_returned", handoff: finalHandoff, result: result.content });
        }
        const finalEnvelopeType = status === "failed" ? "task.fail" : status === "stopped" ? "task.cancel" : "task.result";
        const finalEnvelope = host.emitWorkerProtocolEnvelope(
          ownership,
          finalEnvelopeType,
          finalEnvelopeType === "task.result"
            ? "worker.execution.completed"
            : finalEnvelopeType === "task.cancel"
              ? "worker.execution.cancelled"
              : "worker.execution.failed",
          {
            status: status === "completed" ? "completed" : status,
            summary: compactedResult.summary,
            content: result.content,
            outputRef: compactedResult.outputRef,
            worker_session_id: result.session_id,
            worker_status: status,
            outcome: result.outcome,
            recoverable: status !== "failed"
          }
        );
        host.recordAgentMemoryFromWorkerResult({
          actorId: ownership.worker_actor_id,
          sessionId: result.session_id,
          parentSessionId: request.parent_session_id,
          taskId: workerId,
          sourceEnvelopeId: finalEnvelope.id,
          correlationId: finalEnvelope.correlation_id,
          status,
          summary: compactedResult.summary,
          content: result.content,
          capability: request.capability,
          specId: spec.id,
          outcome: result.outcome
        });
        const finalRecord = host.workerStateStore.setResult({
          worker_id: workerId,
          status,
          worker_session_id: result.session_id,
          last_result: result.content,
          outcome: result.outcome
        });
        host.events.emitEvent({ type: "worker", worker: finalRecord, status: finalRecord.status, message: firstLine(result.content) });
        host.events.emitEvent({ type: "agent_run_completed", worker: finalRecord, result: result.content });
        return {
          action: "agent.delegate",
          status: delegatedToolStatus(status),
          summary: `${spec.name} ${status}: ${compactedResult.summary}`,
          content: compactedResult.content,
          outputRef: compactedResult.outputRef,
          data: {
            worker_id: workerId,
            worker_session_id: result.session_id,
            agent_spec_id: spec.id,
            invocation_mode: workerDecision.invocation_mode,
            handoff_id: finalHandoff?.handoff_id,
            capability: request.capability,
            outcome: result.outcome,
            worker_status: status,
            result_ref: compactedResult.outputRef
          }
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const failedRecord = host.workerStateStore.setResult({
          worker_id: workerId,
          status: "failed",
          last_result: message
        });
        host.events.emitEvent({ type: "worker", worker: failedRecord, status: failedRecord.status, message });
        if (handoff) {
          const latestHandoff = host.handoffStore.get(handoff.handoff_id);
          const returnContract = {
            output_contract: durableTaskPacket.expected_output,
            checkpoint: latestHandoff?.last_checkpoint,
            result: {
              status: "failed",
              summary: message,
              content: message
            },
            worker_session_id: failedRecord.worker_session_id,
            worker_status: failedRecord.status
          };
          const returnEnvelope = host.receiveHandoffProtocolEnvelope(
            ownership,
            "handoff.return",
            "handoff.ownership.failed",
            {
              status: "failed",
              summary: message,
              result: message,
              error: message,
              return_contract: returnContract,
              checkpoint: returnContract.checkpoint,
              worker_session_id: failedRecord.worker_session_id,
              worker_status: failedRecord.status,
              recoverable: true
            },
            {
              replyTo: latestHandoff?.accept_envelope_id ?? latestHandoff?.request_envelope_id
            }
          );
          const failedHandoff = host.handoffStore.finish({
            handoff_id: handoff.handoff_id,
            status: "failed",
            result: message,
            envelope_id: returnEnvelope.id,
            return_contract: returnContract
          });
          host.events.emitEvent({ type: "handoff_returned", handoff: failedHandoff, result: message });
        }
        const failureEnvelope = host.emitWorkerProtocolEnvelope(ownership, "task.fail", "worker.execution.failed", {
          status: "failed",
          summary: message,
          message,
          error: message,
          worker_status: failedRecord.status,
          recoverable: true
        });
        host.recordAgentMemoryFromWorkerResult({
          actorId: ownership.worker_actor_id,
          sessionId: failedRecord.worker_session_id ?? request.parent_session_id,
          parentSessionId: request.parent_session_id,
          taskId: workerId,
          sourceEnvelopeId: failureEnvelope.id,
          correlationId: failureEnvelope.correlation_id,
          status: "failed",
          summary: message,
          content: message,
          capability: request.capability,
          specId: spec.id
        });
        return {
          action: "agent.delegate",
          status: "failed",
          summary: `${spec.name} failed: ${message}`,
          content: message,
          errorCode: "AGENT_RUN_FAILED",
          recoverable: true,
          data: {
            worker_id: workerId,
            agent_spec_id: spec.id,
            invocation_mode: workerDecision.invocation_mode,
            handoff_id: handoff?.handoff_id,
            capability: request.capability
          }
        };
      }
    };

    if (runInBackground) {
      void executeWorker().catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        const existing = host.workerStateStore.get(workerId);
        if (!existing) {
          host.events.emitEvent({ type: "log", level: "error", message: `Background worker ${workerId} failed before registration: ${message}` });
          return;
        }
        const failedRecord = host.workerStateStore.setResult({
          worker_id: workerId,
          status: "failed",
          last_result: message
        });
        const failureEnvelope = host.emitWorkerProtocolEnvelope(ownership, "task.fail", "worker.execution.failed", {
          status: "failed",
          summary: message,
          message,
          error: message,
          worker_status: failedRecord.status,
          recoverable: true
        });
        host.recordAgentMemoryFromWorkerResult({
          actorId: ownership.worker_actor_id,
          sessionId: failedRecord.worker_session_id ?? request.parent_session_id,
          parentSessionId: request.parent_session_id,
          taskId: workerId,
          sourceEnvelopeId: failureEnvelope.id,
          correlationId: failureEnvelope.correlation_id,
          status: "failed",
          summary: message,
          content: message,
          capability: request.capability,
          specId: spec.id
        });
        host.events.emitEvent({ type: "worker", worker: failedRecord, status: failedRecord.status, message });
        host.events.emitEvent({ type: "agent_run_completed", worker: failedRecord, result: message });
      });
      const currentWorker = host.workerStateStore.get(workerId) ?? worker;
      const stateLine = currentWorker.status === "pending" && currentWorker.blocked_reason
        ? `Current state: pending (${currentWorker.blocked_reason})`
        : `Current state: ${currentWorker.status}`;
      return {
        action: "agent.delegate",
        status: "partial",
        summary: `${spec.name} launched in background: ${workerId}`,
        content: [
          `Background worker launched: ${workerId}`,
          `Agent: ${currentWorker.display_name} (${spec.id}/${workerDecision.invocation_mode})`,
          stateLine,
          "The main agent can continue. Completion will be recorded in worker state, session memory, and runtime events."
        ].join("\n"),
        data: {
          worker_id: workerId,
          agent_spec_id: spec.id,
          invocation_mode: workerDecision.invocation_mode,
          handoff_id: handoffId,
          capability: request.capability,
          worker_status: currentWorker.status,
          background: true
        }
      };
    }

    return executeWorker();
  }
