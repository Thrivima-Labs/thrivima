import { describe, expect, it, vi } from "vitest";
import type { MenuItem } from "../ui";
import type { FeatureDef } from "./catalog";

const def = (kind: string, label: string, refsKey: string | null, select = "edges"): FeatureDef => ({
  kind,
  label,
  category: "Solid",
  summary: `${label} things.`,
  params: refsKey ? [{ key: refsKey, label: refsKey, kind: { type: "refs", select: select as never, min: 1, max: null }, default: { t: "refs", v: [] } }] : [],
});
const CATALOG = [
  def("sketch", "Sketch", "plane", "plane"),
  def("extrude", "Extrude", "profiles", "sketch_regions"),
  def("fillet", "Fillet", "edges"),
  def("chamfer", "Chamfer", "edges"),
  def("shell", "Shell", "faces", "faces"),
  def("thread", "Thread", "face", "faces"),
  def("mirror", "Mirror", "targets", "bodies"),
  def("linear_pattern", "Linear pattern", "targets", "bodies"),
  def("transform", "Transform", "bodies", "bodies"),
];
vi.mock("./catalog", () => ({ catalog: () => CATALOG, featureDef: (k: string) => CATALOG.find((d) => d.kind === k) }));

const { contextMenu } = await import("./contextMenus");
const { studioCommands } = await import("./commands");
const { partCommands } = await import("./r6/partCommands");
type Api = import("./commands").StudioApi;
type Body = import("./regen").RegenBody;

const body: Body = {
  id: "b1",
  name: "Part 1",
  kind: "solid",
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  indices: new Uint32Array([0, 1, 2]),
  faces: [{ ref: "face:f1.end", start: 0, count: 3 }, { ref: "face:f1.cyl", start: 3, count: 3 }],
  faceInfo: [
    { ref: "face:f1.end", start: 0, count: 3, type: "plane", area: 100, origin: [0, 0, 10], normal: [0, 0, 1] },
    { ref: "face:f1.cyl", start: 3, count: 3, type: "cylinder", area: 50, radius: 5 },
  ],
  edges: [{ ref: "edge:f1.end|f1.cyl", points: new Float32Array([0, 0, 0, 40, 0, 0]) }],
};

function api(over: Partial<Api> = {}): Api {
  const noop = () => {};
  return {
    tab: "t", readOnly: false, local: false, sketching: false, dialog: null, features: [], status: {}, bodies: [body], hiddenBodies: new Set(), hiddenPlanes: new Set(),
    selection: [], rbIndex: -1, filter: "auto", sketchShown: () => undefined, describe: (r) => (r === "body:b1" ? "Part 1" : r),
    createFeature: noop, editFeature: noop, startRename: noop, renameFeature: noop, renamePart: noop, setSuppressed: noop, deleteFeatures: noop, deleteParts: noop, partDeleteBlocked: () => null,
    folders: {}, folderOf: new Map(), createFolder: noop, fileFeatures: noop, groupByType: () => 0, renameFolder: noop, startRenameFolder: noop, ungroup: noop, setFolderSuppressed: noop,
    moveFeature: noop, rollbackTo: noop, setSketchShown: noop, setBodiesHidden: noop, setPlanesHidden: noop, isolate: noop, showAll: noop, sketchOn: noop,
    setSelection: noop, setFilter: noop, openMenu: noop, normalTo: noop, zoomTo: noop, exportAs: noop, canExport: true, help: noop, copy: noop,
    exportPart: noop, exportParts: noop, exactExportReason: null,
    openProperties: noop, ask: noop, askAbout: noop,
    ...over,
  };
}

const extras = { units: "mm" as const, setUnits: () => {}, view: () => {}, clearSelection: () => {}, bodiesOf: () => [] };
function menu(refs: string[] | null, over: Partial<Api> = {}): MenuItem[] {
  const a = api({ selection: refs ?? [], ...over });
  const cmds = new Map(studioCommands(a).map((c) => [c.id, c] as const));
  return contextMenu(refs ? { kind: "refs", refs } : { kind: "canvas" }, a, cmds, extras);
}
const labels = (items: MenuItem[]) => items.filter((i) => i.kind !== "separator").map((i) => ("title" in i && i.title ? i.title : "label" in i ? i.label : ""));
const find = (items: MenuItem[], label: string) => items.find((i) => "label" in i && i.label === label);
/** Command ids on the menu; a suggestion and an object action with the same arguments show once. */
const ids = (items: MenuItem[]) => items.map((i) => ("id" in i && i.id ? String(i.id).split(":")[0] : "")).filter(Boolean);

describe("Component context menus", () => {
  it("offers view commands on empty space, and Zoom to selection only with a selection", () => {
    const empty = menu(null);
    expect(labels(empty)).toEqual(expect.arrayContaining(["Fit", "Views", "Zoom to selection", "Selection filter"]));
    expect(find(empty, "Zoom to selection")).toMatchObject({ disabled: true, disabledReason: "Select something first." });
  });

  it("names an edge with its measurement and offers fillet, chamfer, move and properties; view only keeps them off", () => {
    const items = menu(["edge:f1.end|f1.cyl"], { readOnly: true });
    expect(items[0]).toMatchObject({ kind: "header", title: "edge:f1.end|f1.cyl", subtitle: "Length 40.00 mm" });
    for (const l of ["Fillet", "Chamfer", "Move", "Properties", "Ask AI about this item", "Hide Part 1", "Isolate Part 1"]) expect(labels(items)).toContain(l);
    expect(ids(items).filter((id) => id === "feature.fillet")).toHaveLength(1);
    expect(find(items, "Fillet")).toMatchObject({ disabled: true });
    expect(find(items, "Hide Part 1")).not.toMatchObject({ disabled: true });
  });

  it("offers Delete on a part, deleting it with its history; a refusal shows as the reason, and Delete with parts selected does the same", () => {
    const deleted: string[][] = [];
    const items = menu(["body:b1"], { deleteParts: (ids) => deleted.push(ids) });
    const del = find(items, "Delete Part 1") as { onSelect?: () => void; danger?: boolean } | undefined;
    expect(del).toMatchObject({ danger: true });
    del?.onSelect?.();
    expect(deleted).toEqual([["b1"]]);
    const blocked = menu(["body:b1"], { partDeleteBlocked: () => "Import 1 made it with 3 other parts." });
    expect(find(blocked, "Delete Part 1")).toMatchObject({ disabled: true, disabledReason: "Import 1 made it with 3 other parts." });
    // The Delete key (edit.delete) on a selected part.
    const a = api({ selection: ["body:b1"], deleteParts: (ids) => deleted.push(ids) });
    const cmd = studioCommands(a).find((c) => c.id === "edit.delete")!;
    expect(cmd.disabledReason?.() ?? null).toBeNull();
    void cmd.run(undefined);
    expect(deleted).toEqual([["b1"], ["b1"]]);
  });

  it("offers a sketch on a flat face only, and Tangent plane on a curved face", () => {
    expect(ids(menu(["face:f1.end"]))).toContain("sketch.onSelection");
    expect(ids(menu(["face:f1.end"]))).not.toContain("feature.tangent_plane");
    expect(ids(menu(["face:f1.cyl"]))).not.toContain("sketch.onSelection");
    expect(ids(menu(["face:f1.cyl"]))).toContain("feature.tangent_plane");
  });

  it("offers rename, move, properties and Show on a hidden part", () => {
    const items = menu(["body:b1"], { hiddenBodies: new Set(["b1"]) });
    for (const l of ["Part 1", "Rename part", "Properties", "Show Part 1", "Ask AI about this item"]) expect(labels(items)).toContain(l);
    expect(ids(items)).toContain("feature.transform");
    expect(labels(items)).not.toContain("Hide Part 1");
  });

  it("offers Ask AI about this item with the four presets, each run on the clicked refs", () => {
    const askAbout = vi.fn();
    const items = menu(["face:f1.end"], { askAbout });
    const sub = find(items, "Ask AI about this item") as { kind: string; items: { label?: string; kind?: string; onSelect?: () => void }[] };
    expect(sub.kind).toBe("submenu");
    expect(sub.items.filter((i) => i.kind !== "separator").map((i) => i.label)).toEqual(["Explain this", "Improve this", "Why is this slow", "Suggest DFM fixes", "Ask your own question…"]);
    sub.items.find((i) => i.label === "Suggest DFM fixes")!.onSelect!();
    expect(askAbout).toHaveBeenCalledWith(["face:f1.end"], "dfm");
    sub.items.find((i) => i.label === "Ask your own question…")!.onSelect!();
    expect(askAbout).toHaveBeenLastCalledWith(["face:f1.end"], undefined);
  });

  it("offers Ask AI about this item on a feature row, about that feature", () => {
    const askAbout = vi.fn();
    const f = { id: "f1", name: "Extrude 1", kind: "extrude", order: "a", params: {}, suppressed: false };
    const items = menu(["feature:f1"], { askAbout, features: [f] as never });
    const sub = find(items, "Ask AI about this item") as { items: { label?: string; onSelect?: () => void }[] };
    sub.items.find((i) => i.label === "Why is this slow")!.onSelect!();
    expect(askAbout).toHaveBeenCalledWith(["feature:f1"], "slow");
  });

  // Ported from main's canvasMenu.test.ts (per-part export, Normal to, origin-plane Hide).
  type Sub = { kind: "submenu"; label: string; items: { label: string; disabled?: boolean; disabledReason?: string; onSelect?: () => void }[] };
  const exportOf = (items: MenuItem[]) => items.find((i) => i.kind === "submenu" && i.label === "Export") as Sub | undefined;

  it("offers Export on an edge's part, and no Normal to on an edge", () => {
    const items = menu(["edge:f1.end|f1.cyl"], { readOnly: true });
    expect(labels(items)).toContain("Export");
    expect(ids(items)).not.toContain("view.normalTo");
    // View only still exports: it reads the part, it changes nothing.
    expect(exportOf(items)!.items.find((i) => i.label === "STL")).not.toMatchObject({ disabled: true });
  });

  it("offers Normal to on a flat face", () => {
    expect(ids(menu(["face:f1.end"]))).toContain("view.normalTo");
    expect(ids(menu(["face:f1.cyl"]))).not.toContain("view.normalTo");
  });

  it("exports a part as STL, high-quality STL, 3MF or STEP, and runs the export with that part", () => {
    const exportPart = vi.fn();
    const items = menu(["body:b1"], { exportPart });
    expect(labels(items).indexOf("Export")).toBeGreaterThan(-1);
    const exp = exportOf(items)!;
    expect(exp.items.map((i) => i.label)).toEqual(["STL", "STL (high quality)", "3MF", "STEP"]);
    expect(exp.items.find((i) => i.label === "STL (high quality)")).not.toMatchObject({ disabled: true });
    exp.items.find((i) => i.label === "STEP")!.onSelect!();
    exp.items.find((i) => i.label === "3MF")!.onSelect!();
    expect(exportPart.mock.calls).toEqual([["b1", "step"], ["b1", "3mf"]]);
  });

  it("disables high-quality STL and STEP when the exact kernel is not available", () => {
    const exp = exportOf(menu(["body:b1"], { exactExportReason: "Requires a Thrivima server" }))!;
    expect(exp.items.find((i) => i.label === "STL")).not.toMatchObject({ disabled: true });
    expect(exp.items.find((i) => i.label === "3MF")).not.toMatchObject({ disabled: true });
    expect(exp.items.find((i) => i.label === "STL (high quality)")).toMatchObject({ disabled: true, disabledReason: "Requires a Thrivima server" });
    expect(exp.items.find((i) => i.label === "STEP")).toMatchObject({ disabled: true });
  });

  it("keeps mesh exports off for a part with no mesh yet", () => {
    const empty = { ...body, positions: new Float32Array(), indices: new Uint32Array() };
    const exp = exportOf(menu(["body:b1"], { bodies: [empty] }))!;
    expect(exp.items.find((i) => i.label === "STL")).toMatchObject({ disabled: true, disabledReason: "This part has no mesh to export yet." });
  });

  it("exports several selected parts each as its own file", () => {
    const exportParts = vi.fn();
    const b2 = { ...body, id: "b2", name: "Part 2" };
    const items = menu(["body:b1", "body:b2"], { bodies: [body, b2], exportParts });
    const exp = items.find((i) => i.kind === "submenu" && i.label === "Export 2 parts") as Sub;
    expect(exp.items.map((i) => i.label)).toEqual(["Each part as STL (.zip)", "Each part in one 3MF"]);
    exp.items[0].onSelect!();
    exp.items[1].onSelect!();
    expect(exportParts.mock.calls).toEqual([[["b1", "b2"], "stl-zip"], [["b1", "b2"], "3mf"]]);
  });

  it("offers Sketch, Normal to and Hide on an origin plane, and Show when it is already hidden", () => {
    const describe = (r: string) => ({ "plane:top": "Top", "plane:front": "Front" })[r] ?? r;
    const setPlanesHidden = vi.fn();
    const shown = menu(["plane:top"], { describe, setPlanesHidden });
    expect(labels(shown)).toEqual(expect.arrayContaining(["Top", "Ask AI about this item", "Sketch on Top", "Normal to", "Hide Top"]));
    (find(shown, "Hide Top") as { onSelect: () => void }).onSelect();
    expect(setPlanesHidden).toHaveBeenCalledWith(["plane:top"], true);
    const hidden = menu(["plane:front"], { describe, hiddenPlanes: new Set(["plane:front"]) });
    expect(labels(hidden)).toContain("Show Front");
    expect(labels(hidden)).not.toContain("Hide Front");
  });

  it("offers Sketch on this plane and Normal to on a plane feature in the list", () => {
    const pl = { id: "pl1", name: "Plane 1", order: "a", kind: "plane", suppressed: false, params: {} } as import("../doc/types").Feature;
    const items = menu(["feature:pl1"], { features: [pl] });
    expect(labels(items)).toEqual(expect.arrayContaining(["Sketch on this plane", "Normal to"]));
    expect(find(items, "Normal to")).not.toMatchObject({ disabled: true });
  });

  it("offers Remove part on a part and creates a remove_parts feature for it", () => {
    const created: { kind: string; opts?: unknown }[] = [];
    const a = api({ selection: ["body:b1"], createFeature: (kind, opts) => created.push({ kind, opts }) });
    const cmds = new Map([...studioCommands(a), ...partCommands(a, { tabId: "t", props: () => undefined, apply: () => true })].map((c) => [c.id, c] as const));
    const items = contextMenu({ kind: "refs", refs: ["body:b1"] }, a, cmds, extras);
    const rem = find(items, "Remove part") as { onSelect?: () => void } | undefined;
    expect(rem).toBeDefined();
    rem?.onSelect?.();
    expect(created).toEqual([{ kind: "remove_parts", opts: { params: { bodies: ["body:b1"] } } }]);
  });
});
