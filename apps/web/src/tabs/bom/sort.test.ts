import { describe, expect, it } from "vitest";
import { nextSort, sortLines } from "./sort";

const line = (name: string, n: number | null) => ({ name, cells: [name, n] });
const lines = [line("Part 10", 3), line("Part 2", null), line("part 1", 3), line("", 1)];

describe("sortLines", () => {
  it("sorts text naturally, empties last", () => {
    expect(sortLines(lines, 0, 1).map((l) => l.name)).toEqual(["part 1", "Part 2", "Part 10", ""]);
    expect(sortLines(lines, 0, -1).map((l) => l.name)).toEqual(["Part 10", "Part 2", "part 1", ""]);
  });
  it("sorts numbers by value and keeps ties in item order", () => {
    expect(sortLines(lines, 1, 1).map((l) => l.name)).toEqual(["", "Part 10", "part 1", "Part 2"]);
    expect(sortLines(lines, 1, -1).map((l) => l.name)).toEqual(["Part 10", "part 1", "", "Part 2"]);
  });
  it("cycles ascending, descending, item order", () => {
    expect(nextSort(null, "qty")).toEqual({ key: "qty", dir: 1 });
    expect(nextSort({ key: "qty", dir: 1 }, "qty")).toEqual({ key: "qty", dir: -1 });
    expect(nextSort({ key: "qty", dir: -1 }, "qty")).toBeNull();
    expect(nextSort({ key: "qty", dir: -1 }, "name")).toEqual({ key: "name", dir: 1 });
  });
});
