import { initSync } from "@graphicad/wasm";
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Document, Tab } from "../../doc/types";
import { buildCanvasGraph, calibrateScale, classifyStroke } from "./graph";
import { readCanvasTab, setCanvasItemOp, setCanvasSettingsOp, type CanvasItem, type CanvasStroke } from "./model";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

function makeTab(items: CanvasItem[]): Tab {
  const map: Record<string, unknown> = {};
  for (const it of items) map[it.id] = it;
  return {
    id: "cv1",
    name: "Arm Concept",
    order: "a",
    kind: { type: "canvas", collections: { settings: { main: { grid: "dots", grid_mm: 10, scale_px_per_mm: 2, bg: "theme", view_plane: "front" } }, items: map } },
  };
}

describe("Canvas stroke recognizer & scale calibration", () => {
  it("recognizes straight segments, rough circles, rectangles, and freeform curves", () => {
    const line: CanvasStroke = { id: "s1", kind: "stroke", color: "ink", width: 2, z: 1, points: [[0, 0], [50, 1], [100, 0], [150, 2]] };
    expect(classifyStroke(line).recognized).toBe("straight_segment");

    const circlePts: [number, number][] = Array.from({ length: 24 }, (_, i) => {
      const a = (i / 24) * Math.PI * 2;
      const r = 40 + (i % 2 === 0 ? 1.5 : -1.5);
      return [100 + r * Math.cos(a), 100 + r * Math.sin(a)];
    });
    const circle: CanvasStroke = { id: "s2", kind: "stroke", color: "ink", width: 2, z: 2, points: [...circlePts, circlePts[0]] };
    const cr = classifyStroke(circle);
    expect(cr.recognized).toBe("circle");
    expect(Math.abs(cr.radius! - 40)).toBeLessThan(2);

    const rect: CanvasStroke = {
      id: "s3",
      kind: "stroke",
      color: "ink",
      width: 2,
      z: 3,
      points: [[0, 0], [60, 0], [120, 0], [120, 40], [120, 80], [60, 80], [0, 80], [0, 40], [1, 1]],
    };
    expect(classifyStroke(rect).recognized).toBe("rectangle");

    const wave: CanvasStroke = {
      id: "s4",
      kind: "stroke",
      color: "ink",
      width: 2,
      z: 4,
      points: Array.from({ length: 16 }, (_, i) => [i * 15, Math.sin(i * 0.9) * 35]),
    };
    expect(classifyStroke(wave).recognized).toBe("freeform_curve");
  });

  it("calibrates px/mm scale from explicit dimensions (mm and cm)", () => {
    const items: CanvasItem[] = [
      { id: "d1", kind: "dimension", x1: 0, y1: 0, x2: 240, y2: 0, value: "120 mm", color: "blue", z: 1 },
      { id: "d2", kind: "dimension", x1: 0, y1: 0, x2: 0, y2: 160, value: "8 cm", color: "blue", z: 2 },
    ];
    expect(calibrateScale(items, 4)).toEqual({ pxPerMm: 2, source: "dimensions" });
  });
});

describe("Canvas spatial relationship graph", () => {
  it("extracts robotic-arm kinematic chain, containment, hole hints, and bound labels/dimensions", () => {
    const items: CanvasItem[] = [
      { id: "f1", kind: "shape", shape: "frame", x: -10, y: 200, w: 140, h: 90, color: "blue", width: 1.5, label: "Base Group", z: 1 },
      { id: "base", kind: "shape", shape: "rect", x: 10, y: 220, w: 100, h: 50, color: "ink", width: 2, z: 2 },
      { id: "hole", kind: "shape", shape: "circle", x: 45, y: 235, w: 20, h: 20, color: "ink", width: 2, z: 3 },
      { id: "link1", kind: "shape", shape: "rect", x: 40, y: 100, w: 24, h: 120, color: "ink", width: 2, z: 4 },
      { id: "link2", kind: "shape", shape: "rect", x: 40, y: -10, w: 110, h: 24, color: "ink", width: 2, z: 5 },
      { id: "j1", kind: "connector", style: "revolute", x1: 52, y1: 220, x2: 52, y2: 210, fromId: "base", toId: "link1", label: "J1", color: "red", z: 6 },
      { id: "j2", kind: "connector", style: "revolute", x1: 52, y1: 100, x2: 52, y2: 14, fromId: "link1", toId: "link2", label: "J2", color: "red", z: 7 },
      { id: "d1", kind: "dimension", x1: 68, y1: 120, x2: 68, y2: 200, value: "80 mm", color: "blue", z: 8 },
      { id: "t1", kind: "text", style: "label", x: 160, y: -8, text: "Forearm", color: "ink", z: 9 },
    ];
    const tab = makeTab(items);
    const doc: Document = { id: "d1", name: "Robot", units: "mm", tabs: { [tab.id]: tab } };
    const g = buildCanvasGraph(tab, doc);

    expect(g.scale).toEqual({ px_per_mm: 1, source: "dimensions", grid_mm: 10 });
    expect(g.connections.some((c) => c.kind === "revolute" && c.label === "J1")).toBe(true);
    expect(g.connections.some((c) => c.kind === "revolute" && c.label === "J2")).toBe(true);
    expect(g.chains).toHaveLength(1);
    expect(g.chains[0]).toHaveLength(3);

    const holeNode = g.items.find((it) => it.id === "hole")!;
    expect(holeNode.inside).toBe(g.tagById["base"]);
    expect(holeNode.role_hint).toBe("interior_feature_or_hole");

    const baseNode = g.items.find((it) => it.id === "base")!;
    expect(baseNode.group).toBe("Base Group");

    const link1Node = g.items.find((it) => it.id === "link1")!;
    expect(link1Node.dimensions).toContain("80 mm");

    const link2Node = g.items.find((it) => it.id === "link2")!;
    expect(link2Node.notes).toContain("Forearm");
  });

  it("round-trips Canvas tab & ops through WASM doc_apply", () => {
    let doc: Document = { id: "d", name: "Board", units: "mm", tabs: {} };
    const apply = (op: unknown) => {
      const r = JSON.parse(gc.doc_apply(JSON.stringify(doc), JSON.stringify(op)));
      if (r.error) throw new Error(r.error);
      doc = r.doc;
    };
    apply({ op: "create_tab", tab: { id: "cv1", name: "Canvas 1", order: "a", kind: { type: "canvas", collections: {} } } });
    apply(setCanvasSettingsOp("cv1", { grid: "iso", grid_mm: 10, scale_px_per_mm: 4, bg: "blueprint", view_plane: "iso" }));
    apply(setCanvasItemOp("cv1", { id: "n1", kind: "text", style: "note", x: 10, y: 20, text: "Add M3 holes", color: "amber", z: 1 }));
    const read = readCanvasTab(doc.tabs.cv1);
    expect(read.settings.grid).toBe("iso");
    expect(read.settings.bg).toBe("blueprint");
    expect(read.items).toHaveLength(1);
    expect(read.items[0]).toMatchObject({ id: "n1", kind: "text", text: "Add M3 holes" });
  });
});
