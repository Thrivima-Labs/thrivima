import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document, Feature } from "../../doc/types";

const feature = (id: string, suppressed = false): Feature => ({ id, name: id, order: "V", kind: "extrude", params: {}, suppressed });
const tab = (id: string, features: Feature[]) => ({ id, name: id, order: "V", kind: { type: "part_studio" as const, variables: {}, features: Object.fromEntries(features.map((f) => [f.id, f])) } });
const doc = (...tabs: ReturnType<typeof tab>[]): Document => ({ id: "local-1", name: "A", tabs: Object.fromEntries(tabs.map((t) => [t.id, t])) });

const local = vi.hoisted(() => ({ doc: null as unknown, regen: vi.fn(), save: vi.fn(async () => true), kernel: true }));
vi.mock("../local/localDocs", () => ({ loadLocalDocument: () => local.doc }));
vi.mock("../guest", () => ({ guestKernel: async () => local.kernel }));
vi.mock("../thumbnails", () => ({ savePictureOf: local.save, thumbnailKeyOf: (id: string) => (id.startsWith("local-") ? `local:${id}` : id) }));
vi.mock("../../partstudio/guestRegen", () => ({ guestRegen: () => ({ regen: local.regen }) }));

let findPicture: typeof import("./missingPicture").findPicture;
let nothingMade: typeof import("./missingPicture").nothingMade;
let mainTab: typeof import("./missingPicture").mainTab;
beforeEach(async () => {
  vi.resetModules();
  local.kernel = true;
  local.save.mockClear();
  local.regen.mockReset().mockResolvedValue({ bodies: [{ indices: new Uint32Array(3) }] });
  ({ findPicture, nothingMade, mainTab } = await import("./missingPicture"));
});
afterEach(() => vi.clearAllMocks());

describe("a design without a picture", () => {
  it("knows an untouched design from a made one", () => {
    expect(nothingMade(doc(tab("a", [])))).toBe(true);
    expect(nothingMade(doc(tab("a", [feature("x", true)])))).toBe(true);
    expect(nothingMade(doc(tab("a", [feature("x")])))).toBe(false);
    expect(mainTab(doc(tab("a", [feature("x")]), tab("b", [feature("y"), feature("z")])))).toBe("b");
  });

  it("says so when nothing has been made, without a rebuild", async () => {
    local.doc = doc(tab("a", []));
    expect(await findPicture({ id: "local-1", updated: 1 })).toBe("nothing");
    expect(local.regen).not.toHaveBeenCalled();
  });

  it("builds a made one once and keeps its picture", async () => {
    local.doc = doc(tab("a", [feature("x")]));
    const d = { id: "local-1", updated: 1 };
    expect(await Promise.all([findPicture(d), findPicture(d)])).toEqual(["picture", "picture"]);
    expect(local.regen).toHaveBeenCalledTimes(1);
    expect(local.save).toHaveBeenCalledTimes(1);
  });

  it("asks again later when it could not be built", async () => {
    local.doc = doc(tab("a", [feature("x")]));
    local.regen.mockRejectedValueOnce(new Error("offline"));
    const d = { id: "local-1", updated: 1 };
    expect(await findPicture(d)).toBe("unknown");
    expect(await findPicture(d)).toBe("picture");
  });

  it("never calls a made design empty because the server builds no solids", async () => {
    local.doc = doc(tab("a", [feature("x")]));
    local.kernel = false;
    expect(await findPicture({ id: "local-1", updated: 1 })).toBe("unknown");
  });
});
