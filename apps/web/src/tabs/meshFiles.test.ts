import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { binaryStl, threeMfModel, zip3mf, type ExportMesh } from "./meshFiles";

/** A unit cube tessellated face by face: 24 corners, each repeated per face, as OCCT returns it. */
function faceCube(name = "Cube"): ExportMesh {
  const faces: number[][][] = [
    [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]],
    [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
    [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
    [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
    [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
  ];
  const positions: number[] = [];
  const indices: number[] = [];
  for (const f of faces) {
    const base = positions.length / 3;
    for (const p of f) positions.push(...p);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { name, positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

describe("binaryStl", () => {
  it("writes the header, the count and 50 bytes per triangle", () => {
    const bytes = binaryStl([faceCube(), faceCube()]);
    expect(bytes.length).toBe(84 + 24 * 50);
    expect(new DataView(bytes.buffer).getUint32(80, true)).toBe(24);
  });

  it("reads plain triangle lists", () => {
    const tri: ExportMesh = { name: "t", positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: null };
    const bytes = binaryStl([tri]);
    const dv = new DataView(bytes.buffer);
    expect(dv.getUint32(80, true)).toBe(1);
    // Counter-clockwise in the XY plane: the normal points up.
    expect(dv.getFloat32(84 + 8, true)).toBeCloseTo(1);
  });
});

describe("threeMfModel", () => {
  it("welds repeated corners into one closed mesh", () => {
    const xml = threeMfModel([faceCube()]);
    expect(xml.match(/<vertex /g)).toHaveLength(8);
    expect(xml.match(/<triangle /g)).toHaveLength(12);
    expect(xml).toContain('unit="millimeter"');
  });

  it("names each object and builds one item per mesh", () => {
    const xml = threeMfModel([faceCube('Bracket "A" <1>'), faceCube("Cover")]);
    expect(xml).toContain('name="Bracket &quot;A&quot; &lt;1&gt;"');
    expect(xml.match(/<item objectid=/g)).toHaveLength(2);
  });

  it("drops triangles that welding collapses and meshes left empty", () => {
    const sliver: ExportMesh = { name: "s", positions: new Float32Array([0, 0, 0, 1e-6, 0, 0, 0, 1, 0]), indices: null };
    const xml = threeMfModel([sliver, faceCube()]);
    expect(xml.match(/<object /g)).toHaveLength(1);
    expect(xml).toContain('<item objectid="1"/>');
  });
});

describe("zip3mf", () => {
  it("packs the model with the content types and the root relationship", () => {
    const zip = zip3mf(threeMfModel([faceCube()]));
    // A ZIP starts with a local file header.
    expect([...zip.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const files = unzipSync(zip);
    expect(Object.keys(files).sort()).toEqual(["3D/3dmodel.model", "[Content_Types].xml", "_rels/.rels"]);
    expect(strFromU8(files["_rels/.rels"])).toContain('Target="/3D/3dmodel.model"');
    expect(strFromU8(files["[Content_Types].xml"])).toContain("application/vnd.ms-package.3dmanufacturing-3dmodel+xml");
    expect(strFromU8(files["3D/3dmodel.model"])).toContain("<triangle ");
  });

  it("takes model bytes as they come from the worker", () => {
    const files = unzipSync(zip3mf(new TextEncoder().encode("<model/>")));
    expect(strFromU8(files["3D/3dmodel.model"])).toBe("<model/>");
  });
});
