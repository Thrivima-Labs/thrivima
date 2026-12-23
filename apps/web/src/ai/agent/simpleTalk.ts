/**
 * What the Assistant says on a phone's simple view (docs/design/mobile-chat.md §7): plain words for someone making a
 * thing, not setting software up. Never a model, a key, a host, a server or a kernel; always what to do next, on one
 * button at most. Pure, so vitest covers every case; the technical text stays in the full view's chat.
 *
 * Fixed words are given in English and go through phrase() where they are shown. What is put together here, with a
 * number, a day or a second sentence in it, comes out in the interface's language already; phrase() leaves that alone.
 */
import { phrase, sentences, t, tn } from "../../i18n";
import { ACTION_WORDS, limitWords, moreWhen, NOT_NOW, type SimpleAction, type SimpleTrouble, type TroubleContext } from "../limitWords";
import type { LimitInfo } from "../platform";
import type { ChangeSummary } from "./changes";
import type { ChatEntry } from "./conversation";
import type { Step } from "./loop";
import { plainLine, type ModelState } from "./phoneStatus";
import type { LiveRun } from "./runs";

export { ACTION_WORDS, limitWords, moreWhen, NOT_NOW, type SimpleAction, type SimpleTrouble, type TroubleContext };

// ------------------------------------------------------------------ while it works

/** While a request runs with no step to name yet. The stages follow time, so a long wait never looks frozen, and only go forward. */
export function waitingWords(seconds: number): string {
  if (seconds < 12) return "Reading your idea";
  if (seconds < 45) return "Planning the shape";
  if (seconds < 120) return "Working out the sizes";
  return "Still working on it";
}

/** Under the title, line by line: how long it takes, said early, and again once it has been a while. */
export function waitingNote(seconds: number, offline = false): readonly string[] {
  if (offline) return ["It goes on by itself when you're connected."];
  if (seconds < 90) return ["This can take a few minutes.", "Keep this page open."];
  return ["Big ideas take longer.", "You can wait, or stop and use simpler words."];
}

/** The connection is gone: the request waits for it and then goes on (patient.ts). */
const OFFLINE = "Waiting for the internet";

/** The step under way in plain words, or the stage by time while there is none. */
export function workingWords(live: LiveRun, now = Date.now()): string {
  if (live.offline) return OFFLINE;
  const running = live.steps.filter((s) => s.status === "running").at(-1);
  if (running) return running.mutates ? doingWords(running.tool) : "Checking the shape";
  if (live.steps.some((s) => s.status === "ok" && s.mutates)) return "Building your design";
  // It thought until it ran out of room, and was asked again for less.
  if (live.wait?.again) return "Trying a simpler way";
  // Nothing has come back yet: the first stage lasts until something does, however slow the connection.
  if (!live.text && !live.draft && !live.steps.length && (live.wait === undefined || (live.wait?.phase === "asking" && live.wait.answer === 1))) return waitingWords(0);
  return waitingWords((now - (live.started ?? live.since)) / 1000);
}

/** A change to a design that is there: what was asked, said as being done, until there is a step to name. */
export function changingWords(live: LiveRun, prompt: string, now = Date.now()): string {
  const asked = NEXT_CHIPS.find((c) => [c.prompt, phrase(c.prompt)].includes(prompt.trim()))?.doing;
  const named = live.steps.some((s) => s.mutates);
  return asked && !named && !live.offline && now - (live.started ?? live.since) < 45_000 ? asked : workingWords(live, now);
}

/** Tool names to what the person sees happen to the thing, and what they see once it has; the first match wins, so the special ones lead. */
const DOING: readonly [RegExp, string, string?][] = [
  [/text|emboss|engrave/i, "Adding the lettering", "Letters added"],
  [/hole|bore|thread/i, "Making the holes", "Holes made"],
  [/fillet|round/i, "Rounding the edges", "Edges rounded"],
  [/chamfer|bevel/i, "Trimming the corners"],
  [/shell|hollow/i, "Hollowing it out", "Inside hollowed"],
  [/pattern|repeat|mirror|copy/i, "Repeating the shape"],
  [/revolve|lathe/i, "Spinning the shape round"],
  [/sweep|loft|pipe|tube|helix/i, "Shaping the curves"],
  [/rib|gusset|web/i, "Making it stronger"],
  [/boolean|union|subtract|intersect|cut/i, "Cutting the shape"],
  [/colou?r|material|appearance|part/i, "Finishing touches"],
  [/scale|move|transform|rotate/i, "Moving things into place"],
  [/sketch|profile|plane/i, "Drawing the outline", "Outline drawn"],
  [/extrude|pad|thicken/i, "Giving it depth", "Shape made solid"],
];

/** The tool at work in plain words. */
export function doingWords(tool: string): string {
  return DOING.find(([re]) => re.test(tool))?.[1] ?? "Building your design";
}

/** The same once it is done. The tool's own summary ("Added Box base outline") names things nobody here named. */
export function finishedWords(tool: string): string {
  return DOING.find(([re]) => re.test(tool))?.[2] ?? "Next part done";
}

/** The finished edits, newest last, at most `n`: proof that something is happening. The same line twice running is said once. */
export function doneSteps(steps: readonly Step[], n = 3): string[] {
  const said: string[] = [];
  for (const s of steps) {
    if (s.status !== "ok" || !s.mutates) continue;
    const w = finishedWords(s.tool);
    if (said.at(-1) !== w) said.push(w);
  }
  return said.slice(-n);
}

// ------------------------------------------------------------------ what went wrong

/**
 * What became of its coins, once the server has said so and not before: a promise about coins that is not kept is
 * worse than none. Refused (they come back so often a day, and no more), what it used is said as it is.
 */
export function coinWords(e: ChatEntry): string | null {
  if (!e.coins) return null;
  if (e.coins.refunded) return phrase("Your coins are back.");
  return e.coins.used > 0 ? tn("talk.itUsed", e.coins.used) : phrase("It used no coins.");
}

/** What is left hanging after the last request (`e`, the last thing in the chat, with nothing running), or null. */
export function troubleOf(e: ChatEntry | undefined, ctx: TroubleContext = {}): SimpleTrouble | null {
  if (!e) return null;
  // The page was closed, reloaded or dropped by the phone while it worked (unfinished.ts); an older chat only has the person's words.
  if (e.role !== "assistant" || e.lost) return { text: sentences(phrase("That one didn't finish."), coinWords(e)), action: "retry" };
  // Its price is used up and there is nothing to go on from: the same words would end the same way, and cost the same again.
  if (e.limit?.kind === "quote" && !e.changes && e.steps?.length) return { text: sentences(phrase("That's too much in one go. Ask for one part at a time."), coinWords(e)), action: null };
  if (e.limit) return limitWords(e.limit, { ...ctx, made: !!e.changes && (!e.outline || !!ctx.shaped) });
  const again = e.retryPrompt ? "retry" : null;
  if (e.error) {
    if (ctx.online === false) return { text: "You're offline. Try again when you're connected.", action: again };
    return { text: sentences(phrase("That didn't work."), coinWords(e)), action: again };
  }
  // The reply says how many steps or tokens it used; what matters here is that there is more to come.
  if (e.continuePrompt) return { text: sentences(phrase("It's started but not finished."), !e.changes && (e.coins?.refunded || e.coins?.used) ? coinWords(e) : null, ctx.carryOn && t("talk.carryOn", { cost: ctx.carryOn })), action: "continue" };
  if (wasStopped(e)) return { text: sentences(phrase("Stopped."), coinWords(e)), action: null, calm: true };
  if (!e.changes && (e.noChangeHint || e.rolledBack)) {
    if (ourFault(e)) return { text: sentences(phrase("That didn't work."), coinWords(e)), action: again };
    return { text: sentences(phrase("I couldn't make that one."), coinWords(e), phrase("Try simpler words, or add a size.")), action: again };
  }
  return null;
}

/** It gave out on our side (what builds the shapes, the model host, the save), so other words would not have helped: never "try simpler words". */
function ourFault(e: ChatEntry): boolean {
  const failed = e.steps?.findLast((s) => s.status === "error")?.detail ?? "";
  return /^The rebuild could not run/.test(failed) || /^The model stopped without an answer/.test(e.content) || /^The document refused/.test(e.rolledBack ?? "");
}

/** They pressed Stop and nothing was kept: their words are back in the box, and sending them again is the way on. */
export const wasStopped = (e: ChatEntry): boolean => !e.changes && /^stopped\b/i.test(e.rolledBack ?? "");

/**
 * It stopped part of the way, and what it built is there to go on from. That offer stands until something else is said:
 * coming back to a half-finished design, "Carry on" is what someone looks for.
 */
export const goesOn = (e: ChatEntry): boolean => e.role === "assistant" && !e.undone && !e.closed && (!!e.continuePrompt || isCarryOn(e.retryPrompt ?? ""));

/** Whether the message line should say designs can't be made now. */
export const notNow = (m: ModelState): boolean => m === "none";

// ------------------------------------------------------------------ after

/** What to ask next, once there is a design. A tap puts the words in the box, where the price shows; sending is the next tap. */
export const NEXT_CHIPS: readonly { label: string; prompt: string; doing: string }[] = [
  { label: "Bigger", prompt: "Make it bigger", doing: "Making it bigger" },
  { label: "Smaller", prompt: "Make it smaller", doing: "Making it smaller" },
  { label: "Softer corners", prompt: "Make the corners soft and round", doing: "Making the corners soft" },
  { label: "Stronger", prompt: "Make it stronger", doing: "Making it stronger" },
];

/** The word on the button that sends: what it does with the words in the box. */
export const sendWord = (o: { empty: boolean; asks: boolean; readOnly: boolean }): string => (o.asks || o.readOnly ? "Send" : o.empty ? "Make it" : "Change it");

/** What the finished request did, in the Assistant's own words where it gave any (the change's title names features). */
export const doneWords = (e: ChatEntry, title: string): string => keepSizes(plainLine(e.content) || title);

/** "8 cm" stays on one line: a number at the end of one and its unit on the next reads as two things. */
export const keepSizes = (s: string): string => s.replace(/(\d) (?=(?:mm|cm|m|in|inch(?:es)?|kg|g|°)\b)/g, "$1\u00a0");

/** The reply is a question to the person: nothing changed, and it waits for them. "Which phone is it for? Tell me how wide it is." is one too. */
export function asksSomething(e: ChatEntry | undefined): boolean {
  if (!e || e.role !== "assistant" || e.changes || troubleOf(e)) return false;
  return !!e.confirm || /[?？؟]/.test(plainLine(e.content));
}

/**
 * Whether this change is what the whole design was made by, so that undoing it leaves nothing. Read off the features,
 * not the chat: a chat can be cleared, and a design can be older than its chat.
 */
export function madeFromNothing(c: ChangeSummary | null | undefined, features: readonly string[]): boolean {
  if (!c || !features.length) return false;
  const added = new Set(c.items.filter((i) => i.verb === "added" && i.id).map((i) => i.id));
  return features.every((f) => added.has(f));
}

/** Undo takes the change back, not what making it cost. */
export const UNDO_KEEPS = "Undoing doesn't give coins back.";

/** The newest change that still stands (what Undo takes back), and the change Redo would bring back; null for none. */
export function undoTargets(entries: readonly ChatEntry[]): { undo: ChatEntry | null; redo: ChatEntry | null } {
  let redo: ChatEntry | null = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!e.changes) continue;
    if (!e.undone) return { undo: e, redo };
    // Undone newest first, so they come back oldest first.
    redo = e;
  }
  return { undo: null, redo };
}

/** The message box's hint, in the interface's language: a placeholder is shown as it is given. */
export function simplePlaceholder(o: { empty: boolean; picked: boolean; readOnly: boolean; busy?: boolean; asks?: boolean }): string {
  if (o.busy) return phrase("Making it…");
  if (o.asks) return phrase("Type your answer");
  if (o.readOnly) return phrase("Ask about this design");
  if (o.picked) return phrase("What should change here?");
  return phrase(o.empty ? "Example: a box for my earphones" : "What should change?");
}

/** Longer than this, an answer that changed nothing is read in the open chat. */
const LONG = 160;

/** Whether the reply needs the open chat on the simple view: only to read a long answer. Trouble stays in the card. */
export function opensSimpleChat(e: ChatEntry): boolean {
  if (e.role !== "assistant" || e.changes || troubleOf(e) || e.confirm) return false;
  return plainLine(e.content).length > LONG;
}

/** How the words sent to carry on begin. They are for the model; the person pressed "Carry on", and that is what the chat shows. */
export const CONTINUE_LEAD = "Continue the request below from where it stopped";
export const isCarryOn = (words: string): boolean => words.startsWith(CONTINUE_LEAD);
/**
 * What the two buttons under a question send. English in every language: only these words let the agent delete
 * (`allowsDestructive`, loop.ts), so a translated yes would be asked again for ever. The chat shows them translated.
 */
export const SAY_YES = "Yes, go ahead.";
export const SAY_NO = "No, keep it.";
/** What a button sent for the person reads as the button did; their own words stay as typed. */
export const buttonWords = (words: string): string => (words === SAY_YES || words === SAY_NO ? phrase(words) : words);
/** The person's own words inside a request to carry on. */
export const ownWords = (words: string): string => (isCarryOn(words) ? words.split("\n\n").slice(1).join("\n\n").trim() : words);

// ------------------------------------------------------------------ the card above the box

/** The one card over the design, in its one place: what was said, asked, undone, is being done, or went wrong. */
export type SimpleCard =
  | { kind: "said"; id: string; text: string; /** The first design: "You made it!" */ made: boolean; /** What an answer cost, where that is not to be expected. */ used?: string }
  | { kind: "asks"; id: string; text: string; /** Yes or no, on two buttons. */ confirm: boolean; used?: string }
  | { kind: "undone"; id: string; note?: string }
  | { kind: "working"; text: string; /** The stage in the middle of the screen says it larger: here it is only heard. */ quiet: boolean }
  | { kind: "trouble"; id: string; trouble: SimpleTrouble };

export interface CardInput {
  last: ChatEntry | undefined;
  live: LiveRun | null;
  /** Sent, and waiting for a slow connection. */
  waiting: boolean;
  /** The words being worked on. */
  prompt: string;
  /** Nothing has been made in this design yet. */
  empty: boolean;
  /** `last` made the whole design. */
  made: boolean;
  /** Something is picked: the question about it is in the box. */
  picked: boolean;
  /** Other words than the last ones are in the box: what went wrong with those is over. */
  other?: boolean;
  /** The reply that has left the screen, or was there before this page opened. */
  dismissed?: string;
  /** The change taken back a moment ago: that is the news, whatever was said last. */
  undone?: string | null;
  /** Said under it, the first time: its coins are not undone (phoneStatus.ts tellUndoOnce). */
  undoNote?: boolean;
  /** What went wrong and was closed by hand, by its message's id and by its words: it stays gone, over an empty design too. */
  closed?: ReadonlySet<string>;
  readOnly: boolean;
  model: ModelState;
  trouble?: TroubleContext;
  now?: number;
  /** There are words in the box, and the server would refuse them: said before they are sent. */
  refusal?: LimitInfo | null;
  /** It was opened from the home as a ready-made design: what to say while the chat has nothing in it. */
  example?: { id: string; text: string } | null;
}

export function simpleCard(i: CardInput): SimpleCard | null {
  // Quiet over an empty design, where the stage says it; that the connection is gone is heard as well.
  if (i.live) return { kind: "working", text: i.empty && !i.live.offline ? "Making your design" : changingWords(i.live, i.prompt, i.now), quiet: i.empty };
  if (i.waiting) return { kind: "working", text: "Getting ready", quiet: i.empty };
  const { last } = i;
  if (i.undone) return { kind: "undone", id: i.undone, ...(i.undoNote ? { note: UNDO_KEEPS } : {}) };
  // Opened again later, an old failure or question still explains an empty design; beside a finished one it is not news.
  const news = !!last && (i.empty || last.role === "user" || last.id !== i.dismissed || goesOn(last));
  const wrong = news ? troubleOf(last, i.trouble) : null;
  // "Stopped." explains nothing that the empty screen does not: seen and left, it stays gone.
  const over = !!wrong && !!last && (!!last.closed || !!i.closed?.has(last.id) || (!!wrong.calm && last.id === i.dismissed));
  if (wrong && last && !over && !i.other) return { kind: "trouble", id: last.id, trouble: wrong };
  const now = (trouble: SimpleTrouble): SimpleCard | null => (i.closed?.has(trouble.text) ? null : { kind: "trouble", id: "now", trouble });
  if (i.refusal && !i.readOnly) return now(limitWords(i.refusal, i.trouble));
  if (wrong && !over) return null;
  // Before "not now": the design is there, and nothing has been asked for yet.
  const { example } = i;
  if (!last && example && example.id !== i.dismissed && !i.picked) return { kind: "said", id: example.id, text: keepSizes(phrase(example.text)), made: false };
  if (notNow(i.model) && !i.readOnly) return now({ text: NOT_NOW, action: "retry" });
  // Closed: not what it said on the way to going wrong, either.
  if (over || !last || !news || last.role !== "assistant" || last.undone || i.picked) return null;
  const text = doneWords(last, last.changes?.title.replace(/^Assistant: /, "") ?? "");
  // Words alone are free until the day's refunds are used up. That is no failure, only not what the last answer did.
  const used = !last.changes && last.coins && !last.coins.refunded && last.coins.used > 0 ? { used: tn("talk.itUsed", last.coins.used) } : {};
  if (last.confirm || asksSomething(last)) return { kind: "asks", id: last.id, text: text || "Is that okay?", confirm: !!last.confirm, ...used };
  return text ? { kind: "said", id: last.id, text, made: i.made, ...used } : null;
}
