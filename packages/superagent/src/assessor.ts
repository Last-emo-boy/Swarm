/**
 * The model's judgements, run by the host from the effect queue: routing an explicit request, assessing a proactive
 * candidate, and checking whether a person's follow-up asks to stop work. Each is one structured model call whose answer the
 * host checks and carries out through the Engine, which still enforces the gate, the Policy and the Mandates; upstream's main
 * Session made the same decisions through tools.
 */
import { z } from "zod/v4";
import { UserError, followupOwners, key, reasonText, threadKey, type Candidate, type Capability, type Trigger } from "./core/index.js";
import type { SuperagentClient } from "./client.js";
import { relatedTickets, ticketCard, triggerCard } from "./cards.js";
import { githubApp, installUrl, linkOf, namedRepository } from "./github-link.js";
import { harnessIds } from "@swarm/tooling/harness";
import { KV } from "./kv.js";
import { triggerMessage, WorktreeNameSchema } from "./messages.js";
import { harnessNodes, updatePlacement, type MeshView, type NodeAbilities, type Placement } from "./placement.js";
import { PART_TTL_MS, placementProblem } from "@swarm/directory";
import { routerCard } from "@swarm/directory";
import type { Directory } from "@swarm/directory";
import { SOURCE as LOCAL } from "./sources/local.js";

const localChatSource = (source: string): boolean => source === LOCAL;
import { AdmissionDirectionSchema, RuleAssessmentSchema, allowedWrite, assessmentOutcome, capabilityOf, choosesHarness, directionAllowed, localNotice, repositoryFor, roleOf,
  seesNodes, watchedRepository } from "./policy.js";
import { AGENT_COMMANDS, assessmentPrompt, followupPrompt, routerPrompt, type AgentCommand } from "./prompts.js";
import { addressee, channelTo, chatName, conversation, excerptsFor, mentionsFor, peopleIn, personName, senderOf } from "./people.js";
import { ask } from "./asks.js";
import { RememberSchema, SELF, chatSubject, localNow, memoryOf, notesCard, personSubject, planOps, subjectsOf } from "./memories.js";
import { admissionContext } from "./sources/admission-context.js";
import { metaOf } from "./sources/meta.js";
import { REPLY_STYLES, replyChannel, type ReplyStyle } from "./sources/feishu-trigger.js";
import { IM_WORDS, NOTE_WORDS, answerOf, checkedImText, cutToFit, noAnswer, orNull, parseJsonObject, sameName, wordCount } from "./text.js";
import type { JournalTarget } from "./journal.js";
import { GIVE_UP_ATTEMPTS, MODEL_CALL_RETRY } from "./effects.js";
import { judgeReadRoomWithJev, mustAlwaysReply, type ReadRoomDecision, type ReadRoomInput, type ReadRoomJudge } from "./read-room.js";

/** One structured model call: the host's provider with a JSON response format. */
export type Complete = (input: { purpose: string; system: string; user: string; model?: string
  /** What the call is about, for the journal and the usage ledger: the chat, the message that triggered it, the ticket, the note or the subject. */
  target?: JournalTarget }) => Promise<string>;

/** The bot commands the router runs for a person as their built-in tools (bot-commands.ts). */
export interface AgentCommands {
  /** Runs a command for the sender of `trigger` as if they had typed it; it answers them itself. */
  perform(trigger: Trigger, name: AgentCommand, args: readonly string[]): void;
  /** Has the sender of `trigger` link their GitHub account, and opens a pull request from the local ticket it started once they did. */
  wantPullRequest(trigger: Trigger, ticketId: string): void;
}

export interface AssessorHost {
  readonly client: SuperagentClient;
  readonly complete: Complete;
  /** Whether the Sources' CLIs can be used for thread context, which needs a resolved deployment. */
  configured(): boolean;
  /** The bot commands the router may run; without them it runs none. */
  readonly commands?: AgentCommands;
  /**
   * This node and its paired nodes with their abilities, on a host that is a mesh node, which say where work on a harness
   * runs; without it the harness profiles the directory lists here count as this node's, and every one without either.
   */
  mesh?(): Promise<MeshView | undefined>;
  /**
   * Who can do what now (src/directory): the host's shared snapshot, which the router's card shows and an accept's `on` is
   * checked against; without it the card has no directory and `on` is dropped.
   */
  directory?(): Promise<Directory>;
  /** Where to note a model answer it could not use, which then stops nothing. */
  log?(message: string): void;
  /** The clock the router reads, so replay fixes it; production leaves it out and uses the wall clock. */
  now?(): number;
  /** Optional read-the-room judge override (defaults to Jev System One when `chatter.readRoom.enabled` is true). */
  readRoom?: ReadRoomJudge;
}

const AcknowledgementSchema = z.string().trim().min(1)
  .refine((text) => wordCount(text) <= IM_WORDS, `An acknowledgement has at most ${IM_WORDS} words; write one short sentence.`);
const RoutingNoteSchema = z.string().trim()
  .refine((text) => wordCount(text) <= NOTE_WORDS, `A routing note has at most ${NOTE_WORDS} words.`);
const RouteSchema = z.object({
  kind: z.enum(["accept", "attach", "ignore", "stop", "chat", "command", "message"]),
  title: z.string().nullish(),
  worktree_name: z.string().nullish(),
  acknowledgement: z.string().nullish(),
  note: z.string().nullish(),
  ticket_id: z.string().nullish(),
  reason: z.string().nullish(),
  /** A chat's answer: what the agent says back to a message that asks it for no work. */
  reply: z.string().nullish(),
  /** Where a chat's answer or accepted work's messages go, for a Feishu message outside a topic: a plain message, a quote or a topic. */
  reply_as: z.string().nullish(),
  /** A message's addressee, a person or a chat the agent is in, and what it says to them. */
  to: z.string().nullish(),
  text: z.string().nullish(),
  /** A message that asks something on the person's behalf, whose answer goes back to them when it comes (asks.ts). */
  await_answer: z.boolean().nullish(),
  /** The people a chat answer or a message @s, by id, or all for everyone in the chat. */
  mentions: z.array(z.string().trim().min(1).max(64)).max(10).nullish(),
  /** What the message asks the agent to remember, such as a reminder: notes it keeps whatever the route's kind (memories.ts). */
  remember: z.array(RememberSchema).max(3).nullish(),
  /** What accepted work needs of the machine its worker runs on, such as gpu: it places the worker on a paired node fit for it. */
  needs: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "an ability such as gpu or macos")).max(8).nullish(),
  /** Accepted work whose requester wants a pull request but has not linked GitHub: they get the code to link, and the ticket a take-over once they did. */
  link: z.boolean().nullish(),
  /** The requester's repository the accepted work is about, as the card lists it, however the person called it. */
  repository: z.string().nullish(),
  /** The agent harness profile the accepted work runs on, one of the card's harness choices: one the person named, or one the router chose for the work. */
  harness: z.string().trim().nullish(),
  /** The node the accepted work runs on: a paired node the card's directory names, or here; checked against the directory, and dropped when it does not hold. */
  on: z.string().trim().nullish(),
  /** The bot command the router runs for the person, with its arguments. */
  command: z.string().nullish(),
  args: z.array(z.string().trim().min(1).max(200)).max(4).nullish()
});
type Route = z.infer<typeof RouteSchema>;
type Field = Exclude<keyof Route, "kind" | "needs" | "link" | "args" | "mentions" | "remember" | "await_answer">;
/** Each field's check, the kinds that read it and those that need it, as upstream's orchestrator_route checked them. */
const FIELDS: Record<Field, { check: z.ZodType; reads: readonly Route["kind"][]; needs: readonly Route["kind"][] }> = {
  ticket_id: { check: z.string(), reads: ["attach", "stop"], needs: ["attach", "stop"] },
  title: { check: z.string().max(200), reads: ["accept"], needs: ["accept"] },
  worktree_name: { check: WorktreeNameSchema, reads: ["accept"], needs: ["accept"] },
  acknowledgement: { check: AcknowledgementSchema, reads: ["accept"], needs: ["accept"] },
  note: { check: RoutingNoteSchema, reads: ["accept", "attach"], needs: [] },
  reason: { check: z.string().max(500), reads: ["ignore", "stop"], needs: ["ignore"] },
  reply: { check: AcknowledgementSchema, reads: ["chat", "message"], needs: ["chat"] },
  to: { check: z.string().max(200), reads: ["message"], needs: ["message"] },
  text: { check: AcknowledgementSchema, reads: ["message"], needs: ["message"] },
  reply_as: { check: z.enum(REPLY_STYLES), reads: ["chat", "accept"], needs: [] },
  repository: { check: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/name"), reads: ["accept"], needs: [] },
  harness: { check: z.string().max(64), reads: ["accept"], needs: [] },
  on: { check: z.string().max(64), reads: ["accept"], needs: [] },
  command: { check: z.enum(AGENT_COMMANDS), reads: ["command"], needs: ["command"] }
};
/** Why a routing answer cannot run: a field its kind needs is missing, or one it reads breaks its limit. */
export function routeProblem(route: Route): string | undefined {
  for (const [field, { check, reads, needs }] of Object.entries(FIELDS) as [Field, typeof FIELDS[Field]][]) {
    if (!reads.includes(route.kind)) continue;
    const value = route[field];
    if (value === undefined || value === null || value.trim() === "") {
      if (needs.includes(route.kind)) return `${route.kind} needs ${field}`;
      continue;
    }
    const checked = check.safeParse(value);
    if (!checked.success) return `${field}: ${checked.error.issues[0]?.message ?? "invalid"}`;
  }
  return undefined;
}

/** The harness profiles a candidate's requester may choose and where each runs: the router's card shows them and its accept is checked against them. */
interface Harnesses {
  /** The profile the request was filed to run on (`--harness`), which the router leaves as it is. */
  filed?: string;
  /** Whether the requester may choose one (`choosesHarness`). */
  mayChoose: boolean;
  /** This node's name on the mesh, on a mesh node. */
  here?: string;
  /** Each profile and where its work runs: on this node, else on these paired nodes; on none when neither. */
  places: Map<string, { here: boolean; peers: string[] }>;
}
/** What an accept's `on` is checked against: the directory the card showed, when the router read it, and the host's live view of the paired nodes once the model answered. */
interface Nodes {
  directory: Directory | { problem: string } | undefined;
  read: number;
  live?: MeshView;
}
/** The profile an accept's `harness` names, when work on it can run for this request; else why not, for the router to answer. */
function checkedHarness(chosen: string, harnesses: Harnesses, capability: Capability | undefined): { id: string } | { problem: string } {
  if (!harnesses.mayChoose) return { problem: "Only maintainers and owners choose a harness: omit harness, and say in the acknowledgement that the work runs on the default one" };
  const ids = [...harnesses.places.keys()];
  const id = ids.find((item) => sameName(item, chosen));
  if (!id) return { problem: `No harness profile "${chosen}": the choices are ${ids.join(", ")}; for a harness no node has, answer with chat` };
  const { here, peers } = harnesses.places.get(id)!;
  if (!here && !peers.length) return { problem: `No node can run ${id} now: answer with chat, saying so plainly` };
  if (!here && capability?.credential) {
    return { problem: `Only ${peers.join(", ")} can run ${id}, and work that acts as @${capability.credential.login} on GitHub runs only on this node: answer with chat, saying so plainly` };
  }
  return { id };
}

export const AssessmentSchema = z.object({
  decision: z.enum(["accept", "ignore", "unavailable"]),
  rule_assessments: z.array(RuleAssessmentSchema)
    .refine((items) => new Set(items.map((item) => item.rule_id)).size === items.length, "Duplicate rule assessment IDs"),
  direction: AdmissionDirectionSchema,
  title: z.string().min(1).max(160),
  worktree_name: WorktreeNameSchema.optional(),
  scope: z.string().max(1500),
  intent_evidence: z.string().trim().min(1).max(700).nullish(),
  acknowledgement: AcknowledgementSchema.nullish(),
  reason: z.string().min(1).max(500)
}).strict().refine((value) => value.decision !== "accept" || !directionAllowed(value.direction) || !value.rule_assessments.some((rule) => rule.matched)
  || !!value.worktree_name, { message: "Accepted work requires a short English worktree_name", path: ["worktree_name"] });

const FollowupSchema = z.object({ stop: orNull(z.array(z.string()), []), reason: orNull(z.string().max(300), "") });

export { parseJsonObject } from "./text.js";
const problem = (error: unknown): string => error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : String(error);

/** How many of the requester's repositories the router's card lists. */
const LISTED_REPOS = 300;
/** The conversation around a Feishu message on the router's card: how far back, how many messages, how long each, and how many of the chat's people. */
const CONVERSATION_MS = 6 * 3_600_000, CONVERSATION_LINES = 12, LINE_CHARS = 300, PEOPLE_HERE = 40;
/** Character limits in the thread window of an assessment, as upstream's orchestrator_eval served it. */
const TRIGGER_CHARS = 4000, NEAR_CHARS = 1200, WINDOW_CHARS = 400, STUB_CHARS = 50;
/** How much of a routing answer that could not be used the router reads again when it is asked once more. */
const ANSWER_CHARS = 4000;
const cut = (text: string, limit: number) => text.length <= limit ? { text } : { text: `${text.slice(0, limit)}…`, chars: text.length };

export class ModelAssessor {
  constructor(private readonly host: AssessorHost) {}
  private now(): number { return this.host.now?.() ?? Date.now(); }

  /** Registers the host's handlers for the assessment and follow-up effects. */
  install(): void {
    const { client } = this.host;
    // A router call that keeps throwing is paid for every retry: give up after a handful, and journal why.
    // The assessment row is keyed by the Eval, not the trigger: the journal key must come from the payload, or `why`
    // scans a prefix the drop never appears under.
    const giveUp = (kind: "assess" | "followup") => ({
      retry: MODEL_CALL_RETRY, giveUp: GIVE_UP_ATTEMPTS,
      onGiveUp: (_key: string, payload: unknown, error: unknown) =>
        client.journal?.outcome(kind, `trigger:${(payload as { triggerId: string }).triggerId}`, "dropped", { reason: `gave up after ${GIVE_UP_ATTEMPTS} tries: ${String(error)}` })
    });
    client.effects.handle("assessment", async ({ triggerId }, evalId) => { await this.judge(triggerId, evalId); },
      { ...giveUp("assess"), limit: () => client.settings().paused ? 0 : 4 });
    client.effects.handle("followup", async ({ triggerId }) => { await this.followup(triggerId); },
      { ...giveUp("followup"), limit: () => client.settings().paused ? 0 : 2 });
  }

  /** Decides the Eval that holds `triggerId`, unless a later Eval replaced it or it already ended. */
  async judge(triggerId: string, evalId: string): Promise<void> {
    const { engine } = this.host.client;
    const candidate = engine.candidate(triggerId);
    if (candidate?.evalId !== evalId) return;
    // The Eval's time limit starts now that its candidate reached the model.
    engine.candidateDelivered(evalId);
    if (candidate.strength === "explicit") await this.route(candidate);
    else await this.assess(candidate);
  }

  /** The candidate card the router reads: the request as a worker would read it, its batch, and the tickets around it. */
  async card(candidate: Candidate): Promise<Record<string, unknown>> {
    const { store, sources } = this.host.client;
    const primary = candidate.triggers.at(-1)!;
    const disposition = store.triggers.disposition(primary.id);
    const handedBack = candidate.triggers.flatMap((trigger) => (store.triggers.disposition(trigger.id)?.handbacks ?? [])
      .map((item) => ({ trigger_id: trigger.id, ticket_id: item.ticketId, reason: item.reason })));
    const others = candidate.triggers.filter((trigger) => trigger.id !== primary.id);
    const parentId = sources.repliesTo(primary);
    const parent = parentId ? store.triggers.get(parentId) : undefined;
    const threads = (primary.text.match(/#\d+|https?:\/\/[^\s)>\]]+/g) ?? []).flatMap((reference) => sources.find(reference).threads);
    const known = new Set(candidate.tickets.map((ticket) => ticket.id));
    const referenced = [...new Set(threads.flatMap((thread) => store.threads.get(thread)?.subscriptions ?? []))]
      .filter((id) => !known.has(id)).flatMap((id) => store.tickets.get(id) ?? []).slice(0, 4);
    const recent = store.tickets.list().filter((ticket) => !known.has(ticket.id)).slice(0, 20)
      .map((ticket) => ({ ticket_id: ticket.id, title: ticket.title, state: ticketCard(ticket).state }));
    return {
      ...triggerMessage(primary, primary.url ? { source_url: primary.url } : {}, undefined, parent),
      text: cut(primary.text, TRIGGER_CHARS).text,
      // A terminal chat is a direct conversation, whatever its flat address says: the operator is the only one in it.
      ...(this.host.client.sources.chatKind(primary.source) ? { posted_in: metaOf(primary).topic ? "a topic" : metaOf(primary).direct || localChatSource(primary.source) ? "a direct message" : "a group chat" } : {}),
      ...await this.people(candidate, primary),
      strength: candidate.strength,
      ...(others.length ? { batch: others.map((trigger) => triggerCard(trigger)) } : {}),
      ...(handedBack.length ? { handed_back: handedBack } : {}),
      ...relatedTickets(candidate.tickets),
      ...(disposition?.fanout.length ? { delivered_to: disposition.fanout } : {}),
      ...(referenced.length ? { referenced_tickets: referenced.map(ticketCard) } : {}),
      ...(recent.length ? { recent_tickets: recent } : {}),
      ...this.requester(candidate)
    };
  }
  /**
   * Who is who around a chat message: its sender's and chat's names, the people it mentions, the conversation it is
   * part of (without the candidate's own messages, which the card has), and who else is in the chat.
   */
  private async people(candidate: Candidate, primary: Trigger): Promise<Record<string, unknown>> {
    const { store, sources, commands } = this.host.client;
    const kind = sources.chatKind(primary.source);
    if (!kind) return {};
    const meta = metaOf(primary);
    const chatId = meta.chatId ?? "";
    const sender = senderOf(store, primary);
    const chat = meta.direct ? undefined : chatName(store, chatId, primary.source);
    const mentioned = meta.mentions ?? [];
    const lines = conversation(store, primary, { since: new Date(this.now() - CONVERSATION_MS).toISOString(), limit: CONVERSATION_LINES,
      chars: LINE_CHARS, exclude: new Set(candidate.triggers.map((trigger) => trigger.id)), self: sources.agent(primary.source, this.host.client.resolvedDeployment())?.name ?? "" });
    const here = meta.direct ? [] : peopleIn(store, chatId, PEOPLE_HERE, kind);
    const chatKinds = sources.chatKinds();
    const groups = chatKinds.flatMap((chatKind) => chatKind.directory.chats(store))
      .filter((item) => !item.direct).map(({ source, chatId, name }) => chatKinds.length > 1 ? { source, chat_id: chatId, name } : { chat_id: chatId, name });
    const settings = this.host.client.settings();
    const memory = memoryOf(settings) ? notesCard(store, subjectsOf(primary)) : undefined;
    // What the host read of the files the conversation and the request itself carry, so the model judges a request about a file from its text.
    const fileTriggers = [...new Map([...lines.flatMap((line) => line.trigger_id ? [store.triggers.get(line.trigger_id)].filter((item): item is Trigger => !!item) : []),
      ...candidate.triggers].map((trigger) => [trigger.id, trigger])).values()];
    // Each source's own kinds read its attachments; that is the primary's here, and a batch never mixes chat sources.
    const excerpts = await excerptsFor(store, commands, fileTriggers.filter((trigger) => trigger.source === primary.source), sources.files(primary.source));
    return {
      ...(sender !== primary.actor.id ? { from_name: sender } : {}), ...(chat ? { chat_name: chat } : {}),
      ...(mentioned.length ? { mentioned } : {}), ...(lines.length ? { conversation: lines } : {}), ...(here.length ? { people_here: here } : {}),
      ...(excerpts.size ? { media_excerpt: Object.fromEntries([...excerpts]) } : {}),
      ...(groups.length ? { your_chats: groups } : {}),
      ...(memory ? { ...localNow(settings, this.now()), memory } : {})
    };
  }
  /**
   * Who sent the candidate, while the access model is on: their role, how far work asked for here may write, what a ticket
   * accepted now would do, and, where people link GitHub accounts, theirs.
   */
  private requester(candidate: Candidate): { requester?: Record<string, unknown> } {
    const settings = this.host.client.settings();
    const evaluation = candidate.thread.evaluating;
    const primary = candidate.triggers.find((trigger) => trigger.id === evaluation?.primary) ?? candidate.triggers.at(-1)!;
    if (!settings.access || !evaluation) return {};
    const link = linkOf(this.host.client.store, evaluation.actor);
    const capability = this.capability(candidate);
    const app = githubApp(settings);
    const unnamed = link && repositoryFor(link, watchedRepository(settings));
    const github = !app ? undefined : !link ? "not linked" : link.broken ? `@${link.login}, but the link stopped working`
      : { account: `@${link.login}`, repositories: link.repos.slice(0, LISTED_REPOS), ...(link.repos.length > LISTED_REPOS ? { more_repositories: link.repos.length - LISTED_REPOS } : {}),
        ...(unnamed ? { when_none_is_named: unnamed } : {}), install_the_app_on_more: installUrl(app) };
    const mayWrite = allowedWrite(settings, evaluation);
    // Without a repository to work on yet, work can still write to GitHub on the one the router sets.
    const thisRequest = capability?.credential ? `github, as @${capability.credential.login}`
      : link && !link.broken && mayWrite === "github" ? `github, as @${link.login}, on the repository you set; local if you set none` : capability?.write;
    return { requester: {
      role: roleOf(settings, evaluation.actor), direct_message: metaOf(primary).direct, may_write: mayWrite, this_request: thisRequest,
      ...(github ? { github } : {})
    } };
  }

  /** What a ticket accepted now for the candidate may do, working on `repository`; undefined without the access model. */
  private capability(candidate: Candidate, repository = this.requestedRepository(candidate)): Capability | undefined {
    const { client } = this.host;
    const evaluation = candidate.thread.evaluating;
    return evaluation && capabilityOf(client.settings(), evaluation, linkOf(client.store, evaluation.actor), { repository });
  }

  /** The harness profiles the candidate's requester may choose, and where each runs now. */
  private async harnesses(candidate: Candidate, directory: Directory | { problem: string } | undefined): Promise<Harnesses> {
    const { client } = this.host;
    const settings = client.settings();
    const filed = candidate.triggers.map((trigger) => client.store.get(KV.harness.chosen(trigger.id))).find(Boolean);
    const mayChoose = choosesHarness(settings, candidate.thread.evaluating?.actor ?? candidate.triggers.at(-1)!.actor);
    const view = mayChoose && !filed ? await this.host.mesh?.() : undefined;
    // A host that is no mesh node runs a profile here when its own checks found it ready, as its directory says: one signed
    // out would fail the work. Only with no directory either does every profile count as this node's.
    const ready = !view && directory && !("problem" in directory) ? directory.here.harnesses : undefined;
    const places = new Map(harnessIds(settings.executor.harnesses).map((id) => [id, view ? harnessNodes(id, view) : { here: ready?.includes(id) ?? true, peers: [] }]));
    return { ...(filed ? { filed } : {}), mayChoose, ...(view ? { here: view.here.name } : {}), places };
  }
  /** The card's harnesses: what a ticket runs on when the person names none, and what they may name, with where each runs for this request. */
  private harnessCard(candidate: Candidate, harnesses: Harnesses): Record<string, unknown> {
    const fallback = this.host.client.settings().executor.harness ?? "swarm (Swarm's own coding loop)";
    if (harnesses.filed) return { default: fallback, filed_with: harnesses.filed };
    if (!harnesses.mayChoose) return { default: fallback, choices: "only maintainers and owners choose a harness: this requester's work runs on the default" };
    const login = this.capability(candidate)?.credential?.login;
    const where = ({ here, peers }: { here: boolean; peers: string[] }): string => {
      const nodes = `paired node${peers.length > 1 ? "s" : ""} ${peers.join(", ")}`;
      if (here) return harnesses.here ? `this node (${harnesses.here})` : "this node";
      if (!peers.length) return "no node: none has it installed and signed in";
      return login ? `no node for this request: only ${nodes} has it, and work that acts as @${login} on GitHub runs only on this node` : nodes;
    };
    return { default: fallback, choices: Object.fromEntries([...harnesses.places].map(([id, place]) => [id, where(place)])) };
  }

  /** The host's directory snapshot, or why it could not be read; undefined on a host that gives none. */
  private async directory(): Promise<Directory | { problem: string } | undefined> {
    if (!this.host.directory) return undefined;
    try {
      return await this.host.directory();
    } catch (error) {
      return { problem: String(error instanceof Error ? error.message : error).slice(0, 200) };
    }
  }
  /**
   * The card's directory: every node with its free workers, what it lends, what this node may ask of it and why a
   * harness does not run there, what is not ready, and the commands the router runs, for a requester who may see the
   * nodes; counts for anyone else. Routing goes on without it, and the card says the router cannot tell.
   */
  private directoryCard(candidate: Candidate, directory: Directory | { problem: string } | undefined): { directory?: Record<string, unknown> | string } {
    if (!directory) return {};
    if ("problem" in directory) return { directory: `unknown now: ${directory.problem}` };
    return { directory: routerCard(directory, seesNodes(this.host.client.settings(), this.actor(candidate))) };
  }
  private actor(candidate: Candidate) { return candidate.thread.evaluating?.actor ?? candidate.triggers.at(-1)!.actor; }
  /** The node the request was filed to run on (Dispatch, `request --on`, a placement before routing), which the router leaves as it is. */
  private filedOn(candidate: Candidate): NonNullable<Placement["on"]> | undefined {
    return candidate.triggers.map((trigger) => this.host.client.store.get(KV.mesh.placement(trigger.id))?.on).find((on) => on !== undefined);
  }

  /**
   * Where an accept's `on` puts its work, or why it cannot: only a requester who may see the nodes names one, and the
   * directory must say that node can take the work now (it answers, takes work put on it, lets this node offer it work,
   * and has what the work needs and the harness it runs on). Work that acts as its requester on GitHub runs only here,
   * which keeps their token, so a paired node is refused for it rather than ignored by the placement later.
   */
  private placedOn(candidate: Candidate, on: string, { directory, read, live }: Nodes,
    work: { needs: readonly string[]; harness?: string; capability?: Capability }): { node: NonNullable<Placement["on"]> } | { problem: string } {
    if (!seesNodes(this.host.client.settings(), this.actor(candidate))) return { problem: "only maintainers and owners name the node work runs on" };
    if (!directory) return { problem: "this host has no directory to check the node against" };
    if ("problem" in directory) return { problem: `the directory could not be read: ${directory.problem}` };
    if (sameName(on, "here") || sameName(on, directory.here.name)) {
      const problem = placementProblem(directory, "here", { needs: work.needs, ...(work.harness ? { harness: work.harness } : {}) });
      return problem ? { problem } : { node: "here" };
    }
    // A directory written a while before the router read it still shows a node that has gone offline since: work pinned
    // to that node fails, where the placement would have chosen one that answers.
    const nodes = directory.stale.find((item) => item.section === "nodes")?.why
      ?? (read - Date.parse(directory.at) > PART_TTL_MS.mesh ? `the paired nodes were read over ${PART_TTL_MS.mesh / 1000} s before` : undefined);
    if (nodes) return { problem: nodes };
    const named = directory.peers.filter((peer) => peer.id === on || sameName(peer.name, on));
    if (named.length > 1) return { problem: `${named.length} paired nodes are called ${on}` };
    const problem = placementProblem(directory, named[0]?.id ?? on, { needs: work.needs, ...(work.harness ? { harness: work.harness } : {}) });
    if (problem) return { problem };
    const peer = named[0]!;
    // The host's live view, read once the router answered, has the last word on whether the node answers. It names a node
    // after its card, which shows a rename before the directory's record does, so a view entry with an id is matched by id.
    const answers = (item: NodeAbilities & { id?: string }) => item.id ? item.id === peer.id : sameName(item.name, peer.name);
    if (live && !live.peers.some(answers)) return { problem: `${peer.name} does not answer now` };
    if (work.capability?.credential) return { problem: `work that acts as @${work.capability.credential.login} on GitHub runs only on this node, not on ${peer.name}` };
    return { node: { id: peer.id, name: peer.name } };
  }

  /**
   * Consults the Jev System-One read-the-room gate for unaddressed group chat messages.
   * Direct messages, `@bot` mentions, local terminal messages, and non-chat sources ALWAYS bypass this gate (100% reply).
   */
  private async readRoomGate(candidate: Candidate, mode: "route" | "assess"): Promise<ReadRoomDecision | undefined> {
    const { client } = this.host;
    const settings = client.settings();
    const cfg = settings.chatter?.readRoom;
    if (!cfg?.enabled) return undefined;
    const primary = candidate.triggers.at(-1)!;
    if (!client.sources.chatKind(primary.source) || mustAlwaysReply(primary)) return undefined;
    const meta = metaOf(primary);
    const botName = client.sources.agent(primary.source, client.resolvedDeployment())?.name ?? "";
    const lines = conversation(client.store, primary, {
      since: new Date(this.now() - CONVERSATION_MS).toISOString(),
      limit: 15,
      chars: LINE_CHARS,
      exclude: new Set(candidate.triggers.map((trigger) => trigger.id)),
      self: botName
    });
    const input: ReadRoomInput = {
      botName,
      persona: settings.chatter?.persona,
      chatName: meta.chatId ? chatName(client.store, meta.chatId, primary.source) : undefined,
      messages: lines.map((line) => ({
        at: line.at,
        from: line.from,
        text: line.text,
        ...(line.you ? { you: true } : {}),
        ...(line.bot ? { bot: true } : {})
      })),
      latest: {
        at: primary.at,
        from: senderOf(client.store, primary),
        text: primary.text,
        ...(primary.human ? {} : { bot: true })
      },
      mode
    };
    return (this.host.readRoom ?? judgeReadRoomWithJev)(input, cfg);
  }

  /**
   * Routes an explicit candidate: one model answer, checked once and asked again, with that answer and the problem with
   * it, when it does not hold.
   */
  private async route(candidate: Candidate): Promise<void> {
    const { client, complete } = this.host;
    const primaryId = candidate.triggers.at(-1)!.id;
    const gate = await this.readRoomGate(candidate, "route");
    if (gate && !gate.shouldReply) {
      const reason = `read-room(jev): ${gate.reason}`;
      client.engine.decide(primaryId, { kind: "ignore", reason, evalId: candidate.evalId });
      client.journal?.outcome("route", `trigger:${primaryId}`, "ignore", { reason });
      return;
    }
    // The directory is read for every request, whoever sent it: the card shows it, an accept's `on` is checked against it,
    // and on a host that is no mesh node it says which harnesses run here.
    const directory = await this.directory();
    const read = this.now();
    const harnesses = await this.harnesses(candidate, directory);
    const filedOn = this.filedOn(candidate);
    const card = { ...await this.card(candidate), harnesses: this.harnessCard(candidate, harnesses), ...this.directoryCard(candidate, directory),
      ...(filedOn ? { filed_on: filedOn === "here" ? "here" : filedOn.name } : {}) };
    const triggerId = candidate.triggers.at(-1)!.id;
    // The platform word the prompt uses for where it answers: the request's own chat kind, Feishu's when it has none.
    const platform = client.sources.chatKind(candidate.triggers.at(-1)!.source)?.platform;
    let last = "", previous = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const user = JSON.stringify(attempt ? { candidate: card, previous_answer: previous, problem: last } : { candidate: card }, null, 2);
      const answer = await complete({ purpose: "superagent_route", system: routerPrompt(client.settings().chatter?.persona ?? "", !!memoryOf(client.settings()), platform), user,
        model: client.settings().eval.model ?? undefined, target: { message: triggerId } });
      previous = answer.slice(0, ANSWER_CHARS);
      let route: Route;
      try {
        route = RouteSchema.parse(parseJsonObject(answer));
      } catch (error) {
        last = problem(error);
        continue;
      }
      const remembered = this.remembered(candidate, route);
      if (typeof remembered === "string") { last = remembered; continue; }
      // What the host set aside from an answer it still carried out, such as a node it could not place the work on.
      const dropped: string[] = [];
      // A node the answer names is checked against the paired nodes as they answer now too, not only as the card showed
      // them; a view that cannot be read leaves the directory's word.
      const live = route.kind === "accept" && route.on && !filedOn ? await this.host.mesh?.().catch(() => undefined) : undefined;
      const nodes: Nodes = { directory, read, ...(live ? { live } : {}) };
      const refused = routeProblem(route) ?? client.store.atomic(() => {
        const outcome = this.carryOut(candidate, triggerId, route, harnesses, nodes, dropped, filedOn);
        // What the message asked it to remember is kept with the route it took, so its reply can say so.
        if (!outcome) remembered?.();
        // The Decision already stores what the router decided; the journal keeps the card and the reason with it, and
        // what was dropped first, so the reason's limit never cuts it.
        client.journal?.outcome("route", `trigger:${triggerId}`, route.kind,
          { reason: [...dropped, route.reason ?? route.acknowledgement ?? route.note ?? ""].filter(Boolean).join("; ") });
        return outcome;
      });
      if (!refused) return;
      last = refused;
    }
    // An Eval left undecided expires after its time limit and goes back to the queue, then ends unavailable.
    throw new Error(`The router's answer could not be used: ${last}`);
  }

  /**
   * The notes a routing answer asks the agent to keep, as what keeps them, about the sender, the people the message
   * mentions or who are in its chat, the chat or the agent itself; else why they cannot be kept.
   */
  private remembered(candidate: Candidate, route: Route): string | (() => void) | undefined {
    if (!route.remember?.length) return undefined;
    const { store } = this.host.client;
    if (!memoryOf(this.host.client.settings())) return "remember: the agent's memory is off here; leave remember out";
    const primary = candidate.triggers.at(-1)!;
    const kind = this.host.client.sources.chatKind(primary.source);
    if (!kind) return "remember: the agent remembers only what is said in a chat; leave remember out";
    const meta = metaOf(primary);
    const chatId = meta.chatId !== undefined && !meta.direct ? meta.chatId : undefined;
    const known = (id: string) => id === primary.actor.id || personName(store, { source: primary.source, id }) !== undefined;
    const scope = { subjects: (name: string) => name === SELF ? SELF : (name === "chat" || name === chatId) && chatId ? chatSubject(chatId, primary.source)
      : kind.directory.personKey(name) && known(name) ? personSubject(name, primary.source) : undefined, shown: new Set<string>() };
    return planOps(store, route.remember.map((item) => ({ op: "add" as const, ...item })), scope,
      { ...(meta.chatId !== undefined ? { chatId: meta.chatId } : {}), ...(meta.direct ? { direct: true } : {}), triggerId: primary.id, source: primary.source });
  }

  /**
   * Carries out a routing answer as its Engine command; returns why it cannot run or the Engine refused it, if it did.
   * What it leaves out of an answer it still carries out goes into `dropped`, for the journal.
   */
  private carryOut(candidate: Candidate, triggerId: string, route: Route, harnesses: Harnesses, nodes: Nodes,
    dropped: string[], filedOn?: NonNullable<Placement["on"]>): string | undefined {
    const { engine } = this.host.client;
    try {
      switch (route.kind) {
        case "accept": {
          const { client } = this.host;
          const repository = this.chosenRepository(candidate, route.repository);
          const trigger = client.store.triggers.get(triggerId);
          const capability = this.capability(candidate, repository);
          const checked = route.harness && !harnesses.filed ? checkedHarness(route.harness, harnesses, capability) : undefined;
          if (checked && "problem" in checked) return checked.problem;
          const harness = checked?.id;
          // A node the router named that cannot take the work is dropped, never the accept: the placement then chooses.
          // The work needs the harness it runs on there: the one chosen now, the one it was filed with, else the default.
          const runsOn = harness ?? harnesses.filed ?? client.settings().executor.harness ?? undefined;
          // A request filed to run on a node keeps it: the router's on would override it on the ticket.
          if (route.on && filedOn) dropped.push(`on ${route.on} dropped: the request was filed to run on ${filedOn === "here" ? "this node" : filedOn.name}`);
          const placed = route.on && !filedOn ? this.placedOn(candidate, route.on, nodes,
            { needs: route.needs ?? [], ...(capability ? { capability } : {}), ...(runsOn ? { harness: runsOn } : {}) }) : undefined;
          if (placed && "problem" in placed) dropped.push(`on ${route.on} dropped: ${placed.problem}`);
          const on = placed && "node" in placed ? placed.node : undefined;
          // An explicit request from a person whose work stays local learns what would let it act on GitHub, naming the ticket
          // it will be: the same id the accept stamps. Bots and inferred work have no person to tell, and their local is honest.
          // The way out is worded for where the person wrote: a chat, this terminal, or elsewhere (a GitHub comment thread),
          // where neither command runs and the notice names the chat and host terminal instead.
          // Where the person wrote decides the wording: the kind's own chat (a message in the terminal's tui chat counts as
          // one) is a chat wherever commands run; a terminal ticket Thread is this terminal; anything else is elsewhere.
          const kind = trigger ? client.sources.chatKind(trigger.source) : undefined;
          const inChat = !!(kind && trigger?.channel && kind.describe(trigger.channel).chatId);
          const place = !trigger ? "terminal" as const : inChat ? "chat" as const
            : trigger.source === "local" || kind ? "terminal" as const : "elsewhere" as const;
          const notice = candidate.thread.evaluating?.strength === "explicit" && trigger?.human
            ? localNotice(capability?.local, place, key("ticket", candidate.evalId).slice(0, 8), githubApp(client.settings()), trigger.text)
            : undefined;
          // The acknowledgement is cut to leave the notice room inside the chat limit, which would otherwise refuse the message.
          const room = IM_WORDS - wordCount(notice ?? "");
          const said = notice && wordCount(route.acknowledgement!) > room ? cutToFit(route.acknowledgement!, room) : route.acknowledgement!;
          const acknowledgement = notice ? `${said} ${notice}` : said;
          const decision = client.store.atomic(() => {
            // Recorded with the request, as `--harness` records it, so the ticket's execution takes it when it is created.
            if (harness) client.store.set(KV.harness.chosen(triggerId), harness);
            if (route.reply_as) this.answerAs(candidate, route.reply_as as ReplyStyle);
            const decided = engine.decide(triggerId, {
              kind: "accept", title: route.title!, scope: route.title!, reason: { code: "explicitRouted" },
              acknowledgement, name: route.worktree_name!, ...(route.note ? { note: route.note } : {}),
              ...(repository ? { repository } : {}), evalId: candidate.evalId
            });
            // Recorded with the ticket, before its worker launches, so a mesh node places the worker where the work can run.
            if (decided.ticketId && (route.needs?.length || on)) {
              updatePlacement(client, decided.ticketId, { ...(route.needs?.length ? { needs: [...new Set(route.needs)] } : {}), ...(on ? { on } : {}) });
            }
            if (harness && !decided.ticketId) client.store.delete(KV.harness.chosen(triggerId));
            return decided;
          });
          if (decision.kind !== "accept" || !decision.ticketId) return `Ticket was not created: ${reasonText(decision.reason)}`;
          if (route.link && trigger) this.host.commands?.wantPullRequest(trigger, decision.ticketId);
          return undefined;
        }
        case "attach":
          engine.attach(route.ticket_id!, triggerId, route.note ?? undefined);
          return undefined;
        case "stop":
          engine.decide(triggerId, { kind: "stop", ticketId: route.ticket_id!, reason: route.reason || { code: "humanStop" }, evalId: candidate.evalId });
          return undefined;
        case "ignore":
          engine.decide(triggerId, { kind: "ignore", reason: route.reason!, evalId: candidate.evalId });
          return undefined;
        case "command": {
          // The command answers the person itself; one that decided nothing, unlike a take-over, leaves the message ignored.
          const { client } = this.host;
          const trigger = client.store.triggers.get(triggerId);
          if (!this.host.commands || !trigger) return "No bot commands run here; answer with chat instead";
          this.host.commands.perform(trigger, route.command as AgentCommand, route.args ?? []);
          if (engine.candidate(triggerId)?.evalId === candidate.evalId) {
            engine.decide(triggerId, { kind: "ignore", reason: { code: "commanded", values: { command: route.command! } }, evalId: candidate.evalId });
          }
          return undefined;
        }
        case "chat": {
          // A message that asks for no work is answered where it was written, and starts no ticket.
          const { client } = this.host;
          const trigger = client.store.triggers.get(triggerId);
          if (!trigger?.channel) return "chat needs a message with a conversation to answer in; ignore it instead";
          const text = checkedImText(route.reply!);
          const mentions = mentionsFor(client.store, route.mentions ?? [], trigger.source);
          if ("problem" in mentions) return mentions.problem;
          // In a chat it answers as a member does, quoting the message unless the router chose otherwise; in a topic, there.
          const channel = replyChannel(trigger, (route.reply_as as ReplyStyle | null | undefined) ?? "quote", this.host.client.sources.chatKind(trigger.source))!;
          client.store.atomic(() => {
            engine.decide(triggerId, { kind: "ignore", reason: { code: "chatted" }, evalId: candidate.evalId });
            client.outbox.send({ id: key("chat", triggerId), channel, text, kind: "reply", ...(mentions.length ? { mentions } : {}) });
          });
          return undefined;
        }
        case "message": {
          // Anyone may have the agent message someone, in their direct messages or in a chat it is in.
          const { client } = this.host;
          const trigger = client.store.triggers.get(triggerId);
          // Messages go out over the chat kind the request came by, which must be on.
          const kind = trigger ? client.sources.chatKind(trigger.source) : undefined;
          if (!kind || !client.sources.instance(trigger!.source)?.enabled) {
            return kind ? `Messages go out only on ${kind.platform}, which is off here; answer with chat instead`
              : "Messages go out only over a chat kind, and this request has none; answer with chat instead";
          }
          const target = addressee(client.store, route.to!, kind);
          if ("problem" in target) return target.problem;
          const mentions = mentionsFor(client.store, route.mentions ?? [], trigger!.source);
          if ("problem" in mentions) return mentions.problem;
          const text = checkedImText(route.text!);
          const reply = route.reply ? checkedImText(route.reply) : undefined;
          const channel = channelTo(target, kind);
          const name = "person" in target ? target.person.name : target.chat.name;
          client.store.atomic(() => {
            engine.decide(triggerId, { kind: "ignore", reason: { code: "messaged", values: { to: name } }, evalId: candidate.evalId });
            client.outbox.send({ id: key("message", triggerId), channel, text, kind: "notice", ...(mentions.length ? { mentions } : {}) });
            // Asked on the person's behalf, it waits to hear back and tells them the answer (chatter.ts).
            const back = trigger && replyChannel(trigger, "quote", kind);
            if (route.await_answer && trigger && back) {
              const now = this.now();
              ask(client.store, { id: key("ask", triggerId), source: trigger.source, ...("person" in target ? { person: target.person.id } : { chatId: target.chat.id }),
                to: "person" in target ? [target.person.id] : mentions.flatMap((mention) => mention.id === "all" ? [] : [mention.id]), text, at: new Date(now).toISOString(),
                for: { id: trigger.actor.id, name: senderOf(client.store, trigger), channel: back } }, now);
            }
            if (reply && trigger?.channel) {
              client.outbox.send({ id: key("chat", triggerId), channel: replyChannel(trigger, (route.reply_as as ReplyStyle | null | undefined) ?? "quote", kind)!, text: reply, kind: "reply" });
            }
          });
          return undefined;
        }
      }
    } catch (error) {
      if (error instanceof UserError) return error.message;
      throw error;
    }
  }

  /**
   * Has accepted work answer its request in `style`: its acknowledgement, questions and result go where the request's
   * channel says (core/replies.ts), and accepted work keeps them by the request, so a plain message quotes it.
   */
  private answerAs(candidate: Candidate, style: ReplyStyle): void {
    const { store } = this.host.client;
    const primary = store.triggers.get(candidate.thread.evaluating?.primary ?? candidate.triggers.at(-1)!.id);
    const channel = primary && replyChannel(primary, style === "message" ? "quote" : style, this.host.client.sources.chatKind(primary.source));
    if (primary && channel) store.triggers.save({ ...primary, channel });
  }

  /** The repository the router chose for accepted work, when it is one of the requester's, else the one their request names. */
  private chosenRepository(candidate: Candidate, chosen?: string | null): string | undefined {
    const link = chosen && linkOf(this.host.client.store, candidate.thread.evaluating?.actor ?? candidate.triggers.at(-1)!.actor);
    return (link && link.repos.find((repo) => sameName(repo, chosen))) || this.requestedRepository(candidate);
  }
  /** The repository of the requester's linked account that the candidate's request names, if it names one. */
  private requestedRepository(candidate: Candidate): string | undefined {
    const evaluation = candidate.thread.evaluating;
    const primary = candidate.triggers.find((trigger) => trigger.id === evaluation?.primary) ?? candidate.triggers.at(-1)!;
    const link = linkOf(this.host.client.store, evaluation?.actor ?? primary.actor);
    return link ? namedRepository(primary.text, link.repos) : undefined;
  }

  /** The thread window an assessment reads, as upstream's orchestrator_eval served it: the first five and five on either side. */
  async window(trigger: Trigger): Promise<Record<string, unknown>> {
    const { client } = this.host;
    const context = client.sources.threadContext(trigger);
    if (!context) return { error: "This Source gives no Thread context; assess the Trigger's own text and the batch." };
    if (!this.host.configured()) return { error: "Thread context unavailable: the host has not resolved the Source's account." };
    try {
      const machine = client.deployment();
      const commands = client.commands.withSignal(AbortSignal.timeout(machine.admissionContextTimeoutMs));
      const loaded = await admissionContext(context, commands, machine.admissionContextMaxPages);
      const shown = new Set(loaded.window.entries.map((entry) => entry.message.id));
      const at = loaded.messages.findIndex((message) => message.id === context.messageId);
      const messages = loaded.messages.map((message, index) => {
        const author = { id: message.id, from: message.from, ...(message.bot ? { bot: true } : {}) };
        if (message.deleted) return { ...author, deleted: true };
        if (!shown.has(message.id)) return { ...author, preview: message.text.replace(/\s+/g, " ").slice(0, STUB_CHARS) };
        if (index === at) return { ...author, at: message.at, trigger: true };
        const near = at >= 0 && Math.abs(index - at) <= 2;
        return { ...author, at: message.at, ...cut(message.text, near ? NEAR_CHARS : WINDOW_CHARS) };
      });
      return { complete: loaded.complete, loaded_messages: loaded.messages.length, source_found: loaded.window.source_found, messages };
    } catch (error) {
      return { error: `Thread context unavailable: ${String(error).slice(0, 300)}` };
    }
  }

  /** Assesses a proactive candidate against the enabled rules and records the Decision; observe mode records "would accept". */
  private async assess(candidate: Candidate): Promise<void> {
    const { client, complete } = this.host;
    const trigger = candidate.triggers.at(-1)!;
    const gate = await this.readRoomGate(candidate, "assess");
    if (gate && !gate.shouldReply) {
      const reason = `read-room(jev): ${gate.reason}`;
      client.engine.decide(trigger.id, { kind: "ignore", reason, evalId: candidate.evalId });
      client.journal?.outcome("assess", `trigger:${trigger.id}`, "ignore", { reason });
      return;
    }
    const settings = client.settings();
    const others = candidate.triggers.filter((item) => item.id !== trigger.id);
    const card = {
      trigger_id: trigger.id, strength: candidate.strength, mode: settings.eval.mode,
      source: { kind: trigger.source, actor: trigger.actor.id, thread: threadKey(trigger.threads[0]!), ...(trigger.url ? { url: trigger.url } : {}) },
      ...cut(trigger.text, TRIGGER_CHARS),
      ...(others.length ? { batch: others.map((item) => ({ trigger_id: item.id, actor: item.actor.id, at: item.at, ...cut(item.text, WINDOW_CHARS) })) } : {}),
      ...relatedTickets(candidate.tickets), policy_version: candidate.policyVersion,
      thread: await this.window(trigger)
    };
    let last = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const user = JSON.stringify(attempt ? { candidate: card, problem: last } : { candidate: card }, null, 2);
      const answer = await complete({ purpose: "superagent_assessment", system: assessmentPrompt(settings), user, model: settings.eval.model ?? undefined, target: { message: trigger.id } });
      try {
        const assessment = AssessmentSchema.parse(parseJsonObject(answer));
        let outcome = assessmentOutcome(assessment, client.settings(), candidate.strength);
        if (outcome.kind === "accept" && outcome.acknowledgement) outcome = { ...outcome, acknowledgement: checkedImText(outcome.acknowledgement) };
        client.engine.decide(trigger.id, { ...outcome, evalId: candidate.evalId });
        client.journal?.outcome("assess", `trigger:${trigger.id}`, outcome.kind,
          { reason: typeof outcome.reason === "string" ? outcome.reason : reasonText(outcome.reason) });
        return;
      } catch (error) {
        if (error instanceof UserError) throw error;
        last = problem(error);
      }
    }
    // Both tries gave an answer that cannot be used, and the throw ends the run: say so rather than read as a crash.
    client.journal?.outcome("assess", `trigger:${trigger.id}`, "unavailable", { reason: `no usable answer after 2 tries: ${last}` });
    throw new Error(`The assessment could not be used: ${last}`);
  }

  /**
   * Asks whether a person's follow-up that tickets' workers decide asks to stop their work, and stops the tickets it names.
   * An answer that cannot be used is asked for once more; after that it stops nothing, rather than ask again without end.
   */
  async followup(triggerId: string): Promise<void> {
    const { client, complete } = this.host;
    const trigger = client.store.triggers.get(triggerId);
    if (!trigger) return;
    const owners = followupOwners(trigger, client.store);
    const tickets = owners.flatMap((id) => client.store.tickets.get(id) ?? []);
    if (!tickets.length) return;
    const card = { message: { ...triggerMessage(trigger, {}), text: cut(trigger.text, TRIGGER_CHARS).text },
      delivered_to: tickets.map((ticket) => ({ ticket_id: ticket.id, title: ticket.title, state: ticketCard(ticket).state })) };
    const answer = await answerOf(FollowupSchema, () => complete({ purpose: "superagent_followup", system: followupPrompt(),
      user: JSON.stringify(card, null, 2), model: client.settings().eval.model ?? undefined, target: { message: triggerId } }), 2,
      (last) => this.host.log?.(noAnswer("superagent_followup", 2, last)));
    if (!answer) { client.journal?.outcome("followup", `trigger:${triggerId}`, "unavailable", { reason: "no usable answer after 2 tries" }); return }
    const stopped = answer.stop.filter((id) => owners.includes(id));
    for (const ticketId of stopped) {
      try {
        client.engine.decide(triggerId, { kind: "stop", ticketId, reason: answer.reason || { code: "humanStop" } });
      } catch (error) {
        if (!(error instanceof UserError)) throw error;
      }
    }
    client.journal?.outcome("followup", `trigger:${triggerId}`, stopped.length ? "accepted" : "ignored", { reason: answer.reason ?? "" })
  }
}
