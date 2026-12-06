/**
 * Feishu app permission scope catalog and live diagnostic audit helper.
 * Helps operators spot missing IM, reaction, resource, or office workspace scopes with one-click console URLs.
 */
import type { Commands } from "../commands.js";
import type { ChannelScopeAudit, ChannelScopeItem } from "./adapter-contract.js";

export const FEISHU_SCOPES_CATALOG: readonly ChannelScopeItem[] = [
  { scope: "im:message.group_msg", domain: "im", why: "接收群聊中真人发送的所有消息" },
  { scope: "im:message.group_msg.include_bot:read", domain: "im", why: "接收群聊中其他机器人的消息，避免频繁轮询消耗配额" },
  { scope: "im:message.p2p_msg:readonly", domain: "im", why: "接收用户单聊私信" },
  { scope: "im:message:send_as_bot", domain: "im", why: "以机器人身份回复文本、附件和互动卡片" },
  { scope: "im:message.reactions:write_only", domain: "im", why: "收到消息后立即贴表情回执（如 OnIt / DONE）" },
  { scope: "im:resource", domain: "im", why: "下载消息中的图片、PDF、Word 等附件" },
  { scope: "im:chat:readonly", domain: "im", why: "读取群名称与群成员列表" },
  { scope: "docx:document:readonly", domain: "docs", why: "读取飞书云文档内容", optional: true },
  { scope: "wiki:wiki:readonly", domain: "wiki", why: "浏览和搜索飞书知识库空间", optional: true },
  { scope: "sheets:spreadsheet:readonly", domain: "sheets", why: "读取飞书电子表格", optional: true },
  { scope: "bitable:app:readonly", domain: "bitable", why: "查询飞书多维表格记录", optional: true },
  { scope: "drive:drive:readonly", domain: "drive", why: "搜索云盘文件并读取元信息", optional: true },
  { scope: "calendar:calendar:readonly", domain: "calendar", why: "读取日程安排（仅限 Owner）", optional: true },
  { scope: "vc:reserve:readonly", domain: "vc", why: "查询视频会议详情与录制（仅限 Owner）", optional: true },
  { scope: "minutes:minutes:readonly", domain: "minutes", why: "检索和阅读飞书妙记（仅限 Owner）", optional: true },
  { scope: "task:task:readonly", domain: "task", why: "查询飞书任务列表", optional: true },
  { scope: "mail:user_mailbox.message:readonly", domain: "mail", why: "读取飞书邮箱或创建本地草稿（仅限 Owner）", optional: true }
];

/** Builds the Feishu Open Platform permission management URL for `appId`. */
export function feishuScopeConsoleUrl(appId?: string, brand: "feishu" | "lark" = "feishu"): string {
  const host = brand === "lark" ? "open.larksuite.com" : "open.feishu.cn";
  return appId
    ? `https://${host}/app/${encodeURIComponent(appId)}/auth`
    : `https://${host}/app`;
}

/**
 * Audits granted Feishu scopes via `lark-cli` (or evaluates an explicitly supplied granted list for offline diagnostics).
 */
export async function auditFeishuScopes(
  commands: Commands,
  options: { appId?: string; brand?: "feishu" | "lark"; knownGranted?: readonly string[] } = {}
): Promise<ChannelScopeAudit> {
  let granted: string[] = options.knownGranted ? [...options.knownGranted] : [];
  let note: string | undefined;

  if (!options.knownGranted) {
    try {
      const info = await commands.lark<Record<string, unknown>>(["api", "GET", "/open-apis/application/v6/applications/me"]);
      const scopes = (info as { app?: { scopes?: Array<{ scope_name?: string; grant_status?: number }> } })?.app?.scopes;
      if (Array.isArray(scopes)) {
        granted = scopes
          .filter((item) => item.scope_name && (item.grant_status === undefined || item.grant_status === 1))
          .map((item) => String(item.scope_name));
      } else {
        // Fallback probe: confirm bot endpoint answers even if application/v6 scope listing is unavailable.
        await commands.lark(["api", "GET", "/open-apis/bot/v3/info"]);
        note = "Bot API reachable, but tenant did not return explicit scope list; verify optional office scopes in developer console.";
      }
    } catch (error) {
      note = error instanceof Error ? error.message : String(error);
    }
  }

  const grantedSet = new Set(granted);
  const missing = FEISHU_SCOPES_CATALOG.filter((item) => !grantedSet.has(item.scope));
  const missingRequired = missing.filter((item) => !item.optional);

  return {
    source: "feishu",
    ok: missingRequired.length === 0 && !note,
    granted: [...grantedSet].sort(),
    missing,
    consoleUrl: feishuScopeConsoleUrl(options.appId, options.brand),
    ...(note ? { note } : {})
  };
}
