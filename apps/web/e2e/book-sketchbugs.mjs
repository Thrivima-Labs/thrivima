// @e2e-modes: server
// E2E: sketch input bugs found drawing a CAD book's exercises (book survey,
// slices 2D-b, 2D-d, 3D-a, 3D-c, 3D-d). Typed values win over inference (a
// line 2° off upright keeps its typed X); a half-circle 3-point arc bulges to
// the pointer's side; an arc typed centre + ends to 3 decimals is not
// over-defined; toolbar menus hand the keyboard back to the sketch; typed
// points' X and Y show only when looked at and let a drawing tool's clicks
// through; Esc after a self-closing chain keeps the tool; Esc, Esc, Enter does
// not finish the sketch; Q while drawing toggles construction mode, never the
// curve under the pointer.
// Usage: node e2e/book-sketchbugs.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);

/** The sketches of the document as stored, in order, without the origin and axes. */
const sketchesOf = async (id) => {
  const doc = (await api(page, "GET", `/documents/${id}/branches/main`)).doc;
  const studio = Object.values(doc?.tabs ?? {}).find((t) => t.kind?.type === "part_studio");
  return Object.values(studio?.kind?.features ?? {})
    .filter((f) => f.kind === "sketch")
    .sort((a, b) => (a.order < b.order ? -1 : 1))
    .map((f) => {
      const g = f.params.geometry?.v ?? { points: [], entities: [], constraints: [] };
      return { name: f.name, points: g.points, entities: g.entities.filter((e) => !e.id.startsWith("ref")), constraints: g.constraints, construction: f.params.construction?.v ?? [] };
    });
};
const lastSketch = async () => (await sketchesOf(docId)).at(-1);
/** Types into the readout as a user does: the first key opens it, the rest go into its field; Enter places. */
const typed = async (text) => {
  await page.keyboard.type(text, { delay: 25 });
  await page.waitForTimeout(100);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(350);
};
const status = () => sk.sketchStatus(page);
const clean = (s) => !/redundant|conflict|over-defined/i.test(s);
/** The canvas point (page px) of sketch coordinates, read off the Point tool's readout at two hovers. */
const calibrate = async () => {
  const c = await canvasCenter(page);
  const read = async (dx, dy) => {
    await page.mouse.move(c.x + dx, c.y + dy, { steps: 2 });
    await page.waitForTimeout(150);
    const t = (await page.locator(".sk-hud").first().innerText().catch(() => "")).replace(/−/g, "-");
    return [...t.matchAll(/(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  };
  await page.keyboard.press("p");
  await page.waitForTimeout(150);
  const a = await read(-200, -150), b = await read(200, 150);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  const sx = 400 / (b[0] - a[0]), sy = 300 / (b[1] - a[1]);
  return (x, y) => [c.x - 200 + (x - a[0]) * sx, c.y - 150 + (y - a[1]) * sy];
};
const newSketch = async (plane) => {
  await ps.sketchOnPlane(page, plane);
  await sk.waitSketch(page);
  const c = await canvasCenter(page);
  await page.mouse.move(c.x + 250, c.y + 200);
};
const finishSketch = async () => {
  await sk.finish(page);
  await ps.waitIdle(page).catch(() => {});
  await page.waitForTimeout(800);
};

step("New document");
await page.getByRole("button", { name: "New document" }).first().click();
const docId = await waitUntil(() => shell.docId(page), { timeout: 20000, message: "the new document" });
await page.locator(".tree").getByText("Top", { exact: true }).first().waitFor({ timeout: 30000 });
await shell.waitLive(page).catch(() => {});

// ---------------------------------------------------------------- 2db-04, 3da-02
step("A typed line 2.1° off upright keeps its typed X; no Vertical");
await newSketch("Top");
await sk.tool(page, "line");
await typed("33.594161, -24.316842");
await typed("34.993211, 13.631579");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
result.offUpright = await status();
assert(clean(result.offUpright), "the typed line adds no conflict", result.offUpright);
// ---------------------------------------------------------------- 3d-c-17, 2db-07
step("A chain typed back to its start closes; the Esc after it keeps the tool");
for (const t of ["0, 0", "@20, 0", "@0, 10", "0, 0"]) await typed(t);
await page.keyboard.press("Escape");
await page.waitForTimeout(250);
result.afterCloseEsc = { pressed: await sk.toolButton(page, "Line").first().getAttribute("aria-pressed"), status: await status() };
assert(result.afterCloseEsc.pressed === "true" && /closed itself/.test(result.afterCloseEsc.status), "Esc right after the chain closed itself keeps the Line tool and says why", result.afterCloseEsc);
step("Esc, Esc, then a typed value's Enter does not finish the sketch");
for (let i = 0; i < 3; i++) {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
}
await page.keyboard.type("12", { delay: 20 });
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
result.escEnter = { sketching: await sk.isSketching(page), dialog: await sk.exitDialog(page).isVisible().catch(() => false) };
if (result.escEnter.dialog) {
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  result.escEnter.afterSecondEnter = await sk.isSketching(page);
}
assert(result.escEnter.sketching && result.escEnter.afterSecondEnter !== false, "Enter after the Esc ladder keeps the sketch open (Exit sketch? defaults to Keep editing)", result.escEnter);
await shot(page, "sb1-typed");

// ---------------------------------------------------------------- 2d-d-04, 2db-06, 3da-11
step("Typed points' X and Y show only when looked at; a drawing tool's clicks go through labels");
const dims = () => page.locator(".sk-dim:not(.is-pending):not(.sk-dim-preview)");
// Six typed points (four of them absolute) would show eight X/Y labels; only "@20, 0"'s own 20 mm (a length, not a coordinate) stays.
result.dimsAtRest = await dims().allInnerTexts();
assert(result.dimsAtRest.length <= 1, "no coordinate labels while nothing is hovered or selected", result.dimsAtRest);
const m = await calibrate();
await page.keyboard.press("s");
await page.mouse.move(...m(34.993211, 13.631579), { steps: 3 });
await page.waitForTimeout(300);
result.dimsOnHover = await dims().count();
assert(result.dimsOnHover >= result.dimsAtRest.length + 2, "hovering a typed point shows its X and Y", result.dimsOnHover);
await sk.tool(page, "line");
await page.waitForTimeout(200);
result.armedPointerEvents = await page.locator(".sk-dim").first().evaluate((el) => getComputedStyle(el).pointerEvents).catch(() => "none");
assert(result.armedPointerEvents === "none", "with a drawing tool armed a label takes no clicks", result.armedPointerEvents);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await finishSketch();
const s1 = await lastSketch();
const P1 = new Map(s1.points.map((p) => [p.id, p]));
const steep = s1.entities.find((e) => e.type === "line" && [e.p1, e.p2].some((id) => Math.abs((P1.get(id)?.x ?? 0) - 34.993211) < 1e-3));
result.typedX = steep ? Math.max(P1.get(steep.p1).x, P1.get(steep.p2).x) : null;
assert(steep && Math.abs(result.typedX - 34.993211) < 1e-5, "the typed end keeps x = 34.993211", result.typedX);
assert(!s1.constraints.some((c) => c.type === "vertical" && c.line === steep?.id), "the steep line has no Vertical", s1.constraints.filter((c) => c.line === steep?.id));

// ---------------------------------------------------------------- 2db-02
step("3-point arc, typed radius = half the chord, bulges to the pointer's side");
await newSketch("Front");
const m2 = await calibrate();
await sk.tool(page, "line");
await typed("0, 0");
await typed("0, 10");
await page.keyboard.press("Escape");
await page.keyboard.press("Alt+a");
await page.waitForTimeout(150);
await page.mouse.click(...m2(0, 0));
await page.waitForTimeout(200);
await page.mouse.click(...m2(0, 10));
await page.waitForTimeout(200);
await page.mouse.move(...m2(5, 5), { steps: 3 });
await page.waitForTimeout(200);
await typed("5");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await shot(page, "sb2-arc3");
await finishSketch();
const s2 = await lastSketch();
const P2 = new Map(s2.points.map((p) => [p.id, p]));
const arc = s2.entities.find((e) => e.type === "arc");
// Counter-clockwise from start to end about (0, 5): from (0, 0) to (0, 10) passes x = +5.
result.arc3 = arc && { start: P2.get(arc.start), end: P2.get(arc.end), center: P2.get(arc.center) };
assert(arc && P2.get(arc.start).y < P2.get(arc.end).y && Math.abs(P2.get(arc.center).y - 5) < 1e-6, "the half circle bulges to +x, the pointer's side", result.arc3);

// ---------------------------------------------------------------- 2db-03, 3d-d-13
step("Arc with centre and both ends typed to 3 decimals: not over-defined, ends exact");
await newSketch("Right");
await page.keyboard.press("a");
await page.waitForTimeout(150);
for (const t of ["1.235, -0.765", "13.157, 2.923", "6.895, 10.357"]) await typed(t);
await page.waitForTimeout(300);
result.typedArc = await status();
assert(clean(result.typedArc), "the typed arc solves without conflicts", result.typedArc);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await finishSketch();
const s3 = await lastSketch();
const P3 = new Map(s3.points.map((p) => [p.id, p]));
const arc3 = s3.entities.find((e) => e.type === "arc");
result.arcEnds = arc3 && [P3.get(arc3.start), P3.get(arc3.end)].map((p) => [p.x, p.y]);
assert(arc3 && Math.hypot(P3.get(arc3.end).x - 6.895, P3.get(arc3.end).y - 10.357) < 1e-6 && Math.hypot(P3.get(arc3.start).x - 13.157, P3.get(arc3.start).y - 2.923) < 1e-6, "both typed ends stay where they were typed", result.arcEnds);

// ---------------------------------------------------------------- 2db-05, 3da-08
step("After a More-menu toggle the next tool key and typed line reach the sketch");
await newSketch("Top");
const more = sk.toolbar(page).getByRole("button", { name: "More", exact: true }).first();
await more.click();
await page.getByRole("menu").getByText("Constraint symbols", { exact: true }).first().click();
await page.waitForTimeout(300);
result.focusAfterMore = await page.evaluate(() => document.activeElement?.className ?? "");
await sk.tool(page, "line");
await typed("0, 0");
await typed("@30, 0");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
// Back on for the rest (the setting is remembered).
await more.click();
await page.getByRole("menu").getByText("Constraint symbols", { exact: true }).first().click();
await page.waitForTimeout(300);

// ---------------------------------------------------------------- 3d-d-07, 2d-c
step("After Views > Fit and the viewport's Fit button, typed values and their Enter reach the sketch");
await page.getByRole("button", { name: "Views", exact: true }).first().click();
await page.getByRole("menuitem", { name: "Fit", exact: true }).first().click();
await page.waitForTimeout(500);
await sk.tool(page, "line");
await typed("0, 40");
await typed("@30, 0");
await page.keyboard.press("Escape");
await page.locator(".vp-fit").first().click();
await page.waitForTimeout(500);
await typed("0, 60");
await typed("@30, 0");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
result.viewAfterFit = (await page.locator(".viewport-frame").first().innerText().catch(() => "")).match(/(Top|Front|Right|Back|Left|Bottom)\s+[-\d]+°/)?.[0] ?? "";
assert(/^Top/.test(result.viewAfterFit), "the view stays on the sketch plane (Enter did not pick a view)", result.viewAfterFit);

// ---------------------------------------------------------------- 2d-d-08
step("Q with the pointer on a circle while drawing turns construction mode off, not the circle into construction");
await page.keyboard.press("c");
await typed("60, 0");
await typed("20");
const m4 = await calibrate();
await page.keyboard.press("q"); // mode on (nothing selected, nothing hovered)
await page.waitForTimeout(200);
await page.keyboard.press("g");
await page.waitForTimeout(150);
await page.mouse.move(...m4(80, 0), { steps: 3 }); // on the circle
await page.waitForTimeout(200);
await page.keyboard.press("q"); // mode off again
await page.waitForTimeout(300);
result.modeOff = await page.evaluate(() => document.body.innerText.includes("Construction mode off"));
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await finishSketch();
const s4 = await lastSketch();
const line4 = s4.entities.find((e) => e.type === "line");
const circle4 = s4.entities.find((e) => e.type === "circle");
result.moreAndQ = { focusAfterMore: result.focusAfterMore, line: !!line4, circleConstruction: s4.construction.includes(circle4?.id), modeOff: result.modeOff };
assert(!!line4, "the line typed after the More menu was drawn", result.moreAndQ);
const P4 = new Map(s4.points.map((p) => [p.id, p]));
result.fitLines = s4.entities.filter((e) => e.type === "line").map((e) => [P4.get(e.p1), P4.get(e.p2)].map((p) => `${p.x},${p.y}`).join(" "));
assert(result.fitLines.some((l) => l.includes("0,40")) && result.fitLines.some((l) => l.includes("0,60")), "the lines typed after Views > Fit and after the Fit button were drawn", result.fitLines);
assert(circle4 && !s4.construction.includes(circle4.id), "the circle under the pointer stays regular geometry", result.moreAndQ);
assert(result.modeOff, "the second Q turned construction mode off", result.moreAndQ);

await shot(page, "sb-done");
await finish(browser, result);
