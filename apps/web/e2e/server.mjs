// E2E (server mode, gc-server behind the Vite proxy): register, create a
// document, sketch, extrude with exact OCCT geometry, open Fillet, export STEP.
// Usage: node e2e/server.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";

const { url } = args();
const { browser, page } = await launch();

step("register and create a document");
await shell.register(page, url);
const docId = await shell.newDocument(page);
await shell.waitLive(page);

step("rectangle on Top");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.finish(page);

step("extrude");
// The dialog opens with its region field active.
await ps.startFeature(page, "Extrude");
await vp.clickAt(page, 0, 0);
await ps.dialogDone(page);
const bodies = await ps.bodies(page, { atLeast: 1 });
await shot(page, "sv1-extrude");
assert(bodies.length === 1, "exactly 1 body", bodies);

step("fillet dialog");
await ps.startFeature(page, "Fillet");
await vp.setView(page, "Iso");
const status = await ps.status(page);
const tree = await ps.treeFeatures(page);
await shot(page, "sv2-fillet-dialog");
await ps.dialogCancel(page);

step("export STEP");
const stepFile = await shell.headerExport(page, "STEP", "model.step");
assert(stepFile.bytes > 0, "STEP file larger than 0 bytes", stepFile.bytes);

await finish(browser, { docId, bodies, status, tree, step: stepFile });
