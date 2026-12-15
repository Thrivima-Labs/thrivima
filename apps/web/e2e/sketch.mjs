// E2E (local or server mode): a new document, a dimensioned rectangle with a
// hole on the Top plane, a corner drag, then the Extrude dialog with the plate
// region picked.
// Usage: node e2e/sketch.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";

const { url } = args();
const { browser, page } = await launch();

step("new document");
const { mode } = await shell.start(page, url);
await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page);

step("rectangle and circle on Top");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-200, -120], [200, 120]);
await sk.circle(page, [0, 0], [60, 0]);
const status1 = await sk.sketchStatus(page);
await shot(page, "s1-sketch");

step("dimension the bottom edge");
await sk.dimension(page, [0, 120], [20, 180], "80 mm");
const status2 = await sk.sketchStatus(page);
const dims = await sk.dimLabels(page);
await shot(page, "s2-dimension");
assert(status2.includes("degrees of freedom"), 'status contains "degrees of freedom"', status2);
assert(dims.some((d) => /(^|\D)80(\D|$)/.test(d)), 'dimension labels include "80"', dims);

step("drag a corner");
// The rectangle must stay rectangular while its corner moves.
await sk.tool(page, "select");
await sk.drag(page, [200, -120], [260, -180]);
await shot(page, "s3-drag");

step("extrude the plate");
await sk.finish(page);
await ps.startFeature(page, "Extrude");
// Between the rectangle and the circle.
await vp.clickAt(page, -150, 0);
const chips = await ps.chips(page);
await shot(page, "s4-extrude-dialog");
const tree = await ps.treeFeatures(page);
assert(chips.length === 1, "exactly 1 chip", chips);
assert(tree.some((t) => t.includes("Sketch 1")), 'tree contains "Sketch 1"', tree);

await finish(browser, { mode, status1, status2, dims, chips, tree });
