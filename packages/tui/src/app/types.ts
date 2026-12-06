import { SwarmRuntime } from "@swarm/runtime";
import type { RuntimeEvent } from "@swarm/runtime";
import type { TuiTaskState } from "../work-state.js";
import type { TuiTone } from "../theme.js";
import type { TuiDensity, ConversationMessage } from "../conversation-layout.js";
import type { PluginContributionRecord, PluginRecord } from "@swarm/tooling/extensions";
import type { CapabilityProviderSnapshot } from "@swarm/protocol";

export type ChatMessage = ConversationMessage;

export type SlashCommandResult = {
  brief: string;
  detail?: string;
  detailSource?: "ai" | "command" | "event";
};

export type OnboardField = "provider" | "apiKey" | "planner" | "worker" | "aggregator" | "customName" | "customBaseURL" | "customModel";

export type OnboardState = {
  enabled: boolean;
  custom: boolean;
  field: OnboardField;
  values: Record<OnboardField, string>;
  error?: string;
};

export type Props = {
  forceOnboarding?: boolean;
};

export type TaskState = TuiTaskState;

export type ToolResultState = {
  task_id: string;
  title: string;
  action: string;
  summary: string;
  content?: string;
  status?: "success" | "partial" | "failed";
  outputRef?: string;
  attempt?: number;
  errorCode?: string;
  recoverySuggestion?: string;
  agentLabel?: string;
  workerId?: string;
};

export type LoopActivityState = Extract<RuntimeEvent, { type: "loop_activity" }>;

export type ControllerEvent = Extract<RuntimeEvent, { type: "controller" }>;

export type RouteState = {
  mode: string;
  confidence?: number;
  reason: string;
  requiresWorkspace?: boolean;
  needsParallelism?: boolean;
  fallbackMode?: string;
};

export const ROUTE_LABELS: Record<string, string> = {
  chat: "ask",
  ask: "ask",
  coding: "work",
  coding_loop: "work",
  work: "work",
  full_swarm: "team",
  swarm: "team",
  team: "team"
};

export type CapabilityProviderSummaryRow = CapabilityProviderSnapshot;

export type RecentSessionRow = ReturnType<SwarmRuntime["sessionStore"]["listRecent"]>[number];

export type ApprovalStoreRecord = ReturnType<SwarmRuntime["approvalStore"]["list"]>[number];

export type CompactIdleRowData = {
  key: string;
  id: string;
  title: string;
  status?: string;
  badge?: string;
  tone?: TuiTone;
  meta?: Array<string | undefined>;
  priority?: number;
  order?: number;
};

export type PluginSlashCommandRecord = {
  plugin: PluginRecord;
  contribution: PluginContributionRecord;
};

export const fieldOrder: OnboardField[] = ["provider", "apiKey", "planner", "worker", "aggregator"];

export const customFieldOrder: OnboardField[] = [
  "provider",
  "customName",
  "customBaseURL",
  "customModel",
  "apiKey",
  "planner",
  "worker",
  "aggregator"
];

export const SLASH_OUTPUT_INLINE_BYTES = 18_000;

export const SLASH_OUTPUT_PREVIEW_BYTES = 6_000;

export const LOOP_ACTIVITY_TIMELINE_LIMIT = 6;

export const MESSAGE_OUTPUT_PREVIEW_LINES = 4;

export const MESSAGE_OUTPUT_PREVIEW_CHARS = 800;

export const ADVANCED_SURFACE_FLAGS = new Set(["all", "advanced", "full", "--all", "--advanced"]);

export const TUI_DENSITIES: TuiDensity[] = ["compact", "default", "comfortable"];

/** The conversation header's height. */
export const CONVERSATION_HEADER_ROWS = 1;

export type CompactIdleOutputRow = {
  row: CompactIdleRowData;
  source: ToolResultState;
};
