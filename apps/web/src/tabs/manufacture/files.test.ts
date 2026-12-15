import { strFromU8, unzipSync, unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { jobFiles, nestSheets } from "@graphicad/ai-core/src/manufacture";
import { assembly, doc, instance, sheetBody, studio } from "@graphicad/ai-core/src/manufacture/testkit";
import { deflate, fileSlug, zipFiles } from "./files";
import { toRegenView } from "./load";

describe("manufacture files", () => {
  it("zips a nest job: every file back byte for byte, in folders", () => {
    const s = studio("ps1", "Chassis", [sheetBody("b1", "Side plate", 400, 300, 2, [{ x: 50, y: 50, r: 10 }])]);
    const r = nestSheets(doc([s], [assembly("a1", "Robot", [instance("i1", "S1", "ps1", "b1"), instance("i2", "S2", "ps1", "b1")])]), { sheet: [1000, 700] });
    const files = jobFiles(r, { generated: "x", document: "Robot" });
    const unzipped = unzipSync(zipFiles(files));
    expect(Object.keys(unzipped).sort()).toEqual(files.map((f) => f.path).sort());
    for (const f of files) expect(strFromU8(unzipped[f.path])).toBe(f.text);
    expect(Object.keys(unzipped).some((n) => n.startsWith("sheets/") && n.endsWith(".dxf"))).toBe(true);
  });

  it("deflates picture data the PDF can inflate", () => {
    const raw = new Uint8Array(3000).map((_, i) => (i % 7) * 30);
    expect(Array.from(unzlibSync(deflate(raw)))).toEqual(Array.from(raw));
  });

  it("names downloads", () => {
    expect(fileSlug("My Robot – v2!")).toBe("my-robot-v2");
    expect(fileSlug("")).toBe("document");
  });

  it("reads the server's rebuild as the tools do: meshes, faces, volume and the sheet's flat", () => {
    const body = sheetBody("b1", "Plate", 100, 50, 2);
    const view = toRegenView({
      bodies: [{ id: "b1", name: "Plate", kind: "solid", positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(), indices: new Uint32Array([0, 1, 2]), faces: [], faceInfo: [{ ref: "face:b1.top", start: 0, count: 1, type: "plane", area: 5000, normal: [0, 0, 1], origin: [0, 0, 2] }], edges: [], mass: { volume: 10000, area: 11000, com: [50, 25, 1] }, sheet: body.sheet }],
      features: {},
      members: { m: { feature: "f", profile: "shs", label: "SHS", length: 10, angles: [0, 0] } },
    });
    expect(view.bodies[0]).toMatchObject({ id: "b1", volume: 10000, faces: [{ ref: "face:b1.top", type: "plane", area: 5000 }] });
    expect(view.bodies[0].mesh!.indices).toHaveLength(3);
    expect(view.bodies[0].sheet?.flat?.size).toEqual([100, 50]);
    expect(view.members).toHaveProperty("m");
  });
});
