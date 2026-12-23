import { afterEach, describe, expect, it } from "vitest";
import { LANGUAGES, phrase, setLanguage } from "../../i18n";
import { SIMPLE_EXAMPLES } from "../../shell/home/make";
import { jobSize } from "../coins";
import { refusalText } from "../limitWords";
import { type Allowance, type LimitInfo, type LimitKind, resetPlatformForTests } from "../platform";
import type { ChangeSummary } from "./changes";
import type { ChatEntry } from "./conversation";
import { allowsDestructive, type Step } from "./loop";
import {
  ACTION_WORDS, asksSomething, buttonWords, type CardInput, changingWords, CONTINUE_LEAD, doingWords, doneSteps, doneWords, finishedWords, limitWords, madeFromNothing, moreWhen, NEXT_CHIPS, NOT_NOW, opensSimpleChat, ownWords, SAY_NO, SAY_YES, sendWord,
  simpleCard, simplePlaceholder, troubleOf, UNDO_KEEPS, undoTargets, waitingNote, waitingWords, workingWords,
} from "./simpleTalk";

/** Words that mean something only to whoever set the Assistant up, or to someone who knows CAD. */
const JARGON = /\b(api|key|keys|model|models|host|server|kernel|provider|base url|token|tokens|extrude|fillet|sketch|quota|credits?|limit)\b/i;
const reply = (o: Partial<ChatEntry>): ChatEntry => ({ id: "a", role: "assistant", content: "", ...o });
const step = (tool: string, o: Partial<Step> = {}): Step => ({ id: tool, tool, title: tool, status: "ok", mutates: true, ...o });
const changes = (items: ChangeSummary["items"], o: Partial<ChangeSummary> = {}): ChangeSummary => ({ title: "Assistant: added a box", items, featureIds: [], fingerprint: "", ...o });
const limit = (kind: LimitKind, o: Partial<LimitInfo> = {}): LimitInfo => ({ kind, message: "the model host refused the API key", ...o });

describe("trouble", () => {
  const KINDS: LimitKind[] = ["monthly", "daily", "site", "guest_budget", "guest_messages", "guest_talk", "busy", "paused", "model", "unavailable", "turnstile", "coins", "quote"];
  const now = new Date(2026, 11, 22, 10).getTime();
  const tomorrow = new Date(2026, 11, 23, 5, 30).getTime();

  it("says every limit in plain words with one way on", () => {
    for (const tier of ["guest", "free"] as const) {
      for (const kind of KINDS) {
        const t = limitWords(limit(kind, { tier }));
        expect(t.text, kind).not.toMatch(JARGON);
        expect(t.action && ACTION_WORDS[t.action], kind).toBeTruthy();
      }
    }
  });

  it("offers a new chat when this one got too long, and only where that helps", () => {
    expect(limitWords(limit("too_long"))).toEqual({ text: "This chat got too long. Start a fresh one.", action: "fresh" });
    expect(limitWords(limit("too_long", { alone: true })).action).toBeNull();
    expect(limitWords(limit("too_long", { files: true }))).toEqual({ text: "That's too much to read at once. Send a smaller file.", action: null });
    for (const o of [{}, { alone: true }, { files: true }]) expect(limitWords(limit("too_long", o)).text).not.toMatch(JARGON);
  });

  it("says how many coins are missing, and when more come", () => {
    expect(limitWords(limit("coins", { tier: "free", needed: 5, left: 3, resetsAt: tomorrow }), { now })).toEqual({ text: "This can take up to 5 coins. You have 3. New coins come tomorrow.", action: "coins" });
    // A guest's price is exact.
    expect(limitWords(limit("guest_messages", { tier: "guest", signup: true, resetsAt: tomorrow }), { now })).toEqual({ text: "You've used today's free coins. Sign up free, or come back tomorrow.", action: "signup" });
    expect(limitWords(limit("coins", { tier: "guest", needed: 5, left: 3 }), { now }).text).toBe("You need 5 coins and have 3. Sign up free.");
    // A server that counts messages and not coins never speaks of coins.
    expect(limitWords(limit("guest_messages", { tier: "guest" }), { now, coins: false }).text).toMatch(/free tries/);
    expect(limitWords(limit("daily", { tier: "free" }), { now, coins: false })).toEqual({ text: "You've used your tries for now.", action: null });
  });

  describe("where coins come once", () => {
    const DAYS = /today|tomorrow|\bday\b|new coins/i;
    const has = (left: number, o: object = {}, tier = "guest") =>
      resetPlatformForTests({ allowance: { tier, metered: true, paused: false, state: "ok", coins: { left, total: 50, period: "once", period_left: left, resets_at: 0, fixed: true, prices: { small: 5, medium: 5, large: 5 }, signup_total: 100, signup_day: 12, signup_month: 50, ...o } } as Allowance });
    const mine = limit("guest_messages", { tier: "guest", signup: true, once: true });
    afterEach(() => resetPlatformForTests());

    it("says that they are used up, in the server's numbers, and never when more come", () => {
      has(0);
      expect(limitWords(mine, { now })).toEqual({ text: "You've used your 50 free coins. Sign up free to get 100 more.", action: "signup" });
      expect(refusalText(mine)).toEqual({ text: "You've used your 50 free coins. Sign up free to get 100 more.", ours: true });
      has(0, { total: 30, signup_total: 60 });
      expect(limitWords(mine, { now }).text).toBe("You've used your 30 free coins. Sign up free to get 60 more.");
      // Their work cost more than its price: a number they never got to use is not said to be used.
      expect(limitWords({ ...mine, early: true }, { now }).text).toBe("Your designs took more work than usual. You've used your free coins. Sign up free to get 60 more.");
      resetPlatformForTests();
      expect(limitWords(mine, { now }).text).toBe("You've used your free coins. Sign up free.");
      expect(limitWords(mine, { now, coins: false }).text).toBe("You've used your free tries. Sign up free.");
    });

    it("says that theirs are safe, and when to try again, when it is others who used up the day", () => {
      has(45);
      const wifi = limitWords(limit("guest_messages", { tier: "guest", signup: true, shared: true, resetsAt: tomorrow }), { now });
      expect(wifi.text).toMatch(/^Too many people on this Wi-Fi are using it\. Your 45 coins are safe\. Try again at 0?5:30\sam, or sign up free\.$/i);
      expect(wifi.action).toBe("signup");
      for (const o of [{}, { early: true }]) {
        const all = limitWords(limit("guest_budget", { tier: "guest", signup: true, resetsAt: tomorrow, ...o }), { now }).text;
        expect(all).toContain("Your 45 coins are safe.");
        expect(all.startsWith(o.early ? "Your designs took more work than usual." : "Too many people are using it right now.")).toBe(true);
        expect(all).not.toMatch(DAYS);
      }
      has(80, { total: 100 }, "free");
      const account = limitWords(limit("unavailable", { tier: "free", resetsAt: tomorrow }), { now });
      expect(account.text).toMatch(/^Too many people are using it right now\. Your 80 coins are safe\. Try again at/);
      expect(account.action).toBe("coins");
      // With no time it is a fault of ours, as before.
      expect(limitWords(limit("unavailable", { tier: "free" }), { now }).text).toBe(NOT_NOW);
    });

    // Seven languages are loaded: on a busy machine that alone passes the usual 5 s, and a test cut short leaves its language to the next.
    it("speaks of no day in any language", { timeout: 60_000 }, async () => {
      const day: Record<string, RegExp> = { en: DAYS, es: /\bhoy\b|mañana|al día/i, hi: /आज|कल|हर दिन/, ja: /今日|明日|毎日/, ml: /ഇന്ന|നാളെ|ദിവസ/, ru: /сегодня|завтра|в день/i, "zh-CN": /今天|明天|每天/ };
      try {
        for (const { code } of LANGUAGES) {
          await setLanguage(code);
          for (const left of [0, 45]) {
            has(left);
            const all = left ? [limit("guest_messages", { tier: "guest", signup: true, shared: true, resetsAt: now + 3 * 3600_000 }), limit("guest_budget", { tier: "guest", signup: true, resetsAt: now + 3 * 3600_000 })] : [mine, { ...mine, early: true }];
            for (const l of all) {
              const said = phrase(limitWords(l, { now }).text);
              expect(day[code], code).toBeDefined();
              expect(said, code).not.toMatch(day[code]);
              if (code !== "en") expect(said, code).not.toMatch(/Too many|Your|Sign up/);
            }
          }
        }
      } finally {
        await setLanguage("en");
      }
    });
  });

  it("never blames one person for a shared Wi-Fi", () => {
    const t = limitWords(limit("guest_messages", { tier: "guest", signup: true, shared: true, resetsAt: tomorrow }), { now });
    expect(t).toEqual({ text: "Lots of people here used the free coins today. Sign up free to get your own.", action: "signup" });
  });

  it("asks before a bigger job costs more, and says what is there already", () => {
    const quote = limit("quote", { tier: "free", needed: 5 });
    expect(limitWords(quote)).toEqual({ text: "This is a bigger job. It uses up to 5 more coins.", action: "continue" });
    expect(limitWords(quote, { made: true }).text).toBe("Your design works so far. It uses up to 5 more coins to finish it.");
    // A guest's price is exact.
    expect(limitWords(limit("quote", { tier: "guest", needed: 1 })).text).toBe("This is a bigger job. It uses 1 more coin.");
    // Lines that no shape has come of yet do not "work so far", though they are there to go on from.
    expect(troubleOf(reply({ limit: quote, changes: changes([]) }))?.text).toMatch(/^Your design works so far/);
    expect(troubleOf(reply({ limit: quote, changes: changes([]), outline: true }))).toEqual(limitWords(quote));
    // On a design that had a shape before, that one still does.
    expect(troubleOf(reply({ limit: quote, changes: changes([]), outline: true }), { shaped: true })?.text).toMatch(/^Your design works so far/);
  });

  it("does not offer to carry on from nothing: the same words would use the same coins up again", () => {
    const stopped = reply({ limit: limit("quote", { tier: "guest", needed: 5 }), retryPrompt: "a castle", steps: [step("list_features", { mutates: false })] });
    expect(troubleOf(stopped)).toEqual({ text: "That's too much in one go. Ask for one part at a time.", action: null });
    expect(troubleOf({ ...stopped, coins: { used: 0, price: 5, refunded: true } })?.text).toBe("That's too much in one go. Ask for one part at a time. Your coins are back.");
    // Refused before it began, for the longer chat it comes with: a bigger price is the way on.
    expect(troubleOf({ ...stopped, steps: [] })?.action).toBe("continue");
  });

  it("says when more come as a day", () => {
    expect(moreWhen(new Date(2026, 11, 22, 23).getTime(), now)).toBe("later today");
    expect(moreWhen(tomorrow, now)).toBe("tomorrow");
    expect(moreWhen(new Date(2027, 0, 1, 5).getTime(), now)).toMatch(/^on /);
    expect(moreWhen(undefined, now) + moreWhen(now - 1, now)).toBe("");
  });

  it("never shows the technical error, and says when the phone is offline", () => {
    const e = reply({ error: "The model host rejected the request. Check the API key, model name and base URL.", retryPrompt: "a hook" });
    expect(troubleOf(e)).toEqual({ text: "That didn't work.", action: "retry" });
    expect(troubleOf(e, { online: false })?.text).toMatch(/offline/);
    expect(troubleOf(reply({ rolledBack: "The change kept failing (3 attempts in a row).", noChangeHint: "retry with another model", retryPrompt: "x" }))?.text).toBe("I couldn't make that one. Try simpler words, or add a size.");
    expect(NOT_NOW).not.toMatch(JARGON);
  });

  it("says the coins came back only once the server has said so", () => {
    const back = { used: 0, price: 5, refunded: true };
    expect(troubleOf(reply({ error: "x", retryPrompt: "a hook", coins: back }))?.text).toBe("That didn't work. Your coins are back.");
    expect(troubleOf(reply({ error: "x", retryPrompt: "a hook", coins: { ...back, refunded: false } }))?.text).toBe("That didn't work. It used no coins.");
    expect(troubleOf(reply({ noChangeHint: "tip", coins: back }))?.text).toMatch(/are back/);
    // Stopped by hand is the same: first that it stopped, then what became of the coins.
    const stopped = { rolledBack: "Stopped. Nothing was changed." };
    expect(troubleOf(reply(stopped))?.text).toBe("Stopped.");
    expect(troubleOf(reply({ ...stopped, coins: back }))).toEqual({ text: "Stopped. Your coins are back.", action: null, calm: true });
    expect(troubleOf(reply({ ...stopped, coins: { ...back, refunded: false } }))?.text).toBe("Stopped. It used no coins.");
    // They come back so often a day: past that it says what was used, not what is not true.
    expect(troubleOf(reply({ ...stopped, coins: { used: 5, price: 5, refunded: false } }))?.text).toBe("Stopped. It used 5 coins.");
    expect(troubleOf(reply({ ...stopped, coins: { used: 1, price: 5, refunded: false } }))?.text).toBe("Stopped. It used 1 coin.");
  });

  it("never blames the words for what gave out on our side", () => {
    const service = reply({ rolledBack: "The change kept failing (3 attempts in a row), so nothing was kept.", noChangeHint: "tip", retryPrompt: "x", steps: [step("add_extrude", { status: "error", detail: "The rebuild could not run, so the change was not kept: Too many requests" })] });
    expect(troubleOf(service)).toEqual({ text: "That didn't work.", action: "retry" });
    expect(troubleOf(reply({ content: "The model stopped without an answer. Nothing was changed.", noChangeHint: "tip", retryPrompt: "x" }))?.text).toBe("That didn't work.");
    // A shape that cannot be built is another matter.
    expect(troubleOf({ ...service, steps: [step("add_shell", { status: "error", detail: "rebuild failed" })] })?.text).toMatch(/simpler words/);
  });

  it("says a closed page for what it was, with the way on", () => {
    const lost = reply({ lost: true, error: "The page was closed before this was finished.", retryPrompt: "a hook" });
    expect(troubleOf(lost)).toEqual({ text: "That one didn't finish.", action: "retry" });
    expect(troubleOf({ ...lost, coins: { used: 0, price: 5, refunded: true } }, { online: false })?.text).toBe("That one didn't finish. Your coins are back.");
  });

  it("offers to pick up what was cut short", () => {
    // Reloaded while it worked: the person's words are the last entry.
    expect(troubleOf({ id: "u", role: "user", content: "a hook" })).toEqual({ text: "That one didn't finish.", action: "retry" });
    // Stopped by hand: the words are in the box, and sending them is the way on.
    expect(troubleOf(reply({ rolledBack: "Stopped. Nothing was changed." }))).toEqual({ text: "Stopped.", action: null, calm: true });
    expect(troubleOf(reply({ content: "The assistant stopped with an error: the model host timed out", continuePrompt: "go on", changes: null }))?.action).toBe("continue");
    // The box is empty then, so the price is in the words.
    expect(troubleOf(reply({ content: "x", continuePrompt: "go on" }), { carryOn: "up to 5 coins" })?.text).toBe("It's started but not finished. Carrying on uses up to 5 coins.");
    // Stopped by hand while it carried on: the first part is there, and so is the way to the rest of it.
    expect(troubleOf(reply({ rolledBack: "Stopped. Nothing was changed.", continuePrompt: "go on", coins: { used: 0, price: 5, refunded: true } }))).toEqual({ text: "It's started but not finished. Your coins are back.", action: "continue" });
    expect(troubleOf(reply({ continuePrompt: "go on", coins: { used: 0, price: 0, refunded: false } }))?.text).toBe("It's started but not finished.");
  });

  it("is nothing when the request went well", () => {
    expect(troubleOf(undefined)).toBeNull();
    expect(troubleOf(reply({ content: "Done." }))).toBeNull();
    expect(troubleOf(reply({ content: "Done.", changes: changes([]), noChangeHint: "tip" }))).toBeNull();
  });
});

describe("the button that sends", () => {
  it("says what it does with the words", () => {
    expect(sendWord({ empty: true, asks: false, readOnly: false })).toBe("Make it");
    expect(sendWord({ empty: false, asks: false, readOnly: false })).toBe("Change it");
    // An answer changes nothing by itself, and a design one may only look at is asked about.
    expect(sendWord({ empty: false, asks: true, readOnly: false })).toBe("Send");
    expect(sendWord({ empty: false, asks: false, readOnly: true })).toBe("Send");
  });
});

describe("waiting", () => {
  it("moves on with time, so a long wait never looks frozen", () => {
    const words = [5, 30, 90, 200].map(waitingWords);
    expect(new Set(words).size).toBe(4);
    expect(waitingNote(10)).not.toEqual(waitingNote(200));
  });

  it("counts from the start of the request, not of the step", () => {
    const now = 1_000_000;
    expect(workingWords({ steps: [], text: "", since: now - 1000, started: now - 60_000, wait: null }, now)).toBe(waitingWords(60));
  });

  it("stays at the first stage until something comes back, and says a second try for what it is", () => {
    const now = 1_000_000;
    const live = { steps: [] as Step[], text: "", since: now - 20_000 };
    expect(workingWords(live, now)).toBe(waitingWords(0));
    expect(workingWords({ ...live, wait: { phase: "asking", chars: 0, answer: 1, again: false } }, now)).toBe(waitingWords(0));
    expect(workingWords({ ...live, wait: { phase: "asking", chars: 0, answer: 2, again: false } }, now)).toBe(waitingWords(20));
    expect(workingWords({ ...live, wait: { phase: "queued", chars: 0, answer: 1, again: false } }, now)).toBe(waitingWords(20));
    expect(workingWords({ ...live, wait: { phase: "thinking", chars: 800, answer: 1, again: true } }, now)).toBe("Trying a simpler way");
  });

  it("waits for the internet in as many words, over everything else it could say", () => {
    const live = { text: "", since: 0, offline: true, steps: [step("add_fillet", { status: "running" })] };
    expect(workingWords(live)).toBe("Waiting for the internet");
    expect(changingWords(live, "Make it bigger", 1000)).toBe("Waiting for the internet");
    expect(waitingNote(10, true)).toHaveLength(1);
    const card = (empty: boolean) => simpleCard({ last: undefined, live, waiting: false, prompt: "", empty, made: false, picked: false, readOnly: false, model: "ready" });
    expect(card(true)).toEqual({ kind: "working", text: "Waiting for the internet", quiet: true });
    expect(card(false)).toEqual({ kind: "working", text: "Waiting for the internet", quiet: false });
  });

  it("names the step under way in plain words", () => {
    for (const t of ["create_sketch", "add_extrude", "add_fillet", "add_hole", "add_shell", "something_new"]) {
      expect(doingWords(t)).not.toMatch(JARGON);
      expect(finishedWords(t)).not.toMatch(JARGON);
    }
    expect(doingWords("add_hole")).toBe("Making the holes");
    const live = { text: "", since: 0, steps: [step("add_fillet", { status: "running" })] };
    expect(workingWords(live)).toBe("Rounding the edges");
    expect(workingWords({ ...live, steps: [step("find_faces", { status: "running", mutates: false })] })).toBe("Checking the shape");
  });

  it("says a change as it was asked, until there is a step to name", () => {
    const now = 1_000_000;
    const live = { text: "", since: now, started: now - 5000, steps: [] as Step[], wait: { phase: "queued" as const, chars: 0, answer: 1, again: false } };
    expect(changingWords(live, "Make it bigger", now)).toBe("Making it bigger");
    expect(changingWords(live, "a lid", now)).toBe(waitingWords(5));
    expect(changingWords({ ...live, steps: [step("add_fillet", { status: "running" })] }, "Make it bigger", now)).toBe("Rounding the edges");
    expect(changingWords({ ...live, started: now - 60_000 }, "Make it bigger", now)).toBe(waitingWords(60));
  });

  it("lists the last finished edits in our own words, never the tool's", () => {
    const steps = [step("find_faces", { mutates: false }), step("create_sketch", { detail: "Added **Side profile**" }), step("add_extrude", { status: "error", detail: "failed" }), step("add_extrude"), step("add_extrude"), step("add_rib"), step("add_fillet")];
    expect(doneSteps(steps)).toEqual(["Shape made solid", "Next part done", "Edges rounded"]);
    expect(doneSteps(steps, 9)[0]).toBe("Outline drawn");
  });
});

describe("after", () => {
  it("uses the Assistant's words for what it did", () => {
    expect(doneWords(reply({ content: "Made a **hook**." }), "Added a sketch and an extrude")).toBe("Made a hook.");
    expect(doneWords(reply({ content: "" }), "Added Hook")).toBe("Added Hook");
    // A size is read in one piece.
    expect(doneWords(reply({ content: "It is 8 cm wide." }), "")).toBe("It is 8\u00a0cm wide.");
  });

  it("knows a question", () => {
    expect(asksSomething(reply({ content: "Which **phone** is it for?" }))).toBe(true);
    expect(asksSomething(reply({ content: "Which phone is it for? Tell me how wide it is." }))).toBe(true);
    expect(asksSomething(reply({ content: "It is 8 cm wide." }))).toBe(false);
    // It did the work and asks what next: that is a finished change.
    expect(asksSomething(reply({ content: "Done. A lid too?", changes: changes([]) }))).toBe(false);
    expect(asksSomething(reply({ content: "What?", error: "x" }))).toBe(false);
    expect(asksSomething(reply({ content: "This will remove the cup.", confirm: true }))).toBe(true);
  });

  it("opens the chat only to read a long answer", () => {
    expect(opensSimpleChat(reply({ content: "Which phone is it for?" }))).toBe(false);
    expect(opensSimpleChat(reply({ content: "word ".repeat(60) }))).toBe(true);
    expect(opensSimpleChat(reply({ content: "word ".repeat(60), error: "x" }))).toBe(false);
  });

  it("keeps the box's hint and the next steps plain", () => {
    expect(simplePlaceholder({ empty: true, picked: false, readOnly: false })).toMatch(/^Example: /);
    expect(simplePlaceholder({ empty: false, picked: true, readOnly: false })).toBe("What should change here?");
    expect(simplePlaceholder({ empty: true, picked: false, readOnly: false, asks: true })).toBe("Type your answer");
    expect(simplePlaceholder({ empty: true, picked: false, readOnly: false, busy: true })).toBe("Making it…");
    for (const c of NEXT_CHIPS) expect(`${c.label} ${c.prompt}`).not.toMatch(JARGON);
  });

  it("shows a person their own words, not the ones that carry a request on", () => {
    const sent = `${CONTINUE_LEAD}: the steps already taken are saved. Read the feature tree first.\n\nA robot\n\nwith arms`;
    expect(ownWords(sent)).toBe("A robot\n\nwith arms");
    expect(ownWords("A robot")).toBe("A robot");
  });
});

describe("undo", () => {
  const made = reply({ id: "1", changes: changes([{ verb: "added", id: "s", name: "Sketch" }, { verb: "added", id: "e", name: "Box" }]) });
  const bigger = reply({ id: "2", changes: changes([{ verb: "changed", id: "e", name: "Box" }]) });
  const said = reply({ id: "3", content: "It is 8 cm wide." });

  it("knows the change that made the whole design, which Undo must not take away", () => {
    expect(madeFromNothing(made.changes, ["s", "e"])).toBe(true);
    expect(madeFromNothing(bigger.changes, ["s", "e"])).toBe(false);
    expect(madeFromNothing(made.changes, ["old", "s", "e"])).toBe(false);
    expect(madeFromNothing(made.changes, [])).toBe(false);
  });

  it("takes back the newest change that stands, and puts back the oldest one taken", () => {
    expect(undoTargets([made, bigger, said])).toEqual({ undo: bigger, redo: null });
    const undone = { ...bigger, undone: true };
    expect(undoTargets([made, undone, said])).toEqual({ undo: made, redo: undone });
    const again = { ...reply({ id: "4", changes: changes([]) }), undone: true };
    expect(undoTargets([made, undone, again]).redo).toBe(undone);
    // A new change after an undo: nothing to put back.
    expect(undoTargets([made, undone, { ...again, undone: false }]).redo).toBeNull();
    expect(undoTargets([])).toEqual({ undo: null, redo: null });
  });
});

describe("the card", () => {
  const base: CardInput = { last: undefined, live: null, waiting: false, prompt: "", empty: false, made: false, picked: false, readOnly: false, model: "ready" };

  it("says that the words in the box would be refused before they are sent, in the refusal's own words", () => {
    const refusal = limit("guest_budget", { tier: "guest", signup: true });
    const now = { kind: "trouble", id: "now", trouble: limitWords(refusal) };
    const said = reply({ content: "Here is your box.", changes: changes([]) });
    expect(simpleCard({ ...base, last: undefined, empty: true, refusal })).toEqual(now);
    expect(simpleCard({ ...base, last: said, refusal, other: true })).toEqual(now);
    // The same words again: their own refusal, or failure, is what is said about them.
    const failed = reply({ content: "", error: "x", retryPrompt: "a box" });
    expect(simpleCard({ ...base, last: failed, refusal })).toMatchObject({ kind: "trouble", id: "a" });
    expect(simpleCard({ ...base, last: failed, refusal, other: true })).toEqual(now);
    // Other words, and nothing against them: what went wrong with the last ones is over.
    expect(simpleCard({ ...base, last: failed, other: true })).toBeNull();
    expect(simpleCard({ ...base, last: said, refusal, readOnly: true })).toMatchObject({ kind: "said" });
  });

  it("is what was said, until it leaves", () => {
    const last = reply({ content: "Here is your box.", changes: changes([]) });
    expect(simpleCard({ ...base, last, made: true })).toEqual({ kind: "said", id: "a", text: "Here is your box.", made: true });
    expect(simpleCard({ ...base, last, dismissed: "a" })).toBeNull();
    expect(simpleCard({ ...base, last, picked: true })).toBeNull();
    expect(simpleCard({ ...base, last: { ...last, undone: true } })).toBeNull();
    expect(simpleCard({ ...base, last, undone: "a" })).toEqual({ kind: "undone", id: "a" });
    expect(simpleCard({ ...base, last, undone: "a", undoNote: true })).toEqual({ kind: "undone", id: "a", note: "Undoing doesn't give coins back." });
  });

  it("introduces a ready-made design, until something is said, typed or picked", () => {
    const example = { id: "example-1", text: "Here's a phone stand. 7.5 cm wide and 9 cm tall. Want to change something?" };
    expect(simpleCard({ ...base, example })).toEqual({ kind: "said", id: "example-1", text: "Here's a phone stand. 7.5\u00a0cm wide and 9\u00a0cm tall. Want to change something?", made: false });
    // The design is there, whatever can or cannot be made now.
    expect(simpleCard({ ...base, example, model: "none" })?.kind).toBe("said");
    expect(simpleCard({ ...base, example, dismissed: "example-1" })).toBeNull();
    expect(simpleCard({ ...base, example, picked: true })).toBeNull();
    expect(simpleCard({ ...base, example, last: reply({ content: "It is 12 cm tall now.", changes: changes([]) }) })).toMatchObject({ id: "a" });
    expect(simpleCard({ ...base, example, last: reply({ error: "x", retryPrompt: "taller" }) })?.kind).toBe("trouble");
  });

  it("is a question that waits, with no tick", () => {
    const last = reply({ content: "Which phone is it for?" });
    expect(simpleCard({ ...base, last })).toEqual({ kind: "asks", id: "a", text: "Which phone is it for?", confirm: false });
    // Opened again later: it still explains an empty design.
    expect(simpleCard({ ...base, last, dismissed: "a", empty: true })?.kind).toBe("asks");
    expect(simpleCard({ ...base, last, dismissed: "a" })).toBeNull();
  });

  it("says what a plain answer used once the day's refunds are over, and does not call it a failure", () => {
    const coins = (o: object) => ({ coins: { used: 3, price: 5, refunded: false, ...o } });
    const card = (o: Partial<ChatEntry>) => simpleCard({ ...base, last: reply({ content: "It is 8 cm wide.", ...o }) });
    expect(card(coins({}))).toEqual({ kind: "said", id: "a", text: "It is 8\u00a0cm wide.", made: false, used: "It used 3 coins." });
    expect(card({ content: "Which phone is it for?", ...coins({ used: 1 }) })).toMatchObject({ kind: "asks", used: "It used 1 coin." });
    // Free as it should be, or not known yet: no word about coins. Nor beside a change, which is what coins are for.
    for (const o of [coins({ refunded: true, used: 0 }), coins({ used: 0 }), {}, { ...coins({}), changes: changes([]) }]) expect(card(o)).not.toHaveProperty("used");
  });

  it("leaves the big words to the stage while there is no design", () => {
    const live = { text: "", since: 0, started: 0, steps: [] };
    expect(simpleCard({ ...base, live, empty: true })).toMatchObject({ kind: "working", quiet: true });
    expect(simpleCard({ ...base, live, prompt: "Make it bigger", now: 1000 })).toEqual({ kind: "working", text: "Making it bigger", quiet: false });
    expect(simpleCard({ ...base, waiting: true })).toEqual({ kind: "working", text: "Getting ready", quiet: false });
  });

  it("says what went wrong, and that nothing can be made now", () => {
    expect(simpleCard({ ...base, last: reply({ error: "x", retryPrompt: "a hook" }) })).toMatchObject({ kind: "trouble", id: "a" });
    expect(simpleCard({ ...base, model: "none" })).toMatchObject({ kind: "trouble", trouble: { text: NOT_NOW } });
    expect(simpleCard({ ...base, model: "none", readOnly: true })).toBeNull();
    // An old failure beside a finished design is not news.
    expect(simpleCard({ ...base, last: reply({ error: "x" }), dismissed: "a" })).toBeNull();
  });
});

describe("a design stopped half-way", () => {
  const base: CardInput = { last: undefined, live: null, waiting: false, prompt: "", empty: false, made: false, picked: false, readOnly: false, model: "ready", dismissed: "a" };
  const half = reply({ limit: limit("quote", { tier: "guest", needed: 5 }), retryPrompt: `${CONTINUE_LEAD}: read the tree first.\n\na castle`, changes: changes([]) });

  it("still offers to carry on when it is opened again, until that is closed, taken back or something else is asked", () => {
    expect(simpleCard({ ...base, last: half })).toMatchObject({ kind: "trouble", trouble: { action: "continue" } });
    expect(simpleCard({ ...base, last: { ...half, outline: true } })).toMatchObject({ kind: "trouble", trouble: { action: "continue" } });
    expect(simpleCard({ ...base, last: reply({ content: "x", continuePrompt: "go on", changes: changes([]) }) })).toMatchObject({ kind: "trouble", trouble: { action: "continue" } });
    for (const over of [{ closed: true as const }, { undone: true }]) expect(simpleCard({ ...base, last: { ...half, ...over } })).toBeNull();
    expect(simpleCard({ ...base, last: half, other: true })).toBeNull();
    // Closed in this page, with the design still empty or not.
    expect(simpleCard({ ...base, last: { ...half, closed: true }, empty: true })).toBeNull();
    // The same refusal with nothing begun is no news beside a design that is there.
    expect(simpleCard({ ...base, last: { ...half, changes: null, retryPrompt: "a castle" } })).toBeNull();
  });
});

describe("what went wrong, closed by hand", () => {
  const base: CardInput = { last: undefined, live: null, waiting: false, prompt: "", empty: false, made: false, picked: false, readOnly: false, model: "ready" };
  const failed = reply({ content: "I'll make the box taller.", error: "x", retryPrompt: "taller" });
  const closed = new Set(["a"]);

  it("is gone, and nothing it said on the way there takes its place, over an empty design too", () => {
    for (const empty of [false, true]) {
      expect(simpleCard({ ...base, empty, last: failed })?.kind).toBe("trouble");
      expect(simpleCard({ ...base, empty, last: failed, closed })).toBeNull();
      expect(simpleCard({ ...base, empty, last: failed, closed, other: true })).toBeNull();
    }
    expect(simpleCard({ ...base, last: { ...failed, id: "b" }, closed })?.kind).toBe("trouble");
  });

  it("does not come straight back as what the server says before the next request, but other news does", () => {
    const refusal = limit("busy", { tier: "free" });
    const { text } = limitWords(refusal);
    const last = reply({ limit: refusal, retryPrompt: "taller" });
    expect(simpleCard({ ...base, last, refusal, closed: new Set(["a", text]) })).toBeNull();
    expect(simpleCard({ ...base, last, refusal: limit("paused"), closed: new Set(["a", text]) })).toMatchObject({ id: "now" });
    expect(simpleCard({ ...base, model: "none", closed: new Set([NOT_NOW]) })).toBeNull();
  });
});

describe("in other languages", () => {
  afterEach(() => setLanguage("en", { remember: false }));

  for (const { code } of LANGUAGES.filter((l) => l.code !== "en")) {
    it(`${code}: a tap that writes words for the person costs and works as it does in English`, { timeout: 60_000 }, async () => {
      await setLanguage(code, { remember: false });
      for (const c of NEXT_CHIPS) {
        const words = phrase(c.prompt);
        expect(words, c.prompt).not.toBe(c.prompt);
        expect(jobSize(words, { empty: false }), words).toBe("small");
        expect(changingWords({ steps: [], text: "", since: 0 } as unknown as Parameters<typeof changingWords>[0], words, 1000), words).toBe(c.doing);
      }
      for (const w of ["Undo", "Redo", UNDO_KEEPS]) expect(phrase(w), w).not.toBe(w);
      expect(phrase("Redo").length, phrase("Redo")).toBeLessThan(16);
      // The button, not the fit of a hole.
      expect(phrase("Close")).toMatch(/^(Cerrar|बंद करें|閉じる|അടയ്ക്കുക|Закрыть|关闭)$/);
      // A ready-made design is called what its card says.
      for (const x of SIMPLE_EXAMPLES) expect(phrase(x.label), x.label).not.toBe(x.label);
      // The agent only takes an English yes as leave to delete: what is sent stays, what is shown is translated.
      expect(allowsDestructive(SAY_YES)).toBe(true);
      expect(allowsDestructive(SAY_NO)).toBe(false);
      for (const w of [SAY_YES, SAY_NO]) expect(buttonWords(w)).not.toBe(w);
      expect(buttonWords("make it red")).toBe("make it red");
    });
  }
});
