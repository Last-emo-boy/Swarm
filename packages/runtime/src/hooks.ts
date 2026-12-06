import type { McpServerRecord } from "@swarm/tooling/extensions";
import type { CodingLoopSwarm } from "./coding-agent-loop.js";
import type { SwarmRuntime } from "./runtime.js";

export type RuntimeSystemLoopRunResultLike = {
  status: "skipped" | "ticked";
  reason: string;
  workflowPath: string;
  execute?: boolean;
  result?: unknown;
};

export interface RuntimeSystemLoopPort {
  start(): void;
  stop(): void;
  wake(reason?: string): void;
  runOnce(reason?: string): Promise<RuntimeSystemLoopRunResultLike>;
}

export type RuntimeSystemLoopFactory = (runtime: SwarmRuntime) => RuntimeSystemLoopPort;

export type SessionSwarmToolsFactory = (input: {
  mcp: () => McpServerRecord[];
  refreshMcp?: () => Promise<void>;
}) => CodingLoopSwarm;

let systemLoopFactory: RuntimeSystemLoopFactory | undefined;
let sessionSwarmToolsFactory: SessionSwarmToolsFactory | undefined;

export function registerSystemLoopFactory(factory: RuntimeSystemLoopFactory): void {
  systemLoopFactory = factory;
}

export function createRegisteredSystemLoop(runtime: SwarmRuntime): RuntimeSystemLoopPort {
  if (systemLoopFactory) {
    return systemLoopFactory(runtime);
  }
  return {
    start() {},
    stop() {},
    wake() {},
    async runOnce() {
      return { status: "skipped", reason: "disabled", workflowPath: "" };
    }
  };
}

export function registerSessionSwarmToolsFactory(factory: SessionSwarmToolsFactory): void {
  sessionSwarmToolsFactory = factory;
}

export function getSessionSwarmToolsFactory(): SessionSwarmToolsFactory | undefined {
  return sessionSwarmToolsFactory;
}
