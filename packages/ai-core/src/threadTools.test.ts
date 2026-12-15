/**
 * R8-B thread tools headless through the engine on the wasm-backed host:
 * add_thread / add_hole with their representation parameters,
 * set_thread_representation per feature and per part (undoable set_entry),
 * and get_thread_info reading the kernel's per-thread report.
 */
import { describe, expect, it } from "vitest";
import { createEngine, type ToolResult } from "./engine";
import { allOk, emptyDoc, wasmHost } from "./testing/wasmHost";
import type { ThreadModelView } from "./threadTools";
import type { Document, PartStudio, RegenView } from "./types";

const psOf = (d: Document): PartStudio => {
  const t = Object.values(d.tabs)[0];
  if (t.kind.type !== "part_studio") throw new Error("not a component");
  return t.kind;
};
const idOf = (r: ToolResult) => (r.feature as { id: string }).id;

/** A shaft part and, for every thread feature, the kernel's report as the server sends it. */
function kernel(doc: Document): RegenView {
  const r = allOk(doc);
  const ps = psOf(doc);
  const override = (ps.collections?.parts?.shaft as Record<string, unknown> | undefined)?.thread_representation as ThreadModelView["representation"] | undefined;
  const threads: ThreadModelView[] = Object.values(ps.features)
    .filter((f) => f.kind === "thread")
    .map((f) => {
      const own = ((f.params.representation?.v as string | undefined) ?? "cosmetic") as ThreadModelView["representation"];
      const rep = override ?? own;
      return {
        feature: f.id, body: "shaft", face: "ex.side.c1", designation: "M6x1", owner: "thread",
        representation: rep, source: override ? "body" : "feature", feature_representation: own,
        ...(override ? { body_representation: override } : {}),
        ...(rep === "modeled"
          ? {
              geometry: { profile: "iso68", internal: false, major_mm: 6, minor_mm: 4.917, pitch_mm: 1, flank_angle_deg: 60, taper: 0, length_mm: 10, hand: "right", starts: 1, start_angle_deg: 0, runout_mm: 2, open_start: true, open_end: false, surface_diameter_mm: 6, start: [0, 0, 0], end: [0, 0, 10] },
              volume_delta_mm3: 49.8, tool_cache: "hit", result_cache: "miss", build_ms: 612,
            }
          : {}),
      } as ThreadModelView;
    });
  return {
    ...r,
    bodies: [{ id: "shaft", name: "Part 1", edges: [], volume: 565.5, bbox: { min: [-3, -3, 0], max: [3, 3, 20] }, faces: [{ ref: "face:ex.side.c1", type: "cylinder", area: 377, origin: [3, 0, 10], normal: [1, 0, 0] }] }] as RegenView["bodies"],
    thread_models: threads,
  };
}

describe("thread tools through the engine", () => {
  it("add_thread takes the representation and the modeled options", async () => {
    const host = wasmHost(emptyDoc(), { regen: kernel });
    const engine = createEngine(host);
    const t = await engine.run("add_thread", { face: ["face:ex.side.c1"], designation: "M6x1", length: 10, representation: "modeled", hand: "left", starts: 2, runout: 1.5, flip: true });
    expect(t.error).toBeUndefined();
    const f = psOf(host.working).features[idOf(t)];
    expect(f.params).toMatchObject({
      representation: { t: "choice", v: "modeled" },
      hand: { t: "choice", v: "left" },
      starts: { t: "expr", v: "2" },
      runout: { t: "expr", v: "1.5 mm" },
      flip: { t: "bool", v: true },
    });
    // The catalogue says what the levels are; a wrong one names them.
    const bad = await engine.run("add_thread", { face: ["face:ex.side.c1"], designation: "M6x1", representation: "full-ish" });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/cosmetic/);
    const cat = await engine.run("get_feature_catalog", { kind: "thread" });
    expect(JSON.stringify(cat)).toMatch(/modeled/);
  });

  it("set_thread_representation per feature, per part, and inherit; get_thread_info says why", async () => {
    const host = wasmHost(emptyDoc(), { regen: kernel });
    const engine = createEngine(host);
    const t = await engine.run("add_thread", { face: ["face:ex.side.c1"], designation: "M6x1", length: 10 });
    const id = idOf(t);
    const info0 = await engine.run("get_thread_info", {});
    expect(info0.ok).toBe(true);
    expect((info0.threads as { representation: string }[])[0].representation).toBe("cosmetic");

    const feat = await engine.run("set_thread_representation", { feature: id, level: "modeled" });
    expect(feat.error).toBeUndefined();
    expect(psOf(host.working).features[id].params.representation).toEqual({ t: "choice", v: "modeled" });
    const row = (feat.threads as Record<string, unknown>[])[0];
    expect(row).toMatchObject({ representation: "modeled", why: "the feature's own setting", volume_delta_mm3: 49.8, cache: { tool: "hit", result: "miss" } });
    expect((row.geometry as Record<string, unknown>).minor_mm).toBe(4.917);

    // The part's override wins, keeps the part's other properties, and undoes as one set_entry.
    await engine.run("set_part", { part: "body:shaft", name: "Stud", material: "Steel" }).catch(() => undefined);
    const part = await engine.run("set_thread_representation", { part: "body:shaft", level: "simplified" });
    expect(part.error).toBeUndefined();
    const op = host.ops.at(-1)!;
    expect(op).toMatchObject({ op: "set_entry", collection: "parts", id: "shaft" });
    expect((op as { value: Record<string, unknown> }).value.thread_representation).toBe("simplified");
    const info = await engine.run("get_thread_info", { part: "shaft" });
    expect((info.threads as Record<string, unknown>[])[0]).toMatchObject({ representation: "simplified", why: "the part's setting (simplified) overrides the feature's (modeled)", part_representation: "simplified" });
    const clear = await engine.run("set_thread_representation", { part: "shaft", level: "inherit" });
    expect(clear.error).toBeUndefined();
    const parts = psOf(host.working).collections?.parts as Record<string, Record<string, unknown>> | undefined;
    expect(parts?.shaft?.thread_representation).toBeUndefined();
    expect((clear.threads as Record<string, unknown>[])[0]).toMatchObject({ representation: "modeled", why: "the feature's own setting" });
  });

  it("names the cause and the fix", async () => {
    const host = wasmHost(emptyDoc(), { regen: kernel });
    const engine = createEngine(host);
    const both = await engine.run("set_thread_representation", { level: "modeled" });
    expect(both.error).toMatch(/feature .* or part/);
    const t = await engine.run("add_thread", { face: ["face:ex.side.c1"], designation: "M6x1" });
    const inherit = await engine.run("set_thread_representation", { feature: idOf(t), level: "inherit" });
    expect(inherit.error).toMatch(/inherit clears a part's override/);
    const nopart = await engine.run("set_thread_representation", { part: "Gear", level: "modeled" });
    expect(nopart.error).toMatch(/No part "Gear"; parts: Part 1 \(body:shaft\)/);
    const notThread = await engine.run("set_thread_representation", { feature: "Nope", level: "modeled" });
    expect(notThread.ok).toBe(false);
  });

  it("a tapped hole's thread_representation, and a clearance hole is refused with the fix", async () => {
    const host = wasmHost(emptyDoc(), { regen: allOk });
    const engine = createEngine(host);
    const sk = await engine.run("create_sketch", { plane: "plane:top", entities: [{ type: "point", id: "p", at: [10, 10] }] });
    expect(sk.ok).toBe(true);
    const skId = (sk.sketch as { id: string }).id;
    const tapped = await engine.run("add_hole", { points: [`spoint:${skId}:p`], type: "tapped", size: "M6", thread_representation: "modeled" });
    expect(tapped.error).toBeUndefined();
    expect(psOf(host.working).features[idOf(tapped)].params.thread_representation).toEqual({ t: "choice", v: "modeled" });
    const back = await engine.run("set_thread_representation", { feature: idOf(tapped), level: "cosmetic" });
    expect(back.error).toBeUndefined();
    expect(psOf(host.working).features[idOf(tapped)].params.thread_representation).toEqual({ t: "choice", v: "cosmetic" });
    const clear = await engine.run("add_hole", { points: [`spoint:${skId}:p`], type: "clearance", size: "M6" });
    const r = await engine.run("set_thread_representation", { feature: idOf(clear), level: "modeled" });
    expect(r.error).toMatch(/only a tapped hole has a thread/);
    // Without a kernel there is nothing to report, and the reason says so.
    const none = wasmHost(emptyDoc());
    const e2 = createEngine(none);
    expect((await e2.run("get_thread_info", {})).ok).toBe(false);
  });
});
