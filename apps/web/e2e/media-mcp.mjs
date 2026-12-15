// E2E (R7-G): reference images and document files built only through MCP, then opened in the app.
//   1. add_canvas uploads a photographed bracket (image_path); view_canvas returns the image (MCP image content) and
//      its pixel → sketch mapping; calibrate_canvas makes the plate 50 mm long from two points.
//   2. trace_canvas suggests the outlines (two holes as circles); create_sketch takes them as they are, add_extrude
//      makes the bracket 5 mm thick: volume (50 × 20 − 2 · π · 2.5²) × 5 = 4803.7 mm³ within 2 %.
//   3. add_decal puts a logo on the top face (image_path upload).
//   4. Files in the document: list_attachments, read_attachment on a CSV BOM (rows) and a PDF (pages), and
//      import_attachment brings in a STEP file through import_file's own path.
//   5. The app opens the document unchanged: the tree shows the canvas, the traced sketch, the extrude and the decal,
//      none failing; the canvas and decal are drawn (screenshots, both themes).
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/media-mcp.mjs [url] [outDir]
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";
import { writeFixtures } from "./lib/media.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("media-mcp: skipped in local mode (the MCP server needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const dir = join(out, "fixtures");
mkdirSync(dir, { recursive: true });

step("1 register, token, MCP, fixtures");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const files = await writeFixtures(page, dir);
const t0 = Date.now();

const doc = (await mcp.call("create_document", { name: "Traced bracket" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });

step("2 canvas, view, calibrate");
const cv = await mcp.call("add_canvas", on({ image_path: files.photo, plane: ["plane:top"], width: 100, opacity: 0.6, name: "Bracket photo" }));
assert(cv.uploaded?.width === 800 && cv.uploaded?.height === 400, "add_canvas uploaded the photo and read its size", cv.uploaded);
const canvasId = cv.feature.id;
const view = await mcp.call("view_canvas", on({ feature: canvasId }));
assert(view.images?.[0]?.mimeType === "image/png" && view.images[0].bytes > 1000, "view_canvas returns the image as MCP image content", view.images);
assert(Math.abs(view.mapping.u_axis[0] - 100 / 800) < 1e-6 && Math.abs(view.mapping.origin[0] + 50) < 1e-6, "the mapping turns crop pixels into sketch mm", view.mapping);
const cal = await mcp.call("calibrate_canvas", on({ feature: canvasId, a_px: [100, 200], b_px: [700, 200], distance: 50 }));
assert(Math.abs(cal.width_mm - 66.666667) < 1e-4, "calibrated: 600 px = 50 mm, so the 800 px image is 66.67 mm wide", cal);
const bad = await mcp.call("calibrate_canvas", on({ feature: canvasId, a_px: [100, 200], b_px: [100.5, 200], distance: 50 }), { allowFail: true });
assert(!bad.ok && /2 pixels/.test(bad.error), "points too close are refused with the fix", bad.error);

step("3 trace, sketch, extrude");
const tr = await mcp.call("trace_canvas", on({ feature: canvasId }));
const circles = tr.create_sketch.entities.filter((e) => e.type === "circle");
assert(circles.length === 2 && circles.every((c) => Math.abs(c.diameter - 5) < 0.25), "the two holes come back as Ø5 circles", circles);
const sk = await mcp.call("create_sketch", on({ ...tr.create_sketch, name: "Traced outline" }));
const ex = await mcp.call("add_extrude", on({ profiles: [sk.regions[0].ref], depth: 5, name: "Bracket" }));
const parts = (await mcp.call("list_bodies", on())).parts;
const vol = parts.reduce((n, p) => n + (p.volume_mm3 ?? 0), 0);
const want = (50 * 20 - 2 * Math.PI * 2.5 ** 2) * 5;
assert(Math.abs(vol - want) / want < 0.02, `bracket volume ${vol.toFixed(1)} mm³ ≈ ${want.toFixed(1)}`, { vol, want });

step("4 decal on the top face");
const faces = await mcp.call("find_faces", on({ feature: ex.feature.id }));
const top = (faces.faces ?? []).find((f) => (f.tags ?? []).includes("top"))?.ref;
assert(top, "find_faces names the top face", faces.faces?.slice(0, 3));
const dc = await mcp.call("add_decal", on({ image_path: files.logo, faces: [top], width: 20, name: "Logo" }));
assert(dc.ok && dc.uploaded?.width === 200, "add_decal uploaded the logo", dc.uploaded);
const regen = await mcp.call("regenerate", on());
const failing = Object.entries(regen.features ?? {}).filter(([, s]) => s.status === "error");
assert(failing.length === 0, "nothing fails to rebuild", failing);
result.mcp = { calls: mcp.stats.calls, ms: Date.now() - t0 };

step("5 files in the document: read and import");
const upload = async (path, name) => {
  const r = await fetch(new URL(`api/documents/${doc}/blobs`, url), { method: "POST", headers: { authorization: `Bearer ${session}`, "x-filename": encodeURIComponent(name), "content-type": "application/octet-stream" }, body: readFileSync(path) });
  return (await r.json()).hash;
};
const bomHash = await upload(files.bom, "bom.csv");
const pdfHash = await upload(files.datasheet, "STS3215-datasheet.pdf");
const stepHash = await upload(join(process.cwd(), "../../testdata/step/WaveShare_Mounting_Plate_SO101.step"), "WaveShare_Mounting_Plate_SO101.step");
const listed = await mcp.call("list_attachments", on());
assert([bomHash, pdfHash, stepHash].every((h) => listed.files.some((f) => f.hash === h)), "list_attachments lists the files", listed.files.map((f) => f.name));
const rows = await mcp.call("read_attachment", on({ hash: bomHash, start_row: 2, row_count: 2 }));
assert(/STS3215 servo\t6/.test(rows.text), "read_attachment reads spreadsheet rows", rows.text);
const pg = await mcp.call("read_attachment", on({ hash: pdfHash, pages: "2" }));
assert(/45\.2 x 24\.7 x 35 mm/.test(pg.text), "read_attachment reads a PDF page", pg.text);
const summary = await mcp.call("read_attachment", on({ hash: stepHash }));
assert(summary.kind === "cad" && summary.cad?.parts?.length >= 1, "a STEP file is summarised (parts, sizes)", summary.cad?.parts?.slice(0, 2));
const before = Object.keys((await head(url, session, doc)).doc.tabs).length;
const imp = await mcp.call("import_attachment", on({ hash: stepHash, mode: "part" }));
const after = Object.keys((await head(url, session, doc)).doc.tabs).length;
assert(imp.ok && after > before, "import_attachment imported the STEP through import_file", { before, after, studios: imp.studios });
await mcp.close();

step("6 the app opens it as the agent left it");
const seq = (await head(url, session, doc)).seq;
await shell.openDocument(page, url, doc);
await page.locator(".ps-studio").first().waitFor({ timeout: 30000 });
await shell.openElementTab(page, "Component 1").catch(() => undefined);
await ps.waitIdle(page, { timeout: 60000 });
const tree = await ps.treeFeatures(page);
for (const n of ["Bracket photo", "Traced outline", "Bracket", "Logo"]) assert(tree.some((t) => t.includes(n)), `tree shows ${n}`, tree);
const st = await ps.status(page).catch(() => "");
assert(!/fail/i.test(st), "no feature fails in the app", st);
await waitUntil(async () => (await page.evaluate(() => !!document.querySelector(".ps-canvas canvas"))), { message: "the view" });
await page.waitForTimeout(1500);
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  await page.waitForTimeout(600);
  await shot(page, `app-canvas-decal-${theme}`);
}
assert((await head(url, session, doc)).seq === seq, "opening it changed nothing", seq);

await finish(browser, result);
