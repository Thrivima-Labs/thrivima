/** What counts as made: a request that made nothing gives its coins back, so work that was handed over has to count. */
import { beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "../../api/http";
import { delivered, gives, madeSomething } from "./delivered";
import { blankDoc, fakeStudio, loadWasm } from "./fakeStudio";
import { runAgent, type Step } from "./loop";
import { scriptedModel, type ScriptTurn } from "./scripted";

beforeAll(loadWasm);

const PLATE: ScriptTurn[] = [
  { calls: [{ name: "create_sketch", args: { plane: "plane:top", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] } }] },
  { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Plate" } }] },
  { say: "Made." },
];
const ask = (studio: ReturnType<typeof fakeStudio>, turns: ScriptTurn[], plain = false) => runAgent({ host: studio.host, model: scriptedModel(turns), history: [], prompt: "go", plain });
async function plate() {
  const studio = fakeStudio({ doc: blankDoc() });
  studio.host.feaRequest = async () => ({ ok: true, sentence: "Best orientation: as it is." });
  expect(madeSomething(await ask(studio, PLATE))).toBe(true);
  return studio;
}
const step = (o: Partial<Step>): Step => ({ id: "s", tool: "t", title: "T", status: "ok", mutates: false, ...o });

describe("a request made something", () => {
  it("when it made a picture or finished a study, though the design is as it was", async () => {
    const studio = await plate();
    for (const name of ["generate_image", "print_orientation_study"]) {
      const out = await ask(studio, [{ calls: [{ name, args: {} }] }, { say: "Here it is." }]);
      expect([out.steps[0].status, out.changes, madeSomething(out)]).toEqual(["ok", null, true]);
    }
  });

  it("not when it only looked something up for its answer, or its picture was never taken", async () => {
    const studio = await plate();
    const answer = await ask(studio, [{ calls: [{ name: "list_features" }] }, { say: "It is 6 cm wide." }]);
    expect([answer.changes, madeSomething(answer)]).toEqual([null, false]);
    // Nothing to picture yet, so that step failed.
    const none = await ask(fakeStudio(), [{ calls: [{ name: "generate_image", args: {} }] }, { say: "There is nothing to picture." }]);
    expect(madeSomething(none)).toBe(false);
  });

  it("with a study whose result is shown, however the request ended", () => {
    const fea = {} as never;
    expect(madeSomething({ steps: [], changes: null, fea, rolledBack: "The change kept failing." })).toBe(true);
  });

  it("with a file or another document's change at once, and with a picture only at a good end", () => {
    const file = [step({ gives: "now" })], picture = [step({ gives: "end" })];
    expect([delivered(file, false), delivered(picture, false), delivered(picture, true)]).toEqual([true, false, true]);
    expect(delivered([step({ gives: "now", status: "error" }), step({ gives: "now", status: "confirm" }), step({})], true)).toBe(false);
    expect(madeSomething({ steps: picture, changes: null, stopped: true, rolledBack: "Stopped. Nothing was changed." })).toBe(false);
  });

  it("by what the step was asked for", () => {
    const now = [["run_command", { id: "export.part" }], ["run_command", { id: "assembly.exportUrdf" }], ["export_mjcf", {}], ["edit_other_document", {}]] as const;
    expect(now.map(([t, a]) => gives(t, a))).toEqual(["now", "now", "now", "now"]);
    const nothing = [["run_command", { id: "view.fit" }], ["run_command", null], ["export_gen_candidate", { dry_run: true }], ["measure", {}], ["list_features", undefined]] as const;
    expect(nothing.map(([t, a]) => gives(t, a))).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("an answer, or none", () => {
  it("is no failure on the simple view for a look at the design that missed on the way to it", async () => {
    const turns: ScriptTurn[] = [{ calls: [{ name: "get_feature", args: { feature: "nothing" } }] }, { say: "It is 6 cm wide." }];
    const plain = await ask(await plate(), turns, true);
    expect([plain.steps[0].status, plain.noChangeHint]).toEqual(["error", undefined]);
    expect((await ask(await plate(), turns)).noChangeHint).toBeDefined();
  });

  it("has made nothing when the connection breaks before its picture is taken", async () => {
    const studio = await plate();
    const steps: Step[] = [];
    let n = 0;
    const picture = scriptedModel([{ calls: [{ name: "generate_image", args: {} }] }]);
    await expect(runAgent({
      host: studio.host, history: [], prompt: "a picture", events: { onStep: (s) => void steps.push(s) },
      model: (r) => (n++ ? Promise.reject(new ApiError(503, "busy")) : picture(r)),
    })).rejects.toThrow("busy");
    // The picture waits for the end, so it never came.
    expect([steps.at(-1)?.status, delivered(steps, false)]).toEqual(["ok", false]);
  });
});
