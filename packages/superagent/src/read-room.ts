/**
 * TypeSafe Jev System One "Read-the-Room" (读空气) decision gate for unaddressed group chat messages.
 *
 * Invariants:
 * - Direct messages (`meta.direct === true`) ALWAYS bypass this gate (100% reply).
 * - Group `@bot` mentions (`addressed === "mention"` / `meta.mentioned === true`) ALWAYS bypass this gate (100% reply).
 * - Local terminal messages ALWAYS bypass this gate.
 * - Only unaddressed group chat messages consult Jev (`POST /v1/systemone`) with recent conversation context.
 */
import { z } from "zod/v4";
import type { Trigger } from "./core/index.js";
import type { ReadRoomConfig } from "./settings.js";
import { SOURCE as LOCAL } from "./sources/local.js";
import { metaOf } from "./sources/meta.js";

export interface ReadRoomMessage {
  at?: string;
  from: string;
  text: string;
  you?: boolean;
  bot?: boolean;
}

export interface ReadRoomInput {
  botName: string;
  persona?: string;
  chatName?: string;
  messages: readonly ReadRoomMessage[];
  latest: ReadRoomMessage;
  mode: "route" | "assess" | "chatter" | "attend";
}

export interface ReadRoomDecision {
  shouldReply: boolean;
  bypassed?: boolean;
  reason: string;
  noul?: number;
  replyProbability?: number;
  combinedScore?: number;
  choice?: "reply" | "stay_silent";
  model?: string;
  error?: string;
}

export type ReadRoomJudge = (input: ReadRoomInput, config: ReadRoomConfig) => Promise<ReadRoomDecision>;

const JevResponseSchema = z.looseObject({
  model: z.string().optional(),
  answers: z.object({
    should_reply: z.looseObject({
      noul: z.number().min(0).max(1)
    }),
    action: z.looseObject({
      choice: z.enum(["reply", "stay_silent"]),
      confidence: z.number().optional(),
      probabilities: z.record(z.string(), z.number()).optional()
    })
  })
});

const MAX_CONTEXT_MESSAGES = 15;
const MAX_LINE_CHARS = 350;
const MAX_PERSONA_CHARS = 240;

const clip = (text: string, limit: number): string => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit)}…`;
};

/**
 * True when a chat trigger MUST always be answered (100% reply) and never suppressed by Jev read-the-room:
 * local terminal, direct messages, and explicit `@bot` mentions in groups.
 */
export function mustAlwaysReply(trigger: Pick<Trigger, "source" | "addressed" | "meta">): boolean {
  if (trigger.source === LOCAL) return true;
  if (trigger.addressed) return true;
  const meta = metaOf(trigger);
  return meta.direct || meta.mentioned;
}

/** Resolves the Bearer API key for Jev from `config.apiKeyEnv`, optional `config.apiKey`, or `TYPESAFE_API_KEY`. */
export function resolveReadRoomApiKey(config: Pick<ReadRoomConfig, "apiKeyEnv" | "apiKey">): string | undefined {
  return process.env[config.apiKeyEnv]?.trim()
    || config.apiKey?.trim()
    || process.env.TYPESAFE_API_KEY?.trim()
    || undefined;
}

/** Formats the group chat context and latest unaddressed message into a compact state block for Jev. */
export function formatReadRoomState(input: ReadRoomInput): string {
  const bot = input.botName.trim() || "the bot";
  const lines: string[] = [
    `Bot name: ${bot} (an AI teammate in a group chat; NOT @-mentioned in the latest message).`
  ];
  if (input.chatName) {
    lines.push(`Group chat: ${clip(input.chatName, 100)}`);
  }
  if (input.persona?.trim()) {
    lines.push(`Bot role/persona summary: ${clip(input.persona, MAX_PERSONA_CHARS)}`);
  }
  const history = input.messages.slice(-MAX_CONTEXT_MESSAGES);
  if (history.length > 0) {
    lines.push("Recent messages (oldest to newest):");
    for (const msg of history) {
      const tag = msg.you ? " (you)" : msg.bot ? " (bot)" : "";
      lines.push(`[${clip(msg.from, 40)}${tag}]: ${clip(msg.text, MAX_LINE_CHARS)}`);
    }
  }
  const latestTag = input.latest.you ? " (you)" : input.latest.bot ? " (bot)" : "";
  lines.push(`Latest message (unaddressed): [${clip(input.latest.from, 40)}${latestTag}]: ${clip(input.latest.text, MAX_LINE_CHARS)}`);
  return lines.join("\n");
}

/**
 * Calls TypeSafe Jev System One (`POST /v1/systemone`) to decide whether the bot should chime in
 * on an unaddressed group chat message based on the conversation context.
 * Never throws; returns `{ shouldReply: config.failOpen, error }` on network/API/schema failure.
 */
export async function judgeReadRoomWithJev(
  input: ReadRoomInput,
  config: ReadRoomConfig,
  fetchImpl: typeof fetch = fetch
): Promise<ReadRoomDecision> {
  const apiKey = resolveReadRoomApiKey(config);
  if (!apiKey) {
    return {
      shouldReply: config.failOpen,
      reason: `API key missing (${config.apiKeyEnv}); ${config.failOpen ? "fail-open reply" : "staying silent"}`,
      error: "missing_api_key"
    };
  }

  const bot = input.botName.trim() || "the bot";
  const payload = {
    model: config.model,
    state: formatReadRoomState(input),
    questions: {
      should_reply: {
        type: "noul",
        instructions: `You are deciding whether bot ${bot} should interrupt/reply to the latest UNADDRESSED message in a group chat (read the room / 读空气). Return high probability ONLY if the latest message clearly expects ${bot} to respond (continuing an active task or exchange with ${bot}, asking a concrete technical/work question nobody else answered that ${bot} can solve, or implicitly asking ${bot} for action). Return low probability for casual teammate chatter, pure acknowledgements/thanks/emoji (好的/收到/谢谢/哈哈/ok), closed topics, or messages meant for other humans.`
      },
      action: {
        type: "choice",
        instructions: `Should bot ${bot} stay silent or reply to this unaddressed group message?`,
        criteria: {
          stay_silent: "Casual chat between humans, acknowledgements/thanks/emoji, conversation closed, or directed at other people; do not interrupt.",
          reply: `Directly continues an active exchange with ${bot}, implicitly asks ${bot} to do something, or asks an unanswered technical question ${bot} should help with.`
        }
      }
    }
  };

  try {
    const response = await fetchImpl(config.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.timeoutMs)
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 160);
      return {
        shouldReply: config.failOpen,
        reason: `Jev HTTP ${response.status}${detail ? `: ${detail}` : ""}; ${config.failOpen ? "fail-open" : "silent"}`,
        error: `http_${response.status}`
      };
    }
    const parsed = JevResponseSchema.parse(await response.json());
    const noul = parsed.answers.should_reply.noul;
    const choice = parsed.answers.action.choice;
    const replyProbability = parsed.answers.action.probabilities?.reply ?? noul;
    const combinedScore = Number(((noul + replyProbability) / 2).toFixed(4));
    const shouldReply = choice === "reply" && combinedScore >= config.threshold;
    return {
      shouldReply,
      choice,
      noul,
      replyProbability,
      combinedScore,
      ...(parsed.model ? { model: parsed.model } : {}),
      reason: `${choice} (score=${combinedScore.toFixed(2)}, noul=${noul.toFixed(2)}, p_reply=${replyProbability.toFixed(2)}, threshold=${config.threshold.toFixed(2)})`
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      shouldReply: config.failOpen,
      reason: `Jev error (${msg.slice(0, 120)}); ${config.failOpen ? "fail-open" : "silent"}`,
      error: msg
    };
  }
}
