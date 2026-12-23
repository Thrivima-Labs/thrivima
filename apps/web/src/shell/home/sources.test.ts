import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasNameEditRequest, requestNameEdit } from "../nameEdit";
import { listLocalDocs, loadLocalDocument, markLocalDoc, renameLocalDocById } from "../local/localDocs";
import { exampleTab } from "./examples/data";
import type { Me } from "../../api/types";
import { localSource, serverSource } from "./sources";

/** Web Storage in memory: these run in node. */
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

const screen = (phone: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: phone, media: q }));

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
});
afterEach(() => vi.unstubAllGlobals());

describe("new documents and the name editor", () => {
  it("asks for the name on wider screens", () => {
    screen(false);
    expect(requestNameEdit("a")).toBe(true);
    expect(hasNameEditRequest("a")).toBe(true);
  });

  it("does not on a phone, where it would raise the keyboard over the new Component", () => {
    screen(true);
    expect(requestNameEdit("a")).toBe(false);
    expect(hasNameEditRequest("a")).toBe(false);
  });

  it("New document opens with the name editor except on a phone", async () => {
    screen(false);
    const desk = await localSource().create("document");
    expect(desk.editName).toBe(true);
    screen(true);
    const phone = await localSource().create("document");
    expect(phone.editName).toBe(false);
    expect(hasNameEditRequest(phone.path.split("/")[1]!)).toBe(false);
  });

  it("a named document opens without asking, under its name", async () => {
    screen(false);
    const made = await localSource().create("document", undefined, "Base plate");
    expect(made.editName).toBe(false);
    const id = made.path.split("/")[1]!;
    expect(hasNameEditRequest(id)).toBe(false);
    expect(listLocalDocs().find((d) => d.id === id)?.name).toBe("Base plate");
  });
});

describe("a ready-made design", () => {
  const idOf = (path: string) => path.split("/")[1]!;

  it("opens finished in this browser, with nothing to undo, and again while nobody has changed it", async () => {
    const source = localSource();
    const first = await source.example("phone", []);
    const id = idOf(first.path);
    expect(first.editName).toBe(false);
    expect(listLocalDocs().map((d) => d.name)).toEqual(["Phone stand"]);
    expect(Object.values(loadLocalDocument(id)!.tabs)).toEqual([await exampleTab("phone")]);
    expect(JSON.parse(localStorage.getItem(`graphicad.local.${id}`)!).records).toEqual([]);
    expect((await source.example("phone", [])).path).toBe(first.path);
    expect((await source.example("pen", [])).path).not.toBe(first.path);
    expect(listLocalDocs()).toHaveLength(2);
  });

  it("is made again once the first is changed, renamed or deleted", async () => {
    const source = localSource();
    const made = async () => idOf((await source.example("pen", [])).path);
    const a = await made();
    const stored = JSON.parse(localStorage.getItem(`graphicad.local.${a}`)!);
    stored.doc.tabs.ps1.kind.variables.height = "120 mm";
    localStorage.setItem(`graphicad.local.${a}`, JSON.stringify(stored));
    const b = await made();
    renameLocalDocById(b, "For grandma");
    const c = await made();
    markLocalDoc(c, { trashed: 1 });
    const d = await made();
    expect(new Set([a, b, c, d]).size).toBe(4);
    expect(await made()).toBe(d);
  });

  /** A server that knows `tab` on POST /documents, or one from before it. */
  const server = (knowsTab: boolean, heads: Record<string, unknown> = {}) => {
    const sent: { method: string; url: string; body: Record<string, unknown> | undefined }[] = [];
    vi.stubGlobal("fetch", async (url: string, i?: RequestInit) => {
      const body = i?.body ? JSON.parse(String(i.body)) : undefined;
      const path = String(url).replace("/api", "");
      if (path.startsWith("/examples/")) return new Response("", { status: 404 });
      sent.push({ method: i?.method ?? "GET", url: path, body });
      const answer = path === "/projects" ? [{ id: "p1", role: "owner" }] : path === "/documents" ? { id: "new", ...(knowsTab && body.tab ? { tab: body.tab.id } : {}) } : (heads[path] ?? {});
      return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
    });
    return sent;
  };
  const me = { user: { id: "me" }, orgs: [] } as unknown as Me;

  it("is how a server document begins; an older server gets it as its first edit", async () => {
    const tab = await exampleTab("tag");
    let sent = server(true);
    expect(await serverSource(me).example("tag", [])).toEqual({ path: "d/new/main", editName: false });
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual(["GET /projects", "POST /documents"]);
    expect(sent[1].body).toEqual({ project_id: "p1", name: "Key ring tag", template: "blank", sample: true, tab });
    sent = server(false);
    await serverSource(me).example("tag", []);
    expect(sent.at(-1)).toMatchObject({ url: "/documents/new/branches/main/ops", body: { op: { op: "create_tab", tab } } });
  });

  it("opens the server's untouched one, and not a changed one or another person's", async () => {
    const tab = await exampleTab("hook");
    const changed = structuredClone(tab);
    if (changed.kind.type === "part_studio") changed.kind.variables.width = "60 mm";
    const doc = (id: string, more: object = {}) => ({ id, name: "Coat hook", path: `d/${id}/main`, trashed: false, can: { rename: null }, ...more }) as unknown as Parameters<ReturnType<typeof serverSource>["example"]>[1][number];
    const head = (t: unknown) => ({ doc: { id: "x", name: "Coat hook", units: "mm", tabs: { ps1: t } } });
    const heads = { "/documents/a/branches/main": head(changed), "/documents/b/branches/main": head(tab), "/documents/anus/branches/main": head(tab) };
    let sent = server(true, heads);
    expect((await serverSource(me).example("hook", [doc("anus", { owner: "Anu" }), doc("a"), doc("b")])).path).toBe("d/b/main");
    expect(sent.some((r) => r.method === "POST" || r.url.includes("anus"))).toBe(false);
    sent = server(true, heads);
    expect((await serverSource(me).example("hook", [doc("a"), doc("other", { name: "Hook" })])).path).toBe("d/new/main");
  });
});

describe("Your designs in the simple view, on a server", () => {
  it("are all the person made and what they opened of others', the last changed first", async () => {
    const doc = (id: string, updated_at: number, by: string) => ({ id, name: id, updated_at, role: "owner", starred: false, project_id: "p", project_name: "P", created_by: { id: by, name: by } });
    const answers: Record<string, unknown> = {
      "/api/documents/recent?limit=60": [doc("opened", 20, "me"), doc("from-anu", 10, "anu")],
      // The copy was never opened; Anu's other one is shared and never opened either.
      "/api/documents?limit=200": [doc("copy", 30, "me"), doc("opened", 20, "me"), doc("from-anu", 10, "anu"), doc("anus-other", 40, "anu")],
    };
    vi.stubGlobal("fetch", async (url: string) => new Response(JSON.stringify(answers[String(url)] ?? []), { status: 200, headers: { "content-type": "application/json" } }));
    const list = await serverSource({ user: { id: "me" } } as Me).mine!();
    expect(list.map((d) => d.id)).toEqual(["copy", "opened", "from-anu"]);
  });
});
