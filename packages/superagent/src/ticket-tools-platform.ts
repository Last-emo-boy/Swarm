/**
 * Broker- and Knowledge-backed worker tools (`lark_workspace`, `request_approval`, `knowledge_search`,
 * `knowledge_read`, `knowledge_write`) composed cleanly beside the core ticket tools.
 */
import { z } from "zod/v4";
import type {
  ActionApprovalBroker,
  BrokerTaskContext,
  CapabilityTable,
  IdempotencyLedger,
  KnowledgeScope,
  SpaceConfig,
  TaintTracker
} from "@swarm/broker";
import type { KnowledgeLibrary } from "@swarm/knowledge";
import { key } from "./core/index.js";
import type { SuperagentClient } from "./client.js";
import type { Commands } from "./commands.js";
import { sourceTrigger } from "./messages.js";
import { noticeChannel } from "./notices.js";
import { buildApprovalCard } from "./sources/feishu-cards.js";
import { SOURCE as FEISHU } from "./sources/feishu-trigger.js";
import { runLarkWorkspaceTool } from "./sources/feishu-workspace-tool.js";
import type { TicketTool } from "./ticket-tools.js";

export interface PlatformToolsOptions {
  commands: Commands;
  task: BrokerTaskContext;
  space: Pick<SpaceConfig, "id" | "kind">;
  allCompanySpaceIds?: readonly string[];
  capabilities: CapabilityTable;
  approvals: ActionApprovalBroker;
  idempotency: IdempotencyLedger;
  taintTracker: TaintTracker;
  knowledge?: KnowledgeLibrary | (() => KnowledgeLibrary);
  borrowedLarkSpaceId?: string;
  dryRunLark?: boolean;
  onApprovalCard?: (card: ReturnType<typeof buildApprovalCard>) => void | Promise<void>;
}

const ScopeSchema = z.string().regex(/^(shared|private|guest|space:[a-z0-9][a-z0-9_-]{0,63})$/);

export const PLATFORM_TOOL_SPECS = {
  lark_workspace: {
    description:
      "Run a broker-governed Feishu office workspace command via lark-cli (docs, wiki, sheets, bitable, drive, calendar, vc, minutes, mail, task, contact, or GET/POST OpenAPI). Enforces capability rules, risk approval, idempotency, and automatic tainting.",
    input: {
      args: z.array(z.string().min(1)).min(1).describe('Arguments passed to lark-cli, e.g. ["docs", "+fetch", "--url", "..."]'),
      as: z.enum(["bot", "user"]).optional().describe("Identity to act as (bot by default; user for owner-authorized personal tools)")
    },
    readOnly: false
  },
  request_approval: {
    description:
      "Request an explicit blocking owner approval (delivered via interactive Feishu Card 2.0 or Gateway Dashboard) before executing a risky or irreversible operation.",
    input: {
      tool: z.string().trim().min(1).max(80),
      fingerprint: z.string().trim().min(1).max(160),
      summary: z.string().trim().min(1).max(500),
      timeout_ms: z.number().int().min(1000).max(3_600_000).optional()
    },
    readOnly: false
  },
  knowledge_search: {
    description: "Search the Git-backed Markdown knowledge base (Chinese trigram & English FTS) within readable scopes for this space.",
    input: {
      query: z.string().trim().min(1).max(200),
      scopes: z.array(ScopeSchema).optional(),
      limit: z.number().int().min(1).max(20).optional()
    },
    readOnly: true
  },
  knowledge_read: {
    description: "Read a Markdown knowledge page in an authorized scope; non-shared reads automatically taint the task.",
    input: {
      scope: ScopeSchema,
      path: z.string().trim().min(1).max(200)
    },
    readOnly: true
  },
  knowledge_write: {
    description: "Write or update a Markdown knowledge page (Git-committed, INDEX.md regenerated, trigram reindexed) subject to taint disclosure constraints.",
    input: {
      scope: ScopeSchema,
      path: z.string().trim().min(1).max(200),
      title: z.string().trim().min(1).max(160),
      body: z.string().trim().min(1).max(40_000)
    },
    readOnly: false
  }
} satisfies Record<string, Omit<TicketTool, "name" | "run">>;

type PlatformToolName = keyof typeof PLATFORM_TOOL_SPECS;

/** Proxied platform tools for workers inside ticket VMs or on paired mesh nodes. */
export const proxiedPlatformTools = (call: (name: string, args: Record<string, unknown>) => Promise<unknown>): TicketTool[] =>
  (Object.keys(PLATFORM_TOOL_SPECS) as PlatformToolName[]).map((name) => ({
    name,
    ...PLATFORM_TOOL_SPECS[name],
    run: (args) => call(name, args)
  }));

/** Builds the governed broker, Feishu office workspace, approval, and knowledge-library MCP tools for a ticket worker. */
export function platformTicketTools(options: PlatformToolsOptions): TicketTool[] {
  const resolveKnowledge = (): KnowledgeLibrary | undefined =>
    typeof options.knowledge === "function" ? options.knowledge() : options.knowledge;

  const tools: TicketTool[] = [
    {
      name: "lark_workspace",
      ...PLATFORM_TOOL_SPECS.lark_workspace,
      run: async (rawArgs) => {
        const args = (rawArgs.args as string[]) ?? [];
        const asIdentity = rawArgs.as as "bot" | "user" | undefined;
        return runLarkWorkspaceTool({
          commands: options.commands,
          capabilities: options.capabilities,
          approvals: options.approvals,
          idempotency: options.idempotency,
          taintTracker: options.taintTracker,
          task: options.task,
          args,
          asIdentity,
          borrowedFromSpaceId: options.borrowedLarkSpaceId,
          dryRun: options.dryRunLark,
          onApprovalRequested: async (approval) => {
            await options.onApprovalCard?.(
              buildApprovalCard({
                approvalId: approval.id,
                approvalCode: approval.code,
                tool: approval.tool,
                summary: approval.summary,
                taskId: approval.taskId,
                spaceId: approval.spaceId
              })
            );
          }
        });
      }
    },
    {
      name: "request_approval",
      ...PLATFORM_TOOL_SPECS.request_approval,
      run: async (rawArgs) => {
        const { approval, wait } = options.approvals.request({
          taskId: options.task.taskId,
          tool: String(rawArgs.tool),
          fingerprint: String(rawArgs.fingerprint),
          summary: String(rawArgs.summary),
          spaceId: options.task.spaceId,
          ttlMs: typeof rawArgs.timeout_ms === "number" ? rawArgs.timeout_ms : undefined
        });
        await options.onApprovalCard?.(
          buildApprovalCard({
            approvalId: approval.id,
            approvalCode: approval.code,
            tool: approval.tool,
            summary: approval.summary,
            taskId: approval.taskId,
            spaceId: approval.spaceId
          })
        );
        const decision = await wait;
        return { approvalId: approval.id, code: approval.code, ...decision };
      }
    }
  ];

  if (options.knowledge) {
    tools.push(
      {
        name: "knowledge_search",
        ...PLATFORM_TOOL_SPECS.knowledge_search,
        run: async (rawArgs) => ({
          hits: resolveKnowledge()!.search({
            query: String(rawArgs.query),
            scopes: rawArgs.scopes as KnowledgeScope[] | undefined,
            space: options.space,
            allCompanySpaceIds: options.allCompanySpaceIds,
            limit: typeof rawArgs.limit === "number" ? rawArgs.limit : 10,
            task: options.task,
            taintTracker: options.taintTracker
          })
        })
      },
      {
        name: "knowledge_read",
        ...PLATFORM_TOOL_SPECS.knowledge_read,
        run: async (rawArgs) => {
          const page = resolveKnowledge()!.readPage({
            scope: String(rawArgs.scope) as KnowledgeScope,
            path: String(rawArgs.path),
            space: options.space,
            allCompanySpaceIds: options.allCompanySpaceIds,
            task: options.task,
            taintTracker: options.taintTracker
          });
          return page ?? { found: false };
        }
      },
      {
        name: "knowledge_write",
        ...PLATFORM_TOOL_SPECS.knowledge_write,
        run: async (rawArgs) => {
          options.capabilities.must(options.task, "tool.write");
          return resolveKnowledge()!.writePage({
            scope: String(rawArgs.scope) as KnowledgeScope,
            path: String(rawArgs.path),
            title: String(rawArgs.title),
            body: String(rawArgs.body),
            author: options.task.actorId,
            task: options.task,
            taintTracker: options.taintTracker
          });
        }
      }
    );
  }

  return tools;
}

/**
 * Wires live `SuperagentClient` Broker, Knowledge, and Outbox approval-card delivery into `platformTicketTools`
 * for a ticket worker. Re-resolves ticket/space context on each call so live space or role updates take effect immediately.
 */
export function clientPlatformTicketTools(client: SuperagentClient, ticketId: string): TicketTool[] {
  const buildForCall = (): TicketTool[] => {
    const current = client.store.tickets.get(ticketId);
    if (!current) throw new Error(`Unknown ticket ${ticketId}`);
    const origin = sourceTrigger(client, current);
    const settings = client.settings();
    const { task, space, allCompanySpaceIds } = client.platform.buildTaskContext(current, origin, settings);

    return platformTicketTools({
      commands: client.commands,
      task,
      space,
      allCompanySpaceIds,
      capabilities: client.platform.capabilities,
      approvals: client.platform.approvals,
      idempotency: client.platform.idempotency,
      taintTracker: client.platform.taintTracker,
      knowledge: () => client.platform.knowledge,
      borrowedLarkSpaceId: space.borrowFrom,
      onApprovalCard: (card) => {
        const channel = noticeChannel(client.store, current)
          ?? current.channels[0]
          ?? client.platform.resolveOwnerChannel(settings, client.sources, FEISHU);
        if (!channel) return;
        const code = card.actions[0]?.approvalCode ?? card.id ?? "";
        const summary = (card.lines[0] ?? card.title).replace(/\s+/g, " ").slice(0, 120);
        const text = `审批请求 ${card.title}：${summary}（管理员可点卡片按钮，或回复「批准 ${code}」/「拒绝 ${code}」）`;
        try {
          client.outbox.send({
            id: key("approval-card", card.id ?? `${ticketId}-${Date.now()}`),
            channel,
            text,
            kind: "reply",
            ticketId,
            card: card as unknown as Record<string, unknown>
          });
        } catch {
          // Channel may be unavailable or disabled; the approval still stays live in Dashboard & CLI.
        }
      }
    });
  };

  return (Object.keys(PLATFORM_TOOL_SPECS) as PlatformToolName[]).map((name) => ({
    name,
    ...PLATFORM_TOOL_SPECS[name],
    run: async (args) => {
      const resolved = buildForCall().find((tool) => tool.name === name);
      if (!resolved) throw new Error(`Platform tool ${name} is unavailable`);
      return resolved.run(args);
    }
  }));
}
