/**
 * The scripted-model harness: a fake LLM replays tool calls through the real
 * agent loop, toolset, transaction and LocalSession. Covers the brief's
 * scenarios, one-undo-step commits, recovery from a failed step, rollback on
 * Stop, keeping finished work when a request stops early (step budget, repeated
 * failure, a model error) with Continue offered, and the confirmation rule for
 * deletions.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "../../api/http";
import { madeSomething } from "./delivered";
import { diagnoseNoChange, runAgent } from "./loop";
import { textOf, type LlmMessage } from "./llm";
import { blankDoc, fakeStudio, loadWasm, TAB } from "./fakeStudio";
import { scriptedModel, type ScriptTurn } from "./scripted";

beforeAll(loadWasm);

const run = (studio: ReturnType<typeof fakeStudio>, turns: ScriptTurn[], prompt = "go", extra: Partial<Parameters<typeof runAgent>[0]> = {}) =>
  runAgent({ host: studio.host, model: scriptedModel(turns), history: [], prompt, ...extra });

const PLATE: ScriptTurn[] = [
  { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Plate sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] } }] },
  { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Plate" } }] },
];

describe("scenarios through the agent loop", () => {
  it("a 60×40×10 plate with 4 M5 holes 6 mm from the corners, committed as one undo step", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [
      ...PLATE,
      { calls: [{ name: "create_sketch", args: { plane: "face:${1.feature.id}.end", name: "Hole centres", entities: [[-24, -14], [24, -14], [24, 14], [-24, 14]].map((at, i) => ({ type: "point", id: `h${i + 1}`, at, fixed: true })) } }] },
      { calls: [{ name: "add_hole", args: { points: ["${2.points.0.ref}", "${2.points.1.ref}", "${2.points.2.ref}", "${2.points.3.ref}"], size: "M5", type: "clearance", end: "through_all" } }] },
      { say: "Added **Plate** with four M5 clearance holes." },
    ], "a 60x40x10 plate with 4 M5 holes 6 mm from the corners");
    expect(out.rolledBack).toBeUndefined();
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(out.changes?.title).toBe("Assistant: added 2 sketches, an extrude and 4 holes");
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude", "sketch", "hole"]);
    // One history entry, and one Undo takes it all back.
    expect(studio.session.history()).toHaveLength(1);
    expect(studio.session.history()[0].op?.op).toBe("batch");
    // History names the commit as the change card does, not "4 changes".
    expect(studio.session.history()[0].summary).toBe(out.changes?.title);
    studio.session.undo();
    expect(studio.session.history().at(-1)?.summary).toBe(`Undo: ${out.changes?.title}`);
    expect(studio.features()).toEqual([]);
    // The preview was shown while working; it stays until the studio's own rebuild of the commit replaces it.
    expect(studio.previews.some((p) => p != null)).toBe(true);
    expect(studio.previews.at(-1)).not.toBeNull();
  });

  it("a 3×2 linear pattern of a pocket", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [
      ...PLATE,
      { calls: [{ name: "create_sketch", args: { plane: "face:${1.feature.id}.end", entities: [{ type: "rectangle", id: "pocket", center: [-20, -10], width: 6, height: 6, fixed: true }] } }] },
      { calls: [{ name: "add_extrude", args: { profiles: ["${2.regions.0.ref}"], operation: "remove", depth: 3, name: "Pocket" } }] },
      { calls: [{ name: "add_linear_pattern", args: { targets: ["${3.feature.id}"], direction: "x", count: 3, spacing: 20, direction2: "y", count2: 2, spacing2: 20 } }] },
      { say: "Patterned the pocket 3 × 2." },
    ]);
    expect(out.changes?.title).toBe("Assistant: added 2 sketches, an extrude, a cut and a linear pattern");
    const lp = studio.features().at(-1)!;
    expect(lp.params).toMatchObject({ count: { v: "3" }, count2: { v: "2" }, direction: { v: ["axis:x"] }, direction2: { v: ["axis:y"] } });
  });

  it("makes the width a variable and changes it to 80", async () => {
    const studio = fakeStudio();
    await run(studio, [...PLATE, { say: "Plate made." }]);
    const out = await run(studio, [
      { calls: [{ name: "list_features" }] },
      { calls: [{ name: "set_variable", args: { name: "width", value: 60 } }] },
      { calls: [{ name: "edit_sketch", args: { sketch: "Plate sketch", set_dimensions: [{ name: "plate.width", value: "width" }] } }] },
      { calls: [{ name: "set_variable", args: { name: "width", value: "80 mm" } }] },
      { say: "Width is now a variable, set to 80 mm." },
    ], "make the width a variable and change it to 80");
    expect(out.changes?.title).toBe("Assistant: changed Plate sketch and set width = 80 mm");
    const ps = studio.host.snapshot().ps;
    expect(ps.variables).toEqual({ width: "80 mm" });
    const sketch = studio.features()[0].params.geometry as { v: { constraints: { name?: string; expr?: string }[] } };
    expect(sketch.v.constraints.find((k) => k.name === "plate.width")?.expr).toBe("width");
    expect(studio.session.history()).toHaveLength(2);
  });

  it("a sketch with a slot, fully constrained", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [
      { calls: [{ name: "create_sketch", args: { plane: "plane:top", entities: [{ type: "slot", id: "slot", center: [0, 0], length: 40, width: 10, fixed: true }] } }] },
      { say: "Slot sketch, fully defined." },
    ]);
    expect(out.steps[0].status).toBe("ok");
    const sk = studio.features()[0];
    expect(sk.kind).toBe("sketch");
  });
});

describe("scenarios with the newer sketch shapes", () => {
  const sketchOf = (studio: ReturnType<typeof fakeStudio>, i = 0) => (studio.features()[i].params.geometry as { v: { entities: { id: string; type: string }[]; constraints: { name?: string; type: string; d?: number }[]; patterns?: unknown[] } }).v;

  it("an elliptical boss 40×20 mm, 10 mm tall", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [
      { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Boss sketch", entities: [{ type: "ellipse", id: "boss", center: [0, 0], major_radius: 20, minor_radius: 10, fixed: true }] } }] },
      { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Boss" } }] },
      { say: "Added an elliptical boss." },
    ], "an elliptical boss 40×20 mm, 10 mm tall");
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude"]);
    expect(sketchOf(studio).entities.find((e) => e.id === "boss")).toMatchObject({ type: "ellipse" });
    expect(studio.features()[1].params.depth).toEqual({ t: "expr", v: "10 mm" });
  });

  it("a flange: 80 mm disc with 6 M6 holes on a 60 mm bolt circle", async () => {
    const studio = fakeStudio();
    let sketchResult: Record<string, unknown> = {};
    const model = scriptedModel([
      { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Flange sketch", entities: [{ type: "circle", id: "disc", center: [0, 0], diameter: 80, fixed: true }, { type: "bolt_circle", id: "bolt", center: [0, 0], pitch_diameter: 60, count: 6, hole_diameter: 6.6, fixed: true }] } }] },
      { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Flange" } }] },
      { say: "Added the flange." },
    ]);
    const out = await runAgent({
      host: studio.host,
      history: [],
      prompt: "a flange: 80 mm disc with 6 M6 holes on a 60 mm bolt circle",
      model: async (req) => {
        const first = req.messages.find((m) => m.role === "tool");
        if (first) sketchResult = JSON.parse(textOf(first.content) || "{}");
        return model(req);
      },
    });
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(sketchResult).toMatchObject({ solve: { status: "fully_defined", dof: 0 } });
    // Largest region first: the disc with its six holes.
    expect((sketchResult.regions as { holes: number }[])[0].holes).toBe(6);
    const g = sketchOf(studio);
    expect(g.entities.filter((e) => /^bolt_h\d$/.test(e.id))).toHaveLength(6);
    expect(g.patterns).toHaveLength(1);
  });

  it("a 50×20 slot cut through the plate", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [
      ...PLATE,
      { calls: [{ name: "create_sketch", args: { plane: "face:${1.feature.id}.end", name: "Slot sketch", entities: [{ type: "slot", id: "slot", center: [0, 0], length: 30, width: 20, fixed: true }] } }] },
      { calls: [{ name: "add_extrude", args: { profiles: ["${2.regions.0.ref}"], operation: "remove", end: "through_all", name: "Slot" } }] },
      { say: "Cut a 50 × 20 slot through the plate." },
    ], "a 50×20 slot cut through the plate");
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(out.changes?.title).toBe("Assistant: added 2 sketches, an extrude and a cut");
  });

  it("a spline profile extruded 5 mm", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [
      { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Spline sketch", entities: [{ type: "spline", id: "outline", points: [[0, 0], [30, -10], [50, 10], [25, 30], [-5, 20]], closed: true, fixed: true }] } }] },
      { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 5, name: "Spline part" } }] },
      { say: "Extruded the spline profile 5 mm." },
    ], "a spline profile extruded 5 mm");
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(sketchOf(studio).entities.find((e) => e.id === "outline")).toMatchObject({ type: "spline" });
  });

  it("an inch document: numbers without a unit are inches, and the prompt says so", async () => {
    const doc = blankDoc();
    doc.units = "in";
    const studio = fakeStudio({ doc });
    let system = "";
    const model = scriptedModel([
      { calls: [{ name: "create_sketch", args: { plane: "plane:top", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 2, height: 1, fixed: true }] } }] },
      { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 0.25 } }] },
      { say: "ok" },
    ]);
    await runAgent({ host: studio.host, history: [], prompt: "a 2 × 1 × 0.25 in plate", model: (req) => ((system = textOf(req.messages[0].content)), model(req)) });
    expect(system).toMatch(/document unit is inches \(in\)/);
    expect(sketchOf(studio).constraints.find((k) => k.name === "plate.width")).toMatchObject({ d: 50.8 });
    expect(studio.features()[1].params.depth).toEqual({ t: "expr", v: "0.25 in" });
  });

  it("patterns and offsets as sketch operations, then a pattern's count changed", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [
      { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Grid", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }, { type: "circle", id: "h", center: [-20, -10], diameter: 4, fixed: true }], operations: [{ type: "linear_pattern", id: "row", of: ["h"], direction: "x", count: 3, spacing: 20 }, { type: "offset", id: "lip", of: ["plate"], distance: 3, side: "inside" }] } }] },
      { calls: [{ name: "edit_sketch", args: { sketch: "Grid", add_operations: [{ type: "edit_pattern", pattern: "row", count: 4, spacing: 12 }] } }] },
      { say: "ok" },
    ]);
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok"]);
    const g = sketchOf(studio);
    expect(g.entities.filter((e) => /^row_h_\d$/.test(e.id)).map((e) => e.id)).toEqual(["row_h_2", "row_h_3", "row_h_4"]);
    expect(g.constraints.find((k) => k.name === "row.spacing")).toMatchObject({ d: 12 });
    expect(g.constraints.find((k) => k.name === "lip.distance")).toMatchObject({ d: 3 });
  });
});

describe("verification, rollback and safety", () => {
  it("reports a rebuild failure to the model, which repairs it; only the repair is kept", async () => {
    const studio = fakeStudio();
    studio.fail.rule = (f) => (f.kind === "fillet" && f.params.radius?.t === "expr" && f.params.radius.v === "50 mm" ? "the radius is too large for these edges" : null);
    let seen = "";
    const turns: ScriptTurn[] = [
      ...PLATE,
      { calls: [{ name: "add_fillet", args: { edges: ["face:${1.feature.id}.end"], radius: 50 } }] },
      { calls: [{ name: "add_fillet", args: { edges: ["face:${1.feature.id}.end"], radius: 2 } }] },
      { say: "Rounded the top edges with 2 mm (50 mm was too large)." },
    ];
    const model = scriptedModel(turns);
    const out = await runAgent({
      host: studio.host,
      history: [],
      prompt: "round the top",
      model: async (req) => {
        const last = req.messages.at(-1);
        if (last?.role === "tool") seen += last.content ?? "";
        return model(req);
      },
    });
    expect(seen).toMatch(/the radius is too large for these edges/);
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok", "error", "ok"]);
    const fillets = studio.features().filter((f) => f.kind === "fillet");
    expect(fillets).toHaveLength(1);
    expect(fillets[0].params.radius).toEqual({ t: "expr", v: "2 mm" });
  });

  it("after repeated failures keeps the steps that worked, and offers Continue", async () => {
    const studio = fakeStudio();
    studio.fail.rule = (f) => (f.kind === "fillet" ? "cannot fillet" : null);
    const bad = { calls: [{ name: "add_fillet", args: { edges: ["face:${1.feature.id}.end"], radius: 9 } }] };
    const out = await run(studio, [...PLATE, bad, bad, bad, bad, { say: "never reached" }]);
    expect(out.rolledBack).toBeUndefined();
    expect(out.stoppedByLimit).toBe(true);
    expect(out.reply).toMatch(/kept failing \(4 attempts in a row\)\. Last error: .*cannot fillet/);
    expect(out.reply).toMatch(/Continue/);
    // The plate stays; the fillet that never worked does not.
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude"]);
    expect(studio.session.history()).toHaveLength(1);
  });

  it("rolls back after repeated failures when nothing had worked", async () => {
    const studio = fakeStudio();
    studio.fail.rule = (f) => (f.kind === "fillet" ? "cannot fillet" : null);
    const bad = { calls: [{ name: "add_fillet", args: { edges: ["face:none.end"], radius: 9 } }] };
    const out = await run(studio, [bad, bad, bad, bad, { say: "never reached" }]);
    expect(out.rolledBack).toMatch(/so nothing was kept/);
    expect(out.stoppedByLimit).toBeUndefined();
    expect(studio.session.history()).toHaveLength(0);
  });

  it("keeps the work when the model fails mid-request, and offers Continue", async () => {
    const studio = fakeStudio();
    const model = scriptedModel([...PLATE, { say: "x" }]);
    let turns = 0;
    const out = await runAgent({
      host: studio.host,
      history: [],
      prompt: "plate",
      model: async (req) => {
        if (++turns === 3) throw new Error("The AI service is overloaded. Try again in a minute.");
        return model(req);
      },
    });
    expect(out.stoppedByLimit).toBe(true);
    expect(out.reply).toMatch(/overloaded/);
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude"]);
    expect(studio.session.history()).toHaveLength(1);
  });

  it("commits partial work and surfaces limit when a 402 AI limit hits mid-request", async () => {
    const studio = fakeStudio();
    const model = scriptedModel([...PLATE, { say: "x" }]);
    let turns = 0;
    const out = await runAgent({
      host: studio.host,
      history: [],
      prompt: "plate",
      model: async (req) => {
        if (++turns === 3) {
          throw new ApiError(402, "You reached your monthly AI limit.", {
            error: { code: "payment_required", message: "You reached your monthly AI limit.", details: { kind: "monthly", tier: "free" } },
          });
        }
        return model(req);
      },
    });
    expect(out.changes).not.toBeNull();
    expect(out.limit).toMatchObject({ kind: "monthly", tier: "free", message: "You reached your monthly AI limit." });
    expect(out.stoppedByLimit).toBeUndefined();
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude"]);
    expect(studio.session.history()).toHaveLength(1);
  });

  describe("a long job on the simple view, stopped at its price part by part", () => {
    const quote = () => new ApiError(402, "This is a bigger job.", { error: { details: { kind: "quote", tier: "guest", coins: 5 } } });
    const LOOK: ScriptTurn = { calls: [{ name: "list_features" }] };
    const POCKET: ScriptTurn = { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Pocket sketch", entities: [{ type: "rectangle", id: "p", center: [0, 0], width: 8, height: 6, fixed: true }] } }] };
    const EXTRUDE: ScriptTurn = { calls: [{ name: "add_extrude", args: { profiles: ["region:Plate sketch"], depth: 10, name: "Plate" } }] };
    /** `turns`, and then its coins are used up. */
    const part = (studio: ReturnType<typeof fakeStudio>, turns: ScriptTurn[], plain = true) => {
      const model = scriptedModel(turns);
      let n = 0;
      return runAgent({ host: studio.host, history: [], prompt: "a long job", plain, model: async (r) => (n++ < turns.length ? model(r) : Promise.reject(quote())) });
    };

    it("keeps lines as a start, which are nothing made yet, and the next part goes on from them", async () => {
      const studio = fakeStudio();
      const first = await part(studio, [LOOK, PLATE[0]]);
      expect(first).toMatchObject({ limit: { kind: "quote" }, outline: true });
      expect(first.rolledBack).toBeUndefined();
      expect([!!first.changes, madeSomething(first)]).toEqual([true, false]);
      expect(studio.features().map((f) => f.name)).toEqual(["Plate sketch"]);
      const second = await part(studio, [LOOK, EXTRUDE]);
      expect(second.outline).toBeUndefined();
      expect(madeSomething(second)).toBe(true);
      expect(studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude"]);
      // Another outline on a design that is there changes nothing anyone sees, and is kept all the same.
      const third = await part(studio, [LOOK, POCKET]);
      expect([third.outline, madeSomething(third)]).toEqual([true, false]);
      expect(studio.features()).toHaveLength(3);
      // An old outline made another size is a change to the shape.
      expect((await part(studio, [{ calls: [{ name: "edit_sketch", args: { sketch: "Plate sketch", set_dimensions: [{ name: "plate.width", value: 80 }] } }] }])).outline).toBeUndefined();
    });

    it("has nothing to keep when it only looked, so the refusal is all there is", async () => {
      const studio = fakeStudio();
      await expect(part(studio, [LOOK])).rejects.toThrow("bigger job");
      expect(studio.features()).toEqual([]);
    });

    it("is work like any other in the expert view", async () => {
      const out = await part(fakeStudio(), [LOOK, PLATE[0]], false);
      expect([out.outline, madeSomething(out)]).toEqual([undefined, true]);
    });
  });

  it("leaves the earlier chat out and asks once more when it got too long, on the simple view only", async () => {
    const tooLong = () => new ApiError(402, "This chat has become too long to go on. Start a new one.", { error: { details: { kind: "too_long", tier: "free" } } });
    const history = [
      { role: "user" as const, content: "x".repeat(50_000) },
      { role: "assistant" as const, content: "Done." },
      { role: "user" as const, content: `Thicker? ${"y".repeat(50_000)}` },
      { role: "assistant" as const, content: "How thick should it be?" },
    ];
    const asked: { roles: string[]; id?: string; said: string }[] = [];
    const go = (plain: boolean, refusals: number, h: typeof history = history) => {
      asked.length = 0;
      const studio = fakeStudio();
      const scripted = scriptedModel([...PLATE, { say: "Here is your plate." }]);
      const out = runAgent({
        host: studio.host, history: h, prompt: "10 mm", plain,
        model: async (req) => {
          asked.push({ roles: req.messages.map((m) => m.role), id: req.requestId, said: textOf(req.messages.at(-1)!.content) });
          if (asked.length <= refusals) throw tooLong();
          return scripted(req);
        },
      });
      return { studio, out };
    };
    const once = go(true, 1);
    expect((await once.out).changes).not.toBeNull();
    expect(once.studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude"]);
    // The question stays for the answer to make sense; it is one request, paid once; and the design goes along again.
    expect(asked[0].roles).toEqual(["system", "user", "assistant", "user", "assistant", "user"]);
    expect(asked[1].roles).toEqual(["system", "user", "assistant", "user"]);
    expect(new Set(asked.map((a) => a.id)).size).toBe(1);
    expect(asked[1].said).toBe(asked[0].said);
    // Refused again: once is enough.
    await expect(go(true, 9).out).rejects.toThrow("too long");
    expect(asked).toHaveLength(2);
    // Nothing to leave out, so nothing to ask again.
    await expect(go(true, 9, []).out).rejects.toThrow("too long");
    expect(asked).toHaveLength(1);
    // The expert view says so, and leaves it to the person.
    await expect(go(false, 9).out).rejects.toThrow("too long");
    expect(asked).toHaveLength(1);
  });

  it("a model failure before anything was built still reports the error", async () => {
    const studio = fakeStudio();
    await expect(
      runAgent({ host: studio.host, history: [], prompt: "plate", model: async () => { throw new Error("offline"); } }),
    ).rejects.toThrow("offline");
    expect(studio.session.history()).toHaveLength(0);
  });

  it("counts a lone sketch as nothing made for someone who does not draw in CAD, however the request ends", async () => {
    const lines = PLATE.slice(0, 1);
    const broken = (o: ScriptTurn[]) => {
      const scripted = scriptedModel(o);
      let n = 0;
      return ((req) => (n++ < o.length ? scripted(req) : Promise.reject(new ApiError(502, "The model host ended the answer early.")))) as typeof scripted;
    };
    // Cut off after it: a failure like any other, not "started but not finished".
    const cut = fakeStudio();
    await expect(runAgent({ host: cut.host, model: broken(lines), history: [], prompt: "a plate", plain: true })).rejects.toThrow("ended the answer early");
    expect(cut.features()).toEqual([]);
    // Taken for done by the model itself.
    const done = fakeStudio();
    expect(await run(done, [...lines, { say: "Here is your plate." }], "a plate", { plain: true })).toMatchObject({ changes: null, rolledBack: "Nothing with a shape was made." });
    expect(done.features()).toEqual([]);
    // It drew, and then had to ask: the question stands, and nothing failed.
    const asks = await run(fakeStudio(), [...lines, { say: "How thick should it be?" }], "a plate", { plain: true });
    expect([asks.changes, asks.rolledBack, asks.reply]).toEqual([null, undefined, "How thick should it be?"]);
    // With a shape it is work, and is kept.
    const solid = fakeStudio();
    const kept = await runAgent({ host: solid.host, model: broken(PLATE), history: [], prompt: "a plate", plain: true });
    expect([!!kept.changes, kept.stoppedByLimit, solid.features().length]).toEqual([true, true, 2]);
    // And in the expert view a sketch is one of the things to ask for.
    const expert = fakeStudio();
    expect((await run(expert, [...lines, { say: "Sketched." }])).changes).not.toBeNull();
  });

  it("Stop keeps the steps that finished, at once, as one undo step", async () => {
    const studio = fakeStudio();
    const ac = new AbortController();
    const model = scriptedModel([...PLATE, { say: "x" }]);
    let turns = 0;
    let atStop: string[] = [];
    const out = await runAgent({
      host: studio.host,
      history: [],
      prompt: "plate",
      signal: ac.signal,
      model: async (req) => {
        if (++turns === 2) {
          ac.abort();
          // Saved before abort() returned: a page on its way out has no later.
          atStop = studio.features().map((f) => f.kind);
        }
        return model(req);
      },
    });
    expect(atStop).toEqual(["sketch"]);
    expect(out).toMatchObject({ stopped: true, stoppedByLimit: true });
    expect(out.rolledBack).toBeUndefined();
    expect(out.reply).toMatch(/kept as one step/);
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch"]);
    expect(studio.session.history()).toHaveLength(1);
  });

  it("Stop during a step keeps the ones before it, and not the one under way", async () => {
    const studio = fakeStudio();
    const ac = new AbortController();
    const host = Object.create(studio.host) as typeof studio.host;
    const rebuild = studio.host.regenPreview!.bind(studio.host);
    host.regenPreview = async (ops, signal) => {
      const r = await rebuild(ops, signal);
      if (JSON.stringify(ops).includes('"extrude"')) ac.abort();
      return r;
    };
    const out = await runAgent({ host, history: [], prompt: "plate", signal: ac.signal, model: scriptedModel([...PLATE, { say: "x" }]) });
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch"]);
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "error"]);
    expect(out.changes).not.toBeNull();
  });

  it("Stop before anything finished changes nothing", async () => {
    const studio = fakeStudio();
    const ac = new AbortController();
    const model = scriptedModel([...PLATE, { say: "x" }]);
    let turns = 0;
    const out = await runAgent({
      host: studio.host,
      history: [],
      prompt: "plate",
      signal: ac.signal,
      model: async (req) => {
        if (++turns === 1) ac.abort();
        return model(req);
      },
    });
    expect(out).toMatchObject({ stopped: true, rolledBack: "Stopped. Nothing was changed.", changes: null });
    expect(studio.previews.at(-1)).toBeNull();
    expect(studio.features()).toEqual([]);
    expect(studio.session.history()).toHaveLength(0);
  });

  it("keeps the work when the step budget runs out, and marks the request continuable", async () => {
    const studio = fakeStudio();
    const out = await run(studio, PLATE, "go", { limits: { maxTurns: 1 } });
    // One step of work is kept as one undo step, not thrown away.
    expect(out.rolledBack).toBeUndefined();
    expect(out.stoppedByLimit).toBe(true);
    expect(out.changes).not.toBeNull();
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch"]);
    expect(studio.session.history()).toHaveLength(1);
    expect(out.reply).toMatch(/kept as one step/);
    expect(out.reply).toMatch(/Continue/);
  });

  it("does not offer to continue when the budget ran out with nothing staged", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [{ calls: [{ name: "list_features" }] }], "go", { limits: { maxTurns: 1 } });
    expect(out.stoppedByLimit).toBeUndefined();
    expect(out.changes).toBeNull();
    expect(studio.session.history()).toHaveLength(0);
  });

  it("asks before deleting unless the user asked for it", async () => {
    const studio = fakeStudio();
    await run(studio, [...PLATE, { say: "ok" }]);
    const ask = await run(studio, [{ calls: [{ name: "delete_feature", args: { features: ["Plate"], confirmed: true } }] }, { say: "Delete Plate?" }], "tidy this up");
    expect(ask.steps[0].status).toBe("confirm");
    expect(ask.needsConfirmation).toBe(true);
    expect(studio.features()).toHaveLength(2);
    const go = await run(studio, [{ calls: [{ name: "delete_feature", args: { features: ["Plate"] } }] }, { say: "Deleted." }], "yes, go ahead");
    expect(go.changes?.title).toBe("Assistant: deleted Plate");
    expect(studio.features()).toHaveLength(1);
  });

  it("validation errors reach the model and nothing is staged", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [{ calls: [{ name: "add_extrude", args: { profiles: ["region:none:a"], depth: "lots" } }] }, { say: "I could not." }]);
    expect(out.steps[0]).toMatchObject({ status: "error" });
    expect(out.steps[0].detail).toMatch(/Nothing was changed/);
    expect(out.changes).toBeNull();
    expect(studio.session.history()).toHaveLength(0);
  });

  it("local mode: sketches work; solids are refused with the reason", async () => {
    const studio = fakeStudio({ kernel: false });
    const out = await run(studio, PLATE);
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "error"]);
    expect(out.steps[1].detail).toMatch(/needs the geometry kernel/);
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch"]);
  });

  it("view-only: queries answer, changes are refused", async () => {
    const studio = fakeStudio({ readOnly: true });
    const out = await run(studio, [{ calls: [{ name: "list_features" }, { name: "set_variable", args: { name: "w", value: 2 } }] }, { say: "View only." }]);
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "error"]);
    expect(out.steps[1].detail).toMatch(/view only/);
  });

  it("the original convenience tools are staged and verified too", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [{ calls: [{ name: "create_box", args: { size_mm: 20, chamfer_mm: 1 } }] }, { say: "Cube added." }]);
    expect(out.steps[0].status).toBe("ok");
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude", "chamfer"]);
    expect(studio.session.history()).toHaveLength(1);
    expect(studio.regens.length).toBeGreaterThan(0);
  });

  it("the command bridge refuses editing commands and undo", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [{ calls: [{ name: "run_command", args: { id: "edit.undo" } }, { name: "list_commands", args: { group: "view" } }] }, { say: "ok" }]);
    expect(out.steps.map((s) => s.status)).toEqual(["error", "ok"]);
  });
});

describe("robustness: edits by others and long requests", () => {
  it("someone else's edit mid-request: the model is told, and both changes are kept", async () => {
    const studio = fakeStudio();
    let note = "";
    const model = scriptedModel([
      ...PLATE,
      { calls: [{ name: "list_features" }] },
      { say: "Done." },
    ]);
    let turn = 0;
    const out = await runAgent({
      host: studio.host,
      history: [],
      prompt: "a plate",
      model: async (req) => {
        // Between the sketch and the extrude, the user sets a variable in the Variables panel.
        if (++turn === 2) studio.session.apply({ op: "set_variable", tab: TAB, name: "thickness", expr: "4 mm" }, { label: "Set thickness" });
        const last = req.messages.at(-1);
        if (last?.role === "tool" && /document_changed/.test(textOf(last.content))) note = textOf(last.content);
        return model(req);
      },
    });
    expect(out.rolledBack).toBeUndefined();
    expect(note).toMatch(/Someone else changed this Component while you worked: set thickness = 4 mm/);
    expect(studio.features().map((f) => f.kind)).toEqual(["sketch", "extrude"]);
    expect(studio.host.snapshot().ps.variables).toEqual({ thickness: "4 mm" });
    expect(studio.session.history().map((h) => h.summary)).toEqual(["Set thickness", out.changes?.title]);
  });

  it("someone deletes what the assistant is changing: it stops, keeps nothing, and says why", async () => {
    const studio = fakeStudio();
    await run(studio, [...PLATE, { say: "ok" }]);
    const plate = studio.features()[1];
    let turn = 0;
    const model = scriptedModel([
      { calls: [{ name: "edit_feature", args: { feature: "Plate", params: { depth: 12 } } }] },
      { calls: [{ name: "add_fillet", args: { edges: [`face:${plate.id}.end`], radius: 1 } }] },
      { say: "never" },
    ]);
    const out = await runAgent({
      host: studio.host,
      history: [],
      prompt: "make it 12 thick and round the top",
      model: async (req) => {
        if (++turn === 2) studio.session.apply({ op: "delete_feature", tab: TAB, feature: plate.id }, { label: "Deleted Plate" });
        return model(req);
      },
    });
    expect(out.rolledBack).toMatch(/changed by someone else while the assistant worked \(deleted Plate\), and the assistant's changes no longer apply/);
    expect(out.changes).toBeNull();
    expect(studio.features().map((f) => f.name)).toEqual(["Plate sketch"]);
    expect(studio.session.history().at(-1)?.summary).toBe("Deleted Plate");
  });

  it("a long request: older tool results are shortened, the newest kept whole, and it still finishes", async () => {
    const studio = fakeStudio();
    await run(studio, [...PLATE, { say: "ok" }]);
    const sizes: number[] = [];
    let firstTool = "";
    let lastTool = "";
    const model = scriptedModel([...Array.from({ length: 10 }, () => ({ calls: [{ name: "get_feature", args: { feature: "Plate sketch" } }] })), { say: "Looked closely." }]);
    const out = await runAgent({
      host: studio.host,
      history: [{ role: "user", content: "earlier question ".repeat(200) }, { role: "assistant", content: "earlier answer ".repeat(200) }],
      prompt: "look at the sketch",
      limits: { contextChars: 9000 },
      model: async (req) => {
        sizes.push(req.messages.reduce((n, m) => n + textOf(m.content).length, 0));
        const tools = req.messages.filter((m) => m.role === "tool");
        firstTool = textOf(tools[0]?.content);
        lastTool = textOf(tools.at(-1)?.content);
        expect(req.messages[0].role).toBe("system");
        expect(req.messages.find((m) => m.role === "user" && textOf(m.content).includes("look at the sketch"))).toBeTruthy();
        return model(req);
      },
    });
    expect(out.reply).toBe("Looked closely.");
    expect(firstTool).toMatch(/"trimmed":true/);
    expect(lastTool).not.toMatch(/"trimmed":true/);
    expect(JSON.parse(lastTool)).toMatchObject({ ok: true, entities: expect.any(Array) });
  });
});

describe("document tools in the app (R5)", () => {
  it("builds an assembly and a BOM from this Component's part, as one undo step", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [
      ...PLATE,
      { calls: [{ name: "create_tab", args: { type: "assembly", name: "Asm" } }] },
      { calls: [{ name: "insert_instance", args: { tab: "Asm", part_studio: "Component 1" } }] },
      { calls: [{ name: "insert_instance", args: { tab: "Asm", part_studio: "Component 1" } }] },
      { calls: [{ name: "add_mate", args: { tab: "Asm", kind: "fastened", a: { instance: "${3.instance.id}", ref: "face:${1.feature.id}.end" }, b: { instance: "${4.instance.id}", ref: "face:${1.feature.id}.start" } } }] },
      { calls: [{ name: "create_bom", args: { assembly: "Asm" } }] },
      { say: "Stacked two plates and listed them." },
    ], "stack two plates in an assembly and make a BOM");
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok", "ok", "ok", "ok"]);
    const doc = studio.session.doc();
    const asm = Object.values(doc.tabs).find((t) => t.name === "Asm")!;
    const insts = Object.values((asm.kind as unknown as { collections: { instances: Record<string, { transform: number[] }> } }).collections.instances);
    // The second plate sits on the first: its start face on the first one's end face, 10 mm up.
    expect(insts.map((i) => i.transform[11]).sort()).toEqual([0, 10]);
    expect(Object.values(doc.tabs).some((t) => t.kind.type === "bom")).toBe(true);
    expect(out.changes?.title).toBe("Assistant: added a sketch and an extrude, added Assembly Asm, added BOM BOM of Asm, inserted 2 parts and added a mate");
    expect(studio.session.history()).toHaveLength(1);
    studio.session.undo();
    expect(Object.keys(studio.session.doc().tabs)).toEqual([TAB]);
  });
});

describe("no-change diagnostics and recovery hints", () => {
  it("explains what blocked the edit instead of 'I didn't change anything' when a geometry step fails and the model ends silently", async () => {
    const studio = fakeStudio();
    studio.fail.rule = (f) => (f.kind === "fillet" ? "face reference not found" : null);
    const out = await run(studio, [
      { calls: [{ name: "add_fillet", args: { edges: ["face:missing.end"], radius: 4 } }] },
      { say: "" },
      { say: "" },
      { say: "" },
    ], "round the back edge");
    expect(out.changes).toBeNull();
    expect(out.reply).toMatch(/Couldn't apply the edit/i);
    expect(out.reply).toMatch(/face:missing\.end.*does not exist/i);
    expect(out.noChangeHint).toMatch(/@/);
    expect(out.noChangeHint).toMatch(/another model/i);
  });

  it("asks the model to carry on after an empty reply, and the edit goes through", async () => {
    const studio = fakeStudio();
    const inner = scriptedModel([
      { calls: [{ name: "list_features" }] },
      { say: "" },
      { calls: [{ name: "set_variable", args: { name: "width", value: 60 } }] },
      { say: "Added width." },
    ]);
    const sent: LlmMessage[][] = [];
    const out = await run(studio, [], "add a width variable", {
      model: (req) => {
        sent.push([...req.messages]);
        return inner(req);
      },
    });
    expect(out.reply).toBe("Added width.");
    expect(out.changes).not.toBeNull();
    expect(out.noChangeHint).toBeUndefined();
    // The nudge follows the tool result; the empty message is not sent back.
    expect(sent[2].at(-1)).toMatchObject({ role: "user", content: expect.stringMatching(/last reply was empty/) });
    expect(sent[2].at(-2)?.role).toBe("tool");
  });

  it("says the model stopped when it stays silent, naming the provider's reason", async () => {
    const studio = fakeStudio();
    let asked = 0;
    const out = await run(studio, [], "add an angled phone slot", {
      model: async (req) => {
        if (asked++ === 0) return { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "list_features", arguments: "{}" } }] };
        req.onFinish?.("function_call_filter: MALFORMED_FUNCTION_CALL");
        return { role: "assistant", content: null };
      },
    });
    expect(asked).toBe(4);
    expect(out.changes).toBeNull();
    expect(out.reply).toBe("The model stopped without an answer: its tool call was malformed. Nothing was changed.");
    expect(out.noChangeHint).toMatch(/another model/i);
  });

  it("silence after finished work still means done, without asking again", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [{ calls: [{ name: "set_variable", args: { name: "width", value: 60 } }] }, { say: "" }, { say: "never reached" }]);
    expect(out.reply).toBe("Done.");
    expect(out.changes).not.toBeNull();
  });

  it("does not attach a failure tip to normal Q&A replies with no errors", async () => {
    const studio = fakeStudio();
    const out = await run(studio, [
      { calls: [{ name: "list_features" }] },
      { say: "There are no features yet." },
    ], "what is in this part?");
    expect(out.changes).toBeNull();
    expect(out.reply).toBe("There are no features yet.");
    expect(out.noChangeHint).toBeUndefined();
  });

  it("attaches a recovery tip when repeated failures roll back", async () => {
    const studio = fakeStudio();
    studio.fail.rule = (f) => (f.kind === "fillet" ? "cannot fillet" : null);
    const bad = { calls: [{ name: "add_fillet", args: { edges: ["face:none.end"], radius: 9 } }] };
    const out = await run(studio, [bad, bad, bad, bad, { say: "never reached" }]);
    expect(out.rolledBack).toMatch(/so nothing was kept/);
    expect(out.noChangeHint).toMatch(/@/);
    expect(out.noChangeHint).toMatch(/another model/i);
  });

  it("diagnoseNoChange adapts tips when mentions are unsupported", () => {
    const d = diagnoseNoChange(
      [{ id: "s1", tool: "write_code", title: "Write code", status: "error", detail: "syntax error", mutates: true }],
      { supportsMentions: false },
    );
    expect(d.summary).toContain("syntax error");
    expect(d.tip).not.toContain("@");
    expect(d.tip).toContain("another model");
  });
});
