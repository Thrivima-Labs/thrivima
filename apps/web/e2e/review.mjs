// E2E (server mode): branch, edit, a design review with a readable diff and a
// 3D diff, then merge.
// R5 (arm report F31-F34): the branch comes from the branch chip's "New branch
// from here…"; the branch also moves an assembly instance, adds a mate, marks
// a BOM line purchased, sets a part's material and changes a document
// variable, and the review's Changes list and the history name each of them
// (no ids); the 3D diff opens on the studio that changed, not the first one.
// Usage: node e2e/review.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as co from "./lib/collab.mjs";

const { url } = args();
const { browser, page } = await launch();

step("register and create a document");
await shell.register(page, url);
const docId = await shell.newDocument(page);
await shell.waitLive(page);

step("extruded plate");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.finish(page);
await ps.startFeature(page, "Extrude");
await vp.clickAt(page, 0, 0);
await ps.dialogDone(page);
const bodies = await ps.bodies(page, { atLeast: 1 });
await shot(page, "sv1-extrude");

step("an unchanged studio first, an assembly, a BOM and a document variable (main)");
const main0 = await co.branchDoc(page, docId, "main");
const plate = Object.values(main0.tabs).find((t) => t.kind.type === "part_studio");
const [body] = await co.studioBodies(page, docId, "main", plate.id);
assert(!!body?.id, "the plate has a body id", body);
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const inst = (id, name, x) => ({ id, name, kind: "part", source: { document: docId, tab: plate.id, part: body.id }, transform: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: x === 0, suppressed: false, hidden: false });
const conn = (id, instance) => ({ id, instance, origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] });
const mate = (id, name, kind, a, b) => ({ id, name, kind, a, b, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false });
await co.applyOp(page, docId, "main", {
  op: "batch",
  ops: [
    // Ordered before the plate's studio: the 3D diff must not open on it (F33).
    { op: "create_tab", tab: { id: "tturntable", name: "Turntable", order: "0", kind: { type: "part_studio", variables: {}, features: {} } } },
    { op: "set_entry", tab: plate.id, collection: "parts", id: body.id, value: { name: "Base plate" } },
    {
      op: "create_tab",
      tab: {
        id: "tasm", name: "Assembly 1", order: "zz1",
        kind: { type: "assembly", collections: { instances: { i1: inst("i1", "Plate", 0), i2: inst("i2", "Plate (2)", 400) }, connectors: { c1: conn("c1", "i1"), c2: conn("c2", "i2") }, mates: { m2: mate("m2", "J2 shoulder pitch", "fastened", "c1", "c2") } } },
      },
    },
    { op: "create_tab", tab: { id: "tbom", name: "BOM 1", order: "zz2", kind: { type: "bom", collections: { settings: { main: { assembly: "tasm" } } } } } },
    { op: "set_doc_variable", name: "hole_pitch", expr: "31 mm" },
  ],
});
await co.saveVersion(page, docId, "V1");

step("deeper plate on a branch made from the branch chip (F34)");
await shot(page, "rv0-before-branch");
await co.newBranchFromHere(page, "deeper");
await shell.waitLive(page);
await shot(page, "rv0-on-branch");
// The document opens on its first tab, Turntable.
await shell.openElementTab(page, "Component 1");
const head = await co.branchHead(page, docId, "deeper");
await ps.editFeature(page, "Extrude");
await ps.setParam(page, "depth", "25 mm");
await ps.dialogDone(page);
// The review diffs what the server holds, so wait for it to accept the edit.
await co.waitBranchHead(page, docId, "deeper", head + 1);

step("assembly, BOM, part and document-variable edits on the branch");
const moved = inst("i2", "Plate (2)", 450);
await co.applyOp(page, docId, "deeper", { op: "set_entry", tab: "tasm", collection: "instances", id: "i2", value: moved });
await co.applyOp(page, docId, "deeper", {
  op: "batch",
  ops: [
    { op: "set_entry", tab: "tasm", collection: "connectors", id: "c3", value: conn("c3", "i1") },
    { op: "set_entry", tab: "tasm", collection: "connectors", id: "c4", value: conn("c4", "i2") },
    { op: "set_entry", tab: "tasm", collection: "mates", id: "m1", value: mate("m1", "J1 base yaw", "revolute", "c3", "c4") },
  ],
});
await co.applyOp(page, docId, "deeper", { op: "set_entry", tab: "tbom", collection: "properties", id: `${plate.id}:${body.id}`, value: { purchased: true } });
await co.applyOp(page, docId, "deeper", { op: "set_entry", tab: plate.id, collection: "parts", id: body.id, value: { name: "Base plate", material: "Aluminium 6061" } });
await co.applyOp(page, docId, "deeper", { op: "set_doc_variable", name: "hole_pitch", expr: "32 mm" });

step("history names what changed (F31)");
await co.openPanel(page, "History");
const wanted = [
  /^BOM 1: marked Base plate purchased$/,
  /^Assembly 1: added mate J1 base yaw \(revolute\)$/,
  /^Assembly 1: moved Plate \(2\)$/,
  /^Component 1: set the material of Base plate to Aluminium 6061$/,
];
let history = [];
await waitUntil(async () => {
  history = await co.historyTexts(page);
  return wanted.every((re) => history.some((h) => re.test(h)));
}, { timeout: 15000, message: "worded history rows" }).catch(() => {});
await shot(page, "rv0-history");
for (const re of wanted) assert(history.some((h) => re.test(h)), `history has ${re}`, history);
assert(!history.some((h) => h.includes(body.id) || /set propertie/.test(h)), "history shows no raw ids", history);

step("review");
await co.openPanel(page, "Reviews");
await co.requestReview(page, "Make the plate deeper");
const changes = await co.diffRows(page);
assert(changes.length >= 1, "at least 1 change row", changes);
await shot(page, "rv1-changes");
// Every element is listed (F32), by name.
const expected = [
  /Document variable hole_pitch:\s*31 mm\s*32 mm/,
  /Mate J1 base yaw added \(revolute\) in Assembly 1/,
  /Plate \(2\) moved in Assembly 1/,
  /Base plate marked purchased/,
  /Base plate · Material:\s*none\s*Aluminium 6061/,
  /Extrude 1 · Depth/,
];
for (const re of expected) assert(changes.some((c) => re.test(c.replace(/\s+/g, " "))), `a change row matches ${re}`, changes);
assert(!changes.some((c) => c.includes(body.id) || /\bc[34]\b/.test(c)), "change rows show no ids or connectors", changes);

step("3D diff");
await co.open3dDiff(page);
const legend = await co.diffLegend(page);
await shot(page, "rv1-3d-diff");
assert(/mm³|cm³/.test(legend), "legend matches /mm³|cm³/", legend);
// F33: the plate's studio, which changed, not Turntable, which comes first.
const studioPick = (await co.diffDialog(page).getByRole("combobox", { name: "Component" }).innerText()).trim();
assert(/^Component 1 \(changed\)/.test(studioPick), "the 3D diff opens on the changed studio", studioPick);
await co.closeDiff(page);
await shot(page, "rv2-review");

step("merge");
await co.merge(page, "main");
const merged = await co.mergedReviewCount(page, docId);
assert(merged >= 1, "merged ≥ 1", merged);

await finish(browser, { docId, bodies, history, changes, legend, studioPick, merged });
