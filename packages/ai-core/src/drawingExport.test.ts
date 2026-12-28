import { describe, expect, it } from "vitest";
import { bakeTitleProps, remapViewIds } from "./drawingExport";

const sheet = (id: string) => ({
  id,
  views: [
    { id: "front", kind: { type: "base" } },
    { id: "top", kind: { type: "projected", parent: "front" } },
  ],
  annotations: [
    { id: "d1", type: "dimension", refs: [{ view: "front", ref: "edge:a" }], kind: { type: "ordinate", origin: { view: "front", ref: "v1" } } },
    { id: "n1", type: "note", text: "MATERIAL {{material}}", attach: { view: "top" } },
  ],
  title_block: { title: "", material: "{{material}}" },
});

describe("multi-sheet PDF export", () => {
  it("renames a view id an earlier sheet used, and every reference to it", () => {
    const { sheet: s, renamed } = remapViewIds(sheet("s2"), new Set(["front"]));
    expect([...renamed]).toEqual([["front", "front_2"]]);
    expect(s.views.map((v) => v.id)).toEqual(["front_2", "top"]);
    expect(s.views[1].kind.parent).toBe("front_2");
    const d = s.annotations[0] as { refs: { view: string }[]; kind: { origin: { view: string } } };
    expect(d.refs[0].view).toBe("front_2");
    expect(d.kind.origin.view).toBe("front_2");
    expect((s.annotations[1] as { attach: { view: string } }).attach.view).toBe("top");
  });

  it("leaves a sheet without clashes as it is", () => {
    const s = sheet("s1");
    expect(remapViewIds(s, new Set(["side"])).sheet).toBe(s);
  });

  it("fills a sheet's title block and notes from its own part", () => {
    const s = bakeTitleProps(sheet("s1"), { name: "Bracket", material: "6061-T6" });
    expect(s.title_block).toMatchObject({ title: "Bracket", material: "6061-T6" });
    expect((s.annotations[1] as { text: string }).text).toBe("MATERIAL 6061-T6");
  });
});
