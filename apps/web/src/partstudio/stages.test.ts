import { describe, expect, it } from "vitest";
import type { Feature, ParamValue } from "../doc/types";
import { bundleLabel, fixOf, nameList, relationsOf, STAGES, stageBarSpot, stageLayout, stagesOf, troubleOf, type StageId } from "./stages";

const refs = (...v: string[]): ParamValue => ({ t: "refs", v });
const choice = (v: string): ParamValue => ({ t: "choice", v });
const f = (id: string, kind: string, params: Record<string, ParamValue> = {}, over: Partial<Feature> = {}): Feature => ({ id, name: id, order: id, kind, params, suppressed: false, ...over });

/** The layout pass's bracket (e2e/lib/layoutDoc.mjs), as the document stores it. */
const bracket: Feature[] = [
  f("profile", "sketch", { plane: refs("plane:front") }),
  f("base", "extrude", { operation: choice("new"), profiles: refs("region:profile:p_e1+p_e2") }),
  f("mid", "plane", { reference: refs("plane:front") }),
  f("line", "sketch", { plane: refs("feature:mid") }),
  f("rib", "rib", { profiles: refs("sline:line:g") }),
  f("holes", "sketch", { plane: refs("plane:top") }),
  f("screws", "extrude", { operation: choice("remove"), profiles: refs("region:holes:h0", "region:holes:h1") }),
  f("hook", "sketch", { plane: refs("plane:right") }),
  f("boss", "extrude", { operation: choice("add"), profiles: refs("region:hook:o-i", "region:hook:i") }),
  f("bore", "extrude", { operation: choice("remove"), profiles: refs("region:hook:i") }),
  f("nose", "fillet", { edges: refs("edge:base.side.p_e2|base.side.p_e3") }),
  f("top", "fillet", { edges: refs("edge:base.side.p_e4|base.side.p_e5") }),
  f("heel", "fillet", { edges: refs("edge:base.side.p_e1|base.side.p_e6") }),
  f("sink", "chamfer", { edges: refs("edge:base.side.p_e3|screws.f3", "edge:base.side.p_e3|screws.side.h0") }),
];
const rel = relationsOf(bracket);
const stages = stagesOf(bracket, { relations: rel });
const stageNames = (s: StageId) => bracket.filter((x) => stages.get(x.id) === s).map((x) => x.id);

describe("relations", () => {
  it("reads who builds on whom from the references", () => {
    expect(rel.uses.get("base")).toEqual(["profile"]);
    expect(rel.uses.get("line")).toEqual(["mid"]);
    expect(rel.uses.get("sink")).toEqual(["base", "screws"]);
    expect(rel.usedBy.get("hook")).toEqual(["boss", "bore"]);
    expect(rel.usedBy.get("sink")).toEqual([]);
  });

  it("does not take a plane or an entity name for a feature", () => {
    const fs = [f("top", "sketch", { plane: refs("plane:top") }), f("x", "extrude", { profiles: refs("region:top:top") })];
    expect(relationsOf(fs).uses.get("top")).toEqual([]);
    expect(relationsOf(fs).uses.get("x")).toEqual(["top"]);
  });
});

describe("stages", () => {
  it("gives every feature exactly one stage", () => {
    expect(stages.size).toBe(bracket.length);
    for (const s of stages.values()) expect(STAGES.some((x) => x.id === s)).toBe(true);
  });

  it("sorts the bracket by intent", () => {
    expect(stageNames("base")).toEqual(["profile", "base"]);
    expect(stageNames("stiffen")).toEqual(["mid", "line", "rib"]);
    expect(stageNames("cut")).toEqual(["holes", "screws", "bore"]);
    expect(stageNames("add")).toEqual(["hook", "boss"]);
    expect(stageNames("finish")).toEqual(["nose", "top", "heel", "sink"]);
  });

  it("puts a sketch with its first user and one nothing uses in Not used yet", () => {
    const fs = [...bracket, f("idea", "sketch", { plane: refs("plane:top") })];
    const r = relationsOf(fs);
    expect(stagesOf(fs, { relations: r }).get("idea")).toBe("spare");
    expect(stages.get("hook")).toBe("add");
  });

  it("starts a part with the first solid even when the document says add, and with every 'new' after it", () => {
    const fs = [f("s", "sketch"), f("a", "extrude", { operation: choice("add"), profiles: refs("region:s:r") }), f("b", "extrude", { operation: choice("add"), profiles: refs("region:s:r") }), f("c", "extrude", { operation: choice("new"), profiles: refs("region:s:r") })];
    const st = stagesOf(fs, { relations: relationsOf(fs) });
    expect([st.get("a"), st.get("b"), st.get("c")]).toEqual(["base", "add", "base"]);
  });

  it("uses the rebuild's parts when it has them", () => {
    const fs = [f("a", "extrude"), f("b", "revolve"), f("c", "revolve")];
    const st = stagesOf(fs, { relations: relationsOf(fs), bodyIds: new Set(["a", "c"]) });
    expect([st.get("a"), st.get("b"), st.get("c")]).toEqual(["base", "add", "base"]);
  });

  it("files a pattern with what it repeats", () => {
    const fs = [f("a", "extrude"), f("h", "hole"), f("p", "linear_pattern", { targets: refs("feature:h") }), f("m", "mirror", { targets: refs("body:a") }), f("r", "rib"), f("pr", "circular_pattern", { targets: refs("feature:r") })];
    const st = stagesOf(fs, { relations: relationsOf(fs) });
    expect([st.get("p"), st.get("m"), st.get("pr")]).toEqual(["cut", "add", "stiffen"]);
  });

  it("knows mates, studies, imports and booleans", () => {
    const fs = [f("i", "import"), f("u", "boolean", { operation: choice("union") }), f("s", "boolean", { operation: choice("subtract") }), f("m", "mate", { type: choice("revolute") }), f("d", "deform"), f("sh", "shell")];
    const st = stagesOf(fs, { relations: relationsOf(fs) });
    expect(fs.map((x) => st.get(x.id))).toEqual(["base", "add", "cut", "place", "study", "finish"]);
  });
});

describe("the list as stages", () => {
  const groups = stageLayout(bracket, stages);

  it("shows the stages in stage order and keeps the rebuild order inside each", () => {
    expect(groups.map((g) => g.id)).toEqual(["base", "add", "cut", "stiffen", "finish"]);
    for (const g of groups) expect(g.members.map((m) => m.i)).toEqual([...g.members.map((m) => m.i)].sort((a, b) => a - b));
    expect(groups.flatMap((g) => g.members.map((m) => m.f.id)).sort()).toEqual(bracket.map((x) => x.id).sort());
  });

  it("gathers three or more like steps taken one after another", () => {
    const finish = groups.find((g) => g.id === "finish")!;
    expect(finish.items).toHaveLength(1);
    expect(finish.items[0].type).toBe("bundle");
    expect(finish.items[0].type === "bundle" && finish.items[0].members.map((m) => m.f.id)).toEqual(["nose", "top", "heel", "sink"]);
    expect(bundleLabel(finish.members, () => "Fillet")).toBe("Corner treatment");
  });

  it("leaves two alone, and does not gather across a gap in the rebuild", () => {
    const cut = groups.find((g) => g.id === "cut")!;
    expect(cut.items.every((i) => i.type === "feature")).toBe(true);
    const fs = [f("a", "extrude"), f("h1", "hole"), f("h2", "hole"), f("x", "fillet"), f("h3", "hole")];
    const g = stageLayout(fs, stagesOf(fs, { relations: relationsOf(fs) })).find((x) => x.id === "cut")!;
    expect(g.items.map((i) => i.type)).toEqual(["feature", "feature", "feature"]);
  });

  it("names other gathered runs by their type", () => {
    const m = [{ f: f("h", "hole"), i: 0 }];
    expect(bundleLabel(m, () => "Hole")).toBe("Holes");
    expect(bundleLabel(m, () => "Extrude cut")).toBe("Extrude cuts");
  });

  it("places the rollback bar on the row that holds the last rebuilt feature", () => {
    const open = () => true;
    const last = bracket.length - 1;
    expect(stageBarSpot(groups, -1, last, open, open)).toEqual({ at: "top" });
    expect(stageBarSpot(groups, last, last, open, open)).toEqual({ at: "end" });
    expect(stageBarSpot(groups, 4, last, open, open)).toEqual({ at: "after", key: "feature:rib" });
    expect(stageBarSpot(groups, 4, last, (s) => s !== "stiffen", open)).toEqual({ at: "after", key: "stage:stiffen" });
    expect(stageBarSpot(groups, 11, last, open, () => false)).toEqual({ at: "after", key: "bundle:nose" });
    expect(stageBarSpot(groups, 11, last, open, open)).toEqual({ at: "after", key: "feature:top" });
  });
});

describe("trouble", () => {
  it("tells a cause from a consequence", () => {
    const bad = new Set(["screws", "top", "sink"]);
    const t = troubleOf(bracket, (id) => bad.has(id), rel);
    expect(t.get("screws")).toEqual({ blockedBy: [], blocks: ["sink"] });
    expect(t.get("sink")).toEqual({ blockedBy: ["screws"], blocks: [] });
    expect(t.get("top")).toEqual({ blockedBy: [], blocks: [] });
    expect(t.has("base")).toBe(false);
  });

  it("follows a chain back to its first cause", () => {
    const fs = [f("s", "sketch"), f("a", "extrude", { profiles: refs("region:s:r") }), f("b", "fillet", { edges: refs("edge:a.x|a.y") }), f("c", "chamfer", { edges: refs("edge:b.x|a.y") })];
    const t = troubleOf(fs, (id) => id !== "s", relationsOf(fs));
    expect(t.get("a")).toEqual({ blockedBy: [], blocks: ["b", "c"] });
    expect(t.get("c")?.blockedBy).toEqual(["a"]);
  });

  it("reads the size that would work, and the fix for a lost reference", () => {
    expect(fixOf("Fillet 30 mm refused: the largest fillet on those 2 edges is 4.92 mm. Nearest legal: 4.9 mm. Fillet failed at 30 mm")).toBe("Try 4.9 mm or less");
    expect(fixOf("region `gone` no longer exists — reselect it")).toBe("Pick its references again");
    expect(fixOf("something else")).toBeNull();
  });

  it("lists names without running on", () => {
    expect(nameList(["A"])).toBe("A");
    expect(nameList(["A", "B"])).toBe("A and B");
    expect(nameList(["A", "B", "C", "D"])).toBe("A, B and 2 more");
  });
});
