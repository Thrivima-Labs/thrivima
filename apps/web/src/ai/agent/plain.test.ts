/** Plain replies (plain.ts): what the model is told, and the last tidy of what it wrote. */
import { beforeAll, describe, expect, it } from "vitest";
import { fakeStudio, loadWasm } from "./fakeStudio";
import { textOf, type ChatRequest } from "./llm";
import { runAgent, type AgentWorkspace } from "./loop";
import { madeSomething } from "./delivered";
import { ownWords, tidyPlain, usedOwnUnit } from "./plain";
import { scriptedModel } from "./scripted";
import { simpleCard } from "./simpleTalk";

beforeAll(loadWasm);

describe("tidyPlain", () => {
  it("leaves a plain sentence exactly as it is", () => {
    for (const s of ["Your pen holder is ready: 8 cm wide and 10 cm tall. Would you like it taller?", "आपका पेन होल्डर तैयार है: 8 सेमी चौड़ा और 10 सेमी ऊँचा।", "നിങ്ങളുടെ പേന സ്റ്റാൻഡ് തയ്യാറാണ്: 8 സെ.മീ. വീതി."]) expect(tidyPlain(s)).toBe(s);
  });
  it("takes back markdown, Ø and millimetres", () => {
    expect(tidyPlain("## Done\n\nI made a **Pen holder** (Ø80 mm, 100 mm tall).")).toBe("Done I made a Pen holder (8 cm across, 10 cm tall).");
    expect(tidyPlain("A box 100 × 70 × 40 mm.")).toBe("A box 10 by 7 by 4 cm.");
    expect(tidyPlain("It is 100 mm × 70 mm, with an 85mm lid and 2.5 millimetre walls.")).toBe("It is 10 by 7 cm, with an 8.5 cm lid and 0.25 cm walls.");
    expect(tidyPlain("$80 \\times 100$ mm")).toBe("8 by 10 cm");
    expect(tidyPlain("पेन होल्डर 80 मिमी चौड़ा है।")).toBe("पेन होल्डर 8 सेमी चौड़ा है।");
    expect(tidyPlain("വീതി 80 മില്ലിമീറ്റർ")).toBe("വീതി 8 സെ.മീ.");
  });
  it("keeps the unit of someone who gave one", () => {
    expect(tidyPlain("Ø80 mm and 100 mm tall", true)).toBe("80 mm across and 100 mm tall");
    expect(usedOwnUnit("A round pen holder, 80 mm wide")).toBe(true);
    expect(usedOwnUnit("a box 4 inches wide")).toBe(true);
    expect(usedOwnUnit("80 मिमी चौड़ा")).toBe(true);
    expect(usedOwnUnit("A box 8 cm wide for 3 in my family")).toBe(true); // "3 in": read as inches, so nothing is converted
    expect(usedOwnUnit("A phone stand tilted 15°")).toBe(false);
    expect(usedOwnUnit("8 cm wide, for my mmm mug")).toBe(false);
  });
  it("reads only the person's own words, not the measurements the panel adds under them", () => {
    expect(ownWords("make it taller\n\n<references>\n@Part 1 (80 mm)\n</references>")).toBe("make it taller");
  });
});

describe("runAgent({ plain: true })", () => {
  const ask = async (prompt: string, say: string, extra: Partial<Parameters<typeof runAgent>[0]> = {}) => {
    const sent: ChatRequest[] = [];
    const heard: string[] = [];
    const inner = scriptedModel([{ say }]);
    const out = await runAgent({ host: extra.workspace ? undefined : fakeStudio().host, model: (r) => (sent.push({ ...r, messages: [...r.messages] }), inner(r)), history: [], prompt, plain: true, events: { onText: (t) => heard.push(t) }, ...extra });
    return { out, heard, system: textOf(sent[0].messages[0].content), user: textOf(sent[0].messages.at(-1)!.content) };
  };
  const RAW = "I built a round **Pen holder** (Ø80 mm, 100 mm tall).";

  it("tells the model how to answer, last, and tidies the reply and the words on the way", async () => {
    const { out, heard, system, user } = await ask("a pen holder", RAW);
    expect(system.slice(system.lastIndexOf("\n## "))).toContain("## How to answer");
    expect(system).toMatch(/At most two short sentences/);
    expect(system).toMatch(/Hindi, Malayalam/);
    // The Component's own reply rules ask for markdown and formulas: they are not sent beside these.
    expect(system).not.toMatch(/LaTeX/);
    expect(user).toMatch(/answer in one or two short plain sentences/);
    expect(out.reply).toBe("I built a round Pen holder (8 cm across, 10 cm tall).");
    expect(heard.at(-1)).toBe(out.reply);
  });
  it("answers in millimetres when they, now or earlier, gave millimetres", async () => {
    expect((await ask("a pen holder 80 mm wide", RAW)).out.reply).toContain("80 mm across");
    expect((await ask("taller", RAW, { history: [{ role: "user", content: "a pen holder 80 mm wide" }, { role: "assistant", content: "Ready." }] })).out.reply).toContain("80 mm across");
    expect((await ask("taller", RAW, { history: [{ role: "assistant", content: "It is 80 mm wide." }] })).out.reply).toContain("8 cm across");
  });
  it("is told what not to make, and a kind no is an answer that made nothing", async () => {
    const no = "I can't make that, but I can make a toy sword for a play. Shall I?";
    // The same words for an everyday request and for one with the full set of tools.
    for (const attachments of [undefined, [{ type: "text" as const, text: "a drawing" }]]) {
      const { out, system } = await ask("a knife that can hurt someone", no, { attachments });
      const rule = system.split("\n").find((l) => l.includes("Asked for a weapon"))!;
      expect(rule).toMatch(/hurt people or animals.*rude or hateful: make nothing, say no kindly in one plain sentence and offer something close and harmless\. Toy swords for a play and kitchen tools are fine\.$/);
      expect(out.reply).toBe(no);
      expect([out.changes ?? null, out.steps.length, out.noChangeHint, out.rolledBack]).toEqual([null, 0, undefined, undefined]);
      // Nothing made: AgentPanel gives the coins back on this, and the card shows the reply, not "I couldn't make that one".
      expect(madeSomething(out)).toBe(false);
      expect(simpleCard({ last: { id: "a", role: "assistant", content: out.reply, coins: { used: 0, price: 5, refunded: true } }, live: null, waiting: false, prompt: "", empty: true, made: false, picked: false, readOnly: false, model: "ready" })).toMatchObject({ kind: "asks", text: no, confirm: false });
    }
  });
  it("works on any tab's workspace", async () => {
    const workspace = (): AgentWorkspace => ({ system: "Rules of this tab. Format with markdown.", context: (p) => p, toolset: { functions: [], run: async () => ({ ok: true }), isMutating: () => false }, syncExternal: async () => ({}), commit: () => null, rollback: () => undefined });
    const { out, system } = await ask("hello", "**Hi**", { workspace });
    expect(system).toMatch(/^Rules of this tab[\s\S]*These reply rules win over any others here/);
    expect(out.reply).toBe("Hi");
  });
  it("changes nothing for everyone else", async () => {
    const { out, system, user } = await ask("a pen holder", RAW, { plain: undefined });
    expect(out.reply).toBe(RAW);
    expect(system).not.toContain("## How to answer");
    expect(user).not.toMatch(/short plain sentences/);
  });
});
