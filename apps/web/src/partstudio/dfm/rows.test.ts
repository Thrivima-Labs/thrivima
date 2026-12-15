import { describe, expect, it } from "vitest";
import type { DfmIssue } from "@graphicad/ai-core/src/dfm";
import { countIssues, countsByPart, formatValue, groupIssues, measuredText, mergeRow, readable, sections, settle } from "./rows";
import { ndjsonLines } from "./ndjson";

const issue = (o: Partial<DfmIssue>): DfmIssue => ({
  id: "dfm-1", check: "im.draft", check_label: "Draft", process: "injection_molding", part: "p1", part_name: "Housing", severity: "error",
  title: "Draft 0° < 0.5°", message: "", measured: 0, limit: 0.5, unit: "deg", bound: "min", faces: ["face:a"], edges: [], at: null, features: [],
  rule: "draft_min_deg", rule_label: "Minimum draft", rule_pack: "injection_molding@1", material: "ABS", guideline: "Draft at least 0.5°",
  source: { id: "protolabs_im", publisher: "Protolabs" }, fix: null, waived: false, ...o,
});

describe("rows", () => {
  it("groups instances of a rule into one row named after the worst", () => {
    const rows = groupIssues([issue({ id: "a", measured: 0.2, title: "Draft 0.2° < 0.5°" }), issue({ id: "b", measured: 0, title: "Draft 0° < 0.5°" }), issue({ id: "c", check: "im.wall", rule: "wall_min", title: "Wall 0.6 mm < 1.143 mm", unit: "mm", measured: 0.6, limit: 1.143 })]);
    expect(rows).toHaveLength(2);
    const draft = rows.find((r) => r.check === "im.draft")!;
    expect(draft.issues).toHaveLength(2);
    expect(draft.measured).toBe(0);
    expect(draft.title).toBe("Draft 0° < 0.5° ×2");
  });

  it("keeps waived instances in their own greyed row with the reasons, and never counts them", () => {
    const list = [issue({ id: "a" }), issue({ id: "b", waived: true, waiver: { issue: "b", reason: "Polished", author: "Ada", at: "" } }), issue({ id: "c", severity: "warning", part: "p2" })];
    const s = sections(list, []);
    expect(s.errors).toHaveLength(1);
    expect(s.warnings).toHaveLength(1);
    expect(s.waived[0].reasons).toEqual(["Polished"]);
    expect(countIssues(list)).toEqual({ errors: 1, warnings: 1, waived: 1 });
    expect(countsByPart(list)).toEqual({ p1: { errors: 1, warnings: 0, waived: 1 }, p2: { errors: 0, warnings: 1, waived: 0 } });
  });

  it("sorts check rows into passed, waiting, not applicable and failed", () => {
    const row = (status: "pass" | "stale" | "n/a" | "error") => ({ part: "p", part_name: "P", process: "fdm", check: `fdm.${status}`, label: status, tier: "cheap" as const, status, count: 0, waived: 0, ms: 0, cached: false, note: null });
    const s = sections([], [row("pass"), row("stale"), row("n/a"), row("error")]);
    expect([s.passed.length, s.stale.length, s.notApplicable.length, s.failed.length]).toEqual([1, 1, 1, 1]);
  });

  it("formats measurements in the document's units with the limit and its bound", () => {
    expect(formatValue(1.143, "mm")).toBe("1.143 mm");
    expect(formatValue(0.6, "mm")).toBe("0.60 mm");
    expect(formatValue(25.4, "mm", "in")).toBe("1.000 in");
    expect(formatValue(0.5, "deg")).toBe("0.5°");
    expect(formatValue(38.04, "mm²")).toBe("38 mm²");
    expect(formatValue(null, "mm")).toBe("—");
    expect(measuredText({ measured: 0, limit: 0.5, unit: "deg", bound: "min" })).toBe("0° · limit 0.5° minimum");
  });

  it("names refs in messages the way the viewport does", () => {
    expect(readable("face:a.side has 0° of draft", ["face:a.side"], () => "Side face of Extrude 1")).toBe("Side face of Extrude 1 has 0° of draft");
  });

  it("merges streamed rows, keeping a stale check's previous issues until it runs again", () => {
    const wall = issue({ id: "w", check: "im.wall" });
    let r = mergeRow({ checks: [], issues: [wall] }, { part: "p1", part_name: "Housing", process: "injection_molding", check: "im.wall", label: "Wall", tier: "expensive", status: "stale", count: 0, waived: 0, ms: 0, cached: false, note: "idle", issues: [] });
    expect(r.issues.map((i) => i.id)).toEqual(["w"]);
    r = mergeRow(r, { part: "p1", part_name: "Housing", process: "injection_molding", check: "im.draft", label: "Draft", tier: "cheap", status: "fail", count: 1, waived: 0, ms: 0, cached: false, note: null, issues: [issue({ id: "d" })] });
    expect(r.issues.map((i) => i.id).sort()).toEqual(["d", "w"]);
    const done = settle(r, { checks: r.checks, issues: [issue({ id: "d" })] });
    expect(done.issues.map((i) => i.id).sort()).toEqual(["d", "w"]);
  });

  it("reads NDJSON across chunk boundaries", () => {
    const a = ndjsonLines('{"type":"start"}\n{"type":"che');
    expect(a.events).toEqual([{ type: "start" }]);
    const b = ndjsonLines(`${a.rest}ck"}\n\nnot json\n`);
    expect(b.events).toEqual([{ type: "check" }]);
    expect(b.rest).toBe("");
  });
});
