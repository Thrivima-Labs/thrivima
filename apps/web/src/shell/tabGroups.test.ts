import { describe, expect, it } from "vitest";
import { stripEntries } from "./tabGroups";

describe("stripEntries", () => {
  const tabs = [
    { id: "a", name: "Base" },
    { id: "s1", name: "Feetech STS3215 servo", group: "Standard parts" },
    { id: "b", name: "Assembly 1" },
    { id: "s2", name: "ISO 7045 M3 pan head screw", group: "Standard parts" },
  ];
  it("puts every library tab in one Standard parts entry, where the first one was", () => {
    const e = stripEntries(tabs, "s2");
    expect(e.map((x) => x.id)).toEqual(["a", "group:Standard parts", "b"]);
    const g = e[1];
    expect(g.type === "group" && g.tabs.map((t) => t.id)).toEqual(["s1", "s2"]);
    expect(g.type === "group" && g.active?.id).toBe("s2");
  });
  it("leaves a document without groups as it is", () => {
    expect(stripEntries([{ id: "a", name: "A" }], "a")).toEqual([{ type: "tab", id: "a", tab: { id: "a", name: "A" } }]);
  });
});
