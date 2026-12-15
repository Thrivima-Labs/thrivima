/**
 * R8-A: the DFM planner turns the hole checks' hints into ops: a thread
 * engagement fix sets the thread depth and the drill depth in one plan, a
 * floor fix takes the thread with the drill, and a tap-runout fix offers the
 * thread relief as its alternative.
 */
import { describe, expect, it } from "vitest";
import { planDfmFixes, type DfmIssue } from "./dfm";
import type { Document } from "./types";

const doc: Document = {
  id: "d1", name: "Plate", units: "mm",
  tabs: { ps: { id: "ps", name: "Plate", order: "a", kind: { type: "part_studio", variables: {}, features: { ha: { id: "ha", name: "Hole 1", order: "D", kind: "hole", suppressed: false, params: {} } } } } },
};
const host = { newId: (p: string) => `${p}1`, orderKeyBetween: (a: string | null) => `${a ?? ""}V` };
const issue = (id: string, fix: DfmIssue["fix"]): DfmIssue => ({ id, check: "cnc.thread_engagement", title: id, fix, waived: false } as unknown as DfmIssue);

describe("hole fix plans", () => {
  it("sets the thread depth and the drill depth together", () => {
    const { plans } = planDfmFixes(doc, "ps", [issue("dfm-a", { kind: "set_param", feature: "ha", key: "thread_depth", value: "12 mm", params: { depth: "14 mm" } } as DfmIssue["fix"])], host);
    expect(plans).toHaveLength(1);
    expect(plans[0].ops).toEqual([
      { op: "set_param", tab: "ps", feature: "ha", key: "thread_depth", value: { t: "expr", v: "12 mm" } },
      { op: "set_param", tab: "ps", feature: "ha", key: "depth", value: { t: "expr", v: "14 mm" } },
    ]);
  });

  it("offers the thread relief as the runout fix's alternative", () => {
    const { plans } = planDfmFixes(doc, "ps", [issue("dfm-b", { kind: "set_param", feature: "ha", key: "depth", value: "5.6 mm", alternatives: [{ params: { thread_relief: true } }] } as DfmIssue["fix"])], host);
    expect(plans[0].ops).toEqual([{ op: "set_param", tab: "ps", feature: "ha", key: "depth", value: { t: "expr", v: "5.6 mm" } }]);
    expect(plans[0].alternatives).toEqual([[{ op: "set_param", tab: "ps", feature: "ha", key: "thread_relief", value: { t: "bool", v: true } }]]);
  });

  it("lists advice-only hole issues as manual", () => {
    const { plans, manual } = planDfmFixes(doc, "ps", [issue("dfm-c", { kind: "advice", text: "Move the hole further from the edge, or pick a fastener with a smaller head (the Hole's Fastener)." })], host);
    expect(plans).toHaveLength(0);
    expect(manual[0].advice).toContain("smaller head");
  });
});
