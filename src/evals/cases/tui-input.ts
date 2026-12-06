import { decodeInputChunk, decodeInputStream, editInput, flushInputStream, insertInputText, isBackspaceInput, killInputBackward, killInputToLineEnd, killInputWordBackward } from "@swarm/tui";
import { inputReducer } from "@swarm/tui";
import { applyChatInputKey, createChatInputControllerState } from "@swarm/tui";
import { approvalInputDecision } from "@swarm/tui";
import { INPUT_RENDER_ROWS, inputViewport, renderInputLineParts } from "@swarm/tui";
import { editOnboardFieldInput } from "@swarm/tui";
import { type EvalCaseResult, fmtApprovalDecision } from "../helpers.js";

export function checkTuiRawInputDecodeBehavior(): EvalCaseResult {
  const backspace = decodeInputChunk("\x7f");
  const ctrlH = decodeInputChunk("\b");
  const forwardDelete = decodeInputChunk("\x1b[3~");
  const enter = decodeInputChunk("\r");
  const newline = decodeInputChunk("\n");
  const text = decodeInputChunk("abc");
  const ok = backspace?.kind === "backspace"
    && ctrlH?.kind === "backspace"
    && forwardDelete?.kind === "delete"
    && enter?.kind === "return"
    && newline?.kind === "newline"
    && text?.kind === "text"
    && text.value === "abc";
  return ok
    ? { name: "TUI raw stdin decode behavior distinguishes deletion keys", status: "pass", message: "DEL/BS are backspace while ESC[3~ is forward delete" }
    : { name: "TUI raw stdin decode behavior distinguishes deletion keys", status: "fail", message: `backspace=${backspace?.kind ?? "-"} ctrlH=${ctrlH?.kind ?? "-"} delete=${forwardDelete?.kind ?? "-"} enter=${enter?.kind ?? "-"} newline=${newline?.kind ?? "-"} text=${text?.kind ?? "-"}` };
}

export function checkTuiStreamInputDecodeBehavior(): EvalCaseResult {
  const first = decodeInputStream("", "\x1b[");
  const second = decodeInputStream(first.pending, "3");
  const third = decodeInputStream(second.pending, "~");
  const coalesced = decodeInputStream("", "ab\x7fc");
  const pendingEscape = decodeInputStream("", "\x1b");
  const flushedEscape = flushInputStream(pendingEscape.pending);
  const pasteStart = decodeInputStream("", "\x1b[200~line1\n");
  const pasteEnd = decodeInputStream(pasteStart.pending, "line2\x1b[201~");
  const ok = first.decoded.length === 0
    && first.pending === "\x1b["
    && second.decoded.length === 0
    && second.pending === "\x1b[3"
    && third.decoded.length === 1
    && third.decoded[0]?.kind === "delete"
    && third.pending === ""
    && coalesced.decoded.map((item) => item.kind).join(",") === "text,backspace,text"
    && coalesced.decoded[0]?.kind === "text"
    && coalesced.decoded[0].value === "ab"
    && coalesced.decoded[2]?.kind === "text"
    && coalesced.decoded[2].value === "c"
    && pendingEscape.decoded.length === 0
    && flushedEscape.decoded[0]?.kind === "escape"
    && pasteStart.decoded.length === 0
    && pasteStart.pending === "\x1b[200~line1\n"
    && pasteEnd.decoded[0]?.kind === "paste"
    && pasteEnd.decoded[0].value === "line1\nline2"
    && pasteEnd.pending === "";
  return ok
    ? { name: "TUI streaming input decoder handles split terminal bytes", status: "pass", message: "split Delete, coalesced text/backspace, split paste, and delayed Escape decode predictably" }
    : {
        name: "TUI streaming input decoder handles split terminal bytes",
        status: "fail",
        message: `first=${first.pending}/${first.decoded.length} second=${second.pending}/${second.decoded.length} third=${third.decoded.map((item) => item.kind).join(",")}/${third.pending} coalesced=${coalesced.decoded.map((item) => item.kind).join(",")} flush=${flushedEscape.decoded.map((item) => item.kind).join(",")} paste=${pasteStart.pending.length}/${pasteEnd.decoded.map((item) => item.kind).join(",")}`
      };
}

export function checkTuiPastedInputBehavior(): EvalCaseResult {
  const bracketed = decodeInputChunk("\x1b[200~line1\r\nline2\x1b[201~");
  const rawPaste = decodeInputChunk("alpha\r\nbeta");
  const altEnter = decodeInputChunk("\x1b\r");
  const inserted = insertInputText("ab", 1, "X\nY");
  const ok = bracketed?.kind === "paste"
    && bracketed.value === "line1\nline2"
    && rawPaste?.kind === "paste"
    && rawPaste.value === "alpha\nbeta"
    && altEnter?.kind === "newline"
    && inserted.value === "aX\nYb"
    && inserted.cursor === 4;
  return ok
    ? { name: "TUI pasted multi-line input is preserved", status: "pass", message: "bracketed paste, raw paste, and newline insertion keep prompt text intact" }
    : {
        name: "TUI pasted multi-line input is preserved",
        status: "fail",
        message: `bracketed=${bracketed?.kind ?? "-"}:${bracketed?.kind === "paste" ? bracketed.value : ""} raw=${rawPaste?.kind ?? "-"} alt=${altEnter?.kind ?? "-"} inserted=${inserted.value}/${inserted.cursor}`
      };
}

export function checkTuiHistoryDraftBehavior(): EvalCaseResult {
  const browsing = inputReducer(
    { value: "draft prompt", cursor: 12 },
    { type: "history", value: "previous prompt", cursor: 15, historyIndex: 0, historyDraft: "draft prompt", clearDismissed: true }
  );
  const restored = inputReducer(
    browsing,
    { type: "history", value: browsing.historyDraft ?? "", cursor: browsing.historyDraft?.length ?? 0, historyIndex: undefined, historyDraft: browsing.historyDraft, clearDismissed: true }
  );
  const edited = inputReducer(restored, { type: "replace", value: "new draft", cursor: 9, resetHistory: true });
  const ok = browsing.value === "previous prompt"
    && browsing.historyDraft === "draft prompt"
    && restored.value === "draft prompt"
    && restored.historyIndex === undefined
    && restored.historyDraft === "draft prompt"
    && edited.historyDraft === undefined
    && edited.historyIndex === undefined;
  return ok
    ? { name: "TUI input history preserves unsent drafts", status: "pass", message: "Up/Down history navigation restores the in-progress draft" }
    : { name: "TUI input history preserves unsent drafts", status: "fail", message: `browsing=${browsing.value}/${browsing.historyDraft} restored=${restored.value}/${restored.historyDraft} edited=${edited.historyDraft ?? "-"}` };
}

export function checkTuiReadlineKillBehavior(): EvalCaseResult {
  const ctrlK = decodeInputChunk("\x0b");
  const ctrlW = decodeInputChunk("\x17");
  const ctrlY = decodeInputChunk("\x19");
  const backward = killInputBackward("alpha beta", 6);
  const lineEnd = killInputToLineEnd("alpha beta\ngamma", 6);
  const newline = killInputToLineEnd("alpha\nbeta", 5);
  const word = killInputWordBackward("alpha beta  ", 12);
  const yanked = insertInputText(word.state.value, word.state.cursor, word.killed);
  const ok = ctrlK?.kind === "ctrl-k"
    && ctrlW?.kind === "ctrl-w"
    && ctrlY?.kind === "ctrl-y"
    && backward.state.value === "beta"
    && backward.state.cursor === 0
    && backward.killed === "alpha "
    && lineEnd.state.value === "alpha \ngamma"
    && lineEnd.state.cursor === 6
    && lineEnd.killed === "beta"
    && newline.state.value === "alphabeta"
    && newline.killed === "\n"
    && word.state.value === "alpha "
    && word.state.cursor === 6
    && word.killed === "beta  "
    && yanked.value === "alpha beta  "
    && yanked.cursor === 12;
  return ok
    ? { name: "TUI readline-style kill and yank behavior works", status: "pass", message: "Ctrl+K/W/U/Y primitives preserve deleted text and cursor positions" }
    : {
        name: "TUI readline-style kill and yank behavior works",
        status: "fail",
        message: `keys=${ctrlK?.kind ?? "-"},${ctrlW?.kind ?? "-"},${ctrlY?.kind ?? "-"} backward=${backward.state.value}/${backward.killed} line=${lineEnd.state.value}/${lineEnd.killed} newline=${newline.state.value}/${newline.killed} word=${word.state.value}/${word.killed} yank=${yanked.value}/${yanked.cursor}`
      };
}

export function checkTuiBackspaceBehavior(): EvalCaseResult {
  const flagged = editInput("abc", 2, undefined, { backspace: true });
  const inkDel = editInput("abc", 2, "", { delete: true });
  const rawDel = editInput("abc", 2, "\x7f", {});
  const rawBackspace = editInput("abc", 2, "\b", {});
  const ok = flagged.handled && flagged.state.value === "ac" && flagged.state.cursor === 1
    && inkDel.handled && inkDel.state.value === "ac" && inkDel.state.cursor === 1
    && rawDel.handled && rawDel.state.value === "ac" && rawDel.state.cursor === 1
    && rawBackspace.handled && rawBackspace.state.value === "ac" && rawBackspace.state.cursor === 1
    && isBackspaceInput("\x7f", {})
    && isBackspaceInput("", { delete: true });
  return ok
    ? { name: "TUI backspace behavior handles raw terminal bytes", status: "pass", message: "backspace works for Ink flags, DEL-as-delete, DEL, and BS bytes" }
    : { name: "TUI backspace behavior handles raw terminal bytes", status: "fail", message: "backspace did not remove the character before cursor consistently" };
}

export function checkTuiUnicodeInputEditingBehavior(): EvalCaseResult {
  const emojiBackspace = editInput("a🙂b", 3, undefined, { backspace: true });
  const emojiDelete = editInput("a🙂b", 1, "[3~", {});
  const combining = "e\u0301x";
  const combiningBackspace = editInput(combining, 2, undefined, { backspace: true });
  const movedLeft = inputReducer({ value: "a🙂b", cursor: 4 }, { type: "cursor", cursor: 3 });
  const movedRight = inputReducer({ value: "a🙂b", cursor: 1 }, { type: "cursor", cursor: 2 });
  const ok = emojiBackspace.handled
    && emojiBackspace.state.value === "ab"
    && emojiBackspace.state.cursor === 1
    && emojiDelete.handled
    && emojiDelete.state.value === "ab"
    && emojiDelete.state.cursor === 1
    && combiningBackspace.handled
    && combiningBackspace.state.value === "x"
    && combiningBackspace.state.cursor === 0
    && movedLeft.cursor === 3
    && movedRight.cursor === 3;
  return ok
    ? { name: "TUI unicode input editing keeps graphemes intact", status: "pass", message: "emoji and combining characters delete and move as whole prompt characters" }
    : {
        name: "TUI unicode input editing keeps graphemes intact",
        status: "fail",
        message: `emojiBackspace=${emojiBackspace.handled ? `${emojiBackspace.state.value}/${emojiBackspace.state.cursor}` : "-"} emojiDelete=${emojiDelete.handled ? `${emojiDelete.state.value}/${emojiDelete.state.cursor}` : "-"} combining=${combiningBackspace.handled ? `${combiningBackspace.state.value}/${combiningBackspace.state.cursor}` : "-"} move=${movedLeft.cursor}/${movedRight.cursor}`
      };
}

export function checkTuiInputRenderingBehavior(): EvalCaseResult {
  const simple = renderInputLineParts("abc", 1);
  const endCursor = renderInputLineParts("abc", 3);
  const afterBackspace = editInput("abc", 2, undefined, { backspace: true });
  const renderedAfterBackspace = afterBackspace.handled
    ? renderInputLineParts(afterBackspace.state.value, afterBackspace.state.cursor)
    : undefined;
  const emoji = renderInputLineParts("a🙂b", 1);
  const combining = renderInputLineParts("e\u0301x", 0);
  const viewport = inputViewport("one\ntwo\nthree\nfour\nfive", 19, INPUT_RENDER_ROWS);
  const ok = simple.before === "a"
    && simple.current === "b"
    && simple.after === "c"
    && endCursor.before === "abc"
    && endCursor.current === " "
    && endCursor.after === ""
    && renderedAfterBackspace?.before === "a"
    && renderedAfterBackspace.current === "c"
    && renderedAfterBackspace.after === ""
    && emoji.before === "a"
    && emoji.current === "🙂"
    && emoji.after === "b"
    && combining.before === ""
    && combining.current === "e\u0301"
    && combining.after === "x"
    && viewport.value === "... two\nthree\nfour\nfive"
    && viewport.cursor === 19;
  return ok
    ? { name: "TUI input rendering keeps cursor and viewport stable", status: "pass", message: "rendered prompt fragments match edit state for deletion, unicode, end cursor, and multi-line viewport" }
    : {
        name: "TUI input rendering keeps cursor and viewport stable",
        status: "fail",
        message: `simple=${simple.before}/${simple.current}/${simple.after} end=${endCursor.before}/${endCursor.current}/${endCursor.after} backspace=${renderedAfterBackspace ? `${renderedAfterBackspace.before}/${renderedAfterBackspace.current}/${renderedAfterBackspace.after}` : "-"} emoji=${emoji.before}/${emoji.current}/${emoji.after} combining=${combining.before}/${combining.current}/${combining.after} viewport=${viewport.value}/${viewport.cursor}`
      };
}

export function checkTuiOnboardInputEditingBehavior(): EvalCaseResult {
  const typed = editOnboardFieldInput("opena", "i", {});
  const flaggedBackspace = editOnboardFieldInput("openai", undefined, { backspace: true });
  const inkDeleteBackspace = editOnboardFieldInput("openai", "", { delete: true });
  const rawDel = editOnboardFieldInput("openai", "\x7f", {});
  const emoji = editOnboardFieldInput("key🙂", undefined, { backspace: true });
  const ignoredReturn = editOnboardFieldInput("openai", "\r", { return: true });
  const ok = typed.handled
    && typed.value === "openai"
    && flaggedBackspace.handled
    && flaggedBackspace.value === "opena"
    && inkDeleteBackspace.handled
    && inkDeleteBackspace.value === "opena"
    && rawDel.handled
    && rawDel.value === "opena"
    && emoji.handled
    && emoji.value === "key"
    && !ignoredReturn.handled;
  return ok
    ? { name: "TUI onboarding input shares robust deletion behavior", status: "pass", message: "onboarding fields handle printable input, raw DEL, delete-as-backspace, grapheme deletion, and leave Enter to form navigation" }
    : {
        name: "TUI onboarding input shares robust deletion behavior",
        status: "fail",
        message: `typed=${typed.handled ? typed.value : "-"} backspace=${flaggedBackspace.handled ? flaggedBackspace.value : "-"} ink=${inkDeleteBackspace.handled ? inkDeleteBackspace.value : "-"} raw=${rawDel.handled ? rawDel.value : "-"} emoji=${emoji.handled ? emoji.value : "-"} return=${ignoredReturn.handled}`
      };
}

export function checkTuiApprovalInputBehavior(): EvalCaseResult {
  const yes = approvalInputDecision("y", {});
  const allowAlways = approvalInputDecision("a", {});
  const allowSession = approvalInputDecision("s", {});
  const no = approvalInputDecision("n", {});
  const deny = approvalInputDecision("d", {});
  const escape = approvalInputDecision("", { escape: true });
  const ctrlC = approvalInputDecision("c", { ctrl: true });
  const ignored = approvalInputDecision("x", {});
  const ok = yes.handled && yes.approved && !yes.rememberForSession
    && allowAlways.handled && allowAlways.approved && allowAlways.rememberForSession
    && allowSession.handled && allowSession.approved && allowSession.rememberForSession
    && no.handled && !no.approved && !no.rememberForSession
    && deny.handled && !deny.approved && !deny.rememberForSession
    && escape.handled && !escape.approved
    && ctrlC.handled && !ctrlC.approved
    && !ignored.handled;
  return ok
    ? { name: "TUI approval input maps decisions deterministically", status: "pass", message: "approval keys approve, deny, remember session, cancel, and ignore unrelated input predictably" }
    : {
        name: "TUI approval input maps decisions deterministically",
        status: "fail",
        message: `yes=${fmtApprovalDecision(yes)} always=${fmtApprovalDecision(allowAlways)} session=${fmtApprovalDecision(allowSession)} no=${fmtApprovalDecision(no)} deny=${fmtApprovalDecision(deny)} escape=${fmtApprovalDecision(escape)} ctrlC=${fmtApprovalDecision(ctrlC)} ignored=${fmtApprovalDecision(ignored)}`
      };
}

export function checkTuiGlobalControlKeyBehavior(): EvalCaseResult {
  const state = createChatInputControllerState();
  const typed = applyChatInputKey(state, "abc", {}).state;
  const ctrlN = applyChatInputKey(typed, "n", { ctrl: true }).state;
  const plainN = applyChatInputKey(typed, "n", {}).state;
  const rawCtrlP = applyChatInputKey(typed, "\x10", {}).state;
  const ctrlO = applyChatInputKey(typed, "o", { ctrl: true }).state;
  const ctrlT = applyChatInputKey(typed, "t", { ctrl: true }).state;
  const ok = typed.input.value === "abc"
    && plainN.input.value === "abcn"
    && ctrlN === typed
    && rawCtrlP === typed
    && ctrlO === typed
    && ctrlT === typed;
  return ok
    ? { name: "TUI chat input leaves global control keys to the shell", status: "pass", message: "Ctrl+N/P/O/T do not mutate the prompt controller state" }
    : { name: "TUI chat input leaves global control keys to the shell", status: "fail", message: `typed=${typed.input.value} ctrlN=${ctrlN.input.value} rawP=${rawCtrlP.input.value} ctrlO=${ctrlO.input.value} ctrlT=${ctrlT.input.value}` };
}
