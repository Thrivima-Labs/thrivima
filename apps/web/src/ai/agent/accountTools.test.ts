import { describe, expect, it, vi } from "vitest";
import type { Document } from "../../doc/types";

const calls: { method: string; path: string; body?: unknown }[] = [];
let other: Document;
let breaksAfterEdit = false;
let edited = false;
vi.mock("../../api/http", () => ({
  api: async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    if (path.startsWith("/documents?")) return [{ id: "lib", name: "Gearbox", project_name: "Robots", updated_at: 0 }, { id: "here", name: "Open one", project_name: "Robots", updated_at: 0 }];
    if (path === "/documents/lib/branches/main") return { doc: other };
    if (path === "/documents/lib/branches/main/ops") return void (edited = true);
    if (path === "/documents/lib/branches/main/undo") return void (edited = false);
    throw Object.assign(new Error("document not found"), { status: 404 });
  },
}));
vi.mock("../../partstudio/serverRegen", () => ({
  serverRegen: () => ({ regen: async () => ({ bodies: [], planes: {}, features: { f2: { status: edited && breaksAfterEdit ? "error" : "ok", message: "no faces" } } }) }),
}));
vi.mock("../../tabs/assembly/crossDoc", () => ({
  loadLinked: async () => ({ bodies: [], features: {}, planes: {} }),
  reloadLinked: () => undefined,
}));
vi.mock("./transaction", () => ({ regenView: () => ({ bodies: [{ id: "b1", name: "Housing", kind: "solid", bbox: { min: [0, 0, 0], max: [80, 60, 40] }, volume: 1000, faces: [], edges: [] }], features: {} }) }));

const { accountTools } = await import("./accountTools");

const tx = { doc: () => ({ id: "here", name: "Open one", units: "mm", tabs: {} }) as unknown as Document, kernelReason: () => null } as never;
const tools = Object.fromEntries(accountTools(tx).map((t) => [t.name, t]));

function lib(): Document {
  return {
    id: "lib", name: "Gearbox", units: "mm", variables: { pitch: "31 mm" },
    tabs: {
      t1: {
        id: "t1", name: "Housing", order: "a",
        kind: {
          type: "part_studio", variables: { wall: "3 mm" },
          features: {
            f1: { id: "f1", name: "Base", kind: "extrude", order: "a", params: { depth: { t: "expr", v: "40 mm" }, end: { t: "choice", v: "blind" } } },
            f2: { id: "f2", name: "Fillet 1", kind: "fillet", order: "b", params: { radius: { t: "expr", v: "2 mm" } } },
          },
        },
      },
    },
  } as unknown as Document;
}

describe("account tools", () => {
  it("finds documents and marks the open one", async () => {
    const r = await tools.find_documents.run({ query: "gear" });
    expect(r.documents).toEqual([
      { id: "lib", name: "Gearbox", project: "Robots", edited: "1970-01-01" },
      { id: "here", name: "Open one", project: "Robots", open_now: true, edited: "1970-01-01" },
    ]);
  });

  it("reads a document and a Component's features, values and part sizes", async () => {
    other = lib();
    const r = await tools.read_document.run({ document: "lib", tab: "Housing" });
    expect(r).toMatchObject({ ok: true, document: { name: "Gearbox" }, document_variables: { pitch: "31 mm" }, tabs: [{ name: "Housing", type: "part_studio", features: 2, variables: { wall: "3 mm" } }] });
    expect((r.tab as { features: unknown[] }).features[0]).toEqual({ id: "f1", name: "Base", kind: "extrude", params: { depth: "40 mm", end: "blind" } });
    expect(r.parts).toEqual([{ id: "b1", name: "Housing", kind: "solid", size_mm: [80, 60, 40], box_min_mm: [0, 0, 0], volume_mm3: 1000 }]);
    expect((await tools.read_document.run({ document: "nope" })).error).toMatch(/can't be opened/);
  });

  it("changes another document only once confirmed, keeping the old value's unit", async () => {
    other = lib();
    calls.length = 0;
    const ask = await tools.edit_other_document.run({ document: "lib", changes: [{ tab: "Housing", feature: "Base", param: "depth", value: 55 }, { variable: "pitch", value: "32 mm" }] });
    expect(ask).toMatchObject({ ok: false, needs_confirmation: true, planned: ['Base depth: "40 mm" → "55 mm" in Housing', "pitch: 31 mm → 32 mm (document variable)"] });
    expect(calls.some((c) => c.path.endsWith("/ops"))).toBe(false);
    const done = await tools.edit_other_document.run({ document: "lib", confirmed: true, changes: [{ tab: "Housing", feature: "Base", param: "depth", value: 55 }] });
    expect(done).toMatchObject({ ok: true, document: "Gearbox" });
    const post = calls.find((c) => c.path.endsWith("/ops"));
    expect((post?.body as { op: unknown }).op).toEqual({ op: "set_param", tab: "t1", feature: "f1", key: "depth", value: { t: "expr", v: "55 mm" } });
  });

  it("undoes its own edit when it breaks a feature there", async () => {
    other = lib();
    edited = false;
    breaksAfterEdit = true;
    const r = await tools.edit_other_document.run({ document: "lib", confirmed: true, changes: [{ tab: "Housing", variable: "wall", value: 30 }] });
    expect(r).toMatchObject({ ok: false });
    expect(String(r.error)).toMatch(/broke Housing: Fillet 1: no faces, so it was undone/);
    expect(calls.at(-2)?.path === "/documents/lib/branches/main/undo" || calls.some((c) => c.path.endsWith("/undo"))).toBe(true);
    breaksAfterEdit = false;
  });

  it("refuses the open document and geometry parameters", async () => {
    other = lib();
    expect((await tools.edit_other_document.run({ document: "here", changes: [{ variable: "x", value: 1 }] })).error).toMatch(/open document/);
    expect((await tools.edit_other_document.run({ document: "lib", changes: [{ tab: "Housing", feature: "Base", param: "end", value: 3 }] })).error).toMatch(/is a choice/);
  });
});
