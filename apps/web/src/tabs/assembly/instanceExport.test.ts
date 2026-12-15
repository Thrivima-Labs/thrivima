import { describe, expect, it } from "vitest";
import type { RegenBody } from "../../partstudio/regen";
import { assemblyPartFiles } from "./instanceExport";
import type { Instance } from "./model";

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const inst = (id: string, part: string, extra: Partial<Instance> = {}): Instance =>
  ({ id, name: id, source: { tab: "ps", part }, transform: I, fixed: false, ...extra }) as unknown as Instance;
const body = (id: string, name: string, kind = "solid"): RegenBody =>
  ({ id, name, kind, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: null }) as unknown as RegenBody;

describe("assemblyPartFiles", () => {
  it("lists each distinct part once with its count, leaving out suppressed, surface and sub-assembly instances", () => {
    const bodies: Record<string, RegenBody> = { servo: body("servo", "Servo"), cap: body("cap", "Knee cap"), skin: body("skin", "Skin", "surface") };
    const list = [
      inst("s1", "servo"), inst("s2", "servo"), inst("s3", "servo", { suppressed: true }),
      inst("c1", "cap"), inst("c2", "cap", { source: { tab: "ps", part: "cap", configuration: "Long" } } as Partial<Instance>),
      inst("k1", "skin"), inst("sub", "x", { kind: "assembly" } as Partial<Instance>),
    ];
    const files = assemblyPartFiles(list, (i) => bodies[i.source.part], (_, b) => b.name ?? "", (i) => i.source.tab);
    expect(files.map((f) => [f.name, f.count])).toEqual([["Knee cap", 1], ["Knee cap", 1], ["Servo", 2]]);
  });
});
