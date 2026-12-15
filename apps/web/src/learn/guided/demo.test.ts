/**
 * "Do it for me" (demo.ts): tool calls land as one undo step, a failing
 * call keeps nothing, and a command or control that isn't available fails
 * the step out loud instead of leaving Show me waiting for a check that can
 * never pass.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { fakeStudio, loadWasm, TAB } from "../../ai/agent/fakeStudio";
import { DemoError, runDemo, type DemoEnv } from "./demo";

beforeAll(loadWasm);

function env(o: Partial<DemoEnv> = {}) {
  const studio = fakeStudio();
  const e: DemoEnv = {
    host: studio.host,
    doc: () => studio.session.doc(),
    tab: TAB,
    apply: (op, label) => studio.session.apply(op, { label }),
    command: () => true,
    click: () => true,
    ...o,
  };
  return { studio, e };
}

const PLATE = [
  { tool: "create_sketch", args: { plane: "plane:top", name: "Plate sketch", entities: [{ type: "rectangle", id: "p", center: [0, 0], width: 60, height: 40, fixed: true }] } },
  { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Plate" } },
];

describe("runDemo", () => {
  it("lands a step's tool calls as one undo step named for the lesson", async () => {
    const { studio, e } = env();
    await runDemo(PLATE, "Make a plate", e);
    expect(studio.session.history()).toHaveLength(1);
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude"]);
  });

  it("keeps nothing when a call is refused, and says which step", async () => {
    const { studio, e } = env();
    await expect(runDemo([...PLATE, { tool: "add_extrude", args: { depth: 10 } }], "Two extrudes", e)).rejects.toThrow(/^Two extrudes: /);
    expect(studio.session.history()).toHaveLength(0);
    expect(studio.features()).toEqual([]);
  });

  it("fails out loud when a command can't run now", async () => {
    const { e } = env({ command: () => false });
    await expect(runDemo([{ command: "part.properties" }], "Read its mass", e)).rejects.toThrow(DemoError);
    await expect(runDemo([{ command: "part.properties" }], "Read its mass", e)).rejects.toThrow(/can't run right now/);
  });

  it("fails out loud when the control to press isn't on screen", async () => {
    const { e } = env({ click: () => false });
    await expect(runDemo([{ click: { selector: '[role="tab"]', name: /^Explode/ } }], "Play the exploded view", e)).rejects.toThrow(/isn't on screen/);
  });

  it("commits the tool calls made before a command, then runs the command", async () => {
    const ran: string[] = [];
    const { studio, e } = env({ command: (id) => (ran.push(id), true) });
    await runDemo([...PLATE, { command: "panel.dfm" }], "Plate, then checks", e);
    expect(ran).toEqual(["panel.dfm"]);
    expect(studio.session.history()).toHaveLength(1);
  });

  it("runs a run() call after committing the tool calls before it, and keeps its result for later calls", async () => {
    const { studio, e } = env();
    let historyAtRun = -1;
    await runDemo(
      [
        ...PLATE,
        { run: () => ((historyAtRun = studio.session.history().length), { version: { id: "v1" } }) },
        { run: (c) => expect((c.results.at(-1) as { version: { id: string } }).version.id).toBe("v1") },
      ],
      "Save a version",
      e,
    );
    expect(historyAtRun).toBe(1);
  });

  it("names the step when a run() call throws", async () => {
    const { e } = env();
    await expect(runDemo([{ run: async () => { throw new Error("server said no"); } }], "Save a version", e)).rejects.toThrow("Save a version: server said no");
  });
});
