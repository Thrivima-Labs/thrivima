/**
 * The agents' assembly tools (MCP and the in-app assistant: ai-core docEngine) against the app's own code, on one
 * document (R6-E):
 * - BOM rows (R5F-25): get_bom lists exactly the rows the BOM tab shows, library masses, purchased flags and
 *   standard names included;
 * - connectors (R5F-01/02): a mate an agent makes is re-resolved by the Assembly tab's resolver to the very frame the
 *   agent stored, and the shared snap logic agrees with the sketch-picking one (mateFrame.ts).
 */
import { initSync } from "@graphicad/wasm";
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { bomRows, createDocEngine, runTool, type AssemblySolve, type Bom as CoreBom, type BodyView, type DocHost, type Document as CoreDocument, type Op } from "@graphicad/ai-core";
import { snapOnFace } from "@graphicad/ai-core/src/connectorAttach";
import { planAssemblyInsert, resolveItem } from "@graphicad/ai-core/src/library";
import type { Document } from "../doc/types";
import { snapAgain } from "./mateFrame";
import { resolveAttach, type AttachedConnector } from "./assembly/connectorAttach";
import { buildBom, massOf, partMaterial } from "./bomData";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

type V3 = [number, number, number];
const apply = (doc: CoreDocument, op: Op): CoreDocument => {
  const r = JSON.parse(gc.doc_apply(JSON.stringify(doc), JSON.stringify(op)));
  if (r.error) throw new Error(r.error);
  return r.doc;
};
let n = 0;
const newId = (p: string) => `${p}${++n}`;
const between = (a: string | null, b: string | null) => gc.order_key_between(a ?? "", b ?? "");

/** A plate with a Ø6 bore (axis Y) at x = 20 and a circular edge round it on the +Y face. */
function plate(id: string): BodyView {
  const ring: number[] = [];
  for (let k = 0; k <= 32; k++) ring.push(20 + 3 * Math.cos((k / 32) * 2 * Math.PI), 4, 3 * Math.sin((k / 32) * 2 * Math.PI));
  return {
    id, name: id, volume: 12000, bbox: { min: [0, 0, -10], max: [40, 4, 10] },
    faces: [
      { ref: `face:${id}.bore`, type: "cylinder", area: 20, origin: [20, 2, 0], normal: [0, 1, 0], axis: { origin: [20, 0, 0], dir: [0, 1, 0] }, radius: 3 },
      { ref: `face:${id}.top`, type: "plane", area: 300, origin: [20, 4, 0], normal: [0, 1, 0] },
      { ref: `face:${id}.bottom`, type: "plane", area: 300, origin: [20, 0, 0], normal: [0, -1, 0] },
    ],
    edges: [{ ref: `edge:${id}.top|${id}.bore`, points: new Float32Array(ring) }],
    mesh: { positions: [], indices: [] },
  };
}

function hostFor(start: CoreDocument): DocHost & { working: CoreDocument } {
  const h = {
    working: start,
    doc: () => h.working,
    async apply(op: Op) {
      h.working = apply(h.working, op);
      return { ok: true as const };
    },
    async regenTab(tab: string) {
      const t = h.working.tabs[tab];
      if (t?.name === "Plate") return { bodies: [plate("p1")], features: {} };
      // Library tabs: one part, 2 cm³.
      const part = Object.keys((t?.kind as { collections?: { parts?: Record<string, unknown> } }).collections?.parts ?? {})[0] ?? "body";
      return { bodies: [{ id: part, faces: [], edges: [], volume: 2000 }], features: {} };
    },
    orderKeyBetween: between,
    newId,
    assembly: {
      solve: (asm: unknown) => JSON.parse(gc.assembly_solve(JSON.stringify(asm))) as AssemblySolve,
      animate: (asm: unknown, mate: string, value: number) => JSON.parse(gc.assembly_animate(JSON.stringify(asm), mate, value)) as AssemblySolve,
    },
    bom: { generate: (input: unknown, options: unknown) => JSON.parse(gc.bom_generate(JSON.stringify(input), JSON.stringify(options))) as CoreBom },
  };
  return h;
}

/** A plate (PLA) twice, a library STS3215 servo and four ISO 4762 M3×10 screws in one assembly. */
function robotDoc(): CoreDocument {
  let doc: CoreDocument = {
    id: "d", name: "Robot", units: "mm",
    tabs: {
      ps: { id: "ps", name: "Plate", order: "a", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { p1: { name: "Bracket", material: "PLA" } } } } },
      asm: { id: "asm", name: "Assembly", order: "b", kind: { type: "assembly", collections: {} } },
    },
  };
  const ident = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const id of ["i1", "i2"]) doc = apply(doc, { op: "set_entry", tab: "asm", collection: "instances", id, value: { id, name: "Bracket", kind: "part", source: { document: "d", tab: "ps", part: "p1" }, transform: ident, fixed: id === "i1", suppressed: false, hidden: false } });
  for (const [family, config, count] of [["servo", "STS3215", 1], ["iso4762", "M3x10", 4]] as const) {
    const plan = planAssemblyInsert({ doc, newId, between }, "asm", resolveItem(family, config).pick!, Array.from({ length: count }, () => ident));
    doc = apply(doc, { op: "batch", ops: plan.ops });
  }
  return doc;
}

describe("BOM parity (R5F-25)", () => {
  it("get_bom lists the BOM tab's rows exactly: names, types, masses, purchased", async () => {
    const h = hostFor(robotDoc());
    const tools = createDocEngine(h).tools();
    const run = (name: string, args: unknown) => runTool(h, tools.find((t) => t.name === name)!, args);
    const made = await run("create_bom", { assembly: "Assembly" });
    expect(made.ok, String(made.error)).toBe(true);
    const bomTab = (made.tab as { id: string }).id;
    const mcp = (await run("get_bom", { tab: bomTab })).rows as Record<string, unknown>[];
    // The BOM tab: volumes of each source Component's parts, mass = volume × the part's density (BomStudio.tsx).
    const doc = h.working as unknown as Document;
    const volumes: Record<string, number> = {};
    for (const t of ["ps", ...Object.keys(doc.tabs).filter((k) => doc.tabs[k].name !== "Plate" && doc.tabs[k].kind.type === "part_studio")]) {
      for (const b of (await h.regenTab(t, null))!.bodies) if (b.volume) volumes[`${t}:${b.id}`] = b.volume;
    }
    const props = ((doc.tabs[bomTab].kind as { collections?: { properties?: Record<string, Record<string, unknown>> } }).collections?.properties ?? {});
    const mass: Record<string, number> = {};
    for (const [key, vol] of Object.entries(volumes)) {
      const m = massOf(vol, null, partMaterial(doc, key, props[key]).density);
      if (m != null) mass[key] = m;
    }
    const app = buildBom(doc, bomTab, { mass });
    expect(app && !("error" in app)).toBe(true);
    const appRows = bomRows(app as unknown as CoreBom);
    expect(mcp).toEqual(appRows);
    // What R5F-25 was about: the servo's datasheet mass and purchased flag, and the screws' standard name.
    const servo = mcp.find((r) => /STS3215/.test(String(r.name)))!;
    expect(servo).toMatchObject({ purchased: true, type: "Hardware" });
    expect(Number(servo.mass)).toBeGreaterThan(0.05);
    expect(mcp.find((r) => /ISO 4762 M3×10/.test(String(r.name)))).toMatchObject({ qty: 4, purchased: true, type: "Hardware" });
    expect(mcp.find((r) => r.name === "Bracket")).toMatchObject({ qty: 2, material: "PLA", type: "Part" });
  });
});

describe("connectors round-trip with the Assembly tab's resolver (R5F-01, R5F-02)", () => {
  it("re-resolves every connector an agent's mates made to the exact frame it stored", async () => {
    let doc: CoreDocument = {
      id: "d", name: "Hinge", units: "mm",
      tabs: {
        ps: { id: "ps", name: "Plate", order: "a", kind: { type: "part_studio", variables: {}, features: {} } },
        asm: { id: "asm", name: "Assembly", order: "b", kind: { type: "assembly", collections: {} } },
      },
    };
    const h = hostFor(doc);
    const tools = createDocEngine(h).tools();
    const run = (name: string, args: unknown) => runTool(h, tools.find((t) => t.name === name)!, args);
    await run("insert_instance", { tab: "asm", part_studio: "Plate", name: "A" });
    await run("insert_instance", { tab: "asm", part_studio: "Plate", name: "B", position: [5, 30, 7], rotate: [{ axis: "x", deg: 90 }] });
    await run("insert_instance", { tab: "asm", part_studio: "Plate", name: "C", position: [80, 0, 0], rotate: [{ axis: "z", deg: 35 }] });
    // Face to face on round faces (flip recorded), on planar faces, and edge to face; then as built.
    expect((await run("add_mate", { tab: "asm", kind: "revolute", name: "R", a: { instance: "A", ref: "face:p1.bore" }, b: { instance: "B", ref: "face:p1.bore" } })).ok).toBe(true);
    expect((await run("add_mate", { tab: "asm", kind: "fastened", name: "F", a: { instance: "B", ref: "face:p1.top" }, b: { instance: "C", ref: "face:p1.bottom" } })).ok).toBe(true);
    doc = h.working;
    const asm = (doc.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> }).collections;
    const conns = Object.values(asm.connectors as Record<string, AttachedConnector>);
    expect(conns.filter((c) => c.attach?.flip)).toHaveLength(2);
    expect(conns.filter((c) => c.attach?.x)).toHaveLength(2);
    for (const c of conns) {
      const r = resolveAttach(c, plate("p1") as never);
      expect(r.state).toBe("ok");
      if (r.state !== "ok") continue;
      for (const [got, want] of [[r.frame.origin, c.origin], [r.frame.x, c.x_axis], [r.frame.z, c.z_axis]] as [V3, V3][]) {
        expect(got.every((v, k) => v === want[k] || (v === 0 && want[k] === 0)), `${c.id}: ${got} vs ${want}`).toBe(true);
      }
    }
  });

  it("snaps a stored spot as the sketch-side picker does (centre, edge midpoint, corner, circle)", () => {
    const sq: number[] = [];
    for (const [x, z] of [[0, -10], [40, -10], [40, 10], [0, 10], [0, -10]]) sq.push(x, 4, z);
    const face = plate("p1").faces[1] as never;
    const edges = [{ ref: "edge:p1.top|p1.side", points: new Float32Array([0, 4, -10, 40, 4, -10]) }, { ref: "edge:p1.top|p1.bore", points: plate("p1").edges[0].points as Float32Array }, { ref: "edge:p1.top|p1.rim", points: new Float32Array(sq) }];
    for (const [snap, edge, end] of [["center"], ["edge", "edge:p1.top|p1.side"], ["vertex", "edge:p1.top|p1.side", 1], ["circle", "edge:p1.top|p1.bore"]] as const) {
      const app = snapAgain(face, edges, snap, edge, end as 0 | 1 | undefined);
      const shared = snapOnFace(face, edges, snap, edge, end as 0 | 1 | undefined);
      expect(app, snap).not.toBeNull();
      expect(shared).toEqual(app!.frame);
    }
  });
});
