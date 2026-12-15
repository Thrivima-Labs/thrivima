import { describe, expect, it, vi } from "vitest";
import { NEEDS_SERVER, type RegenBody } from "./regen";

vi.mock("./catalog", () => ({ catalog: () => [], featureDef: () => undefined }));

const { commandReason, studioCommands } = await import("./commands");
import type { StudioApi } from "./commands";

const noop = () => undefined;

const meshBody: RegenBody = {
  id: "b1",
  name: "Block",
  kind: "sheet",
  positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
  indices: new Uint32Array([0, 1, 2]),
  faces: [],
  faceInfo: [],
};

function makeApi(overrides: Partial<StudioApi> = {}): StudioApi {
  return {
    tab: "t1",
    readOnly: true,
    local: false,
    sketching: false,
    dialog: null,
    features: [],
    status: {},
    bodies: [meshBody],
    hiddenBodies: new Set(),
    hiddenPlanes: new Set(),
    selection: ["body:b1"],
    rbIndex: -1,
    filter: "auto",
    sketchShown: () => undefined,
    describe: (r) => r,
    createFeature: noop,
    editFeature: noop,
    startRename: noop,
    renameFeature: noop,
    renamePart: noop,
    setSuppressed: noop,
    folders: {},
    folderOf: new Map(),
    createFolder: noop,
    fileFeatures: noop,
    groupByType: () => 0,
    renameFolder: noop,
    startRenameFolder: noop,
    ungroup: noop,
    setFolderSuppressed: noop,
    deleteFeatures: noop,
    deleteParts: noop,
    partDeleteBlocked: () => null,
    moveFeature: noop,
    rollbackTo: noop,
    setSketchShown: noop,
    setBodiesHidden: noop,
    setPlanesHidden: noop,
    isolate: noop,
    showAll: noop,
    sketchOn: noop,
    setSelection: noop,
    setFilter: noop,
    openMenu: noop,
    normalTo: noop,
    zoomTo: noop,
    exportAs: noop,
    canExport: true,
    exportAllowed: true,
    exportBlockedReason: null,
    exportPart: noop,
    exportParts: noop,
    exactExportReason: null,
    help: noop,
    copy: noop,
    openProperties: noop,
    ask: noop,
    askAbout: noop,
    ...overrides,
  };
}

const ALL_EXPORT_IDS = [
  "export.step",
  "export.stl",
  "export.dxf",
  "export.part.stl",
  "export.part.stlFine",
  "export.part.3mf",
  "export.part.step",
  "export.parts.stlZip",
  "export.parts.3mf",
] as const;

describe("Part Studio export permission gating (7.9)", () => {
  it("disables and blocks ALL export commands (including client-side STL/3MF/ZIP) when exportAllowed is false", () => {
    const blocked = "You don't have permission to export this document";
    const exportAs = vi.fn();
    const exportPart = vi.fn();
    const exportParts = vi.fn();
    const cmds = studioCommands(
      makeApi({
        canExport: false,
        exportAllowed: false,
        exportBlockedReason: blocked,
        exactExportReason: blocked,
        exportAs,
        exportPart,
        exportParts,
      }),
    );
    const byId = new Map(cmds.map((c) => [c.id, c]));

    for (const id of ALL_EXPORT_IDS) {
      const cmd = byId.get(id)!;
      expect(cmd, `missing command ${id}`).toBeDefined();
      expect(cmd.enabled?.()).toBe(false);
      expect(cmd.disabledReason?.()).toBe(blocked);
      expect(commandReason(cmd, { part: "b1" })).toBe(blocked);
      cmd.run({ part: "b1" });
    }

    expect(exportAs).not.toHaveBeenCalled();
    expect(exportPart).not.toHaveBeenCalled();
    expect(exportParts).not.toHaveBeenCalled();
  });

  it("keeps client-side STL/3MF/ZIP enabled in local mode while server exports explain NEEDS_SERVER", () => {
    const cmds = studioCommands(
      makeApi({
        local: true,
        canExport: false,
        exportAllowed: true,
        exportBlockedReason: null,
        exactExportReason: NEEDS_SERVER,
      }),
    );
    const byId = new Map(cmds.map((c) => [c.id, c]));

    expect(byId.get("export.step")!.disabledReason?.()).toBe(NEEDS_SERVER);
    expect(byId.get("export.part.step")!.disabledReason?.()).toBe(NEEDS_SERVER);
    expect(byId.get("export.part.stl")!.enabled?.()).toBe(true);
    expect(byId.get("export.part.3mf")!.enabled?.()).toBe(true);
    expect(byId.get("export.parts.stlZip")!.enabled?.()).toBe(true);
    expect(byId.get("export.parts.3mf")!.enabled?.()).toBe(true);
  });
});
