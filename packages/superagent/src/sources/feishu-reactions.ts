/**
 * Instant Feishu emoji reactions for low-latency message acknowledgement.
 * Automatically remembers unsupported emoji codes and falls back to `OnIt` without failing message handling.
 */
import type { Commands } from "../commands.js";
import { CARD_TAP_PREFIX } from "./feishu-cards.js";

export const DEFAULT_ACK_EMOJI = "OnIt";
export const DONE_EMOJI = "DONE";
export const GREETING_EMOJI = "HEART";

export class FeishuReactor {
  private readonly rejected = new Set<string>();

  /** Posts an emoji reaction onto `messageId`; returns true if Feishu accepted it. */
  async react(commands: Commands, messageId: string, emoji = DEFAULT_ACK_EMOJI): Promise<boolean> {
    if (!messageId || messageId.startsWith(CARD_TAP_PREFIX)) return false;
    const chosen = this.rejected.has(emoji) ? DEFAULT_ACK_EMOJI : emoji;
    try {
      await commands.lark([
        "api",
        "POST",
        `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reactions`,
        "--body",
        JSON.stringify({ reaction_type: { emoji_type: chosen } })
      ]);
      return true;
    } catch {
      if (chosen !== DEFAULT_ACK_EMOJI) {
        this.rejected.add(chosen);
        return this.react(commands, messageId, DEFAULT_ACK_EMOJI);
      }
      return false;
    }
  }
}

export const feishuReactor = new FeishuReactor();
