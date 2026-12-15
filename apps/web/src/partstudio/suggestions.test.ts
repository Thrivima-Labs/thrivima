import { describe, expect, it } from "vitest";
import { plainError, readableDiagnosis } from "./suggestions";

describe("plainError", () => {
  it("shows a diagnosed shell or fillet failure whole, with the short words for the row", () => {
    const shell = "Shell failed at 2.4 mm: OCCT raised Standard_ConstructionError without a location. The wall is thicker than `face:lo.loft.#2` curves: … The largest thickness that works is about 1.62 mm: use that or less.";
    expect(plainError(shell)).toEqual({ short: "can't keep this wall", full: shell });
    const fillet = "Fillet failed at 6 mm on 2 of 4 edges: `edge:a` and `edge:b`: the blend could not start. The largest radius that works on all 4 edges is about 2.95 mm.";
    expect(plainError(fillet)).toEqual({ short: "too big for these edges", full: fillet });
  });

  // QA THR-005: the message as the QA screenshot shows it (gc-occt's repair list, then diagnostics.rs).
  it("names faces and edges as the chips do and leaves out the kernel's list of repairs it also tried", () => {
    const ref = "face:fmwtojr9sqqjh.fillet.fmwtoejoulndy.end|fmwtoejoulndz.side.3";
    const msg =
      "Shell failed at 1.5 mm: OCCT returned an empty shape. Also tried complete intersection mode (the same) and ShapeFix + SameParameter on the input (the same)." +
      ` OCCT gave no location, and no remaining face curves tighter than the wall (the tightest is \`${ref}\` with radius 2 mm), so the cause could not be determined.` +
      " No thickness down to 0.006 mm worked either, so the thickness is not the problem.";
    const describe = (r: string) => (r === ref ? "Fillet face of Fillet 1" : r);
    const full = plainError(msg, describe).full;
    expect(full).toBe(
      "Shell failed at 1.5 mm: OCCT returned an empty shape. OCCT gave no location, and no remaining face curves tighter than the wall (the tightest is Fillet face of Fillet 1 with radius 2 mm), so the cause could not be determined. No thickness down to 0.006 mm worked either, so the thickness is not the problem.",
    );
    expect(full).not.toMatch(/face:|SameParameter|`/);
    expect(plainError(msg, describe).short).toBe("can't keep this wall");
  });

  it("an edge keeps only its name; a ref nothing can name becomes a plain noun; nested parentheses stay inside the repair list", () => {
    const msg = "Fillet failed at 6 mm on 1 of 2 edges: `edge:a|b`: the blend could not start. Also tried a smaller step (it raised Standard_Failure (code 3.5)). The largest radius that works on all 2 edges is about 2.95 mm.";
    const describe = (r: string) => (r === "edge:a|b" ? "Edge of Extrude 1 · 40.00 mm along Z · +X face × +Y face" : r);
    expect(readableDiagnosis(msg, describe)).toBe("Fillet failed at 6 mm on 1 of 2 edges: Edge of Extrude 1: the blend could not start. The largest radius that works on all 2 edges is about 2.95 mm.");
    expect(readableDiagnosis("Shell failed at 2 mm: x. The wall is thicker than `face:gone` curves.", (r) => r)).toBe("Shell failed at 2 mm: x. The wall is thicker than a face curves.");
  });

  it("still turns an undiagnosed kernel phrase into plain words", () => {
    expect(plainError("operation failed: fillet failed (radius too large for the adjacent faces?)").full).toBe(
      "The fillet is bigger than these edges allow. Try a smaller radius or fewer edges.",
    );
    expect(plainError("OCCT Standard_ConstructionError: shell failed").short).toBe("can't keep this wall");
  });
});
