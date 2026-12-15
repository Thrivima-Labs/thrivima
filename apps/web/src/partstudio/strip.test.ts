import { describe, expect, it } from "vitest";
import type { Feature } from "../doc/types";
import { STRIP_CHECK, STRIP_CLUSTERS, STRIP_PRIMARY, STRIP_PRIMARY_MAX, stripCommands, toolOfCommand, unusedLastSketch } from "./strip";

/** Every command the row of glyphs reached before the clusters (StudioToolbar's `everyTool`), buttons and lists. */
const BEFORE = [
  "feature.sketch",
  "feature.extrude", "feature.extrude_cut", "feature.revolve", "feature.sweep", "feature.loft", "feature.pipe", "feature.thicken",
  "feature.fillet", "feature.chamfer", "feature.shell", "feature.draft", "feature.hole", "feature.thread",
  "feature.linear_pattern", "feature.circular_pattern", "feature.mirror",
  "feature.boolean", "feature.transform", "feature.mate", "feature.split",
  "feature.sketch3d", "feature.helix", "feature.composite_curve",
  "feature.rib", "feature.wrap", "feature.coil", "feature.spring",
  "feature.frame", "feature.trim_extend", "feature.end_cap", "feature.gusset", "feature.weld_bead", "weld.profiles", "frame.cutList",
  "feature.offset_face", "feature.move_face", "feature.delete_face", "feature.replace_face", "feature.dome", "feature.deform",
  "feature.plane", "feature.canvas", "canvas.trace", "feature.decal",
  "feature.sheet_metal", "feature.convert_sheet_metal", "feature.flange", "feature.hem", "feature.sketched_bend", "feature.jog", "feature.unfold", "feature.fold", "sheet.flatPattern", "sheet.rules",
  "feature.surface_extrude", "feature.surface_loft", "feature.boundary_surface", "feature.fill", "feature.offset_surface", "feature.knit", "feature.trim", "feature.extend_surface",
  "feature.surface_fillet", "feature.match_surface", "feature.blend_surface", "feature.fair_surface", "feature.untrim", "feature.unstitch", "feature.reverse_normal",
  "feature.scad", "feature.script",
  "feature.import", "feature.derived", "feature.library",
];

const feature = (id: string, kind: string, over: Partial<Feature> = {}): Feature => ({ id, name: id, order: id, kind, params: {}, suppressed: false, ...over });

describe("the tool strip's table", () => {
  it("names at most seven tools", () => {
    expect(STRIP_PRIMARY.length).toBeLessThanOrEqual(STRIP_PRIMARY_MAX);
    const named = STRIP_CLUSTERS.flatMap((c) => c.primary.map((p) => p.kind));
    expect(named).toEqual([...STRIP_PRIMARY]);
  });

  it("keeps the named tools in the order the row of glyphs had them", () => {
    const old = ["sketch", "extrude", "revolve", "fillet", "chamfer", "hole", "linear_pattern"];
    expect([...STRIP_PRIMARY]).toEqual(old);
  });

  it("loses no tool: everything the old row reached is on the strip or in a cluster's list", () => {
    const now = new Set(stripCommands());
    expect(BEFORE.filter((id) => !now.has(id))).toEqual([]);
  });

  it("lists each tool once", () => {
    const seen = new Map<string, number>();
    const walk = (entries: (typeof STRIP_CLUSTERS)[number]["more"]) => {
      for (const e of entries) {
        if (typeof e === "string") seen.set(`feature.${e}`, (seen.get(`feature.${e}`) ?? 0) + 1);
        else if ("command" in e) seen.set(e.command, (seen.get(e.command) ?? 0) + 1);
        else if ("submenu" in e) walk(e.entries);
      }
    };
    for (const c of STRIP_CLUSTERS) {
      for (const p of c.primary) for (const id of p.family ?? [`feature.${p.kind}`]) seen.set(id, (seen.get(id) ?? 0) + 1);
      walk(c.more);
    }
    expect([...seen].filter(([, n]) => n > 1)).toEqual([]);
  });

  it("puts a heading before every run of entries in a list", () => {
    for (const c of STRIP_CLUSTERS) if (c.more.length) expect(typeof c.more[0] === "object" && "heading" in c.more[0], c.id).toBe(true);
  });

  it("asks the model's questions by panel or command id", () => {
    expect(STRIP_CHECK.filter((id) => id.startsWith("panel:")).map((id) => id.slice(6))).toEqual(["mass-properties", "section", "analysis", "dfm", "pmi"]);
  });
});

describe("the next step", () => {
  it("marks the named tool a suggestion belongs to", () => {
    expect(toolOfCommand("sketch.on.top")).toBe("sketch");
    expect(toolOfCommand("feature.extrude")).toBe("extrude");
    expect(toolOfCommand("feature.shell")).toBeNull();
    expect(toolOfCommand("feature.edit")).toBeNull();
  });

  it("finds a last sketch that nothing uses", () => {
    const fs = [feature("a", "sketch"), feature("b", "extrude"), feature("c", "sketch")];
    expect(unusedLastSketch(fs, new Set(["a"]))?.id).toBe("c");
    expect(unusedLastSketch(fs, new Set(["a", "c"]))).toBeNull();
  });

  it("says nothing when the last feature is not a sketch, and skips suppressed ones", () => {
    expect(unusedLastSketch([feature("a", "sketch"), feature("b", "extrude")], new Set(["a"]))).toBeNull();
    expect(unusedLastSketch([feature("a", "sketch"), feature("b", "fillet", { suppressed: true })], new Set())?.id).toBe("a");
    expect(unusedLastSketch([], new Set())).toBeNull();
  });
});
