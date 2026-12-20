import { initSync } from "@graphicad/wasm";
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Document, Op } from "../../../doc/types";
import { readCanvasTab } from "../../../tabs/canvas/model";
import { canvasWorkspace, type CanvasAgentHost } from "./workspace";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

function makeHost(): CanvasAgentHost & { docRef: Document; commits: { op: Op; label?: string }[] } {
  const state: CanvasAgentHost & { docRef: Document; commits: { op: Op; label?: string }[] } = {
    docRef: {
      id: "doc1",
      name: "Arm Doc",
      units: "mm",
      tabs: {
        cv1: {
          id: "cv1",
          name: "Concept Canvas",
          order: "a",
          kind: {
            type: "canvas",
            collections: {
              settings: { main: { grid: "dots", grid_mm: 10, scale_px_per_mm: 2, bg: "theme", view_plane: "front" } },
              items: {
                r1: { id: "r1", kind: "shape", shape: "rect", x: 0, y: 0, w: 160, h: 80, color: "ink", width: 2, z: 1 },
                d1: { id: "d1", kind: "dimension", x1: 0, y1: 0, x2: 160, y2: 0, value: "80 mm", color: "blue", z: 2 },
              },
            },
          },
        },
      },
    },
    commits: [],
    tabId: "cv1",
    tabName: () => state.docRef.tabs.cv1.name,
    doc: () => state.docRef,
    apply(op, label) {
      const r = JSON.parse(gc.doc_apply(JSON.stringify(state.docRef), JSON.stringify(op)));
      if (r.error) return false;
      state.docRef = r.doc;
      state.commits.push({ op, label });
      return true;
    },
    readOnlyReason: () => null,
    regenFor: async () => ({ bodies: [], features: {}, planes: {}, offline: false }),
    nextId: (() => {
      let i = 0;
      return () => `id${++i}`;
    })(),
    renderSnapshot: () => ({ media_type: "image/png", data: "iVBORw0KGgo=" }),
  };
  return state;
}

describe("canvasWorkspace dual-channel Sketch-to-CAD", () => {
  it("injects both <canvas_context> JSON and PNG image_url via contextParts", async () => {
    const host = makeHost();
    const ws = await canvasWorkspace(host, { allowDestructive: () => false });
    const ctxText = ws.context("Build this plate");
    expect(ctxText).toContain("<canvas_context>");
    expect(ctxText).toContain("80 mm");
    expect(ctxText).toContain("Concept Canvas");

    const parts = await ws.contextParts?.("Build this plate");
    expect(parts).toEqual([{ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }]);
  });

  it("reads canvas, creates a Component, links it back on Canvas, and commits as one atomic undo step", async () => {
    const host = makeHost();
    const ws = await canvasWorkspace(host, { allowDestructive: () => false });

    const read = await ws.toolset.run("read_canvas", {});
    expect(read.ok).toBe(true);
    expect(read.image).toEqual({ media_type: "image/png", data: "iVBORw0KGgo=" });

    const mk = await ws.toolset.run("create_tab", { type: "part_studio", name: "Base Plate" });
    expect(mk.ok).toBe(true);

    const foc = await ws.toolset.run("work_in_component", { component: "Base Plate" });
    expect(foc.ok).toBe(true);

    const link = await ws.toolset.run("link_canvas_to_cad", { target_tab: "Base Plate", near_tag: "#1" });
    expect(link.ok).toBe(true);

    const summary = ws.commit();
    expect(summary).toBeTruthy();
    expect(host.commits).toHaveLength(1);
    expect(Object.values(host.docRef.tabs).some((t) => t.name === "Base Plate" && t.kind.type === "part_studio")).toBe(true);
    const items = readCanvasTab(host.docRef.tabs.cv1).items;
    expect(items.some((it) => it.kind === "cad_ref" && it.targetName === "Base Plate")).toBe(true);
  });
});
