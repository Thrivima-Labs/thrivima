import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { canMeshExport, fileBase, meshOf, partFileNames, partFilesArchive, type PartFile } from "./exportBody";

describe("exportBody", () => {
  it("names a download after the part, and refuses an empty mesh", () => {
    expect(fileBase({ id: "b1", name: "Hull" }, { name: "RC Boat Hull" })).toBe("RC Boat Hull");
    expect(canMeshExport({ positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) })).toBe(true);
    expect(canMeshExport({ positions: new Float32Array(), indices: null })).toBe(false);
    const m = meshOf({ name: "Hull", positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }, "Hull");
    expect(m.name).toBe("Hull");
    expect(m.positions).toHaveLength(9);
  });
});

const tri = (x: number): PartFile["mesh"] => ({ positions: new Float32Array([x, 0, 0, x + 10, 0, 0, x, 10, 5]), indices: null });

describe("each part as its own file", () => {
  it("names files after the parts, with counts, and never twice the same", () => {
    const files: PartFile[] = [
      { name: "Knee cap", count: 4, mesh: tri(0) },
      { name: "Knee cap", count: 4, mesh: tri(0) },
      { name: "Body/upper", count: 1, mesh: tri(0) },
      { name: "", count: 1, mesh: tri(0) },
    ];
    expect(partFileNames(files, "stl")).toEqual(["Knee cap x4.stl", "Knee cap (2) x4.stl", "Body upper.stl", "part.stl"]);
  });

  it("zips one STL per part, each in its own frame", () => {
    const a = partFilesArchive([{ name: "A", count: 2, mesh: tri(100) }, { name: "B", count: 1, mesh: tri(0) }], "stl-zip");
    expect(a.ext).toBe("zip");
    const z = unzipSync(a.data);
    expect(Object.keys(z).sort()).toEqual(["A x2.stl", "B.stl"]);
    expect(z["A x2.stl"].length).toBe(84 + 50);
    // The vertex is where the part has it: not moved.
    expect(new DataView(z["A x2.stl"].buffer, z["A x2.stl"].byteOffset).getFloat32(84 + 12, true)).toBe(100);
  });

  it("puts each part (times its count) in one 3MF, side by side on the plate", () => {
    const a = partFilesArchive([{ name: "A", count: 2, mesh: tri(100) }, { name: "B", count: 1, mesh: tri(0) }], "3mf");
    expect(a.ext).toBe("3mf");
    const model = strFromU8(unzipSync(a.data)["3D/3dmodel.model"]);
    expect(model.match(/<object /g)).toHaveLength(3);
    const xs = [...model.matchAll(/<vertex x="([-\d.e]+)" y="([-\d.e]+)" z="([-\d.e]+)"/g)].map((m) => [Number(m[1]), Number(m[3])]);
    // Three objects of 10 mm, 5 mm apart, from x = 0; all resting on z = 0.
    expect(Math.min(...xs.map((v) => v[0]))).toBe(0);
    expect(Math.max(...xs.map((v) => v[0]))).toBe(40);
    expect(Math.min(...xs.map((v) => v[1]))).toBe(0);
  });
});
