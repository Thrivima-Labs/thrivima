/**
 * The everyday recipes in the real kernel: each worked answer the model is shown (everyday.ts), and a few more made
 * the way its rules say, sent as tool calls through the real agent loop and rebuilt by a server's guest geometry.
 * The solid that comes out is measured with rays, so "a holder, 8 cm wide, open at the top" is checked on the thing
 * itself. Skipped unless a server is given; it calls no model.
 *
 *   GC_KERNEL_SERVER=http://127.0.0.1:5660 GC_KERNEL_OUT=C:/tmp/proof npx vitest run src/ai/agent/everydayKernel.test.ts
 *
 * GC_KERNEL_PER_MINUTE slows it down on a server others are using. GC_KERNEL_OUT also gets a picture of each from three sides, and results.json: look at them. A recipe can pass every
 * number here and still not look like the thing it is called.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodePng, renderView, type RenderMesh } from "@graphicad/ai-core/src/viewRender";
import { guestRegen } from "../../partstudio/guestRegen";
import type { RegenBody, RegenProvider } from "../../partstudio/regen";
import { EVERYDAY_TOOLS, WORKED, type WorkedAnswer } from "./everyday";
import { fakeStudio, loadWasm } from "./fakeStudio";
import { runAgent } from "./loop";
import { scriptedModel, type ScriptTurn } from "./scripted";

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const SERVER = env.GC_KERNEL_SERVER;
const OUT = env.GC_KERNEL_OUT;
const [FS, ZLIB]: string[] = ["node:fs", "node:zlib"];

type V = [number, number, number];
type Calls = WorkedAnswer["calls"];

/** Where a ray crosses a body's surface, as distances from `o`, nearest first; a shared edge counts once. */
function hits(b: RegenBody, o: V, d: V): number[] {
  const { positions: p, indices: ix } = b;
  const at = (i: number): V => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  const sub = (a: V, c: V): V => [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
  const cross = (a: V, c: V): V => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
  const dot = (a: V, c: V) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
  const out: number[] = [];
  for (let i = 0; i < ix.length; i += 3) {
    const a = at(ix[i]), e1 = sub(at(ix[i + 1]), a), e2 = sub(at(ix[i + 2]), a);
    const h = cross(d, e2), det = dot(e1, h);
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(o, a), u = dot(s, h) / det, q = cross(s, e1), v = dot(d, q) / det, t = dot(e2, q) / det;
    if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9 && t > 1e-9) out.push(t);
  }
  return out.sort((x, y) => x - y).filter((t, i, all) => !i || t - all[i - 1] > 1e-4);
}
/** The material a ray meets: [where it goes in, how thick it is there] for each wall. */
const walls = (b: RegenBody, o: V, d: V) => {
  const h = hits(b, o, d);
  return h.flatMap((t, i) => (i % 2 ? [] : [[t, (h[i + 1] ?? NaN) - t] as [number, number]]));
};
function size(bs: readonly RegenBody[]): { min: V; max: V; size: V } {
  const min: V = [Infinity, Infinity, Infinity], max: V = [-Infinity, -Infinity, -Infinity];
  for (const b of bs) for (let i = 0; i < b.positions.length; i++) (min[i % 3] = Math.min(min[i % 3], b.positions[i])), (max[i % 3] = Math.max(max[i % 3], b.positions[i]));
  return { min, max, size: [0, 1, 2].map((k) => Math.round((max[k] - min[k]) * 100) / 100) as V };
}
const near = (got: number, want: number, tol = 0.06) => expect(Math.abs(got - want), `${got} should be ${want}`).toBeLessThanOrEqual(tol);
const DOWN: V = [0, 0, -1], BACK: V = [0, 1, 0], RIGHT: V = [1, 0, 0];

interface Proof {
  file: string;
  calls: Calls;
  /** Parts it is made of. */
  solids: number;
  /** Overall size, mm. */
  size: V;
  check(parts: RegenBody[]): void;
}
const recipe = (ask: RegExp) => WORKED.find((w) => ask.test(w.ask))!.calls;

const PROOFS: Proof[] = [
  {
    file: "phone-stand",
    calls: recipe(/phone stand/i),
    solids: 1,
    size: [75, 80, 91.9],
    check([b]) {
      const at = (z: number) => walls(b, [0, -200, z], BACK).map(([t, w]) => [t - 200, w]);
      // The rest leans 15° back: how far its front face moves between two heights.
      const front = (z: number) => at(z).at(-1)![0];
      near((Math.atan2(front(80) - front(30), 50) * 180) / Math.PI, 15, 0.3);
      // It is 5 mm thick, and a lip stands in front of it with room for a phone in its case.
      near(at(50)[0][1] * Math.cos(Math.PI / 12), 5, 0.1);
      const beside = walls(b, [20, -200, 12], BACK);
      expect(beside).toHaveLength(2);
      expect(beside[1][0] - (beside[0][0] + beside[0][1])).toBeGreaterThanOrEqual(12);
      // The cable goes through the middle of the lip, and nowhere else.
      expect(at(12)).toHaveLength(1);
    },
  },
  {
    file: "pen-holder",
    calls: recipe(/pen holder/i),
    solids: 1,
    size: [80, 80, 100],
    check([b]) {
      // Open at the top: straight down the middle the first thing met is the floor.
      const floor = walls(b, [0, 0, 300], DOWN);
      expect(floor).toHaveLength(1);
      near(300 - floor[0][0], 3);
      near(floor[0][1], 3);
      const across = walls(b, [-100, 0.1, 50], RIGHT);
      expect(across).toHaveLength(2);
      for (const [, w] of across) near(w, 3);
    },
  },
  {
    file: "key-ring-tag",
    calls: recipe(/key ring tag/i),
    solids: 1,
    size: [60, 26, 4],
    check([b]) {
      expect(hits(b, [-23, 0, 50], DOWN)).toHaveLength(0);
      // Raised letters: more than a plain tag of this outline.
      const plain = (60 * 26 - (4 - Math.PI) * 36 - Math.PI * 6.25) * 3;
      expect(b.mass!.volume - plain).toBeGreaterThan(60);
    },
  },
  {
    file: "coat-hook",
    calls: recipe(/coat hook/i),
    solids: 1,
    size: [22, 38, 80],
    check([b]) {
      // Both screw holes go right through the plate, clear of the arm.
      for (const z of [42, 70]) expect(hits(b, [0, -200, z], BACK), `hole at ${z}`).toHaveLength(0);
      near(walls(b, [6, -200, 56], BACK)[0][1], 6);
      // A tip to keep the coat on: two walls at tip height, with the coat's room between them.
      const [tip, plate] = walls(b, [0, -200, 26], BACK);
      expect(plate[0] - (tip[0] + tip[1])).toBeGreaterThanOrEqual(20);
    },
  },
  {
    file: "box-with-lid",
    calls: recipe(/box with a lid/i),
    solids: 2,
    size: [215, 70, 40],
    check([box, lid]) {
      const floor = walls(box, [0, 0, 300], DOWN);
      expect(floor).toHaveLength(1);
      near(floor[0][1], 2.4);
      const side = walls(box, [-100, 0, 20], RIGHT);
      expect(side).toHaveLength(2);
      for (const [, w] of side) near(w, 2.4);
      // The lid's lip goes inside the box with 0.3 mm to spare on each side.
      const lip = walls(lid, [0, 0, 4.5], RIGHT);
      const inside = side[1][0] - (side[0][0] + side[0][1]);
      near((inside - (lip.at(-1)![0] + lip.at(-1)![1] - lip[0][0])) / 2, 0.3);
    },
  },
  {
    file: "vase",
    calls: recipe(/vase/i),
    solids: 1,
    // The curve swells a little past its widest point, 45 from the middle.
    size: [91.67, 91.67, 165],
    check([b]) {
      const floor = walls(b, [0.1, 0.1, 300], DOWN);
      expect(floor).toHaveLength(1);
      near(floor[0][1], 4);
      // Round the belly and at the neck: two walls, thick enough to print and no thicker than they need be.
      for (const z of [45, 95, 135, 155]) {
        const across = walls(b, [-100, 0.1, z], RIGHT);
        expect(across, `at ${z}`).toHaveLength(2);
        for (const [, w] of across) expect(w > 2.4 && w < 4, `${w} at ${z}`).toBe(true);
      }
    },
  },
  // Not shown to the model: made the way its rules say.
  {
    file: "tray",
    calls: [
      { name: "create_sketch", args: { plane: "plane:top", name: "Tray outline", entities: [{ type: "rounded_rectangle", id: "t", center: [0, 0], width: 180, height: 110, radius: 14, fixed: true }] } },
      { name: "add_extrude", args: { name: "Tray", profiles: ["region:Tray outline"], depth: 22 } },
      { name: "add_shell", args: { name: "Tray inside", faces: ["face:Tray.end"], thickness: 3 } },
    ],
    solids: 1,
    size: [180, 110, 22],
    check([b]) {
      const floor = walls(b, [0, 0, 300], DOWN);
      expect(floor).toHaveLength(1);
      near(floor[0][1], 3);
      for (const [, w] of walls(b, [-300, 0, 12], RIGHT)) near(w, 3);
    },
  },
  {
    file: "cable-clip",
    calls: [
      { name: "create_sketch", args: { plane: "plane:front", name: "Clip side", entities: [{ type: "rectangle", id: "base", center: [0, 1.5], width: 28, height: 3, fixed: true }, { type: "circle", id: "out", center: [0, 7], diameter: 12, fixed: true }, { type: "circle", id: "in", center: [0, 7], diameter: 6, fixed: true }] } },
      { name: "add_extrude", args: { name: "Cable clip", profiles: ["region:Clip side"], end: "symmetric", depth: 14 } },
      { name: "create_sketch", args: { plane: "plane:front", name: "Mouth", entities: [{ type: "rectangle", id: "m", center: [0, 12], width: 4.2, height: 6, fixed: true }] } },
      { name: "add_extrude", args: { name: "Clip mouth", profiles: ["region:Mouth"], operation: "remove", end: "through_all_both" } },
    ],
    solids: 1,
    // The mouth takes the top off the ring: 7 + √(6² − 2.1²).
    size: [28, 14, 12.62],
    check([b]) {
      // The cable's room is open from above through a mouth narrower than it.
      const drop = walls(b, [0, 0, 50], DOWN);
      expect(drop).toHaveLength(1);
      expect(50 - drop[0][0]).toBeLessThan(4.1);
      const side = walls(b, [-50, 0, 7], RIGHT);
      expect(side).toHaveLength(2);
      near(side[0][1], 3);
      near(side[1][0] - (side[0][0] + side[0][1]), 6);
    },
  },
];

function paced(p: RegenProvider): RegenProvider {
  // The guest endpoint allows 40 rebuilds a minute per address, shared with anyone else testing from this one.
  const most = Number(env.GC_KERNEL_PER_MINUTE) || 34;
  const times: number[] = [];
  return {
    ...p,
    regen: async (...a: Parameters<RegenProvider["regen"]>) => {
      while (times.length >= most) {
        const wait = 61_000 - (Date.now() - times[0]);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        times.shift();
      }
      times.push(Date.now());
      return p.regen(...a);
    },
  };
}

describe.skipIf(!SERVER)("the everyday recipes in the real kernel", () => {
  const results: Record<string, unknown>[] = [];
  const realFetch = globalThis.fetch;
  const kernel = paced(guestRegen());
  beforeAll(async () => {
    await loadWasm();
    globalThis.fetch = ((u: RequestInfo | URL, i?: RequestInit) => realFetch(typeof u === "string" && u.startsWith("/") ? `${SERVER}${u}` : u, i)) as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    if (OUT) ((await import(/* @vite-ignore */ FS)) as { writeFileSync(p: string, d: string): void }).writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 1));
  });

  const picture = async (file: string, parts: readonly RegenBody[]) => {
    if (!OUT) return;
    const fs = (await import(/* @vite-ignore */ FS)) as { writeFileSync(p: string, d: Uint8Array): void; mkdirSync(p: string, o: object): void };
    const zlib = (await import(/* @vite-ignore */ ZLIB)) as { deflateSync(b: Uint8Array): Uint8Array };
    fs.mkdirSync(OUT, { recursive: true });
    const meshes: RenderMesh[] = parts.map((b) => ({ positions: b.positions, indices: b.indices, normals: b.normals }));
    for (const view of ["iso", "right", "front"] as const) {
      const r = renderView(meshes, { width: 640, height: 640, view, quality: "standard", perspective: view === "iso" });
      fs.writeFileSync(`${OUT}/${file}-${view}.png`, encodePng(r.rgba, r.width, r.height, (raw) => zlib.deflateSync(raw)));
    }
  };

  for (const p of PROOFS) {
    it(p.file, async () => {
      const studio = fakeStudio({ regen: kernel });
      const turns: ScriptTurn[] = [{ calls: p.calls }, { say: "It is ready." }];
      const out = await runAgent({ host: studio.host, model: scriptedModel(turns), history: [], prompt: p.file.replace(/-/g, " "), plain: true });
      await studio.host.waitIdle();
      const r = studio.host.snapshot().result!;
      const parts = r.bodies.filter((b) => b.kind === "solid");
      const box = size(parts);
      const statuses = Object.fromEntries(studio.features().map((f) => [f.name, r.features[f.id]?.status]));
      results.push({ recipe: p.file, steps: out.steps.map((s) => [s.tool, s.status, s.status === "ok" ? "" : s.detail]), statuses, solids: parts.length, size_mm: box.size, volume_cm3: Math.round(parts.reduce((n, b) => n + (b.mass?.volume ?? 0), 0) / 10) / 100 });
      await picture(p.file, parts);
      expect(out.steps.map((s) => [s.tool, s.status, s.status === "ok" ? "" : s.detail])).toEqual(p.calls.map((c) => [c.name, "ok", ""]));
      for (const [name, status] of Object.entries(statuses)) expect(status, name).toBe("ok");
      expect(parts).toHaveLength(p.solids);
      p.size.forEach((want, k) => near(box.size[k], want, 0.1));
      near(box.min[2], 0, 0.01);
      p.check(parts);
    }, 400_000);
  }

  /** One request on a design, in one answer; the parts after it. */
  const ask = async (studio: ReturnType<typeof fakeStudio>, prompt: string, turns: ScriptTurn[]) => {
    const out = await runAgent({ host: studio.host, model: scriptedModel([...turns, { say: "Done." }]), history: [], prompt, plain: true });
    await studio.host.waitIdle();
    const r = studio.host.snapshot().result!;
    expect(out.steps.filter((s) => s.status !== "ok").map((s) => [s.tool, s.detail])).toEqual([]);
    expect(Object.entries(r.features).filter(([, f]) => f.status !== "ok")).toEqual([]);
    return { out, parts: r.bodies.filter((b) => b.kind === "solid") };
  };
  const made = async (which: RegExp) => {
    const studio = fakeStudio({ regen: kernel });
    await ask(studio, "make it", [{ calls: recipe(which) }]);
    return studio;
  };

  it("the changes people tap next: taller, bigger, softer corners", async () => {
    const holder = await made(/pen holder/i);
    const tall = await ask(holder, "Make it taller", [{ calls: [{ name: "edit_feature", args: { feature: "Pen holder", params: { depth: 125 } } }] }]);
    near(size(tall.parts).size[2], 125, 0.1);
    expect(walls(tall.parts[0], [0, 0, 300], DOWN)).toHaveLength(1);
    const wide = await ask(holder, "Make it bigger", [{ calls: [{ name: "edit_sketch", args: { sketch: "Holder outline", set_dimensions: [{ name: "c.diameter", value: 100 }] } }] }]);
    near(size(wide.parts).size[0], 100, 0.1);
    near(walls(wide.parts[0], [-100, 0.1, 50], RIGHT)[0][1], 3);
    const soft = await ask(holder, "Make the corners soft and round", [{ calls: [{ name: "add_fillet", args: { edges: ["face:Pen holder.end", "face:Pen holder.start"], radius: 1.2, skip_failing: true } }] }]);
    expect(soft.parts[0].mass!.volume).toBeLessThan(wide.parts[0].mass!.volume - 100);
    await picture("holder-after-changes", soft.parts);

    // A box and its lid grow together, and still fit.
    const box = await made(/box with a lid/i);
    const grown = await ask(box, "Make it bigger", [{ calls: [["Box outline", "b", 130], ["Lid outline", "l", 130], ["Lip outline", "i", 124.6]].map(([sketch, id, w]) => ({ name: "edit_sketch", args: { sketch, set_dimensions: [{ name: `${id}.width`, value: w }] } })) }]);
    expect(grown.parts).toHaveLength(2);
    near(size([grown.parts[0]]).size[0], 130, 0.1);
  }, 400_000);

  it("all 22 everyday tools, each with only the fields it is shown", async () => {
    const studio = fakeStudio({ regen: kernel });
    const sketch = (name: string, plane: string, entities: Record<string, unknown>[]) => ({ name: "create_sketch", args: { name, plane, entities: entities.map((e) => ({ ...e, fixed: true })) } });
    const top = "face:Plate.end";
    const turns: ScriptTurn[] = [
      { calls: [
        sketch("Plate outline", "plane:top", [{ type: "rounded_rectangle", id: "p", center: [0, 0], width: 120, height: 80, radius: 8 }]),
        { name: "add_extrude", args: { name: "Plate", profiles: ["region:Plate outline"], depth: 8 } },
        sketch("Peg outline", top, [{ type: "circle", id: "c", center: [-40, -20], diameter: 8 }]),
        { name: "add_extrude", args: { name: "Peg", profiles: ["region:Peg outline"], operation: "add", depth: 10 } },
        { name: "add_linear_pattern", args: { name: "Pegs", targets: ["feature:Peg"], direction: ["axis:x"], count: 3, spacing: 20 } },
        { name: "add_mirror", args: { name: "More pegs", targets: ["feature:Peg"], plane: ["plane:front"] } },
        { name: "create_hole", args: { face: top, x_mm: 45, y_mm: 0, diameter_mm: 5 } },
        sketch("Small hole", "plane:top", [{ type: "circle", id: "s", center: [52, 28], diameter: 4 }]),
        { name: "add_extrude", args: { name: "Corner hole", profiles: ["region:Small hole"], operation: "remove", end: "through_all_both" } },
        { name: "add_circular_pattern", args: { name: "Corner holes", targets: ["feature:Corner hole"], axis: ["axis:z"], count: 2, angle: 360 } },
        { name: "add_emboss", args: { name: "Name", source: "text", text: "OM", size: 10, face: top, plane: "plane:top", x: 20, y: -10, depth: 1 } },
        sketch("Knob half", "plane:front", [{ type: "polyline", id: "k", points: [[0, 40], [10, 40], [14, 50], [8, 60], [0, 60]] }]),
        { name: "add_revolve", args: { name: "Knob", profiles: ["region:Knob half"], axis: ["axis:z"], end: "full" } },
        { name: "add_transform", args: { name: "Lower the knob", bodies: ["body:Knob"], dz: -33 } },
        { name: "add_boolean", args: { name: "Join", operation: "union", targets: ["body:Plate", "body:Knob"] } },
        sketch("Cup outline", "plane:top", [{ type: "circle", id: "u", center: [110, 0], diameter: 40 }]),
        { name: "add_extrude", args: { name: "Cup", profiles: ["region:Cup outline"], depth: 30 } },
        { name: "add_shell", args: { name: "Cup inside", faces: ["face:Cup.end"], thickness: 2.4 } },
        { name: "add_chamfer", args: { name: "Cup foot", edges: ["face:Cup.start"], distance: 1 } },
        { name: "add_fillet", args: { name: "Plate foot", edges: ["face:Plate.start"], radius: 1 } },
        { name: "set_part", args: { part: "body:Cup", name: "Cup", color: "orange" } },
      ] },
      { calls: [
        { name: "list_features", args: { kind: "extrude" } },
        { name: "get_feature", args: { feature: "Plate outline" } },
        { name: "find_faces", args: { feature: "Plate", facing: "top" } },
        { name: "find_edges", args: { face: top, shape: "line" } },
        { name: "measure", args: { a: "face:Cup.start", b: "face:Cup.end" } },
        { name: "edit_feature", args: { feature: "Cup", params: { depth: 36 } } },
        { name: "edit_sketch", args: { sketch: "Cup outline", set_dimensions: [{ name: "u.diameter", value: 44 }] } },
        { name: "delete_feature", args: { features: ["Name"] } },
      ] },
    ];
    const used = new Set(turns.flatMap((t) => t.calls!.map((c) => c.name)));
    expect([...EVERYDAY_TOOLS].filter((t) => !used.has(t))).toEqual([]);
    const { parts } = await ask(studio, "make a peg board and a cup, and delete the name", turns);
    expect(parts).toHaveLength(2);
    const cup = parts.find((b) => size([b]).min[0] > 80)!;
    expect(size([cup]).size[2]).toBeCloseTo(36, 1);
    near(size([cup]).size[0], 44, 0.1);
    const board = parts.find((b) => b !== cup)!;
    // Six pegs stand 10 mm above the plate; both corner holes and the drilled one go through it.
    for (const x of [-40, -20, 0]) expect(walls(board, [x, -20, 100], DOWN)[0][0], `peg at ${x}`).toBeCloseTo(82, 1);
    expect(walls(board, [-40, 20, 100], DOWN)[0][0]).toBeCloseTo(82, 1);
    for (const at of [[45, 0], [52, 28], [-52, -28]]) expect(hits(board, [at[0], at[1], 100], DOWN), String(at)).toHaveLength(0);
    await picture("all-tools", parts);
  }, 400_000);
});
