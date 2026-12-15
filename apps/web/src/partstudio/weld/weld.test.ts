import { describe, expect, it, vi } from "vitest";
import type { MenuActionItem } from "../../ui";
import type { CommandIndex, StudioCommand } from "../commands";
import { memberEndFaces, memberEndLabel, memberParts, weldCandidates, weldMenuItems, weldReason, withOverrides } from "./weldCommands";

const m = (kind?: "member" | "end_cap" | "gusset") => ({ feature: "fr", profile: "2020", label: "2020 extrusion", length: 400, angles: [0, 0] as [number, number], ...(kind ? { kind } : {}) });
const members = { "fr.m0": m(), "fr.m1": m("member"), "cap.0": m("end_cap"), "gu.0": m("gusset") };
const api = { readOnly: false, sketching: false, local: false };

const cmd = (id: string, reasonFor?: (a: unknown) => string | null): StudioCommand => ({ id, label: id, group: "feature", icon: (() => null) as never, description: "", run: vi.fn(), ...(reasonFor ? { reasonFor } : {}) });
const index = (ids: string[]): CommandIndex => new Map(ids.map((id) => [id, cmd(id, id === "feature.gusset" ? (a) => weldReason(api, members, "gusset", a) : undefined)] as const));
const all = index(["feature.trim_extend", "feature.gusset", "feature.weld_bead", "feature.end_cap"]);

describe("weldment commands", () => {
  it("say why they can't run: view only, a sketch open, no server, no frame, a gusset of three", () => {
    expect(weldReason({ ...api, readOnly: true }, members, "trim_extend")).toMatch(/View only/);
    expect(weldReason({ ...api, sketching: true }, members, "end_cap")).toMatch(/Finish or cancel the sketch/);
    expect(weldReason({ ...api, local: true }, members, "gusset")).toBe("Requires a Thrivima server");
    expect(weldReason(api, {}, "weld_bead")).toMatch(/Add a Frame first/);
    expect(weldReason(api, { "cap.0": m("end_cap") }, "trim_extend")).toMatch(/Add a Frame first/);
    expect(weldReason(api, members, "gusset", { params: { members: ["body:a", "body:b", "body:c"] } })).toMatch(/exactly two/);
    expect(weldReason(api, members, "gusset", { params: { members: ["body:fr.m0", "body:fr.m1"] } })).toBeNull();
  });

  it("tell members from plates, and member ends from other faces", () => {
    expect(memberParts(members, ["fr.m0", "cap.0", "gu.0", "fr.m1", "other"])).toEqual(["fr.m0", "fr.m1"]);
    expect(memberEndFaces(members, ["face:fr.m0.start", "face:fr.m1.end", "face:fr.m0.s2", "face:cap.0.end", "face:x.end"])).toEqual(["face:fr.m0.start", "face:fr.m1.end"]);
  });

  it("offer Trim / extend, Gusset and Weld bead on members, End cap on a member's end, with them preselected", () => {
    const labels = (items: ReturnType<typeof weldMenuItems>) => items.map((i) => (i as MenuActionItem).label);
    expect(labels(weldMenuItems(all, ["fr.m0"], ["face:fr.m0.s1"], members))).toEqual(["Trim / extend this member", "Gusset", "Weld bead"]);
    expect(labels(weldMenuItems(all, ["fr.m0", "fr.m1"], ["body:fr.m0", "body:fr.m1"], members))).toEqual(["Trim / extend 2 members", "Gusset between these members", "Weld 2 parts"]);
    expect(labels(weldMenuItems(all, ["fr.m0"], ["face:fr.m0.end"], members))).toEqual(["End cap on this end", "Trim / extend this member", "Gusset", "Weld bead"]);
    // A gusset with its member: Weld bead only (plates aren't trimmed or gusseted).
    expect(labels(weldMenuItems(all, ["fr.m0", "gu.0"], ["body:fr.m0", "body:gu.0"], members))).toEqual(["Weld 2 parts"]);
    expect(weldMenuItems(all, ["box"], ["body:box"], members)).toEqual([]);
    const gusset = weldMenuItems(all, ["fr.m0", "fr.m1"], ["body:fr.m0", "body:fr.m1"], members).find((i) => (i as MenuActionItem).label.startsWith("Gusset")) as MenuActionItem;
    gusset.onSelect?.();
    expect(all.get("feature.gusset")!.run).toHaveBeenCalledWith({ params: { members: ["body:fr.m0", "body:fr.m1"] } });
  });

  it("list only member ends for an End cap, members first for Trim / extend, and name the ends by their part", () => {
    expect(weldCandidates("end_cap", "faces", ["face:fr.m0.s1", "face:fr.m0.end", "face:cap.0.end", "face:fr.m1.start"], members)).toEqual(["face:fr.m0.end", "face:fr.m1.start"]);
    expect(weldCandidates("trim_extend", "bodies", ["body:box", "body:fr.m1", "body:cap.0", "body:fr.m0"], members)).toEqual(["body:fr.m1", "body:fr.m0", "body:box", "body:cap.0"]);
    expect(weldCandidates("extrude", "faces", ["face:x"], members)).toEqual(["face:x"]);
    expect(memberEndLabel("face:fr.m0.end", members, () => "2020 extrusion 1")).toBe("2020 extrusion 1 · end");
    expect(memberEndLabel("face:fr.m0.s2", members, () => "x")).toBeNull();
  });

  it("take the place of the catalogue's generic commands of the same id", () => {
    const out = withOverrides([{ id: "feature.frame", v: 1 }, { id: "feature.gusset", v: 1 }], [{ id: "feature.gusset", v: 2 }]);
    expect(out).toEqual([{ id: "feature.frame", v: 1 }, { id: "feature.gusset", v: 2 }]);
  });

  it("draw their glyphs on the grid", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const icons = await import("./icons");
    expect(Object.keys(icons).sort()).toEqual(["EndCap", "Gusset", "ProfileLibrary", "TrimExtend", "WeldBead"]);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([]);
    warn.mockRestore();
  });
});
