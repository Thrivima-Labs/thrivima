import { initSync } from "@graphicad/wasm";
import { csvEdit, designTable, tableCsv } from "@graphicad/ai-core/src/designTable";
import { beforeAll, describe, expect, it } from "vitest";
import type { Feature, PartStudio } from "../../doc/types";
import { local } from "../../kernel/local";
import { catalog } from "../catalog";
import { cellEdit, cellKey, cellText, columnChoices, moveCell, pasteEdit, placeErrors, plan, tableContext, toggled } from "./designGrid";

// Node has no fetch for the binary: the app's wasm module, initialised from the file.
const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const evaluate = (e: string, v: Record<string, string>) => local.expr(e, v) as ReturnType<NonNullable<Parameters<typeof tableContext>[2]>>;
const feature = (id: string, name: string, kind: string, order: string, params: Feature["params"] = {}): Feature => ({ id, name, kind, order, params, suppressed: false });
/** A bracket: two variables, a pad's depth overridden in Large, a fillet suppressed in Small. */
const bracket = (): PartStudio => ({
  variables: { width: "60 mm", holes: "4" },
  features: {
    pad: feature("pad", "Pad", "extrude", "a1", { depth: { t: "expr", v: "10 mm" } }),
    round: feature("round", "Round", "fillet", "a2", { radius: { t: "expr", v: "2 mm" } }),
  },
  configurations: { Small: { width: "40 mm", "@round.suppressed": "true" }, Large: { width: "90 mm", "@pad.depth": "15 mm" } },
} as unknown as PartStudio);
const doc = { variables: {}, units: "mm" as const };
const ctxOf = (ps: PartStudio) => tableContext(doc, ps, evaluate);
const tableOf = (ps: PartStudio) => designTable(ps as never, catalog() as never, ctxOf(ps).varDim);

describe("design table grid", () => {
  it("moves like a spreadsheet: arrows stop at the edges, Tab wraps rows and leaves at the ends", () => {
    expect(moveCell({ row: 0, col: 0 }, "up", 3, 4)).toBeNull();
    expect(moveCell({ row: 0, col: 0 }, "down", 3, 4)).toEqual({ row: 1, col: 0 });
    expect(moveCell({ row: 1, col: 3 }, "right", 3, 4)).toBeNull();
    expect(moveCell({ row: 1, col: 3 }, "next", 3, 4)).toEqual({ row: 2, col: 0 });
    expect(moveCell({ row: 1, col: 0 }, "prev", 3, 4)).toEqual({ row: 0, col: 3 });
    expect(moveCell({ row: 2, col: 3 }, "next", 3, 4)).toBeNull();
    expect(moveCell({ row: 2, col: 1 }, "end", 3, 4)).toEqual({ row: 2, col: 3 });
  });

  it("reads rows Default, Small, Large and columns variables, then feature parameters and suppression in tree order", () => {
    const t = tableOf(bracket());
    expect(t.rows.map((r) => r.name)).toEqual(["Default", "Small", "Large"]);
    expect(t.columns.map((c) => [c.header, c.kind])).toEqual([["width", "variable"], ["holes", "variable"], ["Pad.depth", "parameter"], ["Round.suppressed", "suppression"]]);
    expect(cellText(t.columns[3], t.rows[1].cells["@round.suppressed"])).toBe("suppressed");
  });

  it("plans a typed cell as one change: a configuration's override, or the model itself on Default", () => {
    const ps = bracket();
    const t = tableOf(ps);
    const large = plan(ps, "ps", catalog(), cellEdit(t, { row: 2, col: 0 }, "80"), ctxOf(ps));
    expect(large.errors).toEqual([]);
    expect(large.ops).toEqual([{ op: "set_config_value", tab: "ps", configuration: "Large", name: "width", expr: "80 mm" }]);
    const def = plan(ps, "ps", catalog(), cellEdit(t, { row: 0, col: 2 }, "12 mm"), ctxOf(ps));
    expect(def.ops).toEqual([{ op: "set_param", tab: "ps", feature: "pad", key: "depth", value: { t: "expr", v: "12 mm" } }]);
    const off = plan(ps, "ps", catalog(), cellEdit(t, { row: 2, col: 3 }, "suppressed"), ctxOf(ps));
    expect(off.ops[0]).toEqual({ op: "set_config_value", tab: "ps", configuration: "Large", name: "@round.suppressed", expr: "true" });
    // Clearing a cell goes back to Default.
    expect(plan(ps, "ps", catalog(), cellEdit(t, { row: 2, col: 2 }, ""), ctxOf(ps)).ops).toEqual([{ op: "set_config_value", tab: "ps", configuration: "Large", name: "@pad.depth", expr: null }]);
  });

  it("puts a bad cell's error on that cell and plans nothing", () => {
    const ps = bracket();
    const t = tableOf(ps);
    const bad = plan(ps, "ps", catalog(), cellEdit(t, { row: 1, col: 2 }, "30 deg"), ctxOf(ps));
    expect(bad.ops).toEqual([]);
    const { cells, other } = placeErrors(t, bad.errors);
    expect(other).toEqual([]);
    expect(cells.get(cellKey("Small", "@pad.depth"))).toMatch(/unit mismatch.*Pad\.depth is a length/);
    const typo = plan(ps, "ps", catalog(), cellEdit(t, { row: 1, col: 0 }, "widht * 2"), ctxOf(ps));
    expect(placeErrors(t, typo.errors).cells.get(cellKey("Small", "width"))).toMatch(/does not evaluate/);
    const word = plan(ps, "ps", catalog(), cellEdit(t, { row: 1, col: 3 }, "maybe"), ctxOf(ps));
    expect(placeErrors(t, word.errors).cells.get(cellKey("Small", "@round.suppressed"))).toMatch(/not suppressed or active/);
    const empty = plan(ps, "ps", catalog(), cellEdit(t, { row: 0, col: 0 }, ""), ctxOf(ps));
    expect(placeErrors(t, empty.errors).cells.get(cellKey("Default", "width"))).toMatch(/can't be empty/);
  });

  it("toggles on/off cells with Space: Default flips, a configuration goes off the default, back, then to Default", () => {
    const t = tableOf(bracket());
    const sup = t.columns[3];
    expect(toggled(sup, true, "false")).toBe("suppressed");
    expect(toggled(sup, true, "true")).toBe("active");
    expect(toggled(sup, false, "")).toBe("suppressed");
    expect(toggled(sup, false, "true")).toBe("active");
    expect(toggled(sup, false, "false")).toBe("");
  });

  it("pastes a block from the focused cell, counts what falls off the edge, and merges a whole table by name", () => {
    const ps = bracket();
    const t = tableOf(ps);
    const block = pasteEdit(t, { row: 1, col: 0 }, "45 mm\t6\n95 mm\t8\nextra\t9\n");
    expect(block.whole).toBe(false);
    expect(block.cells).toBe(4);
    expect(block.dropped).toBe(2);
    expect(block.edit?.rows).toEqual({ Small: { width: "45 mm", holes: "6" }, Large: { width: "95 mm", holes: "8" } });
    expect(plan(ps, "ps", catalog(), block.edit!, ctxOf(ps)).ops).toHaveLength(4);
    const whole = pasteEdit(t, { row: 0, col: 0 }, "Configuration\twidth\tRound.suppressed\nTiny\t20 mm\tsuppressed\n");
    expect(whole.whole).toBe(true);
    expect(whole.edit?.rows).toEqual({ Tiny: { width: "20 mm", "Round.suppressed": "suppressed" } });
    const p2 = plan(ps, "ps", catalog(), whole.edit!, ctxOf(ps));
    expect(p2.errors).toEqual([]);
    expect(p2.touched).toEqual(["Tiny"]);
  });

  it("round-trips through CSV with no change, and offers only columns not shown yet", () => {
    const ps = bracket();
    const t = tableOf(ps);
    const csv = tableCsv(t);
    expect(csv.split("\n")[0]).toBe("Configuration,width,holes,Pad.depth,Round.suppressed");
    const { edit } = csvEdit(csv);
    expect(plan(ps, "ps", catalog(), edit!, ctxOf(ps)).ops).toEqual([]);
    const choices = columnChoices(ps, catalog(), t);
    const pad = choices.find((c) => c.name === "Pad")!;
    expect(pad.params.map((p) => p.key)).not.toContain("depth");
    expect(pad.params.map((p) => p.key)).toContain("suppressed");
    expect(pad.params.map((p) => p.key)).not.toContain("profiles");
    expect(choices.find((c) => c.name === "Round")!.params.map((p) => p.key)).not.toContain("suppressed");
  });
});
