/** The slim path against the kernel applying the same op to the whole document (the real gc-wasm build). */
import { beforeAll, describe, expect, it } from "vitest";
import { doc_apply, initSync } from "@graphicad/wasm";
import { applyOp, type ApplyJson } from "./slimApply";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const feature = (id: string, depth: string) => ({ id, name: id, order: "a", kind: "extrude", suppressed: false, params: { depth: { t: "expr", v: depth } } });
const studio = (id: string, order: string) => ({ id, name: `Studio ${id}`, order, kind: { type: "part_studio", variables: {}, features: { f1: feature("f1", "5 mm") } } });
const assembly = (id: string) => ({ id, name: "Assembly", order: "z", kind: { type: "assembly", collections: { instances: { i1: { id: "i1", name: "Bolt" } } } } });
const raw = () => ({ id: "d", name: "Doc", units: "mm", tabs: { asm: assembly("asm"), s1: studio("s1", "a"), s3: studio("s3", "c") } });
type Doc = ReturnType<typeof raw>;
/** As the server sends it: every tab already in the kernel's own form (its field order and defaults). */
const base = (): Doc => whole(raw(), { op: "rename_tab", tab: "s1", name: "Studio s1" }).doc;

/** The kernel on the whole document, as before. */
const whole = (doc: unknown, op: unknown) => {
  const r = JSON.parse(doc_apply(JSON.stringify(doc), JSON.stringify(op)));
  if (r.error) throw new Error(r.error);
  return r as { doc: Doc; inverse: unknown };
};

const OPS: [string, unknown][] = [
  ["set_param", { op: "set_param", tab: "s1", feature: "f1", key: "depth", value: { t: "expr", v: "9 mm" } }],
  ["add_feature", { op: "add_feature", tab: "s3", feature: feature("f2", "1 mm") }],
  ["set_entry adds", { op: "set_entry", tab: "asm", collection: "mates", id: "m1", value: { id: "m1", kind: "fastened" } }],
  ["set_entry removes the last entry", { op: "set_entry", tab: "asm", collection: "instances", id: "i1", value: null }],
  ["rename_tab", { op: "rename_tab", tab: "s1", name: "Bracket" }],
  ["create_tab between two others", { op: "create_tab", tab: studio("s2", "b") }],
  ["create_tab before all", { op: "create_tab", tab: studio("a0", "b") }],
  ["delete_tab", { op: "delete_tab", tab: "s1" }],
  ["set_doc_variable", { op: "set_doc_variable", name: "pitch", expr: "31 mm" }],
  ["batch over two tabs and the document", { op: "batch", ops: [
    { op: "set_variable", tab: "s1", name: "w", expr: "3 mm" },
    { op: "set_entry", tab: "asm", collection: "instances", id: "i2", value: { id: "i2", name: "Nut" } },
    { op: "set_doc_variable", name: "t", expr: "2 mm" },
    { op: "create_tab", tab: studio("s2", "b") },
    { op: "delete_tab", tab: "s3" },
  ] }],
];

describe("applying an op through the tabs it names", () => {
  it.each(OPS)("%s: the same document, key order and inverse as the whole document gives", (_n, op) => {
    const want = whole(base(), op);
    const got = applyOp<Doc, unknown>(doc_apply, base(), op);
    expect(JSON.stringify(got.doc)).toBe(JSON.stringify(want.doc));
    expect(got.inverse).toEqual(want.inverse);
    // And back again.
    const back = applyOp<Doc, unknown>(doc_apply, got.doc, got.inverse);
    expect(JSON.stringify(back.doc)).toBe(JSON.stringify(whole(want.doc, want.inverse).doc));
  });

  it.each([
    ["a tab that is not there", { op: "set_param", tab: "nope", feature: "f1", key: "depth", value: null }],
    ["a tab that exists already", { op: "create_tab", tab: studio("s1", "b") }],
    ["a feature that is not there", { op: "delete_feature", tab: "s1", feature: "nope" }],
    ["a batch whose last op fails", { op: "batch", ops: [{ op: "rename_tab", tab: "s1", name: "X" }, { op: "delete_tab", tab: "nope" }] }],
    ["the wrong kind of tab", { op: "set_scad_source", tab: "s1", source: "cube(1);" }],
  ])("refuses %s with the kernel's own message", (_n, op) => {
    let message = "";
    try {
      whole(base(), op);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe("");
    expect(() => applyOp(doc_apply, base(), op)).toThrow(message);
  });

  it("shows the kernel only the tabs the op names, and leaves the others the same objects", () => {
    const doc = base();
    const seen: string[] = [];
    const spy: ApplyJson = (d, o) => {
      seen.push(...Object.keys((JSON.parse(d) as Doc).tabs));
      return doc_apply(d, o);
    };
    const r = applyOp<Doc, unknown>(spy, doc, { op: "rename_tab", tab: "s1", name: "Bracket" });
    expect(seen).toEqual(["s1"]);
    expect(r.doc.tabs.asm).toBe(doc.tabs.asm);
    expect(r.doc.tabs.s3).toBe(doc.tabs.s3);
    expect(r.doc.tabs.s1).not.toBe(doc.tabs.s1);
    // The document handed in is not changed.
    expect(doc.tabs.s1.name).toBe("Studio s1");
  });

  it("gives an op it does not know the whole document", () => {
    const seen: number[] = [];
    const spy: ApplyJson = (d, o) => {
      seen.push(Object.keys((JSON.parse(d) as Doc).tabs).length);
      return doc_apply(d, o);
    };
    expect(() => applyOp(spy, base(), { op: "some_future_op", tab: "s1" })).toThrow();
    expect(seen).toEqual([3]);
  });
});
