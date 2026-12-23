import { describe, expect, it } from "vitest";
import type { MenuActionItem } from "../../ui";
import { otherReasons, phoneExports } from "./exportModel";

const item = (id: string, reason?: string): MenuActionItem => ({ id, label: id, onSelect: () => {}, ...(reason ? { disabled: true, disabledReason: reason } : {}) }) as MenuActionItem;
const SERVER = "Requires a Thrivima server";
/** What a Component's Export menu holds, in its own order. */
const studio = (over: Record<string, string | undefined>) =>
  ["dfm.exportCsv", "dfm.exportPdf", "analysis.screenshot", "import.download", "export.step", "export.stl", "export.dxf", "export.part.stl", "export.part.stlFine", "export.part.3mf", "export.part.step", "export.parts.stlZip", "export.parts.3mf", "view.renderPng", "view.renderPngTransparent"].map((id) => item(id, over[id]));
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe("Export on a phone", () => {
  it("a guest with one part: its STL first, nothing twice, and an account for the rest", () => {
    const x = phoneExports(studio({ "import.download": "Select an import feature first.", "export.step": SERVER, "export.stl": SERVER, "export.dxf": SERVER, "export.part.stlFine": SERVER, "export.part.step": SERVER }));
    expect(ids(x.files)).toEqual(["export.part.stl", "export.part.3mf"]);
    expect(x.files[0].label).toBe("3D print file (STL)");
    expect(ids(x.pictures)).toEqual(["analysis.screenshot", "view.renderPng", "view.renderPngTransparent"]);
    expect(ids(x.making)).toEqual(["dfm.exportCsv", "dfm.exportPdf"]);
    expect(x.signIn).toEqual(["STEP", "DXF", "finer STL"]);
    expect(ids(otherReasons(x.later))).toEqual(["import.download"]);
  });

  it("several parts and none chosen: all of them, in one file or each on its own; the exact STL first with a server", () => {
    const pick = "Select a part first.";
    const parts = { "export.part.stl": pick, "export.part.stlFine": pick, "export.part.3mf": pick, "export.part.step": pick };
    expect(ids(phoneExports(studio({ ...parts, "import.download": SERVER, "export.step": SERVER, "export.stl": SERVER, "export.dxf": SERVER })).files)).toEqual(["export.parts.3mf", "export.parts.stlZip"]);
    const signedIn = phoneExports(studio({ ...parts, "export.dxf": "Needs a sheet-metal part (Sheet metal base)." }));
    expect(ids(signedIn.files)).toEqual(["export.stl", "export.parts.3mf", "export.parts.stlZip", "export.step", "import.download"]);
    // Why a file can't be made is said, never dropped.
    expect(signedIn.later.map((r) => r.hint)).toEqual(["Needs a sheet-metal part (Sheet metal base).", pick]);
    expect(signedIn.signIn).toEqual([]);
  });

  it("a guest reads one line for everything that wants an account, not a server's words", () => {
    const x = phoneExports([item("export.step", SERVER), item("manufacture.cost", "The cut list, frames and print check read what the Thrivima server's exact kernel builds"), item("manufacture.nest", "The cut list, frames and print check read what the Thrivima server's exact kernel builds")]);
    expect(x.signIn).toEqual(["STEP", "files for the workshop"]);
    expect(otherReasons(x.later)).toEqual([]);
  });

  it("keeps another tab's formats under their own names", () => {
    const x = phoneExports([item("drawing.export.pdf"), item("drawing.export.dxf", "Add a sheet first"), item("manufacture.cost")]);
    expect(ids(x.files)).toEqual(["drawing.export.pdf"]);
    expect(ids(x.making)).toEqual(["manufacture.cost"]);
    expect(x.later).toMatchObject([{ id: "drawing.export.dxf", label: "drawing.export.dxf", hint: "Add a sheet first" }]);
  });
});
