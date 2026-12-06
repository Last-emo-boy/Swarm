import { acceptSlashCommandCandidate, commandCandidatesForInput, completeSlashCommand, parseSlashCommandLine, rawSlashArgsAfter } from "@swarm/tooling/extensions";
import { applyChatInputKey, CHAT_INPUT_COMPLETION_LIMIT, CHAT_INPUT_COMPLETION_VISIBLE_ROWS, chatInputCompletionCandidates, chatInputCompletionRows, createChatInputControllerState } from "@swarm/tui";
import type { EvalCaseResult } from "../helpers.js";

export function checkTuiSlashCandidateBehavior(): EvalCaseResult {
  const candidates = commandCandidatesForInput("/sym", 4).map((candidate) => candidate.name);
  const required = ["symphony", "symphony-tick", "symphony-run-once"];
  const missing = required.filter((name) => !candidates.includes(name));
  return missing.length === 0
    ? { name: "TUI slash candidate behavior works", status: "pass", message: `/sym candidates include ${required.join(", ")}` }
    : { name: "TUI slash candidate behavior works", status: "fail", message: `/sym candidates missing ${missing.join(", ")}` };
}

export function checkTuiSlashCompletionSizingBehavior(): EvalCaseResult {
  let state = createChatInputControllerState();
  state = applyChatInputKey(state, "/", {}).state;
  const candidates = chatInputCompletionCandidates(state);
  const rows = chatInputCompletionRows(state);
  const visibleRows = Math.min(candidates.length, CHAT_INPUT_COMPLETION_VISIBLE_ROWS);
  const hiddenRow = candidates.length > visibleRows ? 1 : 0;
  const ok = candidates.length === CHAT_INPUT_COMPLETION_LIMIT
    && rows === visibleRows + hiddenRow + 4
    && candidates.some((candidate) => candidate.name === "kernel")
    && candidates.some((candidate) => candidate.name === "doctor");
  return ok
    ? { name: "TUI slash completion sizing exposes more command choices", status: "pass", message: `${candidates.length} candidates with ${visibleRows} visible rows and ${hiddenRow} overflow row` }
    : { name: "TUI slash completion sizing exposes more command choices", status: "fail", message: `candidates=${candidates.map((candidate) => candidate.name).join(",")} rows=${rows}` };
}

export function checkTuiCustomSlashCompletionBehavior(): EvalCaseResult {
  const extraCommands = [{
    name: "review-change",
    group: "Config" as const,
    usage: "/review-change <target>",
    description: "Review current change.",
    completionPriority: 120
  }];
  const directCandidates = commandCandidatesForInput("/rev", 4, { includeAdvanced: true, extraCommands }).map((candidate) => candidate.name);
  let state = createChatInputControllerState();
  for (const character of "/revie") {
    state = applyChatInputKey(state, character, {}, { extraCommands }).state;
  }
  const visibleCandidates = chatInputCompletionCandidates(state, { extraCommands }).map((candidate) => candidate.name);
  state = applyChatInputKey(state, "\t", { tab: true }, { extraCommands }).state;
  const ok = directCandidates.includes("review-change")
    && visibleCandidates[0] === "review-change"
    && state.input.value === "/review-change "
    && state.input.cursor === "/review-change ".length;
  return ok
    ? { name: "TUI custom slash completion behavior works", status: "pass", message: "runtime command candidates appear and can be accepted with Tab" }
    : {
        name: "TUI custom slash completion behavior works",
        status: "fail",
        message: `direct=${directCandidates.join(",")} visible=${visibleCandidates.join(",")} completed=${JSON.stringify(state.input.value)} cursor=${state.input.cursor}`
      };
}

export function checkTuiPluginSlashCompletionBehavior(): EvalCaseResult {
  const extraCommands = [
    {
      name: "release-notes",
      group: "Config" as const,
      usage: "/release-notes <range>",
      description: "Generate release notes from a plugin.",
      completionPriority: 130
    },
    {
      name: "kernel",
      group: "Config" as const,
      usage: "/kernel-from-plugin",
      description: "Should be shadowed by the built-in kernel command.",
      completionPriority: 1
    }
  ];
  const directCandidates = commandCandidatesForInput("/rel", 4, { includeAdvanced: true, extraCommands }).map((candidate) => candidate.name);
  let state = createChatInputControllerState();
  for (const character of "/relea") {
    state = applyChatInputKey(state, character, {}, { extraCommands }).state;
  }
  const visibleCandidates = chatInputCompletionCandidates(state, { extraCommands }).map((candidate) => candidate.name);
  state = applyChatInputKey(state, "\t", { tab: true }, { extraCommands }).state;
  const kernelCandidates = commandCandidatesForInput("/ker", 4, { includeAdvanced: true, extraCommands }).filter((candidate) => candidate.name === "kernel");
  const ok = directCandidates.includes("release-notes")
    && visibleCandidates[0] === "release-notes"
    && state.input.value === "/release-notes "
    && state.input.cursor === "/release-notes ".length
    && kernelCandidates.length === 1
    && kernelCandidates[0]?.usage === "/kernel [workflow_path]";
  return ok
    ? { name: "TUI plugin slash completion behavior works", status: "pass", message: "plugin slash commands appear in dynamic completion while built-ins keep precedence" }
    : {
        name: "TUI plugin slash completion behavior works",
        status: "fail",
        message: `direct=${directCandidates.join(",")} visible=${visibleCandidates.join(",")} completed=${JSON.stringify(state.input.value)} kernel=${kernelCandidates.map((candidate) => candidate.usage).join(",")}`
      };
}

export function checkTuiMidInputSlashCompletionBehavior(): EvalCaseResult {
  const mid = completeSlashCommand("please /res", "please /res".length);
  const midCandidate = commandCandidatesForInput("please /res", "please /res".length)[0];
  const accepted = acceptSlashCommandCandidate("please /res later", "please /res".length, midCandidate);
  const urlCandidates = commandCandidatesForInput("open http://example.test/res", "open http://example.test/res".length);
  const ok = mid?.value === "please /resume "
    && mid.cursor === "please /resume ".length
    && midCandidate?.name === "resume"
    && accepted?.value === "please /resume later"
    && accepted.cursor === "please /resume ".length
    && urlCandidates.length === 0;
  return ok
    ? { name: "TUI mid-input slash completion behavior works", status: "pass", message: "slash fragments after whitespace complete without triggering inside URLs or words" }
    : {
        name: "TUI mid-input slash completion behavior works",
        status: "fail",
        message: `mid=${mid?.value ?? "-"} candidate=${midCandidate?.name ?? "-"} accepted=${accepted?.value ?? "-"} url=${urlCandidates.map((candidate) => candidate.name).join(",")}`
      };
}

export function checkTuiSlashTabCompletionBehavior(): EvalCaseResult {
  const unique = completeSlashCommand("/do", 3);
  const ambiguous = completeSlashCommand("/symphony-r", 11);
  const uniqueOk = unique?.value === "/doctor " && unique.cursor === "/doctor ".length;
  const ambiguousOk = ambiguous?.value === "/symphony-run-once " && ambiguous.cursor === "/symphony-run-once ".length;
  return uniqueOk && ambiguousOk
    ? { name: "TUI slash Tab completion behavior works", status: "pass", message: "/do and /symphony-r complete to executable commands" }
    : {
        name: "TUI slash Tab completion behavior works",
        status: "fail",
        message: `unexpected completions: /do=${unique?.value ?? "-"} /symphony-r=${ambiguous?.value ?? "-"}`
      };
}

export function checkTuiSlashAcceptBehavior(): EvalCaseResult {
  const candidate = commandCandidatesForInput("/ker", 4)[0];
  const accepted = acceptSlashCommandCandidate("/ker stale", 4, candidate);
  const ok = candidate?.name === "kernel" && accepted?.value === "/kernel stale" && accepted.cursor === "/kernel ".length;
  return ok
    ? { name: "TUI slash highlighted candidate accept behavior works", status: "pass", message: "accepting /ker inserts /kernel and preserves args" }
    : {
        name: "TUI slash highlighted candidate accept behavior works",
        status: "fail",
        message: `candidate=${candidate?.name ?? "-"} accepted=${accepted?.value ?? "-"} cursor=${accepted?.cursor ?? "-"}`
      };
}

export function checkTuiSlashArgumentParserBehavior(): EvalCaseResult {
  const read = parseSlashCommandLine('/read "dir with spaces/file.ts" 10:20');
  const grep = parseSlashCommandLine('/grep "foo bar" "src with spaces"');
  const shell = parseSlashCommandLine('/shell npm run test -- --grep "foo bar"');
  const singleQuotedShell = parseSlashCommandLine('/shell "npm run test"');
  const escaped = parseSlashCommandLine('/read dir\\ with\\ spaces/file.ts');
  const ok = read?.command === "read"
    && read.args[0] === "dir with spaces/file.ts"
    && read.args[1] === "10:20"
    && grep?.args[0] === "foo bar"
    && grep.args[1] === "src with spaces"
    && shell?.rawArgs === 'npm run test -- --grep "foo bar"'
    && rawSlashArgsAfter(shell, 0) === 'npm run test -- --grep "foo bar"'
    && singleQuotedShell?.args[0] === "npm run test"
    && escaped?.args[0] === "dir with spaces/file.ts";
  return ok
    ? { name: "TUI slash argument parser handles quotes and raw shell args", status: "pass", message: "quoted paths, quoted grep patterns, escaped spaces, and shell raw args parse correctly" }
    : {
        name: "TUI slash argument parser handles quotes and raw shell args",
        status: "fail",
        message: `read=${read?.args.join("|") ?? "-"} grep=${grep?.args.join("|") ?? "-"} shell=${shell?.rawArgs ?? "-"} escaped=${escaped?.args.join("|") ?? "-"}`
      };
}
