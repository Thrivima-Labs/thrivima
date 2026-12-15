import { describe, expect, it, vi } from "vitest";
import { listCommands, normalizeParams } from "./catalog";
import { CommandRegistry } from "./registry";
import { applies, getSuggestions, rankSuggestions, runSuggestion, suggestionOf } from "./suggest";
import type { Command, CommandContext, Scope } from "./types";

const cmd = (id: string, extra: Partial<Command> = {}): Command => ({ id, label: id, group: "feature", run: () => {}, ...extra });

function setup(...regs: [Scope, Command[]][]) {
  const reg = new CommandRegistry();
  for (const [scope, cmds] of regs) reg.register(scope, () => cmds);
  return reg;
}

const face: CommandContext = { selection: [{ kind: "face", ref: "face:1", surface: "plane" }] };
const edges: CommandContext = { selection: [{ kind: "edge", ref: "edge:1" }, { kind: "edge", ref: "edge:2" }] };
const only = (kind: string) => (ctx: CommandContext) => !!ctx.selection?.length && ctx.selection.every((s) => s.kind === kind);

describe("applies and suggestionOf", () => {
  it("treats a missing when() as applicable and a missing suggest() as no suggestion", () => {
    expect(applies(cmd("a"), face)).toBe(true);
    expect(suggestionOf(cmd("a"), face)).toBeNull();
  });

  it("normalises numbers, clamps scores and drops zero, negative and NaN", () => {
    expect(suggestionOf(cmd("a", { suggest: () => 0.4 }), face)).toEqual({ score: 0.4 });
    expect(suggestionOf(cmd("a", { suggest: () => ({ score: 7, label: "Extrude the face" }) }), face)).toEqual({ score: 1, label: "Extrude the face" });
    for (const s of [0, -1, Number.NaN, null, undefined]) expect(suggestionOf(cmd("a", { suggest: () => s }), face)).toBeNull();
  });

  it("survives a throwing predicate, warning once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = cmd("bad", {
      when: () => {
        throw new Error("boom");
      },
      suggest: () => {
        throw new Error("boom");
      },
    });
    expect(applies(bad, face)).toBe(false);
    expect(applies(bad, face)).toBe(false);
    expect(suggestionOf(bad, face)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe("rankSuggestions", () => {
  const fillet = cmd("feature.fillet", { when: only("edge"), suggest: (c) => (only("edge")(c) ? 0.9 : 0) });
  const chamfer = cmd("feature.chamfer", { when: only("edge"), suggest: (c) => (only("edge")(c) ? 0.7 : 0) });
  const extrude = cmd("feature.extrude", { suggest: (c) => (only("face")(c) ? { score: 0.8, primary: true, reason: "A planar face" } : 0) });
  const hole = cmd("feature.hole", { suggest: (c) => (only("face")(c) ? 0.8 : 0) });

  it("keeps applicable, enabled commands that score above 0, best first", () => {
    const reg = setup(["tab", [fillet, chamfer, extrude, hole]]);
    expect(getSuggestions("tab", edges, 3, reg).map((s) => s.id)).toEqual(["feature.fillet", "feature.chamfer"]);
    const onFace = getSuggestions("tab", face, 3, reg);
    // Equal scores: the primary one first.
    expect(onFace.map((s) => s.id)).toEqual(["feature.extrude", "feature.hole"]);
    expect(onFace[0]).toMatchObject({ label: "feature.extrude", reason: "A planar face", primary: true, scope: "tab" });
  });

  it("leaves out disabled commands and honours the limit", () => {
    const off = cmd("feature.shell", { suggest: () => 0.95, enabled: () => false });
    const reg = setup(["tab", [off, fillet, chamfer, cmd("x", { suggest: () => 0.1 })]]);
    expect(getSuggestions("tab", edges, 2, reg).map((s) => s.id)).toEqual(["feature.fillet", "feature.chamfer"]);
    expect(getSuggestions("tab", edges, 0, reg)).toEqual([]);
  });

  it("uses the suggestion's own label and args", () => {
    const start = cmd("sketch.new", { label: "New sketch", suggest: (c) => (c["studio.empty"] ? { score: 1, label: "Start your part: Sketch on Top", args: { plane: "top" } } : 0) });
    const [s] = rankSuggestions([{ command: start, scope: "tab" }], { "studio.empty": true });
    expect(s).toMatchObject({ label: "Start your part: Sketch on Top", args: { plane: "top" } });
  });

  it("sees only the asked scope and the scopes outside it; ties keep the innermost first", () => {
    const docCmd = cmd("doc.thing", { suggest: () => 0.5 });
    const tabCmd = cmd("tab.thing", { suggest: () => 0.5 });
    const sketchCmd = cmd("sketch.thing", { suggest: () => 0.5 });
    const reg = setup(["document", [docCmd]], ["tab", [tabCmd]], ["sketch", [sketchCmd]]);
    expect(getSuggestions("tab", {}, 5, reg).map((s) => s.id)).toEqual(["tab.thing", "doc.thing"]);
    expect(getSuggestions("sketch", {}, 5, reg).map((s) => s.id)).toEqual(["sketch.thing", "tab.thing", "doc.thing"]);
  });
});

describe("runSuggestion", () => {
  it("runs the owner's latest definition with the suggestion's args, and nothing once it is gone or disabled", () => {
    const reg = new CommandRegistry();
    const first = vi.fn();
    const latest = vi.fn();
    let current = cmd("feature.fillet", { run: first, suggest: () => ({ score: 1, args: { radius: "2 mm" } }) });
    let enabled = true;
    const off = reg.register("tab", () => [current]);
    const [s] = getSuggestions("tab", {}, 1, reg);
    current = cmd("feature.fillet", { run: latest, enabled: () => enabled });
    expect(runSuggestion(s, reg)).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith({ radius: "2 mm" });
    enabled = false;
    expect(runSuggestion(s, reg)).toBe(false);
    off();
    expect(runSuggestion(s, reg)).toBe(false);
  });
});

describe("listCommands (the agent catalog)", () => {
  const Icon = Object.assign(() => null, { displayName: "Extrude" });
  const extrude = cmd("feature.extrude", {
    label: "Extrude",
    icon: Icon,
    description: "Adds or removes material by pushing a profile along a direction.",
    keywords: ["pad", "boss"],
    shortcut: "Shift+E",
    when: (c) => !c.readOnly,
    suggest: (c) => (only("face")(c) ? 0.8 : 0),
    params: {
      type: "object",
      properties: {
        profiles: { type: "array", items: { type: "string", format: "ref" }, minItems: 1, description: "Regions or planar faces" },
        depth: { type: "string", format: "expression", default: "10 mm" },
        operation: { type: "string", enum: ["new", "add", "remove", "intersect"] },
      },
      required: ["profiles"],
    },
  });
  const undo = cmd("edit.undo", { label: "Undo", group: "edit", enabled: () => false, disabledReason: () => "Nothing to undo" });

  it("is plain JSON: ids, labels, scopes, icon names, states and parameter schemas", () => {
    const reg = setup(["document", [undo]], ["tab", [extrude]]);
    const list = listCommands({}, reg);
    expect(JSON.parse(JSON.stringify(list))).toEqual(list);
    expect(list.map((c) => c.id)).toEqual(["feature.extrude", "edit.undo"]);
    expect(list[0]).toMatchObject({ label: "Extrude", scope: "tab", icon: "Extrude", shortcut: "Shift+E", enabled: true, keywords: ["pad", "boss"] });
    expect(list[0].params?.required).toEqual(["profiles"]);
    expect(list[1]).toMatchObject({ enabled: false, disabledReason: "Nothing to undo", scope: "document" });
    expect(list[1].icon).toBeUndefined();
  });

  it("evaluates when() and suggest() against a context, and can drop what does not apply", () => {
    const reg = setup(["tab", [extrude]]);
    expect(listCommands({ ctx: face }, reg)[0]).toMatchObject({ applicable: true, suggested: 0.8 });
    expect(listCommands({ ctx: { readOnly: true } }, reg)[0]).toMatchObject({ applicable: false });
    expect(listCommands({ ctx: { readOnly: true }, applicableOnly: true }, reg)).toEqual([]);
  });

  it("hands out copies, so a caller cannot change a command's schema", () => {
    const reg = setup(["tab", [extrude]]);
    const [info] = listCommands({}, reg);
    (info.params!.properties as Record<string, unknown>).depth = { type: "boolean" };
    expect(listCommands({}, reg)[0].params?.properties.depth).toMatchObject({ type: "string", format: "expression" });
  });

  it("follows what is mounted, and `within` hides inner scopes", () => {
    const reg = new CommandRegistry();
    reg.register("document", () => [undo]);
    const off = reg.register("sketch", () => [cmd("sketch.tool.line", { label: "Line" })]);
    expect(listCommands({ within: "tab" }, reg).map((c) => c.id)).toEqual(["edit.undo"]);
    expect(listCommands({}, reg).map((c) => c.id)).toEqual(["sketch.tool.line", "edit.undo"]);
    off();
    expect(listCommands({}, reg).map((c) => c.id)).toEqual(["edit.undo"]);
  });
});

describe("params in the shapes areas already write", () => {
  // Component's commands extend Command with a full object schema...
  interface StudioParamSchema {
    type: "object";
    properties: Record<string, { type: string; description: string; enum?: string[]; items?: { type: string } }>;
    required?: string[];
  }
  interface StudioCommand extends Command {
    description: string;
    params?: StudioParamSchema;
  }
  // ...and the data tabs' intersect it with a bare properties map.
  type DtCommand = Command & { description?: string; params?: Record<string, { type: string; description: string; enum?: string[] }> };

  it("type-checks both and reports both as object schemas", () => {
    const studio: StudioCommand = cmd("feature.fillet", {
      description: "Rounds edges.",
      params: { type: "object", properties: { edges: { type: "array", description: "Edges", items: { type: "string" } } }, required: ["edges"] },
    }) as StudioCommand;
    const dt: DtCommand = { ...cmd("mate.add"), params: { type: { type: "string", description: "Mate type", enum: ["fastened", "revolute"] } } };
    const reg = setup(["tab", [studio, dt]]);
    const [a, b] = listCommands({}, reg);
    expect(a.params).toEqual({ type: "object", properties: { edges: { type: "array", description: "Edges", items: { type: "string" } } }, required: ["edges"] });
    // A parameter may itself be called "type": its value is a schema, never a string.
    expect(b.params).toEqual({ type: "object", properties: { type: { type: "string", description: "Mate type", enum: ["fastened", "revolute"] } } });
    expect(normalizeParams(undefined)).toBeUndefined();
    expect(normalizeParams({ type: "string" } as never)).toBeUndefined();
  });
});
