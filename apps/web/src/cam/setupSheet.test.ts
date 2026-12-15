import { describe, expect, it } from "vitest";
import { setupSheetHtml, sheetTools } from "./setupSheet";

const tools = { a: { name: "Ø6 mm flat end mill", number: 1, kind: "flat" as const, diameter: 6, flutes: 3 }, b: { name: "Ø3.4 mm drill", number: 11, kind: "drill" as const, diameter: 3.4 } };
const op = (id: string, tool: string, extra = {}) => ({ id, name: id, setup: "s", order: id, kind: "adaptive" as const, tool, rpm: 12000, feed: 1500, ...extra });

describe("setup sheet", () => {
  it("lists tools once, in order of first use, and skips suppressed operations", () => {
    const rows = sheetTools([op("Bore", "a"), op("Holes", "b"), op("Profile", "a"), op("Off", "b", { suppressed: true })], tools);
    expect(rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(rows[0].ops).toEqual(["Bore", "Profile"]);
  });
  it("escapes names and includes the time", () => {
    const html = setupSheetHtml({
      document: "Plate <A>", tab: "Manufacture 1", setup: { name: "Op 1", order: "a", source: { tab: "p" }, wcs: { origin: "stock_top_center" }, stock: { mode: "relative" } },
      material: "Aluminium 6061-T6", stock: { min: [-35, -35, -6], max: [35, 35, 1], shape: "box" }, part: { min: [-30, -30, -6], max: [30, 30, 0] },
      operations: [op("Bore", "a")], tools, toolpaths: {}, cycleTime: 754, post: "GRBL 1.1", date: new Date(0),
    });
    expect(html).toContain("Plate &lt;A&gt;");
    expect(html).toContain("12 min 34 s");
    expect(html).toContain("70 × 70 × 7 mm");
  });
});
