import { describe, expect, it, vi } from "vitest";
import type { ChatEntry } from "./conversation";
import type { ChangeSummary } from "./changes";
import { clearIfSent, editChatDraft, imeEnter, liveTitle, needsSheet, opensChat, phoneDrafts, phoneStatus, plainLine, restoreIfEmpty, seenIn, SKETCH_CHIPS, SOLID_CHIPS, tellUndoOnce, watchDraftEdits, type DraftEdit, type StatusInput } from "./phoneStatus";

const changes = (title: string): ChangeSummary => ({ title, items: [{ verb: "added", name: "Plate", kind: "extrude" }] }) as unknown as ChangeSummary;
const at = (entries: ChatEntry[], o: Partial<StatusInput> = {}): StatusInput => ({ entries, live: null, waiting: false, model: "ready", emptyModel: false, readOnly: false, noKernel: false, ...o });
const user: ChatEntry = { id: "u", role: "user", content: "make a plate" };

describe("plainLine", () => {
  it("keeps the words of a markdown reply on one line", () => {
    expect(plainLine("Added **Plate**, 60 × 40 × 10 mm.")).toBe("Added Plate, 60 × 40 × 10 mm.");
    expect(plainLine("# Done\n\n- one `face:ex.end`\n- two [docs](https://x.y)\n\n```js\ncode()\n```\nEnd")).toBe("Done one face:ex.end two docs End");
    expect(plainLine("A $60 \\times 40$ plate, _really_ add_extrude")).toBe("A 60 × 40 plate, really add_extrude");
  });
});

describe("liveTitle", () => {
  it("names the running step, then a tool call arriving, then the words", () => {
    const step = (title: string, status: "ok" | "running") => ({ id: title, title, status }) as never;
    expect(liveTitle({ steps: [step("Sketch", "ok"), step("Adding Extrude “Plate”", "running")], text: "", since: 0 })).toBe("Adding Extrude “Plate”");
    expect(liveTitle({ steps: [], text: "", draft: { title: "Writing the program", chars: 10 }, since: 0 })).toBe("Writing the program");
    expect(liveTitle({ steps: [], text: "Sure", since: 0, wroteAt: Date.now() })).toBe("Writing the reply");
    // Said a while ago: those are the last turn's words, and the model is thinking about the next step.
    expect(liveTitle({ steps: [step("Sketch", "ok")], text: "Now the other six sections.", since: 0, wroteAt: Date.now() - 5000 })).toBe("Thinking");
    expect(liveTitle({ steps: [], text: "", since: 0 })).toBe("Thinking");
  });
});

describe("phoneStatus", () => {
  it("says what a running request is doing, or that Send waits for the model", () => {
    expect(phoneStatus(at([user], { live: { steps: [], text: "", since: 0 } }))).toEqual({ kind: "working", title: "Thinking" });
    expect(phoneStatus(at([], { waiting: true }))?.kind).toBe("working");
  });

  it("shows a change by its title, with Undo until it is undone", () => {
    const done: ChatEntry = { id: "a", role: "assistant", content: "Added **Plate**.", changes: changes("Assistant: added Plate") };
    expect(phoneStatus(at([user, done]))).toEqual({ kind: "done", id: "a", text: "Added Plate", undo: true, undone: false });
    expect(phoneStatus(at([user, { ...done, undone: true }]))).toEqual({ kind: "done", id: "a", text: "Undone", undo: false, undone: true });
    // Closed, or already there when the panel opened: nothing to say.
    expect(phoneStatus(at([user, done], { dismissed: "a" }))).toBeNull();
  });

  it("shows a reply that changed nothing as plain text, without Undo", () => {
    const said: ChatEntry = { id: "a", role: "assistant", content: "It is **10 mm** thick.", changes: null };
    expect(phoneStatus(at([user, said]))).toEqual({ kind: "done", id: "a", text: "It is 10 mm thick.", undo: false, undone: false });
  });

  it("asks for an answer, and reports errors and limits", () => {
    expect(phoneStatus(at([user, { id: "a", role: "assistant", content: "Delete **Fillet 1**?", confirm: true }]))).toEqual({ kind: "answer", id: "a", text: "Delete Fillet 1?", confirm: true, resume: false });
    expect(phoneStatus(at([user, { id: "a", role: "assistant", content: "", continuePrompt: "go on" }]))).toMatchObject({ kind: "answer", resume: true, confirm: false });
    expect(phoneStatus(at([user, { id: "a", role: "assistant", content: "", error: "The model host did not respond.", retryPrompt: "x" }]))).toEqual({ kind: "error", id: "a", text: "The model host did not respond.", retry: true });
    const limit = { kind: "monthly", message: "You've used this month's AI allowance." } as const;
    expect(phoneStatus(at([user, { id: "a", role: "assistant", content: "", limit, retryPrompt: "x" }]))).toEqual({ kind: "error", id: "a", text: limit.message, retry: false });
  });

  it("offers start chips by what this place can build", () => {
    expect(phoneStatus(at([], { emptyModel: true }))).toEqual({ kind: "idle", chips: SOLID_CHIPS, send: true, setup: false, note: null });
    // Loading models is not "no model": the chips still send (Send waits for the model).
    expect(phoneStatus(at([], { emptyModel: true, model: "loading" }))).toMatchObject({ send: true, setup: false });
    expect(phoneStatus(at([], { emptyModel: true, noKernel: true }))).toEqual({ kind: "idle", chips: SKETCH_CHIPS, send: true, setup: false, note: "Solids need a Thrivima server." });
    expect(phoneStatus(at([], { emptyModel: true, model: "none" }))).toEqual({ kind: "idle", chips: SOLID_CHIPS, send: false, setup: true, note: null });
    expect(phoneStatus(at([], { emptyModel: true, readOnly: true }))).toBeNull();
    // A model with features, or a chat already going: no chips.
    expect(phoneStatus(at([]))).toBeNull();
    expect(phoneStatus(at([user]))).toBeNull();
    expect(phoneStatus(at([user], { model: "none" }))).toEqual({ kind: "idle", chips: [], send: false, setup: true, note: null });
  });
});

describe("tellUndoOnce", () => {
  it("tells the first time that undoing something that cost coins does not give them back", () => {
    const disk = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v) });
    const coins = { used: 3, price: 5, refunded: false };
    expect([tellUndoOnce({}), tellUndoOnce({ coins: { ...coins, used: 0 } }), tellUndoOnce({ coins: { ...coins, refunded: true } })]).toEqual([false, false, false]);
    expect([tellUndoOnce({ coins }), tellUndoOnce({ coins })]).toEqual([true, false]);
    vi.unstubAllGlobals();
  });
});

describe("needsSheet", () => {
  const reply = (o: Partial<ChatEntry>): ChatEntry => ({ id: "a", role: "assistant", content: "", ...o });
  it("opens the chat for questions, limits, failures and long answers", () => {
    expect(needsSheet(reply({ confirm: true }))).toBe(true);
    expect(needsSheet(reply({ continuePrompt: "x" }))).toBe(true);
    expect(needsSheet(reply({ error: "x", retryPrompt: "x" }))).toBe(true);
    expect(needsSheet(reply({ content: "The plate is 10 mm thick, and its four holes are M5 clearance, 6 mm from each corner." }))).toBe(true);
    expect(needsSheet(reply({ content: "Yes.\n\nIt is." }))).toBe(true);
  });
  it("keeps the canvas for a change or a short answer", () => {
    expect(needsSheet(reply({ content: "Added **Plate** with four holes, 6 mm from each corner, M5 clearance.", changes: changes("Assistant: added Plate") }))).toBe(false);
    expect(needsSheet(reply({ content: "It is 10 mm thick." }))).toBe(false);
    expect(needsSheet(user)).toBe(false);
  });
});

describe("seenIn and opensChat", () => {
  const question: ChatEntry = { id: "q", role: "assistant", content: "Delete **Fillet 1**?", confirm: true };
  it("treats the reply already there when a chat first opens as old news, and remembers per chat", () => {
    const s = seenIn("doc:tab:old", [user, question]);
    // Read as well: it puts no dot on Show chat.
    expect(s).toEqual({ dismissed: "q", opened: "q", read: "q" });
    expect(opensChat(question, s)).toBe(false);
    // The panel remounts (another element, then back): the same record, not a new one from what is there now.
    const later: ChatEntry = { id: "q2", role: "assistant", content: "", error: "The model host did not respond.", retryPrompt: "x" };
    expect(seenIn("doc:tab:old", [user, question, user, later])).toBe(s);
    expect(opensChat(later, s)).toBe(true);
    expect(seenIn("doc:tab:other", [])).toEqual({ dismissed: undefined, opened: undefined });
  });

  it("opens once per reply, never for one the person closed or one that keeps the canvas", () => {
    const s = seenIn("doc:tab:once", [user]);
    expect(opensChat(question, s)).toBe(true);
    s.opened = question.id;
    expect(opensChat(question, s)).toBe(false);
    expect(opensChat({ ...question, id: "q3" }, { dismissed: "q3" })).toBe(false);
    expect(opensChat({ id: "a", role: "assistant", content: "Added **Plate**.", changes: changes("Assistant: added Plate") }, {})).toBe(false);
    expect(opensChat(user, {})).toBe(false);
    expect(opensChat(undefined, {})).toBe(false);
  });
});

describe("imeEnter", () => {
  it("does not send on the Enter that commits an IME's word", () => {
    expect(imeEnter({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(imeEnter({ isComposing: true, keyCode: 229 })).toBe(true);
    // WebKit: right after compositionend, no longer composing, as key 229.
    expect(imeEnter({ isComposing: false, keyCode: 229 })).toBe(true);
  });

  it("sends on an ordinary Enter, even right after compositionend (GBoard's Send commits the word, then sends key 13)", () => {
    expect(imeEnter({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});

describe("editChatDraft", () => {
  /** A mounted panel's box, as React state takes an updater. */
  const box = (key: string, text: string) => {
    const b = { text, stop: () => {} };
    b.stop = watchDraftEdits(key, (edit: DraftEdit) => void (b.text = edit(b.text)));
    return b;
  };

  it("empties the box of a panel that remounted while the send waited, and the kept draft", () => {
    const key = "doc:tab:remount";
    // Sent from the first panel, which was left during the wait: it no longer listens.
    phoneDrafts.set(key, "make a plate");
    box(key, "make a plate").stop();
    // Back in the element: the new panel took its box from the kept draft.
    const again = box(key, phoneDrafts.get(key)!);
    editChatDraft(key, clearIfSent("make a plate"));
    expect(again.text).toBe("");
    expect(phoneDrafts.get(key)).toBe("");
    again.stop();
  });

  it("keeps words typed after the send, and other chats' boxes", () => {
    const key = "doc:tab:typed";
    const mine = box(key, "make a plate with holes");
    const other = box("doc:tab:else", "make a plate");
    phoneDrafts.set(key, "make a plate with holes");
    editChatDraft(key, clearIfSent("make a plate"));
    expect(mine.text).toBe("make a plate with holes");
    expect(phoneDrafts.get(key)).toBe("make a plate with holes");
    expect(other.text).toBe("make a plate");
    mine.stop();
    other.stop();
  });

  it("gives the words back after a limit to the panel showing the chat now, or to the kept draft", () => {
    const key = "doc:tab:limit";
    const shown = box(key, "");
    editChatDraft(key, restoreIfEmpty("make a plate"));
    expect(shown.text).toBe("make a plate");
    shown.stop();
    // No panel shows the chat: the words wait in the kept draft for the next one.
    phoneDrafts.set(key, "");
    editChatDraft(key, restoreIfEmpty("make a plate"));
    expect(phoneDrafts.get(key)).toBe("make a plate");
    expect(restoreIfEmpty("make a plate")("a bracket")).toBe("a bracket");
  });

  it("gives the same box when the sending panel applies an edit itself as well", () => {
    for (const edit of [clearIfSent("make a plate"), restoreIfEmpty("make a plate")]) {
      for (const d of ["", "make a plate", " make a plate ", "a bracket"]) expect(edit(edit(d))).toBe(edit(d));
    }
  });

  it("stops reaching a panel once it unsubscribes, even after another panel of the chat came and went", () => {
    const key = "doc:tab:subs";
    const first = box(key, "make a plate");
    first.stop();
    const second = box(key, "make a plate");
    // A second cleanup of the first panel must not drop the second one.
    first.stop();
    editChatDraft(key, clearIfSent("make a plate"));
    expect(first.text).toBe("make a plate");
    expect(second.text).toBe("");
    second.stop();
  });
});
