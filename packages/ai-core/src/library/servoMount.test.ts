import { describe, expect, it } from "vitest";
import type { Document } from "../types";
import { resolveItem } from "./catalog";
import { runRecipe } from "./csg";
import { MOUNT_KINDS, mountValues, planServoMount, SERVO_MOUNT_SOURCE } from "./servoMount";

const pick = (c: string) => {
  const r = resolveItem("servo", c);
  if (!r.pick) throw new Error(r.error);
  return r.pick;
};
const nums = (v: Record<string, string>) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Number.parseFloat(x)]));

describe("servo mount generator", () => {
  it("takes the STS3215's real screw pattern and size from its recipe", () => {
    const v = mountValues(pick("sts3215"), { kind: "pocket" });
    expect(v).toMatchObject({ case_l: "45.4 mm", case_w: "24.8 mm", case_h: "28.8 mm", out_x: "12.5 mm", top_x0: "-8.3 mm", top_x1: "-29 mm", bot_x0: "-8.3 mm", bot_x1: "-32.8 mm", hole_y: "20.5 mm", horn_bc: "14 mm", screw_clear: "2.2 mm" });
  });

  it("makes geometry for every mount of every servo", () => {
    for (const s of ["sts3215", "mg996r", "sg90"]) {
      for (const k of MOUNT_KINDS) {
        const t = runRecipe(SERVO_MOUNT_SOURCE, nums(mountValues(pick(s), { kind: k.value })));
        expect(t.type).toBe("union");
        expect((t as { children: unknown[] }).children.length).toBeGreaterThan(0);
      }
    }
  });

  it("is one remove feature placed on the picked face at the picked axis", () => {
    const doc = { id: "d", name: "d", tabs: { ps: { id: "ps", name: "Bracket", order: "V", kind: { type: "part_studio", variables: {}, features: {} } } } } as unknown as Document;
    let n = 0;
    const { ops, feature } = planServoMount({ doc, newId: (p) => `${p}${++n}`, between: () => "V" }, "ps", pick("sts3215"), { face: "face:f1.end", axis: "edge:f2.side.0", angle: 90 }, { kind: "horn", plate: 5 });
    expect(ops).toHaveLength(1);
    expect(feature.kind).toBe("script");
    expect(feature.name).toBe("Servo mount (Feetech STS3215, horn plate)");
    expect(feature.params.operation).toEqual({ t: "choice", v: "remove" });
    expect(feature.params.placement).toEqual({ t: "refs", v: ["face:f1.end"] });
    expect(feature.params.placement_axis).toEqual({ t: "refs", v: ["edge:f2.side.0"] });
    expect(feature.params.placement_angle).toEqual({ t: "expr", v: "90 deg" });
  });
});
