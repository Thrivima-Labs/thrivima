import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { listInFolders } from "./folders";
import type { Instance } from "./model";

const inst = (id: string, folder?: string): Instance => ({
  id, name: id, kind: "part", source: { document: "d", tab: "t", part: "p" }, transform: [], fixed: false, suppressed: false, hidden: false, ...(folder ? { folder } : {}),
});
const row = (i: Instance) => createElement("li", { key: i.id, "data-instance": i.id }, i.name);
const html = (nodes: ReturnType<typeof listInFolders>) => renderToStaticMarkup(createElement(Fragment, null, ...nodes));

describe("listInFolders", () => {
  it("lists exactly as before when there are no folders", () => {
    expect(html(listInFolders([inst("a"), inst("b")], {}, row))).toBe('<li data-instance="a">a</li><li data-instance="b">b</li>');
  });

  it("groups instances under nested folders, top-level ones first, empty folders hidden", () => {
    const folders = { g1: { id: "g1", name: "Servo" }, g2: { id: "g2", name: "Horn", parent: "g1" }, g3: { id: "g3", name: "Empty" } };
    const out = html(listInFolders([inst("base"), inst("case", "g1"), inst("horn", "g2")], folders, row));
    expect(out.indexOf('data-instance="base"')).toBeLessThan(out.indexOf('data-folder="g1"'));
    expect(out).toContain('data-folder="g2"');
    expect(out.indexOf('data-folder="g2"')).toBeGreaterThan(out.indexOf('data-folder="g1"'));
    expect(out).not.toContain('data-folder="g3"');
    expect(out).toMatch(/Servo.*>2</);
  });

  it("terminates without throwing when folder parent references form a cycle", () => {
    const folders = {
      root: { id: "root", name: "Root" },
      a: { id: "a", name: "A", parent: "b" },
      b: { id: "b", name: "B", parent: "a" },
      c: { id: "c", name: "C", parent: "c" },
    };
    expect(() => html(listInFolders([inst("p1", "root"), inst("p2", "a"), inst("p3", "c")], folders, row))).not.toThrow();
    const out = html(listInFolders([inst("p1", "root")], folders, row));
    expect(out).toContain('data-instance="p1"');
  });
});
