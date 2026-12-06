/**
 * Broker- and Knowledge-backed worker tools (`lark_workspace`, `knowledge_search`, `knowledge_read`,
 * `knowledge_write`, `request_approval`) composed cleanly beside the core ticket tools.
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
import type { Commands } from "./commands.js";
import { buildApprovalCard } from "./sources/feishu-cards.js";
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
  knowledge?: KnowledgeLibrary;
  borrowedLarkSpaceId?: string;
  dryRunLark?: boolean;
  onApprovalCard?: (card: ReturnType<typeof buildApprovalCard>) => void | Promise<void>;
}

const ScopeSchema = z.string().regex(/^(shared|private|guest|space:[a-z0-9][a-z0-9_-]{0,63})$/);

/** Builds the governed broker, Feishu office workspace, approval, and knowledge-library MCP tools for a ticket worker. */
export function platformTicketTools(options: PlatformToolsOptions): TicketTool[] {
  const tools: TicketTool[] = [
    {
      name: "lark_workspace",
      description:
        "Run a broker-governed Feishu office workspace command via lark-cli (docs, wiki, sheets, bitable, drive, calendar, vc, minutes, mail, task, contact, or GET/POST OpenAPI). Enforces capability rules, risk approval, idempotency, and automatic tainting.",
      input: {
        args: z.array(z.string().min(1)).min(1).describe('Arguments passed to lark-cli, e.g. ["docs", "+fetch", "--url", "..."]'),
        as: z.enum(["bot", "user"]).optional().describe("Identity to act as (bot by default; user for owner-authorized personal tools)")
      },
      readOnly: false,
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
      description:
        "Request an explicit blocking owner approval (delivered via interactive Feishu Card 2.0 or Gateway Dashboard) before executing a risky or irreversible operation.",
      input: {
        tool: z.string().trim().min(1).max(80),
        fingerprint: z.string().trim().min(1).max(160),
        summary: z.string().trim().min(1).max(500),
        timeout_ms: z.number().int().min(1000).max(3_600_000).optional()
      },
      readOnly: false,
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
    const kb = options.knowledge;
    tools.push(
      {
        name: "knowledge_search",
        description: "Search the Git-backed Markdown knowledge base (Chinese trigram & English FTS) within readable scopes for this space.",
        input: {
          query: z.string().trim().min(1).max(200),
          scopes: z.array(ScopeSchema).optional(),
          limit: z.number().int().min(1).max(20).optional()
        },
        readOnly: true,
        run: async (rawArgs) => ({
          hits: kb.search({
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
        description: "Read a Markdown knowledge page in an authorized scope; non-shared reads automatically taint the task.",
        input: {
          scope: ScopeSchema,
          path: z.string().trim().min(1).max(200)
        },
        readOnly: true,
        run: async (rawArgs) => {
          const page = kb.readPage({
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
        description: "Write or update a Markdown knowledge page (Git-committed, INDEX.md regenerated, trigram reindexed) subject to taint disclosure constraints.",
        input: {
          scope: ScopeSchema,
          path: z.string().trim().min(1).max(200),
          title: z.string().trim().min(1).max(160),
          body: z.string().trim().min(1).max(40_000)
        },
        readOnly: false,
        run: async (rawArgs) => {
          options.capabilities.must(options.task, "tool.write");
          return kb.writePage({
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
