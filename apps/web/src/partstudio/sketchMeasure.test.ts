import { describe, expect, it } from "vitest";
import { measureSubject, nextMeasureRefs, SKETCH_MEASURE_PICK } from "./sketchMeasure";

describe("measure in a sketch", () => {
  it("takes two references, lets one go when clicked again, and starts over on a third", () => {
    let refs = nextMeasureRefs([], "edge:a", false);
    expect(refs).toEqual(["edge:a"]);
    refs = nextMeasureRefs(refs, "face:b", false);
    expect(refs).toEqual(["edge:a", "face:b"]);
    expect(nextMeasureRefs(refs, "edge:a", false)).toEqual(["face:b"]);
    expect(nextMeasureRefs(refs, "vertex:c", false)).toEqual(["vertex:c"]);
    // Shift keeps the last one and adds.
    expect(nextMeasureRefs(refs, "vertex:c", true)).toEqual(["face:b", "vertex:c"]);
  });

  it("clears on empty space, unless Shift is held", () => {
    expect(nextMeasureRefs(["edge:a", "face:b"], null, false)).toEqual([]);
    expect(nextMeasureRefs(["edge:a"], null, true)).toEqual(["edge:a"]);
  });

  it("previews what the pointer is over while there is room, only while measuring", () => {
    expect(measureSubject([], "edge:a", true)).toEqual(["edge:a"]);
    expect(measureSubject(["edge:a"], "face:b", true)).toEqual(["edge:a", "face:b"]);
    expect(measureSubject(["edge:a"], "edge:a", true)).toEqual(["edge:a"]);
    expect(measureSubject(["edge:a", "face:b"], "vertex:c", true)).toEqual(["edge:a", "face:b"]);
    // Back at the drawing tool, the measurement stays and the pointer is the tool's.
    expect(measureSubject(["edge:a"], "face:b", false)).toEqual(["edge:a"]);
  });

  it("picks the model's geometry only, never sketch curves, planes or whole parts", () => {
    expect([...SKETCH_MEASURE_PICK].sort()).toEqual(["edge", "face", "vertex"]);
  });
});
