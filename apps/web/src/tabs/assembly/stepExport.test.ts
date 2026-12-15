import { afterEach, describe, expect, it } from "vitest";
import { setImportDocument } from "../../import/bus";
import { STEP_LOCAL_REASON, stepServer } from "./stepExport";

describe("assembly STEP export target", () => {
  afterEach(() => setImportDocument(null));
  it("is off in local mode", () => {
    expect(stepServer("#/d/x/main/a")).toBeNull();
    expect(STEP_LOCAL_REASON).toMatch(/server/);
  });
  it("reads the branch from the route", () => {
    setImportDocument({ docId: "doc1" });
    expect(stepServer("#/d/doc1/feature%2Fx/asm")).toEqual({ docId: "doc1", branch: "feature/x" });
    expect(stepServer("#/d/doc1")).toEqual({ docId: "doc1", branch: "main" });
    expect(stepServer("#/d/other/dev/asm")).toEqual({ docId: "doc1", branch: "main" });
  });
});
