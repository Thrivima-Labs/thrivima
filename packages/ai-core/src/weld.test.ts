/**
 * Weldment and design-table tools driven headless through the engine on the
 * real gc-wasm host (ops, catalogue, sketch regions, expressions). Rebuilds
 * are stand-ins shaped like the server's (members, weld data); the kernel's
 * own numbers are checked in crates/gc-features/tests/weld.rs.
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { csvEdit, designTable, parseDelimited, tableCsv, type ConfigHost } from "./designTable";
import { cutCsv, cutRows, profileFamilies, type MemberView } from "./weld";
import { emptyDoc, wasmHost } from "./testing/wasmHost";
import type { Document, Op, PartStudio, RegenView } from "./types";

const psOf = (d: Document): PartStudio => {
  const t = Object.values(d.tabs)[0];
  if (t.kind.type !== "part_studio") throw new Error("not a component");
  return t.kind;
};

/** A rebuild with one body per frame member, as the server reports them. */
function frameRegen(doc: Document): RegenView {
  const ps = psOf(doc);
  const features: RegenView["features"] = {};
  const bodies: RegenView["bodies"] = [];
  const members: Record<string, MemberView> = {};
  for (const f of Object.values(ps.features)) {
    features[f.id] = { status: "ok" };
    if (f.kind !== "frame") continue;
    const path = f.params.path?.t === "refs" ? f.params.path.v : [];
    path.forEach((seg, k) => {
      const id = `${f.id}.m${k}`;
      bodies.push({ id, name: `SHS 40 × 40 × 3 ${k + 1}`, faces: [], edges: [], volume: 420.82 * 400 });
      members[id] = { feature: f.id, profile: "shs", label: "SHS 40 × 40 × 3", designation: "SHS 40x40x3", kind: "member", length: k % 2 ? 380 : 400, angles: [0, 0], segment: seg, index: k };
    });
  }
  return { bodies, features, members };
}

async function frame(run: (n: string, a: unknown) => Promise<{ ok: boolean } & Record<string, unknown>>) {
  const sk = await run("create_sketch", { plane: "plane:top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 400, height: 400, fixed: true }] });
  expect(sk.ok).toBe(true);
  return { sketch: (sk.sketch as { id: string }).id };
}

describe("weldment tools", () => {
  it("list_profiles reads families and sizes from the catalogue; add_frame takes a standard size", async () => {
    const host = wasmHost(emptyDoc(), { regen: frameRegen });
    const engine = createEngine(host);
    const fam = profileFamilies(host.catalog());
    expect(fam.find((f) => f.profile === "shs")).toMatchObject({ size_param: "shs_size", default_size: "40x40x3" });
    expect(fam.find((f) => f.profile === "ibeam")?.sizes).toContain("IPE 200");
    const lp = await engine.run("list_profiles", { family: "chs" });
    expect(lp).toMatchObject({ ok: true, families: [{ profile: "chs", sizes: expect.arrayContaining(["48.3x3.2"]) }], library: [] });
    expect((await engine.run("list_profiles", { family: "zz" })).error).toMatch(/families: 2020/);
    const { sketch } = await frame(engine.run);
    const sk = psOf(host.working).features[sketch];
    const lines = ((sk.params.geometry as { v: { entities: { id: string; type: string }[] } }).v.entities).filter((e) => e.type === "line" && /^r_(bottom|right|top|left)$/.test(e.id)).map((e) => `sline:${sketch}:${e.id}`);
    expect(lines).toHaveLength(4);
    const add = await engine.run("add_frame", { path: lines, profile: "Square hollow section (EN 10219)", shs_size: "40x40x3", corner: "butt2", pierce: "top_left" });
    expect(add.error).toBeUndefined();
    const f = Object.values(psOf(host.working).features).find((x) => x.kind === "frame")!;
    expect(f.params).toMatchObject({ profile: { t: "choice", v: "shs" }, shs_size: { v: "40x40x3" }, corner: { v: "butt2" }, pierce: { v: "top_left" } });
    // A size of another family is refused by the schema, with the allowed values.
    const bad = await engine.run("add_frame", { path: lines, profile: "shs", shs_size: "IPE 100" });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/40x40x3/);
  });

  it("add_profile stores loops or follows a sketch region; delete_profile is refused while used", async () => {
    const host = wasmHost(emptyDoc(), { regen: frameRegen });
    const engine = createEngine(host);
    const t = await engine.run("add_profile", { name: "Tee 30", loops: [{ points: [[-15, 0], [15, 0], [15, 3], [1.5, 3], [1.5, 30], [-1.5, 30], [-1.5, 3], [-15, 3]] }] });
    expect(t).toMatchObject({ ok: true, profile: { name: "Tee 30", loops: 1 } });
    expect((await engine.run("add_profile", { name: "Bad", loops: [{ points: [[0, 0], [1, 1]] }] })).error).toMatch(/at least three/);
    const sk = await engine.run("create_sketch", { plane: "plane:front", entities: [{ type: "rectangle", id: "o", center: [0, 0], width: 30, height: 20, fixed: true }, { type: "circle", id: "h", center: [0, 0], radius: 5, fixed: true }] });
    const region = (sk.regions as { ref: string }[])[0].ref;
    const r = await engine.run("add_profile", { name: "Plate with bore", region });
    expect(r).toMatchObject({ ok: true, profile: { loops: 2, follows: region } });
    const lib = psOf(host.working).collections?.weld_profiles ?? {};
    const entry = Object.values(lib).find((v) => (v as { name: string }).name === "Plate with bore") as { loops: unknown[] };
    expect(entry.loops[1]).toEqual({ circle: [0, 0, 5] });
    const listed = await engine.run("list_profiles", {});
    expect((listed.library as { name: string }[]).map((p) => p.name).sort()).toEqual(["Plate with bore", "Tee 30"]);
    const line = (await engine.run("create_sketch", { plane: "plane:top", entities: [{ type: "line", id: "l", from: [0, 0], to: [100, 0] }] })) as unknown as { sketch: { id: string } };
    expect((await engine.run("add_frame", { path: [`sline:${line.sketch.id}:l`], profile: "custom", custom_profile: "Tee 30" })).error).toBeUndefined();
    expect((await engine.run("delete_profile", { name: "Tee 30" })).error).toMatch(/used by Frame 1/);
    expect((await engine.run("delete_profile", { name: "Plate with bore" })).ok).toBe(true);
  });

  it("list_members finds a member by name, ref, segment or frame position; cut_list groups and writes CSV", async () => {
    const host = wasmHost(emptyDoc(), { regen: frameRegen });
    const engine = createEngine(host);
    const { sketch } = await frame(engine.run);
    const sk = psOf(host.working).features[sketch];
    const lines = ((sk.params.geometry as { v: { entities: { id: string; type: string }[] } }).v.entities).filter((e) => e.type === "line" && /^r_(bottom|right|top|left)$/.test(e.id)).map((e) => `sline:${sketch}:${e.id}`);
    await engine.run("add_frame", { path: lines, profile: "shs" });
    const fid = Object.values(psOf(host.working).features).find((x) => x.kind === "frame")!.id;
    const all = await engine.run("list_members", {});
    expect(all.members).toHaveLength(4);
    expect((all.members as { end_faces: unknown }[])[0].end_faces).toEqual({ start: `face:${fid}.m0.start`, end: `face:${fid}.m0.end` });
    expect((await engine.run("list_members", { member: lines[2] })).member).toMatchObject({ ref: `body:${fid}.m2`, index: 2 });
    expect((await engine.run("list_members", { member: "Frame 1 2" })).member).toMatchObject({ ref: `body:${fid}.m1` });
    expect((await engine.run("list_members", { member: "SHS 40 × 40 × 3 4" })).member).toMatchObject({ ref: `body:${fid}.m3` });
    expect((await engine.run("list_members", { member: "nope" })).error).toMatch(/Members: SHS/);
    const cl = await engine.run("cut_list", {});
    expect(cl.rows).toEqual([
      expect.objectContaining({ profile: "SHS 40 × 40 × 3", length: 400, quantity: 2 }),
      expect.objectContaining({ profile: "SHS 40 × 40 × 3", length: 380, quantity: 2 }),
    ]);
    expect(cl.totals).toMatchObject({ members: 4, plates: 0 });
    // Cut-list properties: a material gives the material and each piece's mass.
    for (const k of [0, 1, 2, 3]) expect((await engine.run("set_part", { part: `body:${fid}.m${k}`, material: "Steel" })).error).toBeUndefined();
    const withMass = await engine.run("cut_list", {});
    expect((withMass.rows as { material?: string; mass_kg?: number }[])[0]).toMatchObject({ material: "Steel", mass_kg: 1.321 });
    expect(withMass.totals).toMatchObject({ mass_kg: 5.285 }); // 4 × 168 328 mm³ × 7.85 g/cm³
    expect(String(cl.csv).split("\n")[1]).toBe("SHS 40 × 40 × 3,400,Square,2,SHS 40 × 40 × 3 1; SHS 40 × 40 × 3 3");
  });

  it("cut rows put plates after members and keep R6's CSV for plain frames", () => {
    const rows = cutRows("PS", {
      a: { feature: "f", profile: "2020", label: "2020 extrusion", length: 320, angles: [45, 45] },
      c: { feature: "e", profile: "plate", label: "End cap", length: 20, angles: [0, 0], kind: "end_cap", designation: "PL 3 mm" },
      b: { feature: "f", profile: "2020", label: "2020 extrusion", length: 320, angles: [45, 45] },
    }, (id) => id.toUpperCase());
    expect(rows.map((r) => [r.profile, r.quantity])).toEqual([["2020 extrusion", 2], ["End cap", 1]]);
    expect(cutCsv(rows)).toBe("Profile,Length (mm),Cut angles,Qty,Parts\n2020 extrusion,320,45° / 45°,2,A; B\nEnd cap PL 3 mm,20,Plate,1,C");
  });
});

// ------------------------------------------------------------------ design tables

/** A bracket: plate depth = t, a pocket (extrude remove, depth 2 mm). */
async function bracket() {
  const regens: { config: string | null; op?: Op | null }[] = [];
  const host = wasmHost(emptyDoc(), { regen: (doc) => ({ bodies: [{ id: "b", name: "Part 1", faces: [], edges: [], volume: 1000 }], features: Object.fromEntries(Object.keys(psOf(doc).features).map((k) => [k, { status: "ok" as const }])) }) }) as ReturnType<typeof wasmHost> & ConfigHost;
  let active: string | null = null;
  host.regenConfig = async (config, op): Promise<RegenView> => {
    regens.push({ config, op });
    return { bodies: [{ id: "b", name: "Part 1", faces: [], edges: [], volume: config === "Broken" ? 0 : 900 }], features: config === "Broken" ? { x: { status: "error" as const, message: "the depth is zero" } } : ({} as RegenView["features"]) };
  };
  host.setConfiguration = (c) => { active = c; };
  host.configuration = () => active;
  const engine = createEngine(host);
  await engine.run("set_variable", { name: "t", value: 5 });
  const sk = await engine.run("create_sketch", { plane: "plane:top", entities: [{ type: "rectangle", id: "p", center: [0, 0], width: 60, height: 40, fixed: true }, { type: "rectangle", id: "k", center: [0, 0], width: 10, height: 10, fixed: true }] });
  const regions = (sk.regions as { ref: string }[]).map((r) => r.ref);
  const plate = await engine.run("add_extrude", { profiles: regions, depth: "t", name: "Plate" });
  const pocket = await engine.run("add_extrude", { profiles: [regions[regions.length - 1]], depth: 2, operation: "remove", name: "Pocket" });
  expect(plate.ok && pocket.ok).toBe(true);
  return { host, engine, regens, active: () => active };
}

describe("design table tools", () => {
  it("sets five sizes with variables, a feature parameter and suppression in one change", async () => {
    const { host, engine, regens } = await bracket();
    const rows = {
      XS: { t: 3, "Pocket.depth": 1 },
      S: { t: "4 mm", "Pocket.depth": "1.5 mm" },
      M: { t: 5 },
      L: { t: 6, "Pocket.depth": "3 mm" },
      XL: { t: 8, "Pocket.suppressed": "suppressed" },
    };
    const before = host.ops.length;
    const res = await engine.run("set_design_table", { rows });
    expect(res.error).toBeUndefined();
    expect(host.ops.length).toBe(before + 1);
    expect(host.ops.at(-1)!.op).toBe("batch");
    const ps = psOf(host.working);
    const pocket = Object.values(ps.features).find((f) => f.name === "Pocket")!;
    expect(ps.configurations!.XL).toEqual({ "": "", t: "8 mm", [`@${pocket.id}.suppressed`]: "true" });
    expect(ps.configurations!.S[`@${pocket.id}.depth`]).toBe("1.5 mm");
    // Every changed configuration was rebuilt with the pending change before it was saved.
    expect(regens.map((r) => r.config).sort()).toEqual(["L", "M", "S", "XL", "XS"]);
    expect(res.rebuilt).toMatchObject({ XL: { volume_mm3: 900 } });
    const t = await engine.run("get_design_table", {});
    expect((t.columns as { header: string }[]).map((c) => c.header)).toEqual(["t", "Pocket.depth", "Pocket.suppressed"]);
    expect((t.rows as { configuration: string; values: Record<string, string> }[]).find((r) => r.configuration === "XL")!.values).toEqual({ t: "8 mm", "Pocket.depth": "", "Pocket.suppressed": "true" });
  });

  it("reports every bad cell and saves nothing", async () => {
    const { host, engine } = await bracket();
    const before = host.ops.length;
    const res = await engine.run("set_design_table", { rows: { A: { t: "5 deg", "Pocket.depht": 2, "Pocket.operation": "explode", "Plate.flip": "maybe" } } });
    expect(res.ok).toBe(false);
    const errs = res.cell_errors as { configuration: string; column: string; message: string }[];
    expect(errs.map((e) => e.column)).toEqual(["t", "Pocket.depht", "Pocket.operation", "Plate.flip"]);
    expect(errs[0].message).toMatch(/unit mismatch: "5 deg" is an angle, but t is a length/);
    expect(errs[1].message).toMatch(/has no parameter a table can set called "depht"/);
    expect(errs[2].message).toMatch(/not one of new, add, remove, intersect/);
    expect(host.ops.length).toBe(before);
    // A configuration that would not rebuild is refused with its name.
    const broken = await engine.run("set_design_table", { rows: { Broken: { t: 1 } } });
    expect(broken.error).toMatch(/Configuration Broken would not rebuild/);
    expect(host.ops.length).toBe(before);
  });

  it("round-trips through CSV, imports a TSV paste, edits Default, renames and deletes", async () => {
    const { host, engine, active } = await bracket();
    await engine.run("set_design_table", { rows: { Small: { t: 3, "Pocket.depth": 1 }, Big: { t: 9, "Pocket.suppressed": true } } });
    const csv = String((await engine.run("export_design_table", {})).csv);
    expect(csv.split("\n")[0]).toBe("Configuration,t,Pocket.depth,Pocket.suppressed");
    expect(csv).toContain("Big,9 mm,,suppressed");
    const table1 = designTable(psOf(host.working), host.catalog());
    // Delete both, then import the CSV back: the same table.
    await engine.run("set_design_table", { rows: {}, replace: true });
    expect(psOf(host.working).configurations ?? {}).toEqual({});
    expect((await engine.run("import_design_table", { csv })).error).toBeUndefined();
    expect(tableCsv(designTable(psOf(host.working), host.catalog()))).toBe(tableCsv(table1));
    // A spreadsheet paste (tabs) with a Default row edits the model.
    const tsv = "Configuration\tt\tPocket.depth\nDefault\t6\t2.5\nSmall\t2\t\n";
    expect(parseDelimited(tsv)).toEqual([["Configuration", "t", "Pocket.depth"], ["Default", "6", "2.5"], ["Small", "2", ""]]);
    expect(csvEdit(tsv).edit?.rows?.Small).toEqual({ t: "2", "Pocket.depth": "" });
    expect((await engine.run("import_design_table", { csv: tsv })).error).toBeUndefined();
    const ps = psOf(host.working);
    const pocket = Object.values(ps.features).find((f) => f.name === "Pocket")!;
    expect(ps.variables.t).toBe("6 mm");
    expect(pocket.params.depth).toEqual({ t: "expr", v: "2.5 mm" });
    expect(ps.configurations!.Small).toEqual({ "": "", t: "2 mm" });
    expect((await engine.run("rename_configuration", { name: "Small", to: "Tiny" })).ok).toBe(true);
    expect(Object.keys(psOf(host.working).configurations!).sort()).toEqual(["Big", "Tiny"]);
    expect(await engine.run("set_active_configuration", { name: "Tiny" })).toMatchObject({ ok: true, active: "Tiny", volume_mm3: 900 });
    expect(active()).toBe("Tiny");
    expect((await engine.run("add_configuration", { name: "Tiny2", copy_from: "Tiny", values: { t: 1 } })).ok).toBe(true);
    expect(psOf(host.working).configurations!.Tiny2).toEqual({ "": "", t: "1 mm" });
    host.destructiveOk = true;
    expect((await engine.run("delete_configuration", { name: "Tiny", confirmed: true })).ok).toBe(true);
    expect(active()).toBeNull();
    expect(Object.keys(psOf(host.working).configurations!).sort()).toEqual(["Big", "Tiny2"]);
  });

  it("keeps a feature column without overrides, and drops it", async () => {
    const { host, engine } = await bracket();
    expect((await engine.run("set_design_table", { add_columns: ["Plate.depth"] })).ok).toBe(true);
    expect(designTable(psOf(host.working), host.catalog()).columns.map((c) => c.header)).toEqual(["t", "Plate.depth"]);
    expect((await engine.run("set_design_table", { remove_columns: ["Plate.depth"] })).ok).toBe(true);
    expect(designTable(psOf(host.working), host.catalog()).columns.map((c) => c.header)).toEqual(["t"]);
  });
});

describe("cut list on a drawing", () => {
  it("add_cut_list_table puts the grouped rows on the sheet as one table, replacing the last one", async () => {
    const { createDocEngine } = await import("./docEngine");
    const { runTool } = await import("./engine");
    const { docApply, loadWasm } = await import("./testing/wasmHost");
    const gc = await import("@graphicad/wasm");
    loadWasm();
    let doc: Document = { id: "d", name: "Frame", units: "mm", tabs: { ps: { id: "ps", name: "Frame", order: "a", kind: { type: "part_studio", variables: {}, features: {} } } } };
    const members: Record<string, MemberView> = {
      "f.m0": { feature: "f", profile: "2020", label: "2020 extrusion", length: 400, angles: [0, 0], kind: "member", index: 0 },
      "f.m1": { feature: "f", profile: "2020", label: "2020 extrusion", length: 380, angles: [0, 0], kind: "member", index: 1 },
      "f.m2": { feature: "f", profile: "2020", label: "2020 extrusion", length: 380, angles: [0, 0], kind: "member", index: 2 },
      "g.g": { feature: "g", profile: "plate", label: "Gusset", length: 30, angles: [0, 0], kind: "gusset", designation: "PL 3 mm" },
    };
    let n = 0;
    const host = {
      doc: () => doc,
      async apply(op: Op) {
        doc = docApply(doc, op);
        return { ok: true as const };
      },
      async regenTab(): Promise<RegenView> {
        return { bodies: Object.keys(members).map((id) => ({ id, name: id, faces: [], edges: [] })), features: {}, members };
      },
      orderKeyBetween: (a: string | null, b: string | null) => gc.order_key_between(a ?? "", b ?? ""),
      newId: (p: string) => `${p}_${++n}`,
      readOnlyReason: () => null,
    };
    const tools = createDocEngine(host).tools();
    const run = (name: string, args: unknown) => runTool(host, tools.find((t) => t.name === name)!, args);
    const tab = ((await run("create_tab", { type: "drawing", name: "Frame drawing" })).tab as { id: string }).id;
    const sheets = () => Object.values((doc.tabs[tab].kind as { collections?: Record<string, Record<string, { annotations: { id: string; rows?: string[][] }[] }>> }).collections?.sheets ?? {});
    if (!sheets().length) {
      doc = docApply(doc, { op: "set_entry", tab, collection: "sheets", id: "s1", value: { id: "s1", name: "Sheet 1", size: "a3", views: [], annotations: [] } });
    }
    const res = await run("add_cut_list_table", { drawing: "Frame drawing", part_studio: "Frame" });
    expect(res).toMatchObject({ ok: true, table: { rows: 3, columns: ["ITEM", "QTY", "DESCRIPTION", "LENGTH", "ANGLE 1", "ANGLE 2"] }, totals: { members: 3, plates: 1 } });
    const ann = sheets()[0].annotations.find((a) => a.id === "cut_list")!;
    expect(ann.rows).toEqual([["1", "1", "2020 extrusion", "400", "0", "0"], ["2", "2", "2020 extrusion", "380", "0", "0"], ["3", "1", "Gusset, PL 3 mm", "", "", ""]]);
    await run("add_cut_list_table", { drawing: "Frame drawing", part_studio: "Frame", anchor: "bottom_left", position: [10, 10] });
    expect(sheets()[0].annotations.filter((a) => a.id === "cut_list")).toHaveLength(1);
  });
});
