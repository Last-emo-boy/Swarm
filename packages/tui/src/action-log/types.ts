export type ActionLogMessage = {
  role: "user" | "assistant" | "system";
  brief: string;
  detail?: string;
  preview?: string;
};

export type TuiActionStatus = "info" | "running" | "pending" | "success" | "warning" | "error";

export type TuiActionFacet =
  | "message"
  | "tool"
  | "worker"
  | "cache"
  | "gateway"
  | "lsp"
  | "artifact"
  | "approval"
  | "protocol"
  | "review"
  | "recovery"
  | "failure"
  | "warning"
  | "budget"
  | "result";

export type TuiActionDeepLink = {
  kind: "session" | "task" | "output" | "artifact" | "report" | "trajectory" | "log" | "diagnosis" | "gateway" | "lsp";
  label: string;
  target: string;
};

export type TuiActionRow = {
  id: string;
  kind: string;
  status: TuiActionStatus;
  title: string;
  summary?: string;
  meta?: string;
  details: string[];
  facets?: TuiActionFacet[];
  deepLinks?: TuiActionDeepLink[];
  copySummary?: string;
};
