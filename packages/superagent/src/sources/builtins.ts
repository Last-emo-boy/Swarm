/**
 * Built-in cleanroom Channel Adapters registered with Swarm's `SourceRegistry`.
 * Exports Feishu, QQ, WeChat, and WebChat adapters alongside their shared contract types.
 */
export * from "./adapter-contract.js";
export { feishuKind, feishuChatKind, buildApprovalCard, handleFeishuCardAction, renderFeishuCard, parseRichCard, feishuReactor, FeishuReactor, auditFeishuScopes, FEISHU_SCOPES_CATALOG, feishuScopeConsoleUrl, runLarkWorkspaceTool, classifyLarkRisk, assertSafeDryRunLarkCommand } from "./feishu.js";
export { qqKind, qqChatKind, parseQqEvent, qqAttachments, sendQq, QQ_SOURCE, QqConfigSchema, type QqConfig } from "./qq.js";
export { wechatKind, wechatChatKind, parseWechatEvent, verifyWechatSignature, sendWechat, WECHAT_SOURCE, WechatConfigSchema, type WechatConfig } from "./wechat.js";
export { webchatKind, webchatChatKind, createWebchatKind, defaultWebChatHub, WebChatHub, WEBCHAT_SOURCE, WebchatConfigSchema, type WebchatConfig, type WebChatMessage } from "./webchat.js";

import { feishuKind } from "./feishu.js";
import { qqKind } from "./qq.js";
import { wechatKind } from "./wechat.js";
import { webchatKind } from "./webchat.js";
import type { SourceKind } from "./kind.js";

/** All built-in chat channel adapters sharing Swarm's unified `SourceKind` + `ChatKind` + `SourceChannel` contract. */
export const BUILTIN_CHANNEL_ADAPTERS: readonly SourceKind[] = [
  feishuKind as unknown as SourceKind,
  qqKind as unknown as SourceKind,
  wechatKind as unknown as SourceKind,
  webchatKind as unknown as SourceKind
];
