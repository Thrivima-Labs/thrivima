import { describe, expect, it } from "vitest";
import type { Document } from "../doc/types";
import { changesFromOps, changesOnDoc, type EntryChange, entryOpSummary, entrySummary, entryWords, rewordHistory, rewordLive } from "./entryWords";
import { fromServer, type ServerHistoryEntry } from "./history";

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const moved = [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const inst = (id: string, name: string, part: string, transform = I) => ({ id, name, kind: "part", source: { document: "d", tab: "ps", part }, transform, fixed: false, suppressed: false, hidden: false });
const mate = (id: string, name: string, kind: string, a: string, b: string) => ({ id, name, kind, a, b, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false });

/** A Component "Arm parts" (part b1 named Upper Arm, b2 unnamed), an assembly, a BOM and a drawing. */
function doc(): Document {
  return {
    id: "d",
    name: "Arm",
    tabs: {
      ps: { id: "ps", name: "Arm parts", order: "a", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { b1: { name: "Upper Arm" } } } } },
      as: {
        id: "as",
        name: "Assembly 1",
        order: "b",
        kind: {
          type: "assembly",
          collections: {
            instances: { i1: inst("i1", "Upper Arm", "b1"), i2: inst("i2", "Axle 8mm", "b2"), i3: inst("i3", "Forearm", "b3") },
            connectors: { c1: { id: "c1", instance: "i1", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] }, c2: { id: "c2", instance: "i2", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } },
            mates: { m1: mate("m1", "J2 shoulder pitch", "revolute", "c1", "c2") },
            explode_steps: { e1: { id: "e1", instances: ["i3"], translate: [0, 0, 20], order: "a" } },
          },
        },
      },
      bom: { id: "bom", name: "BOM 1", order: "c", kind: { type: "bom", collections: {} } },
      dr: { id: "dr", name: "Drawing 1", order: "d", kind: { type: "drawing", collections: {} } },
    },
  };
}

const ch = (tab: string, collection: string, id: string, old: unknown, now: unknown): EntryChange => ({ tab_id: tab, collection, id, old, new: now });
const rowText = (r: { lead: string; text: string; before?: string; after?: string }) =>
  `${r.lead}${r.text ? ` · ${r.text}` : ""}${r.before != null ? `: ${r.before} → ${r.after}` : ""}`;

describe("entryWords: BOM", () => {
  it("names a BOM line by its part and configuration, never its key", () => {
    const d = doc();
    // An assembly instance names the unnamed part b2.
    const c = ch("bom", "properties", "ps:b2@Elbow 64", null, { purchased: true });
    const [r] = entryWords([c], d);
    expect(rowText(r)).toBe("Axle 8mm (Elbow 64) · marked purchased");
    expect(r.kind).toBe("mod");
    expect(entrySummary([c], d)).toBe("BOM 1: marked Axle 8mm (Elbow 64) purchased");
  });

  it("words property values with the BOM's column labels", () => {
    const c = ch("bom", "properties", "ps:b1", { purchased: true }, { purchased: true, cost: 4.5 });
    const [r] = entryWords([c], doc());
    expect(rowText(r)).toBe("Upper Arm · Unit cost: none → 4.5");
    expect(r.sentence).toBe("set the unit cost of Upper Arm to 4.5");
    const two = entryWords([ch("bom", "properties", "ps:b1", {}, { vendor: "Misumi", part_number: "AX-8" })], doc())[0];
    expect(rowText(two)).toBe("Upper Arm · vendor changed, part number changed");
  });

  it("words BOM settings", () => {
    const c = ch("bom", "settings", "main", { currency: "USD", hidden_columns: [] }, { currency: "EUR", hidden_columns: ["mass"] });
    const rows = entryWords([c], doc());
    expect(rowText(rows[0])).toBe("BOM 1 settings · currency changed, Mass column hidden");
    expect(entrySummary([ch("bom", "settings", "main", { currency: "USD" }, { currency: "EUR" })], doc())).toBe("BOM 1: set the currency to EUR");
  });
});

describe("entryWords: assemblies", () => {
  it("folds a new mate's connectors into the mate", () => {
    const d = doc();
    const changes = [
      ch("as", "connectors", "c3", null, { id: "c3", instance: "i3", origin: [0, 0, 0] }),
      ch("as", "connectors", "c4", null, { id: "c4", instance: "i1", origin: [0, 0, 0] }),
      ch("as", "mates", "m2", null, mate("m2", "J1 base yaw", "revolute", "c3", "c4")),
    ];
    const rows = entryWords(changes, d);
    expect(rows.map(rowText)).toEqual(["Mate J1 base yaw · added (revolute) in Assembly 1"]);
    expect(entrySummary(changes, d)).toBe("Assembly 1: added mate J1 base yaw (revolute)");
  });

  it("calls an existing mate re-placed when only its connectors moved", () => {
    const d = doc();
    const c1 = (d.tabs.as.kind as { collections: Record<string, Record<string, unknown>> }).collections.connectors.c1 as Record<string, unknown>;
    const rows = entryWords([ch("as", "connectors", "c1", c1, { ...c1, origin: [0, 0, 5] })], d);
    expect(rows.map(rowText)).toEqual(["Mate J2 shoulder pitch · re-placed in Assembly 1"]);
  });

  it("counts parts the solver moved instead of listing them", () => {
    const d = doc();
    const changes = [
      ch("as", "mates", "m2", null, mate("m2", "J3 elbow", "slider", "c1", "c2")),
      ch("as", "instances", "i2", inst("i2", "Axle 8mm", "b2"), inst("i2", "Axle 8mm", "b2", moved)),
      ch("as", "instances", "i3", inst("i3", "Forearm", "b3"), inst("i3", "Forearm", "b3", moved)),
    ];
    const rows = entryWords(changes, d);
    expect(rows.map(rowText)).toEqual(["Mate J3 elbow · added (slider) in Assembly 1", "Axle 8mm · moved in Assembly 1", "Forearm · moved in Assembly 1"]);
    expect(entrySummary(changes, d)).toBe("Assembly 1: added mate J3 elbow (slider) and moved 2 parts");
    expect(entrySummary([changes[1]], d)).toBe("Assembly 1: moved Axle 8mm");
  });

  it("words instance flags, renames and configurations", () => {
    const d = doc();
    const a = inst("i1", "Upper Arm", "b1");
    expect(entryWords([ch("as", "instances", "i1", a, { ...a, transform: moved, fixed: true })], d)[0].sentence).toBe("moved and fixed Upper Arm");
    expect(entryWords([ch("as", "instances", "i1", a, { ...a, name: "Upper Arm long" })], d)[0].sentence).toBe("renamed Upper Arm to Upper Arm long");
    const cfg = entryWords([ch("as", "instances", "i1", a, { ...a, source: { ...a.source, configuration: "Long" } })], d)[0];
    expect(rowText(cfg)).toBe("Upper Arm · Configuration: Default → Long");
    expect(entryWords([ch("as", "instances", "i9", null, inst("i9", "Gripper <2>", "b9"))], d)[0].sentence).toBe("inserted Gripper (2)");
  });

  it("words mate edits", () => {
    const d = doc();
    const m = mate("m1", "J2 shoulder pitch", "revolute", "c1", "c2");
    expect(rowText(entryWords([ch("as", "mates", "m1", m, { ...m, kind: "slider" })], d)[0])).toBe("Mate J2 shoulder pitch · Type: Revolute → Slider");
    expect(entryWords([ch("as", "mates", "m1", m, { ...m, limits: [{ dof: "rz", min: -1, max: 1 }] })], d)[0].sentence).toBe("set limits on mate J2 shoulder pitch");
    expect(entryWords([ch("as", "mates", "m1", m, null)], d)[0].sentence).toBe("removed mate J2 shoulder pitch");
  });

  it("words relations and explode steps", () => {
    const d = doc();
    const rel = { id: "r1", kind: { type: "gear", ratio: 2 }, mate_a: "m1", mate_b: "m1", reverse: false };
    expect(rowText(entryWords([ch("as", "relations", "r1", null, rel)], d)[0])).toBe("Gear relation (J2 shoulder pitch drives J2 shoulder pitch) · added in Assembly 1");
    expect(rowText(entryWords([ch("as", "relations", "r1", rel, { ...rel, kind: { type: "gear", ratio: 3 } })], d)[0])).toBe("Gear relation (J2 shoulder pitch drives J2 shoulder pitch) · Ratio: 2 → 3");
    const step = { id: "e2", instances: ["i1", "i2"], translate: [0, 0, 50], order: "b" };
    expect(rowText(entryWords([ch("as", "explode_steps", "e2", null, step)], d)[0])).toBe("Explode step 2 · added (Upper Arm and Axle 8mm) in Assembly 1");
    const e1 = { id: "e1", instances: ["i3"], translate: [0, 0, 20], order: "a" };
    expect(rowText(entryWords([ch("as", "explode_steps", "e1", e1, { ...e1, translate: [0, 0, 40] })], d)[0])).toBe("Explode step 1 · Offset: 0, 0, 20 mm → 0, 0, 40 mm");
  });
});

describe("entryWords: drawings and part properties", () => {
  it("words a sheet's views and annotations", () => {
    const before = { id: "s1", name: "Sheet 1", size: "A4", views: [{ id: "v1", position: [100, 100], kind: { type: "base", orientation: "front" } }], annotations: [] };
    const after = {
      ...before,
      views: [...before.views, { id: "v2", position: [200, 100], kind: { type: "projected", parent: "v1", direction: "right" } }],
      annotations: [{ id: "a1", type: "dimension" }, { id: "a2", type: "dimension" }, { id: "a3", type: "note" }],
    };
    const [r] = entryWords([ch("dr", "sheets", "s1", before, after)], doc());
    expect(rowText(r)).toBe("Sheet 1 · Projected view added, 2 dimensions and a note added in Drawing 1");
    expect(entryWords([ch("dr", "sheets", "s1", before, { ...before, annotations: [{ id: "a1", type: "hole_callout" }] })], doc())[0].sentence).toBe("added a hole callout to Sheet 1");
    expect(entryWords([ch("dr", "sheets", "s2", null, { ...before, id: "s2", name: "Sheet 2" })], doc())[0].sentence).toBe("added Sheet 2");
    expect(rowText(entryWords([ch("dr", "settings", "main", { standard: "iso" }, { standard: "ansi" })], doc())[0])).toBe("Drawing 1 settings · Standard: ISO → ANSI");
  });

  it("says what changed about a part, not just its name (F31)", () => {
    const c = ch("ps", "parts", "b1", { name: "Upper Arm" }, { name: "Upper Arm", material: "Aluminium 6061" });
    const [r] = entryWords([c], doc());
    expect(rowText(r)).toBe("Upper Arm · Material: none → Aluminium 6061");
    expect(entrySummary([c], doc())).toBe("Arm parts: set the material of Upper Arm to Aluminium 6061");
    expect(entryWords([ch("ps", "parts", "b2", null, { color: [1, 0, 0] })], doc())[0].sentence).toBe("changed the colour of Axle 8mm");
  });

  it("names collections it does not know generically", () => {
    expect(entryWords([ch("as", "groups", "g1", null, { id: "g1", name: "Wrist" })], doc())[0].sentence).toBe("added group Wrist");
  });
});

describe("entry ops", () => {
  it("pairs a batch with its inverse: value before the first write, after the last", () => {
    const op = {
      op: "batch",
      ops: [
        { op: "set_entry", tab: "bom", collection: "properties", id: "ps:b1", value: { purchased: true } },
        { op: "set_entry", tab: "bom", collection: "properties", id: "ps:b1", value: { purchased: true, vendor: "Misumi" } },
      ],
    };
    const inverse = {
      op: "batch",
      ops: [
        { op: "set_entry", tab: "bom", collection: "properties", id: "ps:b1", value: { purchased: true } },
        { op: "set_entry", tab: "bom", collection: "properties", id: "ps:b1", value: null },
      ],
    };
    expect(changesFromOps(op, inverse)).toEqual([{ tab_id: "bom", collection: "properties", id: "ps:b1", old: null, new: { purchased: true, vendor: "Misumi" } }]);
    expect(changesFromOps({ op: "add_feature" }, inverse)).toBeNull();
  });

  it("reads old values from the document an op is applied to", () => {
    const d = doc();
    const a = inst("i1", "Upper Arm", "b1");
    const op = { op: "set_entry", tab: "as", collection: "instances", id: "i1", value: { ...a, transform: moved } };
    expect(changesOnDoc(op, d)?.[0].old).toEqual(a);
    expect(entryOpSummary(op, d)).toBe("Assembly 1: moved Upper Arm");
    expect(entryOpSummary({ op: "batch", ops: [op, { op: "rename_tab", tab: "as", name: "x" }] }, d)).toBeNull();
  });
});

describe("history lines (F31)", () => {
  const prop = { op: "set_entry", tab: "bom", collection: "properties", id: "ps:b2@Elbow 64", value: { purchased: true } };
  const back = { ...prop, value: null };
  const entry = (kind: ServerHistoryEntry["kind"], summary: string, op: unknown, inverse: unknown): ServerHistoryEntry => ({
    seq: 7, user: { id: "u", name: "Ann" }, client: 1, time_ms: 0, kind, undo_of: null, summary, op, inverse,
  });

  it("rewords the server's line for an entity edit, with names from the document", () => {
    const old = "BOM 1: set propertie ps:b2@Elbow 64";
    expect(fromServer(entry("do", old, prop, back), undefined, doc()).summary).toBe("BOM 1: marked Axle 8mm (Elbow 64) purchased");
    expect(fromServer(entry("undo", `Undo: ${old}`, back, prop), undefined, doc()).summary).toBe("Undo: BOM 1: marked Axle 8mm (Elbow 64) purchased");
    // Without a document or an inverse (older servers) the line stands.
    expect(fromServer(entry("do", old, prop, undefined), undefined, doc()).summary).toBe(old);
    expect(fromServer(entry("do", old, prop, back), undefined, null).summary).toBe(old);
  });

  it("keeps a client's own label", () => {
    const changes = changesFromOps(prop, back);
    expect(rewordHistory("Assistant: bought the axles", changes, doc())).toBeNull();
    expect(rewordHistory("1 changes", changes, doc())).toBe("BOM 1: marked Axle 8mm (Elbow 64) purchased");
  });

  it("words a live undo as the change it undoes", () => {
    const d = doc();
    const a = inst("i1", "Upper Arm", "b1");
    const at = (d.tabs.as.kind as { collections: Record<string, Record<string, unknown>> }).collections.instances;
    at.i1 = { ...a, transform: moved };
    const undo = { op: "set_entry", tab: "as", collection: "instances", id: "i1", value: a };
    expect(rewordLive("Undo: Assembly 1: set instance Upper Arm", undo, d)).toBe("Undo: Assembly 1: moved Upper Arm");
  });
});

