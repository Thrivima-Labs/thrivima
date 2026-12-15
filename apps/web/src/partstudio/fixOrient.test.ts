/**
 * Fix and Orient in the part menus: the stored flag, the reasons a fixed
 * part shows, and what Orient asks the Component to do.
 */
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

type Op = import("../doc/types").Op;

/** The menu with the part commands, a part store and a record of what ran. */
function setup(refs: string[], fixed: string[] = []) {
  const store: Record<string, { fixed?: boolean; name?: string }> = Object.fromEntries(fixed.map((id) => [id, { fixed: true }]));
  const applied: Op[] = [];
  const oriented: unknown[] = [];
  const a = api({ selection: refs });
  const part = partCommands(a, { tabId: "t", props: (id) => store[id], apply: (op) => (applied.push(op), true), orient: (id, req) => oriented.push([id, req]) });
  const cmds = new Map([...studioCommands(a), ...part].map((c) => [c.id, c] as const));
  const items = contextMenu({ kind: "refs", refs }, a, cmds, { units: "mm", setUnits: () => {}, view: () => {}, clearSelection: () => {}, bodiesOf: () => [], fixed: (id) => !!store[id]?.fixed });
  return { items, cmds, applied, oriented };
}
const item = (items: MenuItem[], label: string) => items.find((i) => "label" in i && i.label === label) as (MenuItem & { disabled?: boolean; disabledReason?: string; items?: MenuItem[]; onSelect?: () => void }) | undefined;

describe("Fix", () => {
  it("offers Fix on a free part, writing fixed into the part's entry as one op", () => {
    const { items, applied } = setup(["body:b1"]);
    item(items, "Fix")!.onSelect!();
    expect(applied).toEqual([{ op: "set_entry", tab: "t", collection: "parts", id: "b1", value: { fixed: true } }]);
    expect(setup(["face:f1.cyl"]).items.find((i) => "label" in i && i.label === "Move")).toMatchObject({ label: "Move" });
    expect(item(setup(["face:f1.cyl"]).items, "Move")!.disabled).toBeFalsy();
  });

  it("shows a fixed part as fixed, offers Unfix, and keeps Move and Orient off with the reason", () => {
    const { items, applied, cmds } = setup(["body:b1"], ["b1"]);
    expect(items[0]).toMatchObject({ kind: "header", subtitle: expect.stringMatching(/^Fixed/) });
    // Move is off on its curved face (a suggested "Move or copy" on the whole part still copies).
    expect(item(setup(["face:f1.cyl"], ["b1"]).items, "Move")).toMatchObject({ disabled: true, disabledReason: "Part 1 is fixed. Unfix it first." });
    const turn = item(item(items, "Orient")!.items!, "Turn 90° about X");
    expect(turn).toMatchObject({ disabled: true, disabledReason: "Part 1 is fixed. Unfix it first." });
    item(items, "Unfix")!.onSelect!();
    expect(applied).toEqual([{ op: "set_entry", tab: "t", collection: "parts", id: "b1", value: null }]);
    // From the palette with no arguments it toggles the selection.
    expect(cmds.get("part.fix")!.enabled!()).toBe(true);
  });
});

describe("Orient", () => {
  it("turns a part about each axis, and asks for a face to lay it flat on", () => {
    const { items, oriented } = setup(["body:b1"]);
    const sub = item(items, "Orient")!.items!;
    expect(sub.filter((i) => "label" in i).map((i) => (i as { label: string }).label)).toEqual(["Lay flat on a face…", "Turn 90° about X", "Turn −90° about X", "Turn 90° about Y", "Turn −90° about Y", "Turn 90° about Z", "Turn −90° about Z"]);
    item(sub, "Turn −90° about Y")!.onSelect!();
    item(sub, "Lay flat on a face…")!.onSelect!();
    expect(oriented).toEqual([["b1", { turn: { axis: "y", deg: -90 } }], ["b1", null]]);
  });

  it("lays the right-clicked flat face down, or turns it to a side", () => {
    const { items, oriented } = setup(["face:f1.end"]);
    const sub = item(items, "Orient")!.items!;
    item(sub, "Lay flat on this face")!.onSelect!();
    item(sub, "Turn this face to the front")!.onSelect!();
    expect(oriented).toEqual([["b1", { face: "face:f1.end", toward: undefined }], ["b1", { face: "face:f1.end", toward: "front" }]]);
  });
});
