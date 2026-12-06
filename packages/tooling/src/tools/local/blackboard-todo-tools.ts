import type { LocalToolContext, ToolAction, ToolResult } from "@swarm/protocol";

const todoStates = new Map<string, Array<{ content: string; activeForm?: string; status: "pending" | "in_progress" | "completed" }>>();

export async function writeTodos(action: Extract<ToolAction, { type: "todo.write" }>, context: LocalToolContext): Promise<ToolResult> {
  const inProgress = action.todos.filter((todo) => todo.status === "in_progress");
  if (inProgress.length > 1) {
    return {
      action: action.type,
      status: "failed",
      summary: "todo.write allows at most one in_progress item",
      errors: ["at most one todo may be in_progress"],
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: true,
      data: { todos: action.todos }
    };
  }

  const key = [context.sessionId ?? "session", context.taskId ?? "task"].join(":");
  const previous = todoStates.get(key) ?? [];
  todoStates.set(key, action.todos);
  const pending = action.todos.filter((todo) => todo.status === "pending").length;
  const completed = action.todos.filter((todo) => todo.status === "completed").length;
  const verificationNudge = completed >= 3 && !action.todos.some((todo) => /test|verify|check|验证|测试/i.test(todo.content));
  return {
    action: action.type,
    status: "success",
    summary: `updated todo list: ${completed} completed, ${inProgress.length} in progress, ${pending} pending`,
    data: {
      previous,
      todos: action.todos,
      counts: { completed, inProgress: inProgress.length, pending },
      verificationNudge
    },
    content: action.todos.map((todo) => `- [${todo.status === "completed" ? "x" : " "}] ${todo.status}: ${todo.content}`).join("\n")
  };
}

export async function writeBlackboard(action: Extract<ToolAction, { type: "blackboard.write" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!context.blackboard) {
    throw new Error("BlackboardWrite is only available inside a Swarm runtime session");
  }
  const entry = await context.blackboard.write(action, blackboardToolContext(context));
  return {
    action: action.type,
    status: "success",
    summary: `blackboard.write ${entry.key}`,
    content: renderBlackboardEntries([entry]),
    data: { entry }
  };
}

export async function readBlackboard(action: Extract<ToolAction, { type: "blackboard.read" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!context.blackboard) {
    throw new Error("BlackboardRead is only available inside a Swarm runtime session");
  }
  const entries = await context.blackboard.read(action, blackboardToolContext(context));
  return {
    action: action.type,
    status: "success",
    summary: `blackboard.read returned ${entries.length} entr${entries.length === 1 ? "y" : "ies"}`,
    content: renderBlackboardEntries(entries),
    data: { entries }
  };
}

export async function searchBlackboard(action: Extract<ToolAction, { type: "blackboard.search" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!context.blackboard) {
    throw new Error("BlackboardSearch is only available inside a Swarm runtime session");
  }
  const entries = await context.blackboard.search(action, blackboardToolContext(context));
  return {
    action: action.type,
    status: "success",
    summary: `blackboard.search returned ${entries.length} entr${entries.length === 1 ? "y" : "ies"}`,
    content: renderBlackboardEntries(entries),
    data: { entries }
  };
}

export async function listBlackboard(action: Extract<ToolAction, { type: "blackboard.list" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!context.blackboard) {
    throw new Error("BlackboardList is only available inside a Swarm runtime session");
  }
  const entries = await context.blackboard.list(action, blackboardToolContext(context));
  return {
    action: action.type,
    status: "success",
    summary: `blackboard.list returned ${entries.length} entr${entries.length === 1 ? "y" : "ies"}`,
    content: renderBlackboardEntries(entries),
    data: { entries }
  };
}

function blackboardToolContext(context: LocalToolContext): {
  sessionId?: string;
  blackboardSessionId?: string;
  taskId?: string;
  attempt?: number;
  agent?: import("@swarm/protocol").AgentAddress;
} {
  return {
    sessionId: context.sessionId,
    blackboardSessionId: context.blackboardSessionId,
    taskId: context.taskId,
    attempt: context.attempt,
    agent: context.agent
  };
}

export function agentControlToolContext(context: LocalToolContext): {
  sessionId?: string;
  taskId?: string;
  attempt?: number;
  agent?: import("@swarm/protocol").AgentAddress;
} {
  return {
    sessionId: context.sessionId,
    taskId: context.taskId,
    attempt: context.attempt,
    agent: context.agent
  };
}

function renderBlackboardEntries(entries: import("@swarm/protocol").BlackboardEntry[]): string {
  if (entries.length === 0) {
    return "(no blackboard entries)";
  }
  return entries.map((entry) => [
    `${entry.entry_id} ${entry.key} [${entry.type}] v${entry.version}`,
    `created_by=${entry.created_by.agent_id ?? entry.created_by.role ?? entry.created_by.capability ?? "unknown"} visibility=${entry.visibility} tags=${(entry.tags ?? []).join(",") || "-"}`,
    JSON.stringify(entry.value, null, 2)
  ].join("\n")).join("\n\n");
}
