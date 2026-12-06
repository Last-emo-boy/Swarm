import { formatRealSwarmEvalSuite, runOfflineRealSwarmEvalSuite } from "./real-swarm-evals.js";
import { formatTuiReplaySuiteReport, runDefaultTuiReplaySuite } from "@swarm/tui";
import { type EvalCaseResult, runStructureContract } from "./helpers.js";
import { checkBuiltinToolSurfaceBehavior, checkCapabilityBrokerSlashCommandInvokeBehavior, checkCodeLintMalformedPackageJsonBehavior, checkCodeLintSkipsMissingNodeConfigBehavior, checkFileToolInputValidationBehavior, checkHeadlessToolPolicyWhitespaceSplitBehavior, checkLintFailureAggregationBehavior, checkLocalGitToolsSkipNonRepositoryBehavior, checkLocalToolInputSchemaBehavior, checkLocalToolStructuredContractBehavior, checkRuntimeMcpConfigBehavior, checkSyntheticToolContractBehavior, checkToolFailureContentBehavior, checkToolRecoveryFormattingBehavior, checkToolResultBudgetReplayBehavior, checkToolResultContractVisibilityBehavior } from "./cases/tools-extensions-1.js";
import { checkCacheLabReplayBehavior, checkCacheMissFallbackTelemetryBehavior, checkCacheSloGateBehavior, checkCustomCommandProviderBehavior, checkHeadlessRunModelReadinessPreflight, checkModelReadinessRejectsUnknownProviderModels, checkOpenAIProviderReloadBehavior, checkProviderFaultLatestDiagnosisBehavior, checkRealTaskReplayStatusCacheDiagnosisBehavior, checkSetModelSelectionRejectsUnknownProviderModels } from "./cases/providers-models.js";
import { checkDoctorCliBehavior, checkHeadlessResumeCliBehavior, checkLogsCliBehavior } from "./cases/cli-doctor-logs.js";
import { checkCapabilitiesCliBehavior, checkMcpCliBehavior, checkPluginsCliBehavior, checkSkillsCliBehavior } from "./cases/cli-extensions.js";
import { checkLiveStatusCliBehavior, checkSessionsCliBehavior, checkSessionsLiveControlCliBehavior } from "./cases/cli-sessions-1.js";
import { checkSessionsExecuteForkCliBehavior, checkSessionsWatchCliBehavior, checkTopLevelLiveControlCliBehavior } from "./cases/cli-sessions-2.js";
import { checkRunsCliBehavior, checkRunsWatchCliBehavior } from "./cases/cli-runs-watch-1.js";
import { checkWatchCliBehavior } from "./cases/cli-runs-watch-2.js";
import { checkWorkersAndHandoffsCliBehavior } from "./cases/cli-workers-handoffs.js";
import { checkApprovalsCliBehavior } from "./cases/cli-approvals.js";
import { checkBlackboardRouterBehavior, checkBlackboardToolSurfaceBehavior, checkProtocolReplayForcedVerdictBehavior, checkSwarmProtocolRouterBehavior, checkToolResultWorkProtocolBehavior, checkWorkerTopologyWorkProtocolBehavior } from "./cases/runtime-router-blackboard.js";
import { checkAgentDelegateInputValidationBehavior, checkApprovalPreviewBehavior, checkBackgroundProcessLifecycleSurfaceBehavior, checkBaselineAskCatalogKeepsBypassModesUsable, checkCapabilityBrokerAgentSpecInvokeBehavior, checkCapabilityBrokerNamedSkillInvokeBehavior, checkChatInputControllerBehavior, checkDestructiveApprovalFormattingBehavior, checkExplicitAskRuleOverridesBypassModes, checkHeadlessStdoutGuardBehavior, checkNoForbiddenProductName, checkNoHtmlProductSurface, checkResultCardInfersVerifierCompletedCheckBehavior, checkResultCardWarnsOnReviewFindingsBehavior, checkWorkerDisplayNameBehavior } from "./cases/runtime-misc-1.js";
import { checkTuiCustomSlashCompletionBehavior, checkTuiMidInputSlashCompletionBehavior, checkTuiPluginSlashCompletionBehavior, checkTuiSlashAcceptBehavior, checkTuiSlashArgumentParserBehavior, checkTuiSlashCandidateBehavior, checkTuiSlashCompletionSizingBehavior, checkTuiSlashTabCompletionBehavior } from "./cases/tui-slash.js";
import { checkTuiCommandOutputDetailRegressionBehavior, checkTuiDeleteBehavior, checkTuiEventBufferBehavior, checkTuiIdleSnapshotSignatureBehavior, checkTuiMainPaneCycleBehavior, checkTuiOutputListPreviewBehavior, checkTuiOutputPreviewBehavior, checkTuiResumeExecutionControlBehavior, checkTuiSandboxControlBehavior, checkTuiSandboxReportBehavior, checkTuiTaskWritePolicySummaryBehavior } from "./cases/tui-layout.js";
import { checkFullSwarmBlackboardToolRouteability, checkFullSwarmPlannerNestedDelegateBehavior, checkFullSwarmSafeBoundaryStopBehavior, checkFullSwarmSchedulerParallelBehavior, checkPlannedFullSwarmLiveControlBehavior, checkPlannerRejectsBadToolcallsFromLogs, checkResumeLiveControlDirectiveBehavior, checkRuntimeInterruptTargetBehavior, checkRuntimeLiveReplyTargetBehavior, checkWorkspaceModifyingFullSwarmRoutePolicy } from "./cases/runtime-live-control.js";
import { checkTuiApprovalInputBehavior, checkTuiBackspaceBehavior, checkTuiGlobalControlKeyBehavior, checkTuiHistoryDraftBehavior, checkTuiInputRenderingBehavior, checkTuiOnboardInputEditingBehavior, checkTuiPastedInputBehavior, checkTuiRawInputDecodeBehavior, checkTuiReadlineKillBehavior, checkTuiStreamInputDecodeBehavior, checkTuiUnicodeInputEditingBehavior } from "./cases/tui-input.js";
import { checkAgentContinuationFreshnessBehavior, checkEphemeralWorkerPersonaPersistenceBehavior, checkMcpSessionSnapshotParityBehavior, checkResumeHealthPromptBehavior, checkResumePreflightReportBehavior, checkSessionFamilyApprovalReplayBehavior, checkWorkerContinuationTranscriptBehavior, checkWorkSnapshotContractBehavior, checkWorkspaceSessionStatusParityBehavior } from "./cases/runtime-resume-session-1.js";
import { checkCodingLoopAcceptsFlatToolCallInputsBehavior, checkCodingLoopActivityFormattingBehavior, checkCodingLoopAllowsReadOnlyClaimedFilesTouchedBehavior, checkCodingLoopIgnoresClaimedFilesTouchedBehavior, checkCodingLoopInvalidToolActionFailClosedBehavior, checkCodingLoopRepairsContinueWithoutToolsBehavior, checkCodingLoopRepairsInvalidToolInputsBehavior, checkCodingLoopRetriesUnverifiedWorkspaceCompletionBehavior } from "./cases/coding-loop-core-1.js";
import { checkApprovalPermissionFormattingBehavior, checkCapabilityBrokerSandboxBehavior, checkChildToolTaskSandboxBehavior, checkOrchestratorToolTaskSandboxDefaultsBehavior, checkPermissionReportBehavior, checkPlannerToolTaskSandboxDefaultsBehavior, checkPlanSandboxContractVisibilityBehavior, checkReadOnlySandboxVerificationCommandBehavior, checkSandboxDecisionObjectBehavior, checkSandboxDenialMetadataSurfaceBehavior, checkShellTimeoutReturnsToolFailureBehavior, checkTaskLifecycleSandboxMetadataBehavior } from "./cases/permissions-sandbox-1.js";
import { checkCodingLoopRecordsFileDeleteChangesBehavior, checkCodingLoopRetriesFormattingRiskBehavior, checkCodingLoopRetriesTransactionConflictBehavior, checkCodingLoopRetriesUnverifiedVerificationClaimBehavior, checkCodingLoopSerializesOverlappingScopedWriteDelegationBehavior, checkCodingLoopStopsSerialBatchAfterFailureBehavior, checkReadOnlyCodingLoopPromptUsesVerificationToolsBehavior } from "./cases/coding-loop-core-2.js";
import { checkBudgetBackpressureMetricsBehavior, checkDogfoodHarnessQualityReportBehavior, checkFaultInjectionRecoveryDrillsBehavior, checkPostChangeChecksHydrateOutputRefsBehavior, checkPostChangeStatusMappingPreservesVerifiedWorkBehavior, checkRealSwarmOfflineEvalSuiteBehavior, checkResultCardRisksFailedChecksBehavior, checkResultCardSurfacesContractsBehavior, checkReviewSummarySkipsAgentHeadingBehavior, checkWorkerAdmissionQueueBehavior } from "./cases/runtime-misc-2.js";
import { buildOfflineParityReleaseGate, checkOfflineParityReleaseGateBehavior, runCacheLabEval, runCacheLabReport, runRealUsageRegressionEvals } from "./parity-gate.js";
import { checkCodingLoopParallelReadOnlyDelegationBehavior, checkCodingLoopParallelScopedWriteDelegationBehavior, checkWorkerLoopProgressPayloadBehavior, checkWorkerLoopRepairsInvalidToolCallsBehavior } from "./cases/coding-loop-delegation.js";
import { checkCodingLoopFailedToolFinalStatusBehavior, checkCodingLoopPersistenceStatusBehavior, checkCodingLoopScopedWriteDynamicCapabilityBehavior, checkCodingLoopScopedWriteFileScopeBehavior } from "./cases/coding-loop-core-3.js";
import { checkCodingLoopRunToolPolicyBehavior } from "./cases/coding-loop-sandbox.js";
import { checkAdditionalReadDirectoriesPermissionBehavior, checkHighRiskShellApprovalModeBehavior, checkLocalShellToolHostValidationCoverage, checkPermissionDecisionObjectBehavior, checkPermissionDenyPrecedenceBehavior, checkPersistentAdditionalDirectorySettingsBehavior, checkWorkerPermissionSnapshotBehavior, checkWrappedDestructiveShellRiskBehavior } from "./cases/permissions-sandbox-2.js";
import { checkDelegatedWorkerStatusBehavior, checkHostEnvironmentPromptBehavior, checkSwarmHomeTempCleanupBehavior } from "./cases/runtime-misc-3.js";
import { checkGatewayApprovalQueueRouteBehavior, checkGatewayLiveControlRouteBehavior, checkGatewayTaskContractRouteBehavior, checkGatewayWorkContractRouteBehavior } from "./cases/gateway-routes.js";
import { checkSessionContextCompactionBehavior, checkTaskContractSnapshotBehavior, checkWorkspaceScopedRecentKernelBehavior, checkWorkspaceScopedSessionBehavior } from "./cases/runtime-resume-session-2.js";
import { checkGatewayQueueAndActivityWorkEventStreamBehavior, checkGatewayToolWorkEventStreamBehavior } from "./cases/gateway-streams.js";
import { checkWebFetchHttpFailureMetadataBehavior } from "./cases/tools-extensions-2.js";
import { checkTuiInteractionReplayHarnessBehavior } from "./cases/tui-replay.js";

export type { EvalCaseResult } from "./helpers.js";
export { runCacheLabReport, runCacheLabEval, runTuiReplayReport, buildOfflineParityReleaseGate, runRealUsageRegressionEvals } from "./parity-gate.js";

export function runLocalEvals(root = process.cwd()): EvalCaseResult[] {
  return [
    ...runStructureContract(root),
    checkLocalToolStructuredContractBehavior(),
    checkLocalToolInputSchemaBehavior(root),
    checkModelReadinessRejectsUnknownProviderModels(root),
    checkSetModelSelectionRejectsUnknownProviderModels(),
    checkHeadlessRunModelReadinessPreflight(root),
    checkDoctorCliBehavior(root),
    checkLogsCliBehavior(root),
    checkCapabilitiesCliBehavior(root),
    checkSessionsCliBehavior(root),
    checkLiveStatusCliBehavior(root),
    checkTopLevelLiveControlCliBehavior(root),
    checkSessionsLiveControlCliBehavior(root),
    checkSessionsWatchCliBehavior(root),
    checkSessionsExecuteForkCliBehavior(root),
    checkRunsCliBehavior(root),
    checkRunsWatchCliBehavior(root),
    checkWatchCliBehavior(root),
    checkWorkersAndHandoffsCliBehavior(root),
    checkApprovalsCliBehavior(root),
    checkPluginsCliBehavior(root),
    checkSkillsCliBehavior(root),
    checkMcpCliBehavior(root),
    checkHeadlessResumeCliBehavior(root),
    checkWorkerTopologyWorkProtocolBehavior(),
    checkHeadlessStdoutGuardBehavior(root),
    checkNoHtmlProductSurface(root, "docs/WORK_KERNEL.md", "Work Kernel avoids non-TUI product interface planning"),
    checkNoHtmlProductSurface(root, "packages/gateway/src/server/gateway.ts", "Gateway root stays API-only"),
    checkTuiSlashCandidateBehavior(),
    checkTuiSlashCompletionSizingBehavior(),
    checkTuiCustomSlashCompletionBehavior(),
    checkTuiPluginSlashCompletionBehavior(),
    checkTuiSandboxControlBehavior(),
    checkTuiSandboxReportBehavior(),
    checkTuiResumeExecutionControlBehavior(),
    checkRuntimeLiveReplyTargetBehavior(root),
    checkRuntimeInterruptTargetBehavior(root),
    checkTuiMidInputSlashCompletionBehavior(),
    checkTuiSlashTabCompletionBehavior(),
    checkTuiSlashAcceptBehavior(),
    checkTuiSlashArgumentParserBehavior(),
    checkTuiOutputPreviewBehavior(),
    checkTuiOutputListPreviewBehavior(),
    checkTuiRawInputDecodeBehavior(),
    checkTuiStreamInputDecodeBehavior(),
    checkTuiPastedInputBehavior(),
    checkChatInputControllerBehavior(),
    checkTuiHistoryDraftBehavior(),
    checkTuiReadlineKillBehavior(),
    checkTuiBackspaceBehavior(),
    checkTuiDeleteBehavior(),
    checkTuiUnicodeInputEditingBehavior(),
    checkTuiInputRenderingBehavior(),
    checkTuiOnboardInputEditingBehavior(),
    checkTuiEventBufferBehavior(),
    checkTuiApprovalInputBehavior(),
    checkApprovalPreviewBehavior(),
    checkWorkerDisplayNameBehavior(),
    checkEphemeralWorkerPersonaPersistenceBehavior(root),
    checkAgentContinuationFreshnessBehavior(root),
    checkWorkerContinuationTranscriptBehavior(root),
    checkTuiTaskWritePolicySummaryBehavior(),
    checkCodingLoopActivityFormattingBehavior(),
    checkToolRecoveryFormattingBehavior(),
    checkToolResultContractVisibilityBehavior(),
    checkPlanSandboxContractVisibilityBehavior(),
    checkTaskLifecycleSandboxMetadataBehavior(),
    checkToolResultWorkProtocolBehavior(),
    checkApprovalPermissionFormattingBehavior(),
    checkPermissionReportBehavior(),
    checkBaselineAskCatalogKeepsBypassModesUsable(),
    checkExplicitAskRuleOverridesBypassModes(),
    checkDestructiveApprovalFormattingBehavior(),
    checkToolFailureContentBehavior(),
    checkShellTimeoutReturnsToolFailureBehavior(root),
    checkBackgroundProcessLifecycleSurfaceBehavior(root),
    checkAgentDelegateInputValidationBehavior(),
    checkCodingLoopRepairsInvalidToolInputsBehavior(root),
    checkCodingLoopAcceptsFlatToolCallInputsBehavior(root),
    checkCodingLoopIgnoresClaimedFilesTouchedBehavior(root),
    checkCodingLoopAllowsReadOnlyClaimedFilesTouchedBehavior(root),
    checkCodingLoopRetriesUnverifiedWorkspaceCompletionBehavior(root),
    checkCodingLoopRetriesTransactionConflictBehavior(root),
    checkCodingLoopRetriesFormattingRiskBehavior(root),
    checkReadOnlyCodingLoopPromptUsesVerificationToolsBehavior(root),
    checkCodingLoopRetriesUnverifiedVerificationClaimBehavior(root),
    checkCodingLoopStopsSerialBatchAfterFailureBehavior(root),
    checkCodingLoopRecordsFileDeleteChangesBehavior(root),
    checkLocalGitToolsSkipNonRepositoryBehavior(root),
    checkHeadlessToolPolicyWhitespaceSplitBehavior(root),
    checkResultCardWarnsOnReviewFindingsBehavior(),
    checkResultCardInfersVerifierCompletedCheckBehavior(),
    checkResultCardRisksFailedChecksBehavior(),
    checkResultCardSurfacesContractsBehavior(),
    checkReviewSummarySkipsAgentHeadingBehavior(root),
    checkPostChangeChecksHydrateOutputRefsBehavior(root),
    checkPostChangeStatusMappingPreservesVerifiedWorkBehavior(),
    runCacheLabEval(),
    ...runRealUsageRegressionEvals(),
    ...runParityReleaseGateEvals(),
    checkWorkerLoopRepairsInvalidToolCallsBehavior(root),
    checkWorkerLoopProgressPayloadBehavior(root),
    checkCapabilityBrokerSlashCommandInvokeBehavior(root),
    checkCapabilityBrokerNamedSkillInvokeBehavior(root),
    checkCapabilityBrokerAgentSpecInvokeBehavior(root),
    checkCapabilityBrokerSandboxBehavior(root),
    checkChildToolTaskSandboxBehavior(root),
    checkOrchestratorToolTaskSandboxDefaultsBehavior(),
    checkPlannerToolTaskSandboxDefaultsBehavior(),
    checkCodingLoopInvalidToolActionFailClosedBehavior(root),
    checkCodingLoopRepairsContinueWithoutToolsBehavior(root),
    checkCodingLoopParallelReadOnlyDelegationBehavior(root),
    checkCodingLoopParallelScopedWriteDelegationBehavior(root),
    checkCodingLoopSerializesOverlappingScopedWriteDelegationBehavior(root),
    checkWorkerAdmissionQueueBehavior(root),
    checkSandboxDecisionObjectBehavior(),
    checkReadOnlySandboxVerificationCommandBehavior(),
    checkCodingLoopScopedWriteFileScopeBehavior(root),
    checkSandboxDenialMetadataSurfaceBehavior(root),
    checkCodingLoopScopedWriteDynamicCapabilityBehavior(root),
    checkCodingLoopRunToolPolicyBehavior(root),
    checkAdditionalReadDirectoriesPermissionBehavior(),
    checkPersistentAdditionalDirectorySettingsBehavior(),
    checkSwarmHomeTempCleanupBehavior(),
    checkOpenAIProviderReloadBehavior(),
    checkCustomCommandProviderBehavior(),
    checkRuntimeMcpConfigBehavior(),
    checkBuiltinToolSurfaceBehavior(),
    checkBlackboardToolSurfaceBehavior(root),
    checkBlackboardRouterBehavior(),
    checkSwarmProtocolRouterBehavior(root),
    checkToolResultBudgetReplayBehavior(),
    checkResumeHealthPromptBehavior(root),
    checkResumePreflightReportBehavior(root),
    checkResumeLiveControlDirectiveBehavior(),
    checkFullSwarmSafeBoundaryStopBehavior(root),
    checkPlannedFullSwarmLiveControlBehavior(root),
    checkWorkSnapshotContractBehavior(),
    checkGatewayLiveControlRouteBehavior(root),
    checkGatewayApprovalQueueRouteBehavior(root),
    checkSessionFamilyApprovalReplayBehavior(),
    checkMcpSessionSnapshotParityBehavior(root),
    checkWorkspaceSessionStatusParityBehavior(root),
    checkGatewayWorkContractRouteBehavior(root),
    checkTaskContractSnapshotBehavior(),
    checkSyntheticToolContractBehavior(),
    checkGatewayTaskContractRouteBehavior(root),
    checkGatewayToolWorkEventStreamBehavior(root),
    checkGatewayQueueAndActivityWorkEventStreamBehavior(root),
    checkSessionContextCompactionBehavior(),
    checkWorkspaceScopedSessionBehavior(),
    checkWorkspaceScopedRecentKernelBehavior(),
    checkFileToolInputValidationBehavior(root),
    checkLintFailureAggregationBehavior(),
    checkCodeLintSkipsMissingNodeConfigBehavior(root),
    checkCodeLintMalformedPackageJsonBehavior(root),
    checkWebFetchHttpFailureMetadataBehavior(),
    checkCodingLoopFailedToolFinalStatusBehavior(),
    checkCodingLoopPersistenceStatusBehavior(),
    checkDelegatedWorkerStatusBehavior(),
    checkHostEnvironmentPromptBehavior(),
    checkWorkspaceModifyingFullSwarmRoutePolicy(),
    checkPlannerRejectsBadToolcallsFromLogs(),
    checkLocalShellToolHostValidationCoverage(root),
    checkFullSwarmPlannerNestedDelegateBehavior(),
    checkFullSwarmBlackboardToolRouteability(),
    checkFullSwarmSchedulerParallelBehavior(),
    checkTuiMainPaneCycleBehavior(),
    checkTuiGlobalControlKeyBehavior(),
    checkTuiIdleSnapshotSignatureBehavior(),
    checkWrappedDestructiveShellRiskBehavior(),
    checkHighRiskShellApprovalModeBehavior(),
    checkWorkerPermissionSnapshotBehavior(root),
    checkPermissionDecisionObjectBehavior(),
    checkPermissionDenyPrecedenceBehavior(),
    checkNoForbiddenProductName(root)
  ];
}

export function runParityReleaseGateEvals(): EvalCaseResult[] {
  return [
    checkOfflineParityReleaseGateBehavior()
  ];
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("/local-evals.js")) {
  if (process.argv.includes("--cache-lab")) {
    const cacheLab = runCacheLabReport();
    console.log(JSON.stringify({ status: "pass", cache_lab: cacheLab }, null, 2));
    process.exitCode = 0;
  } else if (process.argv.includes("--tui-replay")) {
    const suite = runDefaultTuiReplaySuite();
    console.log(JSON.stringify({
      status: suite.status,
      tui_replay: formatTuiReplaySuiteReport(suite),
      scenarios: suite.scenarios.map((scenario) => ({
        name: scenario.name,
        status: scenario.status,
        final_state: scenario.finalState,
        failures: scenario.failures,
        max_mounted_message_count: scenario.maxMountedMessageCount,
        max_visible_message_count: scenario.maxVisibleMessageCount
      }))
    }, null, 2));
    process.exitCode = suite.status === "pass" ? 0 : 1;
  } else if (process.argv.includes("--real-swarm")) {
    const realSwarm = runOfflineRealSwarmEvalSuite();
    console.log(JSON.stringify({
      status: realSwarm.status,
      real_swarm: realSwarm,
      report: formatRealSwarmEvalSuite(realSwarm)
    }, null, 2));
    process.exitCode = realSwarm.status === "pass" ? 0 : 1;
  } else if (process.argv.includes("--release-gate")) {
    const releaseGate = buildOfflineParityReleaseGate();
    console.log(JSON.stringify({ status: releaseGate.status, release_gate: releaseGate }, null, 2));
    process.exitCode = releaseGate.status === "pass" ? 0 : 1;
  } else {
    const results = runLocalEvals();
    const failed = results.filter((result) => result.status === "fail");
    console.log(JSON.stringify({ status: failed.length ? "fail" : "pass", results }, null, 2));
    process.exitCode = failed.length ? 1 : 0;
  }
}
