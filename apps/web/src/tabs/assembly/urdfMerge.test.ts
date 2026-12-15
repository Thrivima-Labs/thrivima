import { describe, expect, it } from "vitest";
import type { UrdfInput, UrdfJoint } from "./urdf";
import { mergeFastenedParts } from "./urdfMerge";

const part = (name: string) => ({ name, positions: new Float32Array(9), indices: null, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], density: 1 });
const frame = { origin: [0, 0, 0] as [number, number, number], x: [1, 0, 0] as [number, number, number], z: [0, 0, 1] as [number, number, number] };
const j = (id: string, kind: UrdfJoint["kind"], parent: string, child: string): UrdfJoint => ({ id, name: id, kind, parent, child, frame });

describe("fastened hardware folds into its link (R5F-28)", () => {
  it("merges screws and nuts into the link they are fastened to, keeps groups and moving parts apart", () => {
    const input: UrdfInput = {
      robotName: "r", root: "base",
      links: [
        { id: "base", name: "Base", parts: [part("base")] },
        { id: "arm", name: "Arm", parts: [part("arm")] },
        { id: "solo:s1", name: "Screw 1", parts: [part("s1")] },
        { id: "solo:s2", name: "Screw 2", parts: [part("s2")] },
        { id: "solo:n1", name: "Nut 1", parts: [part("n1")] },
        { id: "solo:horn", name: "Horn", parts: [part("horn")] },
        { id: "solo:s3", name: "Horn screw", parts: [part("s3")] },
      ],
      joints: [
        j("J1", "revolute", "base", "arm"),
        j("f1", "fastened", "base", "solo:s1"), j("f2", "fastened", "solo:s1", "solo:n1"), j("f3", "fastened", "arm", "solo:s2"),
        // A part a joint moves (a horn) keeps its own link and takes its screw.
        j("J2", "revolute", "arm", "solo:horn"), j("f4", "fastened", "solo:horn", "solo:s3"),
      ],
    };
    const { input: out, merged } = mergeFastenedParts(input);
    expect(merged).toBe(4);
    expect(out.links.map((l) => [l.id, l.parts.map((p) => p.name)])).toEqual([["base", ["base", "s1", "n1"]], ["arm", ["arm", "s2"]], ["solo:horn", ["horn", "s3"]]]);
    expect(out.joints.map((x) => x.id)).toEqual(["J1", "J2"]);
  });
});
