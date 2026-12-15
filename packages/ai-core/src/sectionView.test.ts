/**
 * Section views as stored (one set_entry each, applied by the real gc-core
 * through wasm) and the MCP tools' rules: validation, dry run, status, and
 * the plane they resolve to.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool } from "./engine";
import {
  ACTIVE_SECTION, DEFAULT_SECTION, SECTION_COLLECTION, activeSection, namedSections, parseSection, sectionPlane, type SectionSettings,
  clipToSection,
} from "./sectionView";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { Document, Op, RegenView } from "./types";

const cut = (s: SectionSettings, p: [number, number, number]) => {
  const pl = sectionPlane(s);
  return pl.normal[0] * p[0] + pl.normal[1] * p[1] + pl.normal[2] * p[2] > pl.constant + 1e-9;
};

describe("sectionPlane", () => {
  it("removes the half the source normal points into, moved by the offset", () => {
    const s = { ...DEFAULT_SECTION, source: { kind: "axis", axis: "x" } as const, offset: 10 };
    expect(sectionPlane(s)).toMatchObject({ normal: [1, 0, 0], constant: 10, at: [10, 0, 0] });
    expect(cut(s, [11, 0, 0])).toBe(true);
    expect(cut(s, [9, 50, -50])).toBe(false);
  });

  it("keep_other keeps the other half without moving the plane", () => {
    const s = { ...DEFAULT_SECTION, offset: 10, keep_other: true };
    expect(sectionPlane(s)).toMatchObject({ normal: [-1, 0, 0], constant: -10, at: [10, 0, 0] });
    expect(cut(s, [11, 0, 0])).toBe(false);
    expect(cut(s, [9, 0, 0])).toBe(true);
  });

  it("flip turns the plane round: the offset goes the other way and the other half is cut", () => {
    const s = { ...DEFAULT_SECTION, source: { kind: "axis", axis: "z" } as const, offset: 5, flip: true };
    expect(sectionPlane(s)).toMatchObject({ normal: [0, 0, -1], constant: 5, at: [0, 0, -5] });
    expect(cut(s, [0, 0, -6])).toBe(true);
    expect(cut(s, [0, 0, 0])).toBe(false);
    // At offset 0 flip and keep_other cut the same half.
    const a = sectionPlane({ ...DEFAULT_SECTION, flip: true });
    const b = sectionPlane({ ...DEFAULT_SECTION, keep_other: true });
    expect(a.normal).toEqual(b.normal);
    expect(a.constant).toBeCloseTo(b.constant);
  });

  it("a typed normal is made unit and goes through its origin", () => {
    const s = parseSection({ source: { kind: "normal", normal: [0, 3, 4], origin: [0, 10, 0] }, offset: 0 });
    const p = sectionPlane(s);
    expect(p.normal[1]).toBeCloseTo(0.6);
    expect(p.normal[2]).toBeCloseTo(0.8);
    expect(p.constant).toBeCloseTo(6);
  });
});

describe("parseSection", () => {
  it("fills what is missing or malformed with defaults", () => {
    expect(parseSection(null)).toEqual(DEFAULT_SECTION);
    const s = parseSection({ source: { kind: "normal", normal: [0, 0, 0] }, offset: "x", cap: { opacity: 7, color: [2, -1, 0.5] }, ghost: { on: true, opacity: 0.9 }, scope: { kind: "bodies", bodies: [] } });
    expect(s.source).toEqual(DEFAULT_SECTION.source);
    expect(s.offset).toBe(0);
    expect(s.cap.opacity).toBe(1);
    expect(s.cap.color).toEqual([1, 0, 0.5]);
    expect(s.ghost).toEqual({ on: true, opacity: 0.2 });
    expect(s.scope).toEqual({ kind: "all" });
  });
});

// ------------------------------------------------------------------ tools

function testDoc(): Document {
  return {
    id: "d1", name: "Doc", units: "mm",
    tabs: {
      ps1: { id: "ps1", name: "Block", order: "a", kind: { type: "part_studio", variables: {}, features: {} } },
      as1: { id: "as1", name: "Arm", order: "b", kind: { type: "assembly", collections: { instances: { i1: { id: "i1", name: "Block <1>" } } } } },
    },
  };
}

function host() {
  let n = 0;
  const h: DocHost & { working: Document; ops: Op[]; labels: string[] } = {
    working: testDoc(), ops: [], labels: [],
    doc: () => h.working,
    async apply(op, change) {
      try {
        h.working = docApply(h.working, op);
      } catch (e) {
        return { ok: false, error: String(e) };
      }
      h.ops.push(op);
      h.labels.push(change.label);
      return { ok: true };
    },
    async regenTab(): Promise<RegenView> {
      return {
        features: {},
        bodies: [{ id: "b1", name: "Block", edges: [], faces: [
          { ref: "face:b1.top", type: "plane", origin: [50, 30, 20], normal: [0, 0, 1] },
          { ref: "face:b1.hole", type: "cylinder", origin: [10, 10, 0] },
        ] }],
      };
    },
    orderKeyBetween: () => "m",
    newId: (p) => `${p}_${++n}`,
  };
  const tools = createDocEngine(h).tools();
  const run = (name: string, args: Record<string, unknown>) => runTool(h, tools.find((t) => t.name === name)!, args);
  return { h, run };
}

beforeAll(() => loadWasm());

describe("section tools", () => {
  it("create_section_view saves one op, and dry_run saves none", async () => {
    const { h, run } = host();
    const dry = await run("create_section_view", { tab: "Block", axis: "y", offset: 12, dry_run: true });
    expect(dry).toMatchObject({ ok: true, status: "dry_run", section: { on: true, offset: 12, plane: { removes_along: [0, 1, 0], constant: 12 } } });
    expect(h.ops).toHaveLength(0);
    const r = await run("create_section_view", { tab: "Block", axis: "y", offset: 12, hatch: true, name: "Mid" });
    expect(r).toMatchObject({ ok: true, status: "applied", named: { name: "Mid" } });
    expect(h.ops).toHaveLength(1);
    const tab = h.working.tabs.ps1;
    expect(activeSection(tab)).toMatchObject({ on: true, offset: 12, cap: { hatch: true } });
    expect(namedSections(tab).map((s) => s.name)).toEqual(["Mid"]);
    // Saved under the tab's own collection, as the app reads it.
    expect(Object.keys((tab.kind as { collections: Record<string, unknown> }).collections[SECTION_COLLECTION] as object).sort()).toEqual([ACTIVE_SECTION, "section_1"]);
  });

  it("set_section_plane changes only what is given, turns off and on, and applies a named view", async () => {
    const { h, run } = host();
    expect((await run("set_section_plane", { tab: "Block", offset: 3 })).error).toMatch(/no section view yet/);
    await run("create_section_view", { tab: "Block", axis: "z", offset: 4, name: "Low" });
    await run("set_section_plane", { tab: "Block", flip: true, offset: 9 });
    expect(activeSection(h.working.tabs.ps1)).toMatchObject({ source: { axis: "z" }, offset: 9, flip: true, on: true });
    expect((await run("set_section_plane", { tab: "Block", on: false })).summary).toBe("Section view off");
    expect(activeSection(h.working.tabs.ps1)?.on).toBe(false);
    await run("set_section_plane", { tab: "Block", apply_named: "low" });
    expect(activeSection(h.working.tabs.ps1)).toMatchObject({ offset: 4, flip: false, on: true });
  });

  it("validates its arguments and changes nothing when they are wrong", async () => {
    const { h, run } = host();
    const bad = [
      { axis: "w" },
      { axis: "x", normal: [0, 0, 1] },
      { normal: [0, 0, 0] },
      { origin: [1, 2, 3] },
      { offset: 1e9 },
      { cap_opacity: 2 },
      { ghost_opacity: 0.5 },
      { cap_color: [0, 2, 0] },
      { face: "face:b1.hole" },
    ];
    for (const a of bad) {
      const r = await run("create_section_view", { tab: "Block", ...a });
      expect(r.ok, JSON.stringify(a)).toBe(false);
    }
    expect((await run("create_section_view", { tab: "Arm", scope: ["i9"] })).error).toMatch(/No instance i9/);
    expect(h.ops).toHaveLength(0);
  });

  it("captures a flat face's plane and scopes an assembly by instance", async () => {
    const { h, run } = host();
    const r = await run("create_section_view", { tab: "Block", face: "face:b1.top", offset: -5 });
    expect(r).toMatchObject({ ok: true, section: { source: { kind: "face", ref: "face:b1.top", body: "b1" }, plane: { removes_along: [0, 0, 1], constant: 15 } } });
    const a = await run("create_section_view", { tab: "Arm", axis: "x", scope: ["i1"], ghost: true });
    expect(a).toMatchObject({ ok: true, section: { scope: { kind: "bodies", bodies: ["i1"] }, ghost: { on: true } } });
    expect(h.ops).toHaveLength(2);
  });

  it("read_section_state and list_tabs report it", async () => {
    const { run } = host();
    expect(await run("read_section_state", { tab: "Block" })).toMatchObject({ ok: true, on: false, active: null, named: [] });
    await run("create_section_view", { tab: "Block", axis: "x", offset: 2 });
    expect(await run("read_section_state", { tab: "Block" })).toMatchObject({ ok: true, on: true, active: { plane: { removes_along: [1, 0, 0], constant: 2 } } });
    const tabs = (await run("list_tabs", {})).tabs as { name: string; section?: unknown }[];
    expect(tabs.find((t) => t.name === "Block")?.section).toMatchObject({ on: true, removes_along: [1, 0, 0], constant: 2, scope: "all" });
    expect(tabs.find((t) => t.name === "Arm")?.section).toBeUndefined();
  });

  it("is undone by the op's inverse", async () => {
    const { h, run } = host();
    await run("create_section_view", { tab: "Block", axis: "x" });
    const op = h.ops[0] as Extract<Op, { op: "set_entry" }>;
    const undone = docApply(h.working, { ...op, value: null });
    expect(JSON.stringify(activeSection(undone.tabs.ps1))).toBe("null");
  });
});

describe("clipToSection: pictures drawn without the app's clipping", () => {
  // One triangle across the plane x = 1 (x > 1 is removed), one wholly kept, one wholly removed.
  const mesh = {
    positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, -1, 0, 0, -1, 1, 0, -2, 0, 0, 3, 0, 0, 4, 0, 0, 3, 1, 0]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]),
    normals: new Float32Array(Array.from({ length: 9 }, () => [0, 0, 1]).flat()),
  };
  const plane = { normal: [1, 0, 0] as [number, number, number], constant: 1 };

  it("drops the removed half, trims what the plane crosses at the plane, and keeps the rest as it was", () => {
    const out = clipToSection(mesh, plane);
    const P = out.positions;
    for (let i = 0; i < P.length; i += 3) expect(P[i]).toBeLessThanOrEqual(1 + 1e-6);
    // The crossed triangle becomes a quad (two triangles), the kept one stays: three triangles.
    expect(out.indices.length).toBe(9);
    // Its area left of x = 1: the triangle (0,0)-(2,0)-(0,2) minus the corner beyond x = 1 (area 0.5 of 2).
    let area = 0;
    for (let t = 0; t < out.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => out.indices[t + k] * 3);
      area += Math.abs((P[b] - P[a]) * (P[c + 1] - P[a + 1]) - (P[c] - P[a]) * (P[b + 1] - P[a + 1])) / 2;
    }
    expect(area).toBeCloseTo(1.5 + 0.5, 6);
    expect(out.normals!.length).toBe(out.positions.length);
  });

  it("returns the mesh itself when nothing is cut, and an empty one when everything is", () => {
    expect(clipToSection(mesh, { normal: [1, 0, 0], constant: 10 })).toBe(mesh);
    expect(clipToSection(mesh, { normal: [1, 0, 0], constant: -10 }).indices.length).toBe(0);
  });
});
