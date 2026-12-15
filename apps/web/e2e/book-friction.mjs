// @e2e-modes: server
// E2E: friction found drawing the book's 2D exercises (phase 3, p3-2d2).
// 1. A typed first point that starts with a function name ("sqrt(…), 25")
//    goes to the value box; its letters never run as tool shortcuts (Q had
//    turned construction mode on). Single tool keys still switch at once.
// 2. Fillet at a T junction keeps the through-line's far side.
// 3. In Select, a dimension label that only shows because of hover lets the
//    click through to the curve under it; a box-select drag may start inside
//    a filled region.
// 4. Extend lengthens a line whose end was typed; trimming typed lines leaves
//    no redundant constraint; Mirror takes the axis first, then the picks.
// Usage: node e2e/book-friction.mjs [url] [outDir]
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
const typed = async (text, delay = 40) => {
  await page.keyboard.type(text, { delay });
  await page.waitForTimeout(100);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(350);
};
const status = () => sk.sketchStatus(page);
const pressed = async (label) => (await sk.toolButton(page, label).first().getAttribute("aria-pressed")) === "true";
/** The canvas point (page px) of sketch coordinates, read off the Point tool's readout at two hovers. */
const calibrate = async () => {
  const c = await canvasCenter(page);
  const read = async (dx, dy) => {
    await page.mouse.move(c.x + dx, c.y + dy, { steps: 2 });
    await page.waitForTimeout(150);
    const t = (await page.locator(".sk-hud").first().innerText().catch(() => "")).replace(/−/g, "-");
    return [...t.matchAll(/(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  };
  await page.keyboard.press("Escape");
  await page.keyboard.press("p");
  await page.waitForTimeout(150);
  const a = await read(-200, -150), b = await read(200, 150);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  const sx = 400 / (b[0] - a[0]), sy = 300 / (b[1] - a[1]);
  return (x, y) => [c.x - 200 + (x - a[0]) * sx, c.y - 150 + (y - a[1]) * sy];
};
const newSketch = async (plane = "Top") => {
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
const toSelect = async () => {
  for (let i = 0; i < 3 && !(await pressed("Select")); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(120);
  }
};
const near = (p, x, y, tol = 1e-3) => !!p && Math.hypot(p.x - x, p.y - y) < tol;
const lineEnds = (s) => {
  const P = new Map(s.points.map((p) => [p.id, p]));
  return s.entities.filter((e) => e.type === "line").map((e) => ({ id: e.id, a: P.get(e.p1), b: P.get(e.p2), construction: s.construction.includes(e.id) }));
};

step("New document");
await page.getByRole("button", { name: "New document" }).first().click();
const docId = await waitUntil(() => shell.docId(page), { timeout: 20000, message: "the new document" });
await page.locator(".tree").getByText("Top", { exact: true }).first().waitFor({ timeout: 30000 });
await shell.waitLive(page).catch(() => {});

// ---------------------------------------------------------------- 1. function names in a typed first point
step("Line armed: 'sqrt(1600-625), 25' types the first point; no shortcut runs");
await newSketch("Top");
await sk.tool(page, "line");
await page.waitForTimeout(150);
await typed("sqrt(1600-625), 25");
await typed("@10, 0");
result.fnStatus = await status();
result.fnLinePressed = await pressed("Line");
await page.keyboard.press("Escape");
await page.waitForTimeout(150);
assert(result.fnLinePressed && !/construction mode is on/i.test(result.fnStatus), "Line stays armed and construction mode stays off", result);
step("Fast typists and slow: 'floor(', 'cos(' and 'pi*' open the value box too");
await typed("floor(40.7), round(9.6)", 15);
await typed("@cos(0)*5, 0", 15);
await page.keyboard.press("Escape");
await page.waitForTimeout(150);
await typed("pi*10, 0", 60);
await typed("@0, 5", 60);
await page.keyboard.press("Escape");
await page.waitForTimeout(150);
step("Single tool keys still switch at once; a quick pair of tool keys still ends on the second");
await page.keyboard.press("c");
await page.waitForTimeout(80);
result.cSwitch = await pressed("Circle");
await page.keyboard.press("r");
await page.waitForTimeout(80);
result.rSwitch = await pressed("Rectangle");
// F (Fit) then L at once: "fl" may begin "floor", so L waits a moment, then arms Line.
await page.keyboard.press("f");
await page.keyboard.press("l");
await page.waitForTimeout(900);
result.flSwitch = await pressed("Line");
// A then C (a slip of the hand): "ac" may begin "acos"; C arms Circle when no third letter spells a name.
await page.keyboard.press("a");
await page.keyboard.press("c");
await page.keyboard.press("5");
await page.waitForTimeout(400);
result.acSwitch = { circle: await pressed("Circle"), hud: (await page.locator(".sk-hud input").first().inputValue().catch(() => null)) };
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.waitForTimeout(150);
assert(result.cSwitch && result.rSwitch && result.flSwitch, "C, R and F-then-L switch tools", result);
assert(result.acSwitch.circle && result.acSwitch.hud === "5", "A, C, 5 arms Circle with 5 typed", result.acSwitch);
await toSelect();
await finishSketch();
{
  const s = await lastSketch();
  const L = lineEnds(s);
  result.fnLines = L.map((l) => [l.a.x, l.a.y, l.b.x, l.b.y, l.construction]);
  const r = Math.sqrt(975);
  assert(L.some((l) => near(l.a, r, 25) && near(l.b, r + 10, 25) && !l.construction), "the sqrt line runs (31.225, 25) to (41.225, 25), regular geometry", result.fnLines);
  assert(L.some((l) => near(l.a, 40, 10) && near(l.b, 45, 10)), "floor/round/cos points are where typed", result.fnLines);
  assert(L.some((l) => near(l.a, Math.PI * 10, 0) && near(l.b, Math.PI * 10, 5)), "pi*10 is where typed", result.fnLines);
  assert(!s.construction.some((id) => !id.startsWith("ref")), "nothing came out construction", s.construction);
}

// ---------------------------------------------------------------- 5. inference never drags a typed point
step("Typed start, click on a point 1.8° off level: no Horizontal, the typed point stays");
await newSketch("Top");
{
  const m = await calibrate();
  const yEnd = 5 + 30 * Math.tan((1.8 * Math.PI) / 180);
  await page.keyboard.press("p");
  await typed(`35, ${yEnd.toFixed(4)}`);
  await page.keyboard.press("Escape");
  await sk.tool(page, "line");
  await typed("5, 5");
  await page.mouse.move(...m(30, yEnd), { steps: 3 });
  await page.mouse.move(...m(35, yEnd), { steps: 3 });
  await page.waitForTimeout(250);
  await page.mouse.click(...m(35, yEnd));
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  result.typedHV = await status();
  await toSelect();
  await finishSketch();
  const s = await lastSketch();
  const L = lineEnds(s)[0];
  result.typedHVLine = L && [L.a, L.b];
  assert(L && near(L.a, 5, 5, 1e-6) && near(L.b, 35, yEnd, 1e-3), "the typed start stays at (5, 5) and the line ends on the point", result.typedHVLine);
  assert(!s.constraints.some((c) => (c.type === "horizontal" || c.type === "vertical") && c.line === L?.id), "no Horizontal on a 1.8° line between held points", s.constraints);
}

// ---------------------------------------------------------------- 3. hover-shown labels let clicks through
step("Select: a typed point's X/Y label shown on hover passes the click to the curve under it");
await newSketch("Top");
{
  const m = await calibrate();
  const c = await canvasCenter(page);
  const inv = (px, py) => {
    const o = m(0, 0), u = m(1, 1);
    return [(px - o[0]) / (u[0] - o[0]), (py - o[1]) / (u[1] - o[1])];
  };
  await page.keyboard.press("p");
  await typed("20, 20");
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await page.mouse.move(...m(20, 20), { steps: 3 });
  await page.waitForTimeout(300);
  const peeks = async () => page.locator(".sk-dim.is-peek").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent, x: r.x + r.width / 2, y: r.y + r.height / 2, pe: getComputedStyle(e).pointerEvents }; }));
  const shown = await peeks();
  result.peeks = shown;
  assert(shown.length >= 2 && shown.every((p) => p.pe === "none"), "hovering the typed point shows its X and Y, passing clicks through", shown);
  // A line from the point straight through its X label, and on past it.
  const lab = shown[0];
  const L = inv(lab.x, lab.y);
  await sk.tool(page, "line");
  await page.mouse.click(...m(20, 20));
  await page.waitForTimeout(200);
  await page.mouse.click(...m(20 + 2 * (L[0] - 20), 20 + 2 * (L[1] - 20)));
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await toSelect();
  // Along the line toward the label, so the line is what is hovered when the pointer gets there.
  await page.mouse.move(...m(20 + 0.5 * (L[0] - 20), 20 + 0.5 * (L[1] - 20)), { steps: 3 });
  await page.mouse.move(...m(L[0], L[1]), { steps: 4 });
  await page.waitForTimeout(300);
  const at = m(L[0], L[1]);
  result.underLabel = await page.evaluate(([x, y]) => ({ el: document.elementFromPoint(x, y)?.className?.baseVal ?? document.elementFromPoint(x, y)?.className, peek: [...document.querySelectorAll(".sk-dim.is-peek")].some((e) => { const r = e.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; }) }), at);
  await page.mouse.click(...at);
  await page.waitForTimeout(300);
  result.clickOnLabel = { status: await status(), editor: await page.locator(".dim-editor").count() };
  assert(result.underLabel.peek, "the X label shows over the line", result.underLabel);
  assert(result.clickOnLabel.editor === 0 && /1 selected: 1 line/.test(result.clickOnLabel.status), "the click selects the line, no value editor", result.clickOnLabel);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  // A box from the label (over the line) to past the whole line: a box selection, not a label drag.
  const far = m(20 + 2.4 * (L[0] - 20) + 3, 20 + 2.4 * (L[1] - 20) - 3);
  const start = m(20 - 3, 20 + 3);
  await page.mouse.move(...start, { steps: 2 });
  await page.waitForTimeout(250);
  await page.mouse.down();
  await page.mouse.move(...far, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  result.boxFromLabel = await status();
  assert(/selected/.test(result.boxFromLabel), "a drag across the line box-selects", result.boxFromLabel);
  await page.keyboard.press("Escape");
  // A deliberate click on a shown label over empty canvas still edits the value.
  await page.mouse.move(...m(20, 20), { steps: 3 });
  await page.waitForTimeout(300);
  const again = (await peeks()).find((p) => p.t !== lab.t) ?? (await peeks())[0];
  await page.mouse.move(again.x, again.y, { steps: 2 });
  await page.waitForTimeout(250);
  await page.mouse.click(again.x, again.y);
  await page.waitForTimeout(300);
  result.labelEdit = { editor: await page.locator(".dim-editor").count(), at: again };
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await shot(page, "bf3-labels");
  void c;
}
{
  step("Select: a box drag that starts inside a filled region selects what it encloses");
  const m = await calibrate();
  await page.keyboard.press("r");
  await typed("-40, -30");
  await typed("40, 30");
  await page.keyboard.press("Escape");
  await page.keyboard.press("c");
  await typed("15, 10");
  await typed("6");
  await page.keyboard.press("Escape");
  await toSelect();
  // Inside the rectangle, clear of the axes and the circle.
  await page.mouse.move(...m(5, -8), { steps: 2 });
  await page.waitForTimeout(250);
  await page.mouse.down();
  await page.mouse.move(...m(10, 8), { steps: 4 });
  await page.mouse.move(...m(23, 17), { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  result.boxInRegion = await status();
  assert(/1 selected: 1 circle/.test(result.boxInRegion), "the circle is box-selected from inside the rectangle's region", result.boxInRegion);
  await page.keyboard.press("Escape");
  await finishSketch();
}

// ---------------------------------------------------------------- 6. pointer side off the open canvas; F mid-chain
step("Mid-chain: F fits the view instead of typing; a word typed straight after it still types");
await newSketch("Top");
{
  await sk.tool(page, "line");
  await typed("0, 0");
  await typed("@20, 0");
  await page.keyboard.press("f");
  await page.waitForTimeout(800);
  result.fMid = { hud: await page.locator(".sk-hud input").count(), line: await pressed("Line") };
  assert(result.fMid.hud === 0 && result.fMid.line, "F mid-chain opens no value box; the chain goes on", result.fMid);
  await typed("@0, 10");
  await typed("floor(32.6), 10", 30);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await toSelect();
  await finishSketch();
}
{
  const s = await lastSketch();
  const L = lineEnds(s);
  result.midLines = L.map((l) => [l.a.x, l.a.y, l.b.x, l.b.y]);
  assert(L.some((l) => near(l.a, 20, 0) && near(l.b, 20, 10)) && L.some((l) => near(l.a, 20, 10) && near(l.b, 32, 10)), "after F the chain went on: (20,0)-(20,10)-(32,10)", result.midLines);
}
step("A tangent arc typed with the pointer over the view cube turns toward the cube, not the stale spot");
await newSketch("Top");
{
  const m = await calibrate();
  await sk.tool(page, "line");
  await page.waitForTimeout(150);
  await typed("0, 0");
  await typed("@20, 0");
  await page.keyboard.press("a");
  await page.waitForTimeout(200);
  const c = await canvasCenter(page);
  // Below the line first, then straight onto the cube (top right): no move on the open canvas between.
  await page.mouse.move(...m(15, -15), { steps: 2 });
  await page.waitForTimeout(150);
  await page.mouse.move(c.x + c.width / 2 - 85, c.y - c.height / 2 + 84, { steps: 1 });
  await page.waitForTimeout(250);
  await page.keyboard.type("5", { delay: 30 });
  await page.keyboard.press("Tab");
  await page.keyboard.type("90", { delay: 30 });
  await shot(page, "bf6-arc-typed");
  result.arcStatus = await status();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  await shot(page, "bf6-arc");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await toSelect();
  await finishSketch();
  const s = await lastSketch();
  const P = new Map(s.points.map((p) => [p.id, p]));
  const arc = s.entities.find((e) => e.type === "arc");
  const ends = arc ? [P.get(arc.start), P.get(arc.end)] : [];
  result.cubeArc = ends;
  assert(ends.some((p) => near(p, 25, 5, 1e-3)), "the R5 90° arc from (20,0) turns up toward the cube, ending at (25,5)", ends);
}

// ---------------------------------------------------------------- 2. fillet at a T junction
step("Fillet at a T: a web on a base plate, the base's top edge keeps its far side");
await newSketch("Top");
{
  const m = await calibrate();
  await sk.tool(page, "rect");
  await typed("0, 0");
  await typed("100, 16");
  await page.keyboard.press("Escape");
  await sk.tool(page, "line");
  for (const t of ["20, 16", "20, 40", "30, 40", "30, 16"]) await typed(t);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+F");
  await page.waitForTimeout(150);
  await page.mouse.click(...m(30, 32));
  await page.waitForTimeout(200);
  await page.mouse.click(...m(45, 16));
  const box = page.locator(".sk-fillet-box input");
  await box.waitFor({ timeout: 5000 });
  await box.fill("4");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  result.tStatus = await status();
  await page.keyboard.press("Escape");
  await toSelect();
  await finishSketch();
  const s = await lastSketch();
  const tops = lineEnds(s).filter((l) => Math.abs(l.a.y - 16) < 1e-6 && Math.abs(l.b.y - 16) < 1e-6).map((l) => [Math.min(l.a.x, l.b.x), Math.max(l.a.x, l.b.x)]).sort((a, b) => a[0] - b[0]);
  result.tTops = tops;
  assert(tops.length === 2 && Math.abs(tops[0][0]) < 1e-6 && Math.abs(tops[0][1] - 30) < 1e-6 && Math.abs(tops[1][0] - 34) < 1e-6 && Math.abs(tops[1][1] - 100) < 1e-6, "the top edge is 0..30 (far side kept) and 34..100 (cut to the fillet)", tops);
}

// ---------------------------------------------------------------- 7. typed rectangle sign
step("Rectangle from a typed corner, 60 Tab -100: it goes down");
await newSketch("Top");
{
  const m = await calibrate();
  await sk.tool(page, "rect");
  await typed("0, 0");
  await page.mouse.move(...m(20, 20), { steps: 2 });
  await page.keyboard.type("60", { delay: 30 });
  await page.keyboard.press("Tab");
  await page.keyboard.type("-100", { delay: 30 });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await toSelect();
  await finishSketch();
  const s = await lastSketch();
  const ys = s.points.filter((p) => !p.id.startsWith("ref")).map((p) => p.y);
  result.rectYs = [Math.min(...ys), Math.max(...ys)];
  assert(Math.abs(result.rectYs[0] + 100) < 1e-6 && Math.abs(result.rectYs[1]) < 1e-6, "the rectangle spans y -100..0", result.rectYs);
}

// ---------------------------------------------------------------- 3b. box drags from the origin, an axis, the plane chip; labels over curves
step("Box drags start on the origin, on an axis and on the sketch chip; a Ø label over its circle gives the click to the circle");
await newSketch("Top");
{
  const m = await calibrate();
  await page.keyboard.press("c");
  await typed("12, 8");
  await typed("6");
  await page.keyboard.press("Escape");
  await toSelect();
  const drag = async (from, to) => {
    await page.mouse.click(...m(-30, 25));
    await page.waitForTimeout(150);
    await page.mouse.move(...from, { steps: 2 });
    await page.waitForTimeout(150);
    await page.mouse.down();
    await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
    await page.mouse.move(...to, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    return status();
  };
  const o = m(0, 0);
  result.boxFromOrigin = await drag([o[0] + 3, o[1] - 3], m(22, 18));
  const yAxis = m(0, -6);
  result.boxFromAxis = await drag([yAxis[0] + 2, yAxis[1]], m(22, 18));
  const chip = await page.locator(".sk-chip-text").boundingBox();
  result.boxFromChip = chip ? await drag([chip.x + 10, chip.y + chip.height / 2], m(30, -10)) : "no chip";
  assert(/1 selected: 1 circle/.test(result.boxFromOrigin), "a box from beside the origin selects the circle", result.boxFromOrigin);
  assert(/1 selected: 1 circle/.test(result.boxFromAxis), "a box from on the Y axis selects the circle", result.boxFromAxis);
  assert(/1 selected: 1 circle/.test(result.boxFromChip), "a box from the sketch chip's text selects the circle", result.boxFromChip);
  await page.keyboard.press("Escape");
  // The Ø label sits beside its circle: drag it onto the rim, then click it.
  const lab = page.locator(".sk-dim", { hasText: "6.00" }).first();
  const lb = await lab.boundingBox();
  const rim = m(12 - 3, 8);
  await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2);
  await page.mouse.down();
  await page.mouse.move(rim[0], rim[1], { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const lb2 = await lab.boundingBox();
  const onRim = lb2 && rim[0] >= lb2.x && rim[0] <= lb2.x + lb2.width && rim[1] >= lb2.y && rim[1] <= lb2.y + lb2.height;
  await page.mouse.click(...rim);
  await page.waitForTimeout(300);
  result.labelOverCircle = { onRim, status: await status(), editor: await page.locator(".dim-editor").count() };
  assert(!onRim || (/1 selected: 1 circle/.test(result.labelOverCircle.status) && result.labelOverCircle.editor === 0), "a click on the Ø label right over the rim selects the circle", result.labelOverCircle);
  await page.mouse.dblclick(...rim);
  await page.waitForTimeout(300);
  result.labelDbl = await page.locator(".dim-editor").count();
  assert(!onRim || result.labelDbl > 0, "a double-click on it still edits the value", result.labelDbl);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await toSelect();
  await finishSketch();
}

// ---------------------------------------------------------------- 4. Extend a typed end; trim between typed lines; Mirror axis first
step("Extend a line whose end was typed; trim between typed channel lines leaves nothing redundant");
await newSketch("Top");
{
  const m = await calibrate();
  await page.keyboard.press("c");
  await typed("0, 0");
  await typed("40");
  await page.keyboard.press("Escape");
  await sk.tool(page, "line");
  await typed("0, 5");
  await typed("@0, 5");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("x");
  await page.waitForTimeout(150);
  await page.mouse.move(...m(0, 9), { steps: 3 });
  await page.waitForTimeout(200);
  await page.mouse.click(...m(0, 9));
  await page.waitForTimeout(400);
  result.extendTyped = await status();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  // The 2D-49 channel: an upright end typed end to end, two channel lines typed to end on it, then the middle trimmed.
  await sk.tool(page, "line");
  for (const t of ["-30, -10", "-30, 10"]) await typed(t);
  await page.keyboard.press("Escape");
  for (const t of ["-50, -4", "-30, -4"]) await typed(t);
  await page.keyboard.press("Escape");
  for (const t of ["-50, 4", "-30, 4"]) await typed(t);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("t");
  await page.waitForTimeout(150);
  await page.mouse.move(...m(-30, 0), { steps: 3 });
  await page.waitForTimeout(200);
  await page.mouse.click(...m(-30, 0));
  await page.waitForTimeout(400);
  result.trimTyped = await status();
  await page.keyboard.press("Escape");
  await toSelect();
  await finishSketch();
  const s = await lastSketch();
  const L = lineEnds(s);
  result.extendLines = L.map((l) => [l.a.x, l.a.y, l.b.x, l.b.y]);
  assert(L.some((l) => near(l.a, 0, 5) && near(l.b, 0, 20, 1e-4)), "the typed line now runs (0,5) to the Ø40 circle at (0,20)", result.extendLines);
  assert(!/redundant|conflict/i.test(result.extendTyped + result.trimTyped), "no redundant or conflicting constraint after Extend and Trim", [result.extendTyped, result.trimTyped]);
}
step("Mirror: the axis first, then a window round what to mirror");
await newSketch("Top");
{
  const m = await calibrate();
  await sk.tool(page, "line");
  // Off the sketch's Y axis, so the click takes the drawn line, not the reference axis under it.
  for (const t of ["-20, -80", "-20, 80"]) await typed(t);
  await page.keyboard.press("Escape");
  for (const t of ["20, 0", "60, 0", "60, 32"]) await typed(t);
  await page.keyboard.press("Escape");
  await toSelect();
  await page.mouse.click(...m(-20, -60));
  await page.waitForTimeout(200);
  await sk.toolButton(page, "Mirror").click();
  await sk.mirrorPopover(page).waitFor();
  // From clear canvas, away from the chain's dimension labels and symbols.
  const a = m(-8, -48), b = m(88, 56);
  await page.mouse.move(...a, { steps: 2 });
  await page.mouse.down();
  await page.mouse.move(...b, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await shot(page, "bf4-mirror");
  result.mirrorChips = await sk.mirrorPopover(page).locator(".chip").allInnerTexts();
  await sk.mirrorPopover(page).getByRole("button", { name: "Mirror", exact: true }).click();
  await page.waitForTimeout(400);
  await toSelect();
  await finishSketch();
  const s = await lastSketch();
  result.mirrorLines = lineEnds(s).map((l) => [l.a.x, l.a.y, l.b.x, l.b.y]);
  assert(lineEnds(s).length === 5, "two lines mirrored across the axis picked first", result.mirrorLines);
}

await finish(browser, result);
