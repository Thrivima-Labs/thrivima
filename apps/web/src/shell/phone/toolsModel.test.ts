import { describe, expect, it } from "vitest";
import { STRIP_CHECK, stripCommands } from "../../partstudio/strip";
import type { IconComponent } from "../../ui/icons/types";
import { findTools, type ToolCommand, type ToolItem, type ToolPanel, type ToolSection, toolSections } from "./toolsModel";

const icon = (() => null) as unknown as IconComponent;
const command = (id: string, over: Partial<ToolCommand> = {}): ToolCommand => ({ id, label: id.split(".").pop()!, group: "feature", scope: "tab", reason: null, ...over });
const panel = (id: string, group: "tab" | "document" = "tab"): ToolPanel => ({ id, label: id, icon, group });

/** Everything the strip names, registered as a Component registers it. */
const STUDIO = [...new Set([...stripCommands(), ...STRIP_CHECK.filter((id) => !id.startsWith("panel:"))])].map((id) => command(id));
const PANELS = [
  ...["assistant", "variables", ...STRIP_CHECK.filter((id) => id.startsWith("panel:")).map((id) => id.slice(6))].map((id) => panel(id)),
  panel("versions", "document"),
];

/** Every command and panel a tap on the sheet can reach, lists opened. */
function reachable(sections: readonly ToolSection[]): Set<string> {
  const out = new Set<string>();
  const walk = (items: readonly ToolItem[]) => {
    for (const it of items) {
      if (it.command) out.add(it.command);
      if (it.panel) out.add(`panel:${it.panel}`);
      if (it.items) walk(it.items);
    }
  };
  for (const s of sections) walk(s.items);
  return out;
}

describe("the phone's Tools sheet", () => {
  it("reaches every tool of the Component strip and every Check entry", () => {
    const got = reachable(toolSections({ kind: "part_studio", commands: STUDIO, panels: PANELS }));
    for (const id of [...stripCommands(), ...STRIP_CHECK]) expect(got, id).toContain(id);
  });

  it("follows the strip: the seven named tools, each cluster under its name, then Check, panels and the document", () => {
    const sections = toolSections({ kind: "part_studio", commands: STUDIO, panels: PANELS });
    expect(sections.map((s) => s.title)).toEqual(["Most used", "Create", "Modify", "Pattern", "Insert", "Check", "Panels", "Document"]);
    expect(sections[0].items.map((i) => i.command)).toEqual(["feature.sketch", "feature.extrude", "feature.revolve", "feature.fillet", "feature.chamfer", "feature.hole", "feature.linear_pattern"]);
    // A cluster's named tool is not listed twice; its family is.
    const pattern = sections.find((s) => s.id === "pattern")!.items.map((i) => i.command);
    expect(pattern).toEqual(["feature.circular_pattern", "feature.curve_pattern", "feature.mirror"]);
    // Sheet metal, Surface and Code are lists inside Create.
    expect(sections.find((s) => s.id === "create")!.items.filter((i) => i.items).map((i) => i.label)).toEqual(["Sheet metal", "Surface", "Code"]);
    // The Assistant is the chat itself; a panel Check names is not repeated under Panels.
    expect(sections.find((s) => s.id === "panels")!.items.map((i) => i.panel)).toEqual(["variables"]);
    expect(sections.find((s) => s.id === "document")!.items.map((i) => i.panel)).toEqual(["versions"]);
  });

  it("lists and finds every other tool a Component registers under More tools, after the curated sections", () => {
    const extra = [
      command("direct.pressPull", { label: "Press pull" }),
      command("import.dxf", { label: "Import DXF as sketch", keywords: ["dxf"] }),
      command("part.split", { label: "Split part", reason: "Pick a part first" }),
      command("sketch.onSelection", { label: "Sketch on face" }),
      command("sketch.line", { label: "Line", scope: "sketch" }),
      command("view.fit", { label: "Fit", group: "view" }),
    ];
    const commands = [...STUDIO, ...extra];
    const sections = toolSections({ kind: "part_studio", commands, panels: PANELS });
    expect(sections.map((s) => s.title)).toEqual(["Most used", "Create", "Modify", "Pattern", "Insert", "Check", "More tools", "Panels", "Document"]);
    const more = sections.find((s) => s.id === "more")!.items;
    expect(more.map((i) => i.command)).toEqual(["direct.pressPull", "import.dxf", "part.split", "sketch.onSelection"]);
    expect(more.find((i) => i.command === "part.split")?.reason).toBe("Pick a part first");
    // Every tab-scope feature command is one tap away, and Find a tool reaches it.
    const got = reachable(sections);
    for (const c of commands.filter((x) => x.group === "feature" && x.scope === "tab")) expect(got, c.id).toContain(c.id);
    expect(findTools(sections, "dxf")[0]?.command).toBe("import.dxf");
    expect(findTools(sections, "press pull")[0]?.command).toBe("direct.pressPull");
    // A view-only document has no tools to list.
    expect(toolSections({ kind: "part_studio", commands, panels: PANELS, readOnly: "View only" }).some((s) => s.id === "more")).toBe(false);
  });

  it("hides kinds the kernel does not build, and captions left with nothing under them", () => {
    const sections = toolSections({ kind: "part_studio", commands: STUDIO, panels: PANELS, hidden: (k) => k === "draft" });
    const got = reachable(sections);
    expect(got).not.toContain("feature.draft");
    expect(got).toContain("feature.shell");
    const lean = toolSections({ kind: "part_studio", commands: STUDIO.filter((c) => !["feature.rib", "feature.wrap", "feature.coil", "feature.spring"].includes(c.id)), panels: [] });
    expect(lean.find((s) => s.id === "create")!.items.some((i) => i.heading && i.label === "Form")).toBe(false);
  });

  it("keeps a disabled tool, with its reason", () => {
    const sections = toolSections({ kind: "part_studio", commands: STUDIO.map((c) => (c.id === "feature.fillet" ? { ...c, reason: "Pick edges first" } : c)), panels: [] });
    expect(sections[0].items.find((i) => i.command === "feature.fillet")?.reason).toBe("Pick edges first");
  });

  it("gives a view-only document one line instead of tools, and keeps Check and the panels", () => {
    const sections = toolSections({ kind: "part_studio", commands: STUDIO, panels: PANELS, readOnly: "View only: you can't change this document." });
    expect(sections.map((s) => s.id)).toEqual(["tools", "check", "panels", "document"]);
    expect(sections[0]).toMatchObject({ items: [], note: "View only: you can't change this document." });
  });

  it("lists another element's own tools, and only the document's tools that can run", () => {
    const commands = [
      command("assembly.insert", { label: "Insert" }),
      command("view.fit", { group: "view" }),
      command("sketch.line", { scope: "sketch" }),
      command("feature.library", { scope: "document" }),
      command("manufacture.new", { scope: "document", reason: "Open a Component first" }),
    ];
    const sections = toolSections({ kind: "assembly", commands, panels: [panel("assistant"), panel("motion")] });
    expect(sections.map((s) => [s.id, s.items.map((i) => i.command ?? i.panel)])).toEqual([
      ["tools", ["assembly.insert"]],
      ["panels", ["motion"]],
      ["document", ["feature.library"]],
    ]);
  });

  it("on a phone, ends with what can be added to the design, since one element has no switcher; not for a viewer", () => {
    const commands = [command("tab.new.drawing", { label: "New Drawing", keywords: ["add tab", "Drawing"], group: "navigate", scope: "document" }), command("tab.new.assembly", { label: "New Assembly", group: "navigate", scope: "document", reason: "Requires a Thrivima server" }), command("tab.next", { group: "navigate", scope: "document" })];
    const sections = toolSections({ kind: "part_studio", commands, panels: PANELS, phone: true });
    expect(sections.map((s) => s.title)).toContain("This design");
    expect(sections.at(-1)).toMatchObject({ id: "add", title: "Add to this design", items: [{ command: "tab.new.drawing", label: "Drawing", reason: null }, { command: "tab.new.assembly", reason: "Requires a Thrivima server" }] });
    expect(findTools(sections, "drawing").map((i) => i.command)).toEqual(["tab.new.drawing"]);
    expect(toolSections({ kind: "part_studio", commands, panels: [], phone: true, readOnly: "View only" }).some((s) => s.id === "add")).toBe(false);
    expect(toolSections({ kind: "part_studio", commands, panels: [] }).some((s) => s.id === "add")).toBe(false);
  });

  it("finds a tool across sections and lists, ranked as Find tool ranks", () => {
    const sections = toolSections({ kind: "part_studio", commands: STUDIO.map((c) => (c.id === "feature.flange" ? { ...c, label: "Flange" } : c)), panels: PANELS });
    expect(findTools(sections, "flange")[0]?.command).toBe("feature.flange");
    expect(findTools(sections, "pattern").map((i) => i.command)).toEqual(["feature.linear_pattern", "sheet.flatPattern", "feature.circular_pattern", "feature.curve_pattern"]);
    expect(findTools(sections, "zzz")).toEqual([]);
  });
});
