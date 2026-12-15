import { refOwner } from "@graphicad/ai-core";
import { describe, expect, it } from "vitest";
import { partsOfSelection } from "./measure";

describe("partsOfSelection", () => {
  it("maps picked faces, edges and vertices to their parts, and leaves whole parts and planes out", () => {
    const owner = refOwner([
      { id: "b1", faces: [{ ref: "face:e1.top" }, { ref: "face:e1.side" }] },
      { id: "b2", faces: [{ ref: "face:e2.top" }] },
      { id: "b3", faces: [{ ref: "face:e3.top" }] },
    ]);
    const sel = ["face:e1.top", "edge:e2.top|e2.x#2", "vertex:e1.side|e1.top|e1.x", "body:b3", "plane:top", "face:gone.top"];
    expect([...partsOfSelection(sel, owner)].sort()).toEqual(["b1", "b2"]);
    expect(partsOfSelection([], owner).size).toBe(0);
  });

  it("stays a lookup per ref on a model of thousands of parts", () => {
    const bodies = Array.from({ length: 5000 }, (_, i) => ({ id: `b${i}`, faces: Array.from({ length: 20 }, (_, k) => ({ ref: `face:f${i}.${k}` })) }));
    const owner = refOwner(bodies);
    const t = performance.now();
    for (let n = 0; n < 1000; n++) partsOfSelection(["face:f4999.19", "edge:f17.3|f17.4"], owner);
    expect(performance.now() - t).toBeLessThan(200);
    expect([...partsOfSelection(["face:f4999.19", "edge:f17.3|f17.4"], owner)]).toEqual(["b4999", "b17"]);
  });
});
