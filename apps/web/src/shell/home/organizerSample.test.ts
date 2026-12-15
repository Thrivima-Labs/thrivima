import { describe, expect, it } from "vitest";
import { organizerDocument, organizerTab } from "./organizerSample";

describe("desk organizer sample", () => {
  it("is the tour's Component: three variables, twelve features, PLA", async () => {
    const tab = await organizerTab();
    expect(tab.kind.type).toBe("part_studio");
    if (tab.kind.type !== "part_studio") return;
    expect(tab.kind.variables).toEqual({ width: "170 mm", depth: "130 mm", height: "80 mm" });
    const names = Object.values(tab.kind.features).map((f) => f.name);
    expect(names).toHaveLength(12);
    expect(names).toEqual(expect.arrayContaining(["Block", "Shelf", "Round corners", "Shell", "Pen slots", "Tray divider"]));
    const parts = Object.values(tab.kind.collections?.parts ?? {}) as { material?: string }[];
    expect(parts.map((p) => p.material)).toEqual(["PLA"]);
  });

  it("gives each document its own copy", async () => {
    const a = await organizerDocument("local-a");
    const b = await organizerDocument("local-b");
    const ta = Object.values(a.tabs)[0];
    const tb = Object.values(b.tabs)[0];
    expect(a.name).toBe("Desk organizer");
    expect(ta).not.toBe(tb);
    if (ta.kind.type === "part_studio") ta.kind.variables.width = "200 mm";
    expect(tb.kind.type === "part_studio" && tb.kind.variables.width).toBe("170 mm");
  });
});
